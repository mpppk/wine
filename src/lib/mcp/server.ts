import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isJSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";
import { type RateLimiterName, withinRateLimit } from "#/lib/rate-limit";
import {
	AOP_MAP_RESOURCE_URI,
	buildAopMapAppHtml,
	buildDrunkWineAppHtml,
	DRUNK_WINE_RESOURCE_URI,
} from "./apps";
import {
	MCP_TOOL_NAMES,
	MCP_TOOL_SCOPES,
	type McpWineScope,
} from "./tool-registry";
import { traceToolCalls } from "./tool-tracing";
import { registerReadTools, registerWriteTools } from "./tools";

// Build a per-request MCP server bound to the authenticated user. The SDK
// forbids reusing a connected server across requests, and per-request
// instances are what make the stateless transport safe on Workers.
//
// scopes はトークンの付与スコープ(スペース区切りを割ったもの)。wine スコープを
// 含まないトークン(既存トークンのすべて)は従来どおり全ツールを登録する
// (tool-registry.ts の互換規則)。wine スコープを1つでも含む場合は付与された
// 範囲のツールだけを登録する(Issue #549)。
export async function connectMcpServer(
	transport: Transport,
	userId: string,
	scopes?: readonly string[],
) {
	const server = buildMcpServer(userId, scopes);
	await server.connect(transport);
	// SDK はツール内の例外を isError の通常結果に変換する。JSON-RPC エラーを
	// 返すため、SDK が検証・分割した各メッセージをハンドラへ渡す直前に判定する。
	const dispatch = transport.onmessage;
	if (!dispatch) throw new Error("MCP message handler missing");
	transport.onmessage = (message, extra) => {
		if (!isJSONRPCRequest(message) || message.method !== "tools/call")
			return dispatch(message, extra);
		const name = message.params?.name;
		const tool = MCP_TOOL_NAMES.find((t) => t === name);
		if (!tool) return dispatch(message, extra); // 未登録名は SDK が拒否する
		const limiter = scopeLimits[MCP_TOOL_SCOPES[tool]];
		void withinRateLimit(limiter, userId, { userId, path: tool })
			.then((allowed) => {
				if (allowed) return dispatch(message, extra);
				return transport.send({
					jsonrpc: "2.0",
					id: message.id,
					error: {
						code: -32029,
						message:
							"ツールの利用回数が上限に達しました。時間をおいて再度お試しください。",
					},
				});
			})
			.catch((err) => transport.onerror?.(err));
	};
}

const scopeLimits = {
	"wine:read": "mcpRead",
	"wine:ai": "mcpAi",
	"wine:write": "write",
	"wine:register": "write",
} as const satisfies Record<McpWineScope, RateLimiterName>;

function buildMcpServer(userId: string, scopes?: readonly string[]): McpServer {
	const server = new McpServer({ name: "wine", version: "1.0.0" });
	// ツール登録より**前**に呼ぶ(以後の registerTool を包む形なので、後から呼んでも
	// 既に登録されたツールには乗らない)。
	traceToolCalls(server);
	registerReadTools(server, userId, scopes);
	registerWriteTools(server, userId, scopes);
	registerApps(server);
	return server;
}

// Register the MCP Apps (SEP) UI resource. `show_aop_map` points at this via
// `_meta.ui.resourceUri`; hosts fetch it and render the returned HTML, then
// push the tool input/result into the iframe so it can show the right region.
function registerApps(server: McpServer) {
	const baseUrl = env.BETTER_AUTH_URL;
	// ベースマップのタイル・スタイル・フォントは OpenFreeMap から読み込む
	const tileOrigin = "https://tiles.openfreemap.org";
	server.registerResource(
		"aop-map",
		AOP_MAP_RESOURCE_URI,
		{
			title: "ワインAOP地図",
			description:
				"地域のAOP境界を表示するインタラクティブ地図。MCP Appsホストが描画する。",
			mimeType: "text/html;profile=mcp-app",
		},
		() => ({
			contents: [
				{
					uri: AOP_MAP_RESOURCE_URI,
					mimeType: "text/html;profile=mcp-app",
					text: buildAopMapAppHtml(baseUrl),
					_meta: {
						ui: {
							csp: {
								connectDomains: [baseUrl, tileOrigin],
								resourceDomains: [baseUrl, tileOrigin],
							},
						},
					},
				},
			],
		}),
	);

	// register_drunk_wine の結果を表示・編集するフォーム。写真表示のため
	// 自ホストのみCSPで許可する(品種マスタはHTMLに埋め込み済みでfetch不要)。
	server.registerResource(
		"drunk-wine",
		DRUNK_WINE_RESOURCE_URI,
		{
			title: "飲んだワイン編集フォーム",
			description:
				"register_drunk_wine で記録したワインを表示し、その場で編集できる" +
				"フォーム。MCP Appsホストが描画する。",
			mimeType: "text/html;profile=mcp-app",
		},
		() => ({
			contents: [
				{
					uri: DRUNK_WINE_RESOURCE_URI,
					mimeType: "text/html;profile=mcp-app",
					text: buildDrunkWineAppHtml(baseUrl),
					_meta: {
						ui: {
							csp: {
								connectDomains: [baseUrl],
								resourceDomains: [baseUrl],
							},
						},
					},
				},
			],
		}),
	);
}

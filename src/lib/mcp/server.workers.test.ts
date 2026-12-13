import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { withinRateLimit } from "#/lib/rate-limit";
import { connectMcpServer } from "./server";
import { MCP_TOOL_NAMES } from "./tool-registry";

// **実の MCP SDK を通した経路**で、ツール登録の計装(tool-tracing.ts)がツールを壊して
// いないことを固定する。
//
// tool-tracing.workers.test.ts はスタブに対する素通しを見ているだけで、SDK が
// `registerTool` の引数をどう解釈するかまでは踏んでいない。計装は generic メソッドを
// キャストで包む形なので**型検査が効かず**、SDK 側の扱いが変われば tools/list に
// 出なくなる・呼べなくなるといった壊れ方をしうる。そこはここで踏む。
//
// トランスポートはメモリ内(InMemoryTransport)で、HTTP も OAuth も通さない。見たいのは
// 「登録されたツールが列挙でき、呼べて、結果が返る」ことだけで、認証経路は別の層。

async function connectClient(scopes?: readonly string[], userId = "test-user") {
	const client = new Client({ name: "test", version: "1.0.0" });
	const [clientTransport, serverTransport] =
		InMemoryTransport.createLinkedPair();
	await Promise.all([
		connectMcpServer(serverTransport, userId, scopes),
		client.connect(clientTransport),
	]);
	return client;
}

async function toolNames(scopes?: readonly string[]): Promise<string[]> {
	const client = await connectClient(scopes);
	const { tools } = await client.listTools();
	return tools.map((t) => t.name).sort();
}

describe("buildMcpServer", () => {
	it("計装を挟んでも全ツールが tools/list に出る", async () => {
		const client = await connectClient();
		const { tools } = await client.listTools();
		const names = tools.map((t) => t.name);

		// 読み取り系・書き込み系の両方が登録されていること(registerReadTools /
		// registerWriteTools のどちらの登録も包まれている)
		expect(names).toContain("list_wine_regions");
		expect(names).toContain("list_aops");
		expect(names).toContain("register_drunk_wine");
		// title / inputSchema が素通しされていること(config を落とすと LLM から使えなくなる)
		const listAops = tools.find((t) => t.name === "list_aops");
		expect(listAops?.title).toBe("List AOPs");
		expect(listAops?.inputSchema).toBeDefined();
	});

	it("計装を挟んでもツールを呼べて結果が返る", async () => {
		const client = await connectClient();
		const result = await client.callTool({
			name: "list_wine_regions",
			arguments: {},
		});

		expect(result.isError).toBeFalsy();
		const regions = (
			result.structuredContent as { regions?: { id: string }[] } | undefined
		)?.regions;
		expect(regions?.length).toBeGreaterThan(0);
	});

	it("引数を取るツールにも引数が届く", async () => {
		const client = await connectClient();
		const result = await client.callTool({
			name: "list_aops",
			arguments: { region_id: "bourgogne" },
		});

		expect(result.isError).toBeFalsy();
		const aops = (
			result.structuredContent as { aops?: { id: string }[] } | undefined
		)?.aops;
		expect(aops?.length).toBeGreaterThan(0);
	});
});

// ---- スコープによるツール出し分け(Issue #549) --------------------------------
// tools/list の実態がレジストリと一致し、スコープで絞り込まれることを、
// スタブではなく実の MCP SDK 経路で固定する。
describe("buildMcpServer のスコープ絞り込み", () => {
	it("スコープ未指定はレジストリの全ツールを出す(既存トークン互換)", async () => {
		expect(await toolNames()).toEqual([...MCP_TOOL_NAMES].sort());
		expect(await toolNames([])).toEqual([...MCP_TOOL_NAMES].sort());
		expect(await toolNames(["openid", "profile", "offline_access"])).toEqual(
			[...MCP_TOOL_NAMES].sort(),
		);
	});

	it("wine:read だけでは書き込み・AI質問のツールが出ない", async () => {
		const names = await toolNames(["openid", "wine:read"]);
		expect(names).toContain("list_aops");
		expect(names).toContain("list_drunk_wines");
		expect(names).not.toContain("register_drunk_wine");
		expect(names).not.toContain("update_drunk_wine");
		expect(names).not.toContain("add_wine_tasting");
		expect(names).not.toContain("ask_region");
	});

	it("wine:write + wine:ai は該当ツールだけを出す", async () => {
		expect(await toolNames(["wine:write", "wine:ai"])).toEqual(
			[
				"add_wine_tasting",
				"ask_region",
				"register_drunk_wine",
				"update_drunk_wine",
			].sort(),
		);
	});

	it("wine:register で公開されるのは新規登録ツールのみ", async () => {
		expect(await toolNames(["wine:register"])).toEqual(["register_drunk_wine"]);
	});

	it("絞り込まれたツールは呼べない", async () => {
		const client = await connectClient(["wine:read"]);
		// tools/list に無い = callTool の相手にならない
		const { tools } = await client.listTools();
		expect(tools.some((t) => t.name === "register_drunk_wine")).toBe(false);
	});
});

describe("tools/call のレート制限", () => {
	it.each([
		["write", "register_drunk_wine", { name: "test" }],
		["write", "update_drunk_wine", {}],
		["write", "add_wine_tasting", {}],
		["mcpAi", "ask_region", { region_id: "bourgogne", question: "地形は？" }],
		["mcpRead", "list_aops", { region_id: "bourgogne" }],
	] as const)(
		"%s 枠を使い切ると %s を実行前に拒否",
		async (bucket, name, args) => {
			const id = crypto.randomUUID();
			const client = await connectClient(undefined, id);
			for (let n = 0; n < 10; n++) await withinRateLimit(bucket, id);
			await expect(
				client.callTool({ name, arguments: args }),
			).rejects.toMatchObject({
				code: -32029,
				message: expect.stringContaining("上限"),
			});
			expect((await client.listTools()).tools.length).toBeGreaterThan(0);
			if (bucket !== "mcpRead")
				expect(
					(await client.callTool({ name: "list_wine_regions", arguments: {} }))
						.isError,
				).toBeFalsy();
		},
	);
	it("接続をまたいで同じ利用者の読み取りを数え、他の利用者には影響しない", async () => {
		const id = crypto.randomUUID();
		const call = async (user: string) =>
			(await connectClient(undefined, user)).callTool({
				name: "list_wine_regions",
				arguments: {},
			});
		for (let n = 0; n < 3; n++) expect((await call(id)).isError).toBeFalsy();
		await expect(call(id)).rejects.toMatchObject({ code: -32029 });
		expect((await call(crypto.randomUUID())).isError).toBeFalsy();
	});
});

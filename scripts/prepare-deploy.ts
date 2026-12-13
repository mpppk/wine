// Workers Builds は npx wrangler deploy / versions upload を直接呼ぶ。
// Vite plugin v2 の成果物を v1 と同じ Wrangler のリダイレクト形式で渡す。
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { relative, resolve } from "node:path";
import { workerConfig } from "./worker-config.ts";

const config = workerConfig();
const output = ".cloudflare/output/v1/workers/default";
const built = JSON.parse(readFileSync(`${output}/worker.config.json`, "utf8"));
if (
	built.name !== config.name ||
	built.manifest.mainModule !== "index.js" ||
	!existsSync(`${output}/bundle/index.js`) ||
	!existsSync(`${output}/assets`)
)
	throw new Error("Unexpected Cloudflare Worker output");
if (
	readdirSync(`${output}/assets`, { recursive: true }).some((file) =>
		file.toString().endsWith(".map"),
	)
)
	throw new Error("Public source maps detected");
const path = resolve(output, "bundle/wrangler.json");
writeFileSync(
	path,
	JSON.stringify({
		...config,
		main: "index.js",
		no_bundle: true,
		rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
		assets: { directory: "../assets" },
	}),
);
const redirect = ".wrangler/deploy";
mkdirSync(redirect, { recursive: true });
writeFileSync(
	`${redirect}/config.json`,
	JSON.stringify({
		configPath: relative(redirect, path),
		auxiliaryWorkers: [],
	}),
);

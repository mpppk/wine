import { readFileSync } from "node:fs";
import { type ParseError, parse } from "jsonc-parser";
import type { Unstable_RawConfig } from "wrangler";

export function workerConfig() {
	const errors: ParseError[] = [];
	const { env, $schema, ...base } = parse(
		readFileSync("wrangler.jsonc", "utf8"),
		errors,
		{ allowTrailingComma: true },
	) as Unstable_RawConfig;
	if (errors.length) throw new Error("Invalid wrangler.jsonc");
	const target = process.env.CLOUDFLARE_ENV;
	if (!target) return base;
	if (target !== "preview" || !env?.preview)
		throw new Error(`Unknown CLOUDFLARE_ENV: ${target}`);
	// Wrangler の環境間で継承されない値を本番から補わない。
	const {
		name,
		vars,
		d1_databases,
		r2_buckets,
		queues,
		ratelimits,
		images,
		version_metadata,
	} = env.preview;
	if (
		!name ||
		!vars ||
		!d1_databases ||
		!r2_buckets ||
		!queues ||
		!ratelimits ||
		!images ||
		!version_metadata
	)
		throw new Error("Incomplete preview bindings");
	return { ...base, ...env.preview };
}

import { bindings, defineConfig, triggers } from "@cloudflare/config/public";
import { workerConfig } from "./scripts/worker-config.ts";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

const config = workerConfig();
if (
	!config.name ||
	!config.compatibility_date ||
	config.main !== "src/worker.ts"
)
	throw new Error("Unexpected Worker settings");
export default defineConfig({
	worker: {
		name: config.name,
		compatibilityDate: config.compatibility_date,
		compatibilityFlags: config.compatibility_flags,
		entrypoint,
		env: {
			...Object.fromEntries(
				Object.entries(config.vars ?? {}).map(([key, value]) => [
					key,
					bindings.text(String(value)),
				]),
			),
			...Object.fromEntries(
				config.d1_databases?.map((db) => [
					db.binding,
					bindings.d1({ id: db.database_id, name: db.database_name }),
				]) ?? [],
			),
			...Object.fromEntries(
				config.r2_buckets?.map((bucket) => [
					bucket.binding,
					bindings.r2({ name: bucket.bucket_name }),
				]) ?? [],
			),
			...Object.fromEntries(
				config.queues?.producers?.map((q) => [
					q.binding,
					bindings.queue({ name: q.queue }),
				]) ?? [],
			),
			...Object.fromEntries(
				config.ratelimits?.map((rate) => [
					rate.name,
					bindings.rateLimit({
						namespace: rate.namespace_id,
						simple: rate.simple,
					}),
				]) ?? [],
			),
			IMAGES: bindings.images(),
			CF_VERSION_METADATA: bindings.versionMetadata(),
		},
		triggers: config.queues?.consumers?.map((q) =>
			triggers.queue({
				name: q.queue,
				maxBatchSize: q.max_batch_size,
				maxBatchTimeout: q.max_batch_timeout,
				maxRetries: q.max_retries,
			}),
		),
	},
});

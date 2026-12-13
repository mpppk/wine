import { relations, sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	email: text("email").notNull().unique(),
	emailVerified: integer("email_verified", { mode: "boolean" })
		.default(false)
		.notNull(),
	image: text("image"),
	stripeCustomerId: text("stripe_customer_id"),
	// 地域Q&Aチャットで使うモデルのユーザ設定(プロフィール画面で変更)。null は既定モデル。
	preferredAiModel: text("preferred_ai_model"),
	// エチケット解析エンジンのユーザ設定(drizzle/0021)。null は既定
	// (OPENROUTER_API_KEY 設定時は高精度)。許可リストは ai/config.ts の LABEL_ENGINE_KEYS。
	preferredLabelEngine: text("preferred_label_engine"),
	// ワイン分析の推論の深さのユーザ設定(drizzle/0037)。null は既定(low)。
	// 許可リストは ai/config.ts の REASONING_EFFORT_KEYS。
	preferredReasoningEffort: text("preferred_reasoning_effort"),
	// better-auth admin プラグインのカラム(drizzle/0014_admin_role.sql)。
	// role: "admin" のユーザのみ管理画面を利用可能。null は一般ユーザ扱い。
	role: text("role"),
	banned: integer("banned", { mode: "boolean" }),
	banReason: text("ban_reason"),
	banExpires: integer("ban_expires", { mode: "timestamp_ms" }),
	createdAt: integer("created_at", { mode: "timestamp_ms" })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

export const session = sqliteTable(
	"session",
	{
		id: text("id").primaryKey(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		token: text("token").notNull().unique(),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		// better-auth admin プラグインの impersonation 用(drizzle/0014_admin_role.sql)。
		impersonatedBy: text("impersonated_by"),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
	},
	(table) => [index("session_userId_idx").on(table.userId)],
);

export const account = sqliteTable(
	"account",
	{
		id: text("id").primaryKey(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: integer("access_token_expires_at", {
			mode: "timestamp_ms",
		}),
		refreshTokenExpiresAt: integer("refresh_token_expires_at", {
			mode: "timestamp_ms",
		}),
		scope: text("scope"),
		password: text("password"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		// DB 側(drizzle/0002)には DEFAULT があるので、こちらにも同じ式を書いて
		// 突合できる状態に揃える(#272)。better-auth のアダプタは insert 時に
		// updatedAt を渡すため実行時の挙動は変わらない。
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = sqliteTable(
	"verification",
	{
		id: text("id").primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [index("verification_identifier_idx").on(table.identifier)],
);

// SQLite adapter serializes arrays and JSON itself. Keep the columns as plain text.
// Better Auth 1.7 OAuth provider. Legacy tables remain in D1 for the old Worker.
export const oauthClient = sqliteTable("oauth_client", {
	id: text("id").primaryKey().notNull(),
	clientId: text("client_id").notNull().unique(),
	clientSecret: text("client_secret"),
	clientDiscoveryId: text("client_discovery_id"),
	disabled: integer("disabled", { mode: "boolean" }),
	skipConsent: integer("skip_consent", { mode: "boolean" }),
	enableEndSession: integer("enable_end_session", { mode: "boolean" }),
	subjectType: text("subject_type"),
	scopes: text("scopes"),
	clientCredentialsScopes: text("client_credentials_scopes"),
	userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
	createdAt: integer("created_at", { mode: "timestamp_ms" }),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
	name: text("name"),
	uri: text("uri"),
	icon: text("icon"),
	contacts: text("contacts"),
	tos: text("tos"),
	policy: text("policy"),
	softwareId: text("software_id"),
	softwareVersion: text("software_version"),
	softwareStatement: text("software_statement"),
	redirectUris: text("redirect_uris").notNull(),
	postLogoutRedirectUris: text("post_logout_redirect_uris"),
	backchannelLogoutUri: text("backchannel_logout_uri"),
	backchannelLogoutSessionRequired: integer(
		"backchannel_logout_session_required",
		{ mode: "boolean" },
	),
	tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
	applicationType: text("application_type"),
	jwks: text("jwks"),
	jwksUri: text("jwks_uri"),
	grantTypes: text("grant_types"),
	responseTypes: text("response_types"),
	requirePKCE: integer("require_pkce", { mode: "boolean" }),
	dpopBoundAccessTokens: integer("dpop_bound_access_tokens", {
		mode: "boolean",
	}),
	referenceId: text("reference_id"),
	metadata: text("metadata"),
});

export const oauthResource = sqliteTable("oauth_resource", {
	id: text("id").primaryKey().notNull(),
	identifier: text("identifier").notNull().unique(),
	name: text("name").notNull(),
	accessTokenTtl: integer("access_token_ttl"),
	refreshTokenTtl: integer("refresh_token_ttl"),
	signingAlgorithm: text("signing_algorithm"),
	signingKeyId: text("signing_key_id"),
	allowedScopes: text("allowed_scopes"),
	customClaims: text("custom_claims"),
	dpopBoundAccessTokensRequired: integer("dpop_bound_access_tokens_required"),
	disabled: integer("disabled", { mode: "boolean" }),
	createdAt: integer("created_at", { mode: "timestamp_ms" }),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
	policyVersion: integer("policy_version"),
	metadata: text("metadata"),
});

export const oauthClientResource = sqliteTable("oauth_client_resource", {
	id: text("id").primaryKey().notNull(),
	clientId: text("client_id")
		.notNull()
		.references(() => oauthClient.clientId, { onDelete: "cascade" }),
	resourceId: text("resource_id")
		.notNull()
		.references(() => oauthResource.identifier, { onDelete: "cascade" }),
	metadata: text("metadata"),
	createdAt: integer("created_at", { mode: "timestamp_ms" }),
});

export const oauthRefreshToken = sqliteTable("oauth_refresh_token", {
	id: text("id").primaryKey().notNull(),
	token: text("token").notNull().unique(),
	clientId: text("client_id")
		.notNull()
		.references(() => oauthClient.clientId, { onDelete: "cascade" }),
	sessionId: text("session_id").references(() => session.id, {
		onDelete: "set null",
	}),
	userId: text("user_id")
		.notNull()
		.references(() => user.id, { onDelete: "cascade" }),
	referenceId: text("reference_id"),
	authorizationCodeId: text("authorization_code_id"),
	resources: text("resources"),
	requestedUserInfoClaims: text("requested_user_info_claims"),
	expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
	createdAt: integer("created_at", { mode: "timestamp_ms" }),
	revoked: integer("revoked", { mode: "timestamp_ms" }),
	rotatedAt: integer("rotated_at", { mode: "timestamp_ms" }),
	rotationReplayResponse: text("rotation_replay_response"),
	rotationReplayExpiresAt: integer("rotation_replay_expires_at", {
		mode: "timestamp_ms",
	}),
	authTime: integer("auth_time", { mode: "timestamp_ms" }),
	confirmation: text("confirmation"),
	scopes: text("scopes").notNull(),
});

export const oauthAccessToken = sqliteTable("oauth_provider_access_token", {
	id: text("id").primaryKey().notNull(),
	token: text("token").unique(),
	clientId: text("client_id")
		.notNull()
		.references(() => oauthClient.clientId, { onDelete: "cascade" }),
	sessionId: text("session_id").references(() => session.id, {
		onDelete: "set null",
	}),
	userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
	referenceId: text("reference_id"),
	authorizationCodeId: text("authorization_code_id"),
	resources: text("resources"),
	requestedUserInfoClaims: text("requested_user_info_claims"),
	refreshId: text("refresh_id").references(() => oauthRefreshToken.id, {
		onDelete: "cascade",
	}),
	expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
	createdAt: integer("created_at", { mode: "timestamp_ms" }),
	revoked: integer("revoked", { mode: "timestamp_ms" }),
	confirmation: text("confirmation"),
	scopes: text("scopes").notNull(),
});

export const oauthConsent = sqliteTable("oauth_provider_consent", {
	id: text("id").primaryKey().notNull(),
	clientId: text("client_id")
		.notNull()
		.references(() => oauthClient.clientId, { onDelete: "cascade" }),
	userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
	referenceId: text("reference_id"),
	resources: text("resources"),
	requestedUserInfoClaims: text("requested_user_info_claims"),
	scopes: text("scopes").notNull(),
	createdAt: integer("created_at", { mode: "timestamp_ms" }),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});

export const oauthClientAssertion = sqliteTable("oauth_client_assertion", {
	id: text("id").primaryKey().notNull(),
	expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

// ── Subscription table (@better-auth/stripe plugin) ──────────────────────────
// Field set mirrors the plugin's `subscriptions` schema definition
// (node_modules/@better-auth/stripe: src/schema.ts). referenceId is the
// better-auth user id (no FK: the plugin treats it as a generic reference).

export const subscription = sqliteTable(
	"subscription",
	{
		id: text("id").primaryKey(),
		plan: text("plan").notNull(),
		referenceId: text("reference_id").notNull(),
		stripeCustomerId: text("stripe_customer_id"),
		stripeSubscriptionId: text("stripe_subscription_id"),
		status: text("status").default("incomplete"),
		periodStart: integer("period_start", { mode: "timestamp_ms" }),
		periodEnd: integer("period_end", { mode: "timestamp_ms" }),
		trialStart: integer("trial_start", { mode: "timestamp_ms" }),
		trialEnd: integer("trial_end", { mode: "timestamp_ms" }),
		cancelAtPeriodEnd: integer("cancel_at_period_end", {
			mode: "boolean",
		}).default(false),
		cancelAt: integer("cancel_at", { mode: "timestamp_ms" }),
		canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
		endedAt: integer("ended_at", { mode: "timestamp_ms" }),
		seats: integer("seats"),
		billingInterval: text("billing_interval"),
		stripeScheduleId: text("stripe_schedule_id"),
	},
	(table) => [
		index("subscription_referenceId_idx").on(table.referenceId),
		index("subscription_stripeCustomerId_idx").on(table.stripeCustomerId),
		index("subscription_stripeSubscriptionId_idx").on(
			table.stripeSubscriptionId,
		),
	],
);

// ── Rate limit table (better-auth rateLimit storage: "database") ─────────────
// better-auth の永続レートリミット用。Cloudflare Workers は isolate ごとにメモリが
// 分離するため、既定のインメモリ storage はほぼ効かない(Issue #31)。カウンタを D1 に
// 置くことで sign-in 等のブルートフォース・列挙・スパム登録を全 isolate 横断で抑止する。
// フィールドは better-auth の rateLimit モデル(key/count/lastRequest)に一致させる
// (node_modules/@better-auth/core: db/get-tables.ts)。lastRequest は Date.now() の ms。
export const rateLimit = sqliteTable("rate_limit", {
	id: text("id").primaryKey(),
	key: text("key").notNull().unique(),
	count: integer("count").notNull(),
	lastRequest: integer("last_request").notNull(),
});

export const userRelations = relations(user, ({ many }) => ({
	sessions: many(session),
	accounts: many(account),
}));

export const sessionRelations = relations(session, ({ one }) => ({
	user: one(user, {
		fields: [session.userId],
		references: [user.id],
	}),
}));

export const accountRelations = relations(account, ({ one }) => ({
	user: one(user, {
		fields: [account.userId],
		references: [user.id],
	}),
}));

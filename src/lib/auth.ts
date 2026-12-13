import { env, waitUntil } from "cloudflare:workers";
import { mcp } from "@better-auth/mcp";
import {
	type ActiveAccessTokenPayload,
	getOAuthProviderApi,
} from "@better-auth/oauth-provider";
import { stripe } from "@better-auth/stripe";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	getSessionFromCtx,
	isAPIError,
} from "better-auth/api";
import { admin } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { drizzle } from "drizzle-orm/d1";
import * as authSchema from "#/db/auth-schema";
import {
	IMPERSONATION_READONLY_MESSAGE,
	isImpersonatedSession,
	needsImpersonationCheck,
} from "#/lib/admin/impersonation";
import {
	labelEngineKeySchema,
	reasoningEffortKeySchema,
	regionQaModelKeySchema,
} from "#/lib/ai/config";
import { authSecretProblem, authSecretProblemMessage } from "#/lib/auth-secret";
import { PREMIUM_PLAN_NAME, PREMIUM_TRIAL_DAYS } from "#/lib/billing/plans";
import { stripeClient } from "#/lib/billing/stripe-client";
import { logError, logInfo, logWarn } from "#/lib/logger";
import { MCP_WINE_SCOPE_LIST } from "#/lib/mcp/tool-registry";
import {
	PASSWORD_MAX_LENGTH,
	PASSWORD_MIN_LENGTH,
	PASSWORD_RESET_SECONDS,
} from "#/lib/password-reset";
import {
	passwordResetMailConfig,
	sendPasswordResetMail,
} from "#/lib/services/password-reset-mail";
import {
	cleanupAfterUserDelete,
	cleanupBeforeUserDelete,
} from "#/lib/services/user-deletion-service";
import { isOwnAvatarImage, userNameSchema } from "#/lib/user-profile";

// サブスク状態(status/periodEnd)の D1 同期は Stripe webhook(/api/auth/stripe/webhook)が
// 唯一の経路。シークレット未設定だと全 webhook が署名検証で落ち続け、決済してもプレミアムが
// 反映されない事故につながるため、起動パスで1度だけ警告する(#157)。|| "" のフォールバックは
// サインアップを Stripe 設定に依存させない既存方針のため維持する。
if (!env.STRIPE_WEBHOOK_SECRET) {
	logWarn(
		"STRIPE_WEBHOOK_SECRET is not set; Stripe webhooks will fail signature verification and subscription state will not sync",
	);
}

// セッションCookieの署名鍵。未設定なら better-auth は公開の既定値へ黙って
// フォールバックし、署名を誰でも自作できる状態のまま起動する(#389)。better-auth 側の
// fail-fast は NODE_ENV に依存していて workerd では発火しないため、ここで自分で確かめる
// (詳細は auth-secret.ts)。STRIPE_WEBHOOK_SECRET のガード(#157)と同じ置き場所。
//
// **throw ではなく logError にしている**。ここで起動を拒否すると、シークレット未投入の
// 環境(preview / 手元)が丸ごと起動不能になり、投入するまで全PRのプレビューが止まる。
// 検知を確実にしつつ復旧手段を奪わない側に倒す。
const secretProblem = authSecretProblem(env.BETTER_AUTH_SECRET);
if (secretProblem) {
	logError(authSecretProblemMessage(secretProblem), {
		problem: secretProblem,
	});
}

const resetMail = passwordResetMailConfig(env);
export const isPasswordResetAvailable = resetMail !== undefined;

// D1-backed opaque tokens let an administrator revoke a grant immediately.
export const mcpResource = new URL("/api/mcp", env.BETTER_AUTH_URL).href;
const scopes = [
	"openid",
	"profile",
	"email",
	"offline_access",
	...MCP_WINE_SCOPE_LIST,
];
const provider = mcp({
	resource: mcpResource,
	loginPage: "/login",
	consentPage: "/oauth/consent",
	disableJwtPlugin: true,
	grantTypes: ["authorization_code", "refresh_token"],
	allowDynamicClientRegistration: true,
	allowUnauthenticatedClientRegistration: true,
	// MCP clients use public DCR. No user-facing client/resource administration.
	clientPrivileges: () => false,
	resourcePrivileges: () => false,
	clientRegistrationRequirePKCE: true,
	clientRegistrationDefaultApplicationType: "infer",
	scopes,
	clientRegistrationDefaultScopes: scopes,
	refreshTokenReuseInterval: 0,
});
const mcpVerification = {
	id: "wine-mcp-verification",
	endpoints: {
		verifyWineToken: createAuthEndpoint(
			"/wine/verify-token",
			{ method: "GET", metadata: { SERVER_ONLY: true } },
			async (ctx) => {
				const token = ctx.headers
					?.get("authorization")
					?.match(/^Bearer ([^ ]+)$/i)?.[1];
				if (!token) return null;
				let claims: ActiveAccessTokenPayload;
				try {
					claims = await getOAuthProviderApi(
						ctx,
						provider.options,
					).requireActiveAccessToken(token);
				} catch (error) {
					if (isAPIError(error)) return null;
					throw error;
				}
				const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
				if (
					typeof claims.scope !== "string" ||
					!claims.sub ||
					claims.cnf ||
					!audiences.includes(mcpResource)
				)
					return null;
				return { userId: claims.sub, scopes: claims.scope };
			},
		),
	},
};

export const auth = betterAuth({
	// **バインディングから明示的に渡す**。省略すると better-auth は `process.env` 経由で
	// 読むが、Workers で `process.env` にシークレットが載るのは nodejs_compat と
	// compatibility_date >= 2025-04-01 の組み合わせに依存する。互換設定が変わった瞬間に
	// 「本番が黙って既定シークレットで動く」という最悪の劣化を起こしうるので、
	// cloudflare:workers の env を単一の入手経路にする(#389)。
	secret: env.BETTER_AUTH_SECRET,
	database: drizzleAdapter(drizzle(env.DB), {
		provider: "sqlite",
		schema: authSchema,
	}),
	// better-auth 内部の warn/error を logger.ts の構造化1行JSONへ流し、Workers Logs で
	// 他のアプリログと同じ形式で検索できるようにする(#157)。info/debug は多いため warn 以上のみ。
	logger: {
		level: "warn",
		log: (level, message, ...args) => {
			// args 内の Error は logger 側(sanitize)が文字列化するので、ここでは畳まない(#331)。
			const fields = args.length > 0 ? { args } : {};
			// OAuth コールバックの失敗は message が空文字で Error だけを args に渡してくる。
			// そのまま連結すると msg が "better-auth: " になり、どの経路の行か分からなくなる。
			const label = message.trim() === "" ? "(no message)" : message;
			if (level === "error") logError(`better-auth: ${label}`, fields);
			else logWarn(`better-auth: ${label}`, fields);
		},
	},
	trustedOrigins: [
		"http://localhost:3000",
		"http://localhost:3001",
		// カスタムドメイン(本番公開用)。
		"https://wine.nibo.sh",
		// 本番 Worker の workers.dev は公開しない(#640。wrangler.jsonc で
		// workers_dev / preview_urls を false にしている)。ここに登録するのは
		// プレビュー(`wine-preview`)の workers.dev のみ。
		"https://wine-preview.niboshi.workers.dev",
		"https://*-wine-preview.niboshi.workers.dev",
	],
	emailAndPassword: {
		enabled: true,
		minPasswordLength: PASSWORD_MIN_LENGTH,
		maxPasswordLength: PASSWORD_MAX_LENGTH,
		resetPasswordTokenExpiresIn: PASSWORD_RESET_SECONDS,
		revokeSessionsOnPasswordReset: true,
		...(resetMail && {
			sendResetPassword: async ({ user, token }) => {
				const delivery = sendPasswordResetMail(resetMail, user.email, token);
				// Do not expose the transport delay for existing addresses.
				waitUntil(delivery);
			},
		}),
	},
	// レートリミット。better-auth の既定ストレージはインメモリで、多数の isolate に
	// 分散しメモリを共有しない Cloudflare Workers 上ではほぼ効かない(Issue #31)。
	// storage:"database" で D1(rate_limit テーブル / drizzle/0017)にカウンタを永続化し、
	// sign-in/sign-up/change-password/change-email の既定スペシャルルール(10秒3回)と
	// グローバル制限(10秒100回)を全 isolate 横断で有効化する。preview も Workers 実行の
	// ため、本番以外でも効かせるよう enabled を明示する(既定は本番のみ有効)。
	rateLimit: {
		enabled: true,
		storage: "database",
		customRules: {
			"/request-password-reset": { window: 10 * 60, max: 5 },
			"/reset-password": { window: 10 * 60, max: 10 },
		},
	},
	// レートリミットのキーとなるクライアントIPの解決元(Issue #197)。better-auth の既定は
	// X-Forwarded-For だが、trustedProxies 無しでは「値が単一IPのとき」しか信用しない仕様で、
	// Cloudflare 経由の XFF はクライアント由来の値にエッジが追記してカンマ連結になりうる。
	// 解決に失敗すると全リクエストが no-trusted-ip|<path> という「パスごとの単一バケット」に
	// 集約され、1クライアントが sign-in を10秒に3回叩くだけでその経路が全ユーザに対して閉じる。
	// CF-Connecting-IP はエッジが必ず設定・上書きする単一値のヘッダで偽装できないため、
	// これ1つで解決でき trustedProxies は不要。X-Forwarded-For はクライアントが送れてしまう
	// (=偽装でレートリミットを回避できる)ため信頼しない。
	advanced: {
		ipAddress: {
			ipAddressHeaders: ["cf-connecting-ip"],
		},
	},
	// なりすまし(impersonation)中は better-auth 自身のエンドポイントも書き込みを通さない(#116)。
	//
	// server function と API ルートは各々のミドルウェア/関門で塞いでいるが、
	// `authClient.updateUser` / `subscription.*` / `/delete-user` はそのどちらも通らず
	// better-auth のハンドラ直結で動く(`user.additionalFields` のコメント参照。#256 と
	// 同じ「ハンドラ直結だからアプリ側の検証を通らない」構図)。ここを塞がないと、
	// なりすまし中の管理者が対象ユーザの名前・アバター・サブスクを書き換えられ、
	// 退会させることまでできてしまう。
	hooks: {
		before: createAuthMiddleware(async (ctx) => {
			// #633: Force consent on the initial GET/POST only. The provider re-dispatches
			// authorize internally after signed login/consent with authorizeSettings.
			if (ctx.path === "/oauth2/authorize" && !("authorizeSettings" in ctx)) {
				const post = ctx.method === "POST";
				const params = post ? ctx.body : ctx.query;
				const forced = {
					...params,
					prompt: "consent",
					resource: params?.resource ?? mcpResource,
				};
				return { context: post ? { body: forced } : { query: forced } };
			}
			// 判定は #/lib/admin/impersonation に集約(3系統で条件をドリフトさせない)。
			// 読み取り・許可パス(なりすまし終了/サインアウト)はセッションを引かずに抜ける。
			if (!needsImpersonationCheck(ctx.method ?? "GET", ctx.path)) return;
			// サインイン/サインアップ等の未認証 POST では null になり、そのまま通る。
			const session = await getSessionFromCtx(ctx).catch(() => null);
			if (!isImpersonatedSession(session)) {
				// #636: image/name はハンドラ直結でアプリ側 zod を通らないため、
				// /update-user と /sign-up/email の body をここで検証する。
				// 他パスは触らない(なりすまし判定の前段 needsImpersonationCheck が
				// 書き込みPOSTだけを通すため、対象はPOSTの2経路に限られる)。
				if (ctx.path === "/update-user" || ctx.path === "/sign-up/email") {
					const body: unknown = (ctx as unknown as { body?: unknown }).body;
					if (body && typeof body === "object") {
						const record = body as Record<string, unknown>;
						if ("name" in record) {
							const parsed = userNameSchema.safeParse(record.name);
							if (!parsed.success) {
								throw new APIError("BAD_REQUEST", {
									message:
										parsed.error.issues[0]?.message ??
										"名前を確認してください。",
								});
							}
						}
						if ("image" in record) {
							const image = record.image;
							if (image !== undefined && image !== null) {
								if (ctx.path === "/sign-up/email") {
									// 新規登録フォームは画像を送らない。外部URLの持ち込み口を塞ぐ。
									throw new APIError("BAD_REQUEST", {
										message: "プロフィール画像は登録後に設定してください。",
									});
								}
								// /api/upload が返した自分のアバター配信パスだけを通す。
								// session は上で取得済みのため取り直さない。
								const userId = session?.user?.id;
								if (
									typeof userId !== "string" ||
									!isOwnAvatarImage(image, userId)
								) {
									throw new APIError("BAD_REQUEST", {
										message:
											"プロフィール画像はアップロードした画像のみ設定できます。",
									});
								}
							}
						}
					}
				}
				return;
			}
			throw new APIError("FORBIDDEN", {
				message: IMPERSONATION_READONLY_MESSAGE,
			});
		}),
	},
	// ユーザ削除時に D1 の外(Stripe・R2)へ残るものを後始末する(#252)。
	//
	// **`user.deleteUser.beforeDelete` ではなくここに置く**。あちらは本人による
	// セルフ退会(`/delete-user`)専用のフックで、admin プラグインの
	// `/admin/remove-user` は internalAdapter.deleteUser を直接呼ぶため発火しない
	// (better-auth の plugins/admin/routes.mjs)。databaseHooks は user モデルの
	// 削除そのものに掛かるので、どちらの経路からでも必ず通る。
	databaseHooks: {
		user: {
			delete: {
				// 失敗したら throw して削除を中止させる。先にユーザを消すと Stripe の
				// サブスクとの紐付け(subscription.referenceId)が失われ、課金だけが残る。
				before: async (user) => {
					await cleanupBeforeUserDelete(user.id);
				},
				after: async (user) => {
					await cleanupAfterUserDelete(user.id);
				},
			},
		},
	},
	// user テーブルの独自カラム。better-auth に宣言することで getSession /
	// updateUser / useSession が本フィールドを読み書きできる(物理カラムは
	// drizzle/0012_user_preferred_ai_model.sql で追加)。
	user: {
		additionalFields: {
			// 地域Q&Aチャットのモデル選択(プロフィール画面で変更)。input:true で
			// クライアントの updateUser から設定可能にする。
			//
			// validator.input は better-auth の parseInputData が sign-up / update-user の
			// 両経路で必ず通す関門で、許可リスト外は 400 で弾かれ D1 に届かない(#256)。
			// これが無いと `authClient.updateUser({ preferredAiModel })` は better-auth の
			// ハンドラ直結でアプリ側 zod を通らないため、認証済みユーザが自分の user 行へ
			// 任意長の文字列を保存できてしまう。読み取り側(resolveModelKey)と同じ
			// スキーマを使い、許可リストを ai/config.ts に一元化する。
			preferredAiModel: {
				type: "string",
				required: false,
				input: true,
				validator: { input: regionQaModelKeySchema },
			},
			// エチケット解析エンジンの選択(プロフィール画面で変更)。preferredAiModel と
			// 同じ理由で validator.input を必ず付ける(#256。許可リストは ai/config.ts に一元化)。
			preferredLabelEngine: {
				type: "string",
				required: false,
				input: true,
				validator: { input: labelEngineKeySchema },
			},
			// ワイン分析の推論の深さの選択(プロフィール画面で変更)。同上。
			preferredReasoningEffort: {
				type: "string",
				required: false,
				input: true,
				validator: { input: reasoningEffortKeySchema },
			},
		},
	},
	plugins: [
		// プレミアム会員(月額/年額)のサブスクリプション課金。
		// webhook は better-auth ハンドラ経由で /api/auth/stripe/webhook が受ける。
		stripe({
			stripeClient,
			stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || "",
			// サインアップを Stripe の可用性・設定有無に依存させない。
			// Stripe 顧客は初回アップグレード時に自動作成される。
			createCustomerOnSignUp: false,
			subscription: {
				enabled: true,
				// webhook 経由のサブスク同期の受信・処理結果をアプリログに残す。決済完了→
				// プレミアム反映、解約→D1反映といった課金イベントの成否を Workers Logs から
				// userId(referenceId)・subscriptionId・status で追跡できるようにする(#157)。
				onSubscriptionComplete: async ({ subscription, plan }) => {
					logInfo("stripe subscription complete", {
						userId: subscription.referenceId,
						stripeSubscriptionId: subscription.stripeSubscriptionId,
						status: subscription.status,
						plan: plan.name,
					});
				},
				onSubscriptionUpdate: async ({ subscription }) => {
					logInfo("stripe subscription updated", {
						userId: subscription.referenceId,
						stripeSubscriptionId: subscription.stripeSubscriptionId,
						status: subscription.status,
					});
				},
				onSubscriptionCancel: async ({ subscription }) => {
					logInfo("stripe subscription canceled", {
						userId: subscription.referenceId,
						stripeSubscriptionId: subscription.stripeSubscriptionId,
						status: subscription.status,
					});
				},
				plans: [
					{
						name: PREMIUM_PLAN_NAME,
						priceId: env.STRIPE_PRICE_ID_MONTHLY || "",
						// 年間契約は月額10ヶ月分(2ヶ月分お得)の別 Price を割り当てる。
						annualDiscountPriceId: env.STRIPE_PRICE_ID_ANNUAL || "",
						// 全新規会員に一律の無料トライアルを付与する。プラグインが
						// Checkout に trial_period_days を渡し、trialing の間も
						// ENTITLED_STATUSES に含まれるためプレミアム扱いになる。
						freeTrial: {
							days: PREMIUM_TRIAL_DAYS,
						},
					},
				],
				// Checkout に Stripe 標準のプロモコード入力欄を出す。割引クーポン/
				// プロモコード自体は Stripe(Terraform 管理)側で発行し、ユーザが
				// ここで入力して適用する。discounts は指定しない(プロモコード欄と排他)。
				getCheckoutSessionParams: () => ({
					params: {
						allow_promotion_codes: true,
					},
				}),
			},
		}),
		provider,
		mcpVerification,
		// 管理画面(ユーザ管理)用。role="admin" のユーザのみ管理APIを利用可能。
		// 初回の admin 付与は wrangler d1 execute の手動 UPDATE で行う(PR参照)。
		admin({
			defaultRole: "user",
			adminRoles: ["admin"],
			bannedUserMessage: "このアカウントは利用停止されています。",
		}),
		// The cookie integration must be last so Set-Cookie headers from the
		// plugins above (e.g. the mcp consent flow) are forwarded to TanStack.
		tanstackStartCookies(),
	],
});

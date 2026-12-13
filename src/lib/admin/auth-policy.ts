import {
	APIError,
	createAuthMiddleware,
	getSessionFromCtx,
} from "better-auth/api";
import {
	IMPERSONATION_READONLY_MESSAGE,
	isImpersonatedSession,
	needsImpersonationCheck,
} from "#/lib/admin/impersonation";
import { isOwnAvatarImage, userNameSchema } from "#/lib/user-profile";

// HTTP で使う経路だけを列挙する。サーバ内の auth.api 呼び出しには適用しない。
export const publicAuthEndpoints = {
	getSession: "/get-session",
	signOut: "/sign-out",
	signUpEmail: "/sign-up/email",
	signInEmail: "/sign-in/email",
	resetPassword: "/reset-password",
	updateUser: "/update-user",
	requestPasswordReset: "/request-password-reset",
	getOAuthServerConfig: "/.well-known/oauth-authorization-server",
	getOpenIdConfig: "/.well-known/openid-configuration",
	oauth2Authorize: "/oauth2/authorize",
	oauth2Consent: "/oauth2/consent",
	oauth2Token: "/oauth2/token",
	oauth2Introspect: "/oauth2/introspect",
	oauth2Revoke: "/oauth2/revoke",
	oauth2UserInfo: "/oauth2/userinfo",
	registerOAuthClient: "/oauth2/register",
	stripeWebhook: "/stripe/webhook",
	upgradeSubscription: "/subscription/upgrade",
	cancelSubscription: "/subscription/cancel",
	restoreSubscription: "/subscription/restore",
	listActiveSubscriptions: "/subscription/list",
	subscriptionSuccess: "/subscription/success",
	createBillingPortal: "/subscription/billing-portal",
} as const;
const publicPaths = new Set<string>(Object.values(publicAuthEndpoints));
export function isPublicAuthPath(pathname: string) {
	const prefix = "/api/auth";
	return (
		pathname.startsWith(`${prefix}/`) &&
		publicPaths.has(pathname.slice(prefix.length))
	);
}

// hooks.before は HTTP と auth.api の両方を通る。
export function authBefore(mcpResource: string) {
	return createAuthMiddleware(async (ctx) => {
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
									parsed.error.issues[0]?.message ?? "名前を確認してください。",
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
	});
}

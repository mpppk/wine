import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAuthRequest } from "#/lib/admin/auth-ingress";
import { passwordResetToken } from "#/lib/password-reset";

const ORIGIN = "http://localhost:3000";
const OLD_PASSWORD = "old-password-for-test";
const NEW_PASSWORD = "new-password-for-test";
const post = (path: string, body: object) =>
	handleAuthRequest(
		new Request(`${ORIGIN}/api/auth/${path}`, {
			method: "POST",
			headers: {
				origin: ORIGIN,
				"content-type": "application/json",
				"cf-connecting-ip": "203.0.113.55",
			},
			body: JSON.stringify(body),
		}),
	);

afterEach(() => vi.unstubAllGlobals());

describe("password recovery on isolated Workers D1", () => {
	it("sends only for the real account, changes the password once, and invalidates the previous session", async () => {
		const outgoing: { endpoint: string; to: string[]; text: string }[] = [];
		vi.stubGlobal("fetch", async (endpoint: string, options: RequestInit) => {
			outgoing.push({ endpoint, ...JSON.parse(String(options.body)) });
			return new Response(null, { status: 200 });
		});
		const email = "password-recovery-test@example.test";
		const signup = await post("sign-up/email", {
			name: "Reset Test",
			email,
			password: OLD_PASSWORD,
		});
		expect(signup.status).toBe(200);
		const cookie = signup.headers.get("set-cookie")?.split(";")[0];
		expect(cookie).toBeTruthy();
		const session = () =>
			handleAuthRequest(
				new Request(`${ORIGIN}/api/auth/get-session`, {
					headers: { cookie: cookie ?? "" },
				}),
			);
		expect(await (await session()).json()).not.toBeNull();

		const known = await post("request-password-reset", { email });
		const unknown = await post("request-password-reset", {
			email: "unregistered@example.test",
		});
		expect(known.status).toBe(200);
		expect(unknown.status).toBe(200);
		expect(await unknown.json()).toEqual(await known.json());
		await vi.waitFor(() => expect(outgoing).toHaveLength(1));
		const message = outgoing[0];
		if (!message) throw new Error("No reset message captured");
		expect(message.endpoint).toBe("https://api.resend.com/emails");
		expect(message.to).toEqual([email]);
		const link = message.text.split("\n\n")[1];
		if (!link) throw new Error("No reset link captured");
		const url = new URL(link);
		expect(url.origin).toBe(ORIGIN);
		expect(url.search).toBe("");
		const token = passwordResetToken(url.hash);
		expect(token).toBeTruthy();

		const reset = await post("reset-password", {
			newPassword: NEW_PASSWORD,
			token,
		});
		expect(reset.status).toBe(200);
		expect(await (await session()).json()).toBeNull();
		// Better Auth v1.6 emits an unhandled rejection in Miniflare on invalid
		// credentials; assert consumption here, and check the HTTP replay in browser QA.
		const used = await env.DB.prepare(
			"SELECT 1 FROM verification WHERE identifier = ?",
		)
			.bind(`reset-password:${token}`)
			.first();
		expect(used).toBeNull();
		const signIn = await post("sign-in/email", {
			email,
			password: NEW_PASSWORD,
		});
		expect(signIn.status).toBe(200);
	});
});

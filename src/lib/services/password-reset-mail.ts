import { logError } from "#/lib/logger";
import { PASSWORD_RESET_SECONDS, passwordResetUrl } from "#/lib/password-reset";

type MailConfig = { apiKey: string; from: string; origin: string };

export function passwordResetMailConfig(settings: {
	RESEND_API_KEY?: string;
	PASSWORD_RESET_FROM?: string;
	BETTER_AUTH_URL?: string;
}): MailConfig | undefined {
	const apiKey = settings.RESEND_API_KEY?.trim();
	const from = settings.PASSWORD_RESET_FROM?.trim();
	if (!apiKey || !from || !settings.BETTER_AUTH_URL) return;
	try {
		const url = new URL(settings.BETTER_AUTH_URL);
		const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
		if (url.protocol === "https:" || (local && url.protocol === "http:")) {
			return { apiKey, from, origin: url.origin };
		}
	} catch {
		// An invalid deployment configuration disables the feature.
	}
}

export async function sendPasswordResetMail(
	config: MailConfig,
	email: string,
	token: string,
): Promise<void> {
	try {
		// Do not use a request Host or client-supplied redirect in a recovery email.
		const link = passwordResetUrl(config.origin, token);
		const response = await fetch("https://api.resend.com/emails", {
			method: "POST",
			redirect: "error",
			headers: {
				Authorization: `Bearer ${config.apiKey}`,
				"Content-Type": "application/json",
			},
			signal: AbortSignal.timeout(8_000),
			body: JSON.stringify({
				from: config.from,
				to: [email],
				subject: "ワインAOP学習アプリ：パスワード再設定",
				text: [
					"以下のリンクから新しいパスワードを設定してください。",
					link,
					`リンクは ${PASSWORD_RESET_SECONDS / 60} 分間、1回だけ使用できます。`,
					"心当たりがない場合は、このメールを無視してください。",
				].join("\n\n"),
			}),
		});
		if (!response.ok) {
			logError("password reset email provider rejected request", {
				status: response.status,
			});
		}
		await response.body?.cancel().catch(() => undefined);
	} catch {
		// Do not expose delivery outcomes to the caller or log recipients, URLs,
		// tokens, provider responses, or errors that could contain credentials.
		logError("password reset email delivery failed");
	}
}

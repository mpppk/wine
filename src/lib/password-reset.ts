export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const PASSWORD_RESET_SECONDS = 30 * 60;

// Reset credentials are kept in the browser fragment, not in HTTP requests,
// routing data, or access logs. Better Auth generates a 24-character token.
const TOKEN_PATTERN = /^[a-zA-Z0-9]{24}$/;

export function passwordResetToken(hash: string): string | null {
	const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
	return token && TOKEN_PATTERN.test(token) ? token : null;
}

export function passwordResetUrl(origin: string, token: string): string {
	if (!TOKEN_PATTERN.test(token)) throw new Error("Invalid reset token format");
	const url = new URL("/reset-password", origin);
	url.hash = new URLSearchParams({ token }).toString();
	return url.toString();
}

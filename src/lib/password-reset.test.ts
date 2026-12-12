import { describe, expect, it } from "vitest";
import { passwordResetToken, passwordResetUrl } from "./password-reset";

describe("password recovery links", () => {
	it("only puts the token in the fragment on the configured origin", () => {
		const token = "1234567890ABCDEFGHIJKLMN";
		const url = new URL(passwordResetUrl("https://wine.example/app", token));
		expect(url.origin).toBe("https://wine.example");
		expect(url.pathname).toBe("/reset-password");
		expect(url.search).toBe("");
		expect(passwordResetToken(url.hash)).toBe(token);
	});

	it("rejects missing or malformed tokens", () => {
		expect(passwordResetToken("")).toBeNull();
		expect(passwordResetToken("#token=a%2Fb")).toBeNull();
		expect(() => passwordResetUrl("https://wine.example", "invalid")).toThrow();
	});
});

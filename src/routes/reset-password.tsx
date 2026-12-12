import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Card,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "#/components/ui/card";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { authClient } from "#/lib/auth-client";
import {
	PASSWORD_MAX_LENGTH,
	PASSWORD_MIN_LENGTH,
	passwordResetToken,
} from "#/lib/password-reset";

const INVALID_LINK =
	"再設定リンクが無効か期限切れです。新しいリンクを発行してください。";

export const Route = createFileRoute("/reset-password")({
	headers: () => ({
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"X-Robots-Tag": "noindex",
	}),
	component: ResetPasswordPage,
});

function ResetPasswordPage() {
	const [token, setToken] = useState<string | null | undefined>(undefined);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const [success, setSuccess] = useState(false);

	useEffect(() => {
		const hash = window.location.hash;
		const value = passwordResetToken(hash);
		if (hash) {
			window.history.replaceState(
				window.history.state,
				"",
				window.location.pathname,
			);
			setToken(value);
		} else {
			setToken((current) => current ?? null);
		}
	}, []);

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!token || pending) return;
		const data = new FormData(event.currentTarget);
		const newPassword = String(data.get("password") ?? "");
		if (newPassword !== data.get("confirm")) {
			setError("確認用パスワードと一致しません。");
			return;
		}
		setError("");
		setPending(true);
		try {
			// The recovery token is the credential. An existing browser session
			// is not needed and must not affect the reset's origin checks.
			const result = await authClient.resetPassword(
				{ newPassword, token },
				{ credentials: "omit" },
			);
			if (result.error) {
				if (result.error.code === "INVALID_TOKEN") setToken(null);
				else
					setError(
						"再設定できませんでした。時間をおいてもう一度お試しください。",
					);
				return;
			}
			setToken(null);
			setSuccess(true);
		} catch {
			setError("再設定できませんでした。時間をおいてもう一度お試しください。");
		} finally {
			setPending(false);
		}
	}

	return (
		<main className="flex min-h-dvh items-center justify-center px-4 py-8">
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle className="text-2xl">新しいパスワードを設定</CardTitle>
				</CardHeader>
				<CardContent>
					{success ? (
						<p role="status">
							パスワードを変更しました。新しいパスワードでログインしてください。
						</p>
					) : token === undefined ? (
						<p role="status">再設定リンクを確認しています…</p>
					) : !token ? (
						<p role="alert">{INVALID_LINK}</p>
					) : (
						<form onSubmit={submit} className="flex flex-col gap-4">
							<div className="flex flex-col gap-1.5">
								<Label htmlFor="new-password">新しいパスワード</Label>
								<Input
									id="new-password"
									name="password"
									type="password"
									autoComplete="new-password"
									minLength={PASSWORD_MIN_LENGTH}
									maxLength={PASSWORD_MAX_LENGTH}
									required
								/>
								<p className="text-sm text-muted-foreground">
									{PASSWORD_MIN_LENGTH}文字以上で入力してください。
								</p>
							</div>
							<div className="flex flex-col gap-1.5">
								<Label htmlFor="confirm-password">
									新しいパスワード（確認）
								</Label>
								<Input
									id="confirm-password"
									name="confirm"
									type="password"
									autoComplete="new-password"
									minLength={PASSWORD_MIN_LENGTH}
									maxLength={PASSWORD_MAX_LENGTH}
									required
								/>
							</div>
							{error && (
								<p role="alert" className="text-destructive">
									{error}
								</p>
							)}
							<Button disabled={pending} type="submit">
								{pending ? "設定中…" : "パスワードを変更"}
							</Button>
						</form>
					)}
				</CardContent>
				<CardFooter className="gap-4">
					{/* Reload the document so the recovery page's no-referrer policy
					    does not carry over to the login form's CSRF checks. */}
					<Link
						to="/login"
						reloadDocument
						className="text-primary hover:underline"
					>
						ログインに戻る
					</Link>
					{!success && !token && (
						<Link
							to="/forgot-password"
							reloadDocument
							className="text-primary hover:underline"
						>
							リンクを再発行
						</Link>
					)}
				</CardFooter>
			</Card>
		</main>
	);
}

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
import { getPasswordResetAvailability } from "#/server/auth";

export const Route = createFileRoute("/forgot-password")({
	loader: () => getPasswordResetAvailability(),
	headers: () => ({ "Cache-Control": "no-store" }),
	component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
	const available = Route.useLoaderData();
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	const [state, setState] = useState<"idle" | "pending" | "sent" | "error">(
		"idle",
	);

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (state === "pending") return;
		const email = String(
			new FormData(event.currentTarget).get("email") ?? "",
		).trim();
		setState("pending");
		try {
			const { error } = await authClient.requestPasswordReset({ email });
			setState(error ? "error" : "sent");
		} catch {
			setState("error");
		}
	}

	return (
		<main className="flex min-h-[calc(100vh-57px)] items-center justify-center px-4 py-8">
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle className="text-2xl">パスワードを再設定</CardTitle>
				</CardHeader>
				<CardContent>
					{!available ? (
						<p>現在、パスワード再設定メールを送信できません。</p>
					) : state === "sent" ? (
						<p role="status">
							登録済みのメールアドレスであれば、再設定リンクが届きます。見つからない場合は迷惑メールフォルダもご確認ください。
						</p>
					) : (
						<form
							className="flex flex-col gap-4"
							method="post"
							onSubmit={submit}
						>
							<div className="flex flex-col gap-1.5">
								<Label htmlFor="reset-email">メールアドレス</Label>
								<Input
									id="reset-email"
									name="email"
									type="email"
									autoComplete="email"
									required
								/>
							</div>
							{state === "error" && (
								<p role="alert" className="text-destructive">
									送信を受け付けられませんでした。時間をおいてもう一度お試しください。
								</p>
							)}
							<Button disabled={!ready || state === "pending"} type="submit">
								{state === "pending" ? "送信中…" : "再設定リンクを送る"}
							</Button>
						</form>
					)}
				</CardContent>
				<CardFooter>
					<Link to="/login" className="text-primary hover:underline">
						ログインに戻る
					</Link>
				</CardFooter>
			</Card>
		</main>
	);
}

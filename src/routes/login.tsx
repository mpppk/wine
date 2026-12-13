import {
	createFileRoute,
	Link,
	redirect,
	useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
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
import { getPasswordResetAvailability, getRouteSession } from "#/server/auth";

export const Route = createFileRoute("/login")({
	beforeLoad: async () => {
		const session = await getRouteSession();
		if (session) {
			throw redirect({ to: "/" });
		}
	},
	loader: () => getPasswordResetAvailability(),
	component: LoginPage,
});

function LoginPage() {
	const router = useRouter();
	const canReset = Route.useLoaderData();
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState("");
	const [isPending, setIsPending] = useState(false);

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		setError("");
		setIsPending(true);
		const result = await authClient.signIn.email({ email, password });
		setIsPending(false);
		if (result.error) {
			setError(result.error.message ?? "Sign in failed");
		} else {
			if (!result.data.redirect) await router.navigate({ to: "/" });
		}
	};

	return (
		<main className="flex min-h-[calc(100vh-57px)] items-center justify-center px-4">
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle className="text-2xl">Sign in</CardTitle>
				</CardHeader>
				<CardContent>
					<form onSubmit={handleSubmit} className="flex flex-col gap-4">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="email">Email</Label>
							<Input
								id="email"
								type="email"
								placeholder="you@example.com"
								value={email}
								onChange={(e) => setEmail(e.target.value)}
								required
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<div className="flex items-center justify-between gap-2">
								<Label htmlFor="password">Password</Label>
								{canReset && (
									<Link
										to="/forgot-password"
										className="text-sm text-primary hover:underline"
									>
										パスワードを忘れた方
									</Link>
								)}
							</div>
							<Input
								id="password"
								type="password"
								placeholder="••••••••"
								value={password}
								onChange={(e) => setPassword(e.target.value)}
								required
							/>
						</div>
						{error && <p className="text-sm text-destructive">{error}</p>}
						<Button type="submit" disabled={isPending} className="w-full">
							{isPending ? "Signing in..." : "Sign in"}
						</Button>
					</form>
				</CardContent>
				<CardFooter className="justify-center">
					<p className="text-center text-sm text-muted-foreground">
						Don't have an account?{" "}
						<Link to="/signup" className="text-primary hover:underline">
							Sign up
						</Link>
					</p>
				</CardFooter>
			</Card>
		</main>
	);
}

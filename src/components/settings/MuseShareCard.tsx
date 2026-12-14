import { CopyIcon, ShareIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "#/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "#/components/ui/card";

const guideUrl = "https://wine.nibo.sh/muse.txt";
// URL を別フィールドにすると共有先によって順番や区切りが変わる。
const message = `${guideUrl}　ここからワインアプリを登録して`;

export function MuseShareCard() {
	const [canShare, setCanShare] = useState(false);
	const [notice, setNotice] = useState("");

	useEffect(() => {
		setCanShare(
			typeof navigator.share === "function" &&
				(navigator.canShare?.({ text: message }) ?? true),
		);
	}, []);

	async function share() {
		setNotice("");
		try {
			await navigator.share({ text: message });
		} catch (error) {
			if (error instanceof Error && error.name === "AbortError") return;
			setNotice(
				"共有できませんでした。上の文章をコピーして Muse に送ってください。",
			);
		}
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(message);
			setNotice(
				"コピーしました。Muse のチャットに貼り付けて送信してください。",
			);
		} catch {
			setNotice("上の文章を選択してコピーし、Muse に送ってください。");
		}
	}

	return (
		<Card className="gap-3">
			<CardHeader>
				<CardTitle>Muse と連携</CardTitle>
			</CardHeader>
			<CardContent className="space-y-3 text-sm">
				<p>
					{canShare
						? "共有先で Muse を選び、次の文章を送信してください。Muse が表示されない場合は、コピーしてチャットに貼り付けてください。"
						: "次の文章をコピーして Muse のチャットに送信してください。"}
				</p>
				<p className="select-all rounded-md bg-muted p-3 break-words">
					{message}
				</p>
				<div className="flex flex-wrap gap-2">
					{canShare && (
						<Button type="button" onClick={share}>
							<ShareIcon />
							共有
						</Button>
					)}
					<Button
						type="button"
						variant={canShare ? "outline" : "default"}
						onClick={copy}
					>
						<CopyIcon />
						文章をコピー
					</Button>
				</div>
				{notice && <p role="status">{notice}</p>}
				<p className="text-muted-foreground">
					送信後、Muse
					の「連携する」から権限を確認してください。連携すると、Muse
					はプロフィールとマイセラーの閲覧、記録の追加・更新、AI
					クレジットを使う質問ができます。
					<a href={new URL(guideUrl).pathname} className="underline">
						接続手順を見る
					</a>
				</p>
			</CardContent>
		</Card>
	);
}

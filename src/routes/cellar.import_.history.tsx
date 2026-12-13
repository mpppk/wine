import { useMutation } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import {
	AlertTriangleIcon,
	ArrowLeftIcon,
	ImageIcon,
	SparklesIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { formatDateTimeJst } from "#/lib/date/display";
import { batchSeenOnLabel } from "#/lib/import-batch/photo-dates";
import { requireAuthBeforeLoad } from "#/lib/route-guard";
import type { ImportBatchSummary } from "#/lib/services/import-batch-service";
import { listImportBatches, undoImportBatch } from "#/server/place";

// 過去の一括登録バッチの一覧・後からの取り消し(Issue #380)。#378 は取り消し導線を
// `/cellar/import` の登録直後の完了画面だけに限定したが、そこを離れた後に
// 「やっぱりあの一括登録は間違いだった」に対応する導線がここ。
//
// 「やり直す」(#427)も同じ理由でここに置く。取り消しが「無かったことにする」なら、
// こちらは「同じ写真をもう一度解析する」——抽出漏れがあった回や、解析エンジンを
// 変えて比べたい回(#426)のための導線。**結果は新しいバッチになり、元は残る**。

export const Route = createFileRoute("/cellar/import_/history")({
	beforeLoad: requireAuthBeforeLoad,
	loader: () => listImportBatches(),
	component: CellarImportHistoryPage,
});

function CellarImportHistoryPage() {
	const initialBatches = Route.useLoaderData();
	const router = useRouter();
	const [batches, setBatches] = useState(initialBatches);
	const [target, setTarget] = useState<ImportBatchSummary | null>(null);
	// 409で拒否された後に立つ。ダイアログを開き直したら倒す。
	const [needsForce, setNeedsForce] = useState(false);
	const [undoError, setUndoError] = useState("");

	const { mutate: undoBatch, isPending: isUndoing } = useMutation({
		mutationFn: ({ batchId, force }: { batchId: string; force: boolean }) =>
			undoImportBatch({ data: { batchId, ...(force ? { force: true } : {}) } }),
		onSuccess: (_, { batchId }) => {
			setBatches((prev) => prev.filter((b) => b.id !== batchId));
			setTarget(null);
			setNeedsForce(false);
			setUndoError("");
			// 一覧に居ないマイセラー側(件数チップ等)の表示を合わせる
			router.invalidate();
		},
		onError: (e: Error) => {
			// サーバの409ガード(Issue #432。文言の目印は
			// import-batch-service.ts の EDITED_BATCH_CONFLICT_MARKER。
			// 値のimportはサーバ実装をバンドルに引き込むため文言で見る)。
			if (e.message.includes("登録後に編集された銘柄")) {
				setNeedsForce(true);
			}
			setUndoError(e.message || "取り消しに失敗しました");
		},
	});

	return (
		<main className="mx-auto max-w-2xl px-4 py-10">
			<div className="mb-6 flex items-center gap-2">
				<Button
					asChild
					variant="ghost"
					size="icon"
					aria-label="マイセラーへ戻る"
				>
					<Link to="/cellar">
						<ArrowLeftIcon className="size-4" />
					</Link>
				</Button>
				<h1 className="text-2xl font-bold">一括登録の履歴</h1>
			</div>

			{batches.length === 0 ? (
				<p className="rounded-lg border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
					過去の一括登録はありません。
				</p>
			) : (
				<ul className="flex flex-col gap-3">
					{batches.map((batch) => (
						<li
							key={batch.id}
							className="rounded-lg border border-border p-4 text-sm"
						>
							<div className="flex items-start justify-between gap-3">
								<div className="flex flex-col gap-1">
									<p className="font-medium">
										{formatDateTimeJst(new Date(batch.createdAt))}
									</p>
									<p className="text-muted-foreground">
										{batch.placeName ?? "場所の指定なし"}
										{/* 別の日の写真が混ざっていれば期間で出す(#712) */}
										{batchSeenOnLabel(batch.encounterDateRange, batch.seenOn) &&
											`・${batchSeenOnLabel(batch.encounterDateRange, batch.seenOn)}に見かけた`}
									</p>
									<p className="flex items-center gap-1 text-muted-foreground">
										<ImageIcon className="size-3.5" aria-hidden />
										写真{batch.photoCount}枚・新規{batch.createdCount}件
										{batch.matchedCount > 0 &&
											`・既存へ追加${batch.matchedCount}件`}
									</p>
									{batch.hasEditedEntries && (
										<p className="flex items-center gap-1 text-amber-600 dark:text-amber-500">
											<AlertTriangleIcon className="size-3.5" aria-hidden />
											登録後に編集された銘柄が含まれています
										</p>
									)}
								</div>
								<div className="flex shrink-0 flex-col items-end gap-1">
									<Button asChild type="button" variant="ghost" size="sm">
										<Link
											to="/cellar/import/history-detail/$batchId"
											params={{ batchId: batch.id }}
											aria-label="この登録の詳細を見る"
										>
											詳細
										</Link>
									</Button>
									{batch.photoCount > 0 && (
										// 写真が無いバッチは解析し直す材料が無いので出さない
										<Button asChild type="button" variant="ghost" size="sm">
											<Link
												to="/cellar/new"
												search={{ rescan: batch.id }}
												aria-label="この写真で解析をやり直す"
											>
												<SparklesIcon className="size-4" aria-hidden />
												やり直す
											</Link>
										</Button>
									)}
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onClick={() => {
											setUndoError("");
											setNeedsForce(false);
											setTarget(batch);
										}}
									>
										取り消す
									</Button>
								</div>
							</div>
							{batch.photoUrls.length > 0 && (
								<Link
									to="/cellar/import/history-detail/$batchId"
									params={{ batchId: batch.id }}
									aria-label="この登録の写真を詳しく見る"
									className="mt-3 block"
								>
									<ul className="flex gap-2 overflow-x-auto">
										{batch.photoUrls.map((url, i) => (
											<li key={url} className="shrink-0">
												<img
													src={`${url}?v=${batch.createdAt}`}
													alt={`この登録で使った写真${i + 1}`}
													className="size-16 rounded-md border border-border object-cover"
													loading="lazy"
													decoding="async"
												/>
											</li>
										))}
									</ul>
								</Link>
							)}
						</li>
					))}
				</ul>
			)}

			<Dialog
				open={target != null}
				onOpenChange={(open) => !open && setTarget(null)}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>この登録を取り消しますか?</DialogTitle>
						<DialogDescription>
							{target &&
								`新規作成した${target.createdCount}件の銘柄と、既存の銘柄に追加した記録を取り消します。写真も削除されます。`}
							{target?.hasEditedEntries && (
								<>
									{" 登録後に編集した内容も失われます。"}
									{target.editedEntries.length > 0 && (
										<>
											<br />
											{`編集済み: ${target.editedEntries.map((e) => e.name).join("、")}`}
										</>
									)}
								</>
							)}
							{needsForce &&
								" サーバが編集済みのため取り消しを拒否しました。編集内容を破棄して取り消す場合のみ、もう一度押してください。"}
							{" この操作は取り消せません。"}
						</DialogDescription>
					</DialogHeader>
					{undoError && <p className="text-sm text-destructive">{undoError}</p>}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={isUndoing}
							onClick={() => setTarget(null)}
						>
							キャンセル
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={isUndoing}
							onClick={() =>
								target && undoBatch({ batchId: target.id, force: needsForce })
							}
						>
							{isUndoing
								? "取り消し中…"
								: needsForce
									? "編集内容を破棄して取り消す"
									: "取り消す"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</main>
	);
}

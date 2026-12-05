import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarCheckIcon, LinkIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
	buildAddEncounterInput,
	type WineEncounterDraft,
} from "#/components/cellar/encounter-payload";
import { Button } from "#/components/ui/button";
import { LiveRegion } from "#/components/ui/live-region";
import type { LabelSuggestions } from "#/lib/ai/label-extraction";
import { todayCalendarDate } from "#/lib/date/calendar-date";
import {
	alreadyRecordedLabel,
	findSameDayEncounter,
	formatShortCalendarDate,
} from "#/lib/drunk-wine/already-recorded";
import { attachLabelAnalysisJobEntry } from "#/server/ai";
import { addWineEncounter, findExistingWineMatch } from "#/server/drunk-wine";

// 解析ジョブを受け取って記録フォームを開く経路(#462)で、解析結果が既存セラーの
// 銘柄と一致したときの関門(#706)。
//
// 記録フォームは**新規作成しかできない**ので、そのまま開くと同じ銘柄のエントリが
// もう1件できる。一致したらフォームの前にこのパネルを出し、既定の行き先を
// 「既存のワインに記録を足す」にする。さらに同じ日の記録があれば「記録済み」と
// 出し、既定の行き先を「記録を見る」にする(どの写真を登録したか忘れて同じ写真を
// もう一度解析した、が主なケース)。新規作成はどちらでも選べる。
//
// 照合中・一致なしのときは何もせず子(記録フォーム)を出す。照合の失敗で登録の
// 導線を止めない(重複の防止は付随的な機能なので、失敗時は従来どおりに倒す)。

export interface ExistingWineMatchGateProps {
	/** 受け取った解析ジョブ。既存へ足すとき、解析に使った写真を引き継がせる */
	jobId: string;
	suggestions: LabelSuggestions;
	/**
	 * 既存へ足す体験記録の下書き。投入時の場所・撮影日を復元したもの。
	 * 撮影日が無い回は呼び出し側がジョブの投入日で埋める(判定に日付が要るため)。
	 */
	encounter: WineEncounterDraft;
	/** 一致しなかった・利用者が新規作成を選んだときに出す記録フォーム */
	children: ReactNode;
}

export function ExistingWineMatchGate({
	jobId,
	suggestions,
	encounter,
	children,
}: ExistingWineMatchGateProps) {
	const navigate = useNavigate();
	const [createNew, setCreateNew] = useState(false);
	const [error, setError] = useState("");
	const name = suggestions.name?.trim() ?? "";
	const { data: match, isPending } = useQuery({
		queryKey: [
			"existing-wine-match",
			jobId,
			name,
			suggestions.producer,
			suggestions.vintage,
			suggestions.aopId,
		],
		queryFn: () =>
			findExistingWineMatch({
				data: {
					name,
					...(suggestions.producer ? { producer: suggestions.producer } : {}),
					...(suggestions.vintage != null
						? { vintage: suggestions.vintage }
						: {}),
					...(suggestions.aopId ? { aopId: suggestions.aopId } : {}),
				},
			}),
		enabled: name.length > 0,
		// 照合の失敗は「一致なし」と同じに倒す(フォームを出す)
		retry: false,
	});

	const { mutate: addToExisting, isPending: isAdding } = useMutation({
		mutationFn: async (entryId: string) => {
			await addWineEncounter({
				data: { drunkWineId: entryId, ...buildAddEncounterInput(encounter) },
			});
			// 解析に使った写真を既存のワインへ引き継ぐ。**待ってから遷移する**——
			// 遷移先の詳細画面で写真が出ていないと、引き継がれなかったように見える。
			// 失敗しても記録は残っているので、詳細へは進む。
			await attachLabelAnalysisJobEntry({
				data: { jobId, entryId, adoptPhotos: true },
			}).catch(() => {});
			return entryId;
		},
		onSuccess: (entryId) =>
			void navigate({ to: "/cellar/$entryId", params: { entryId } }),
		onError: (e: Error) =>
			setError(e.message || "既存のワインに記録を追加できませんでした"),
	});

	if (createNew || name.length === 0) return <>{children}</>;
	if (isPending) {
		return (
			<p className="text-sm text-muted-foreground">
				マイセラーの登録済みワインと照合しています…
			</p>
		);
	}
	if (!match) return <>{children}</>;

	const { existing } = match;
	const today = todayCalendarDate();
	const recordedDay = findSameDayEncounter(match.days, encounter.occurredOn);
	const existingName = `${existing.name}${existing.vintage ? ` ${existing.vintage}` : ""}`;
	const addLabel = recordedDay
		? "それでも記録を追加"
		: "既存のワインに記録を追加";

	return (
		<div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4 text-sm">
			<p className="inline-flex items-center gap-1 font-medium">
				<LinkIcon className="size-4 text-primary" aria-hidden />
				マイセラーの「{existingName}」と同じ銘柄です。
			</p>
			{recordedDay ? (
				<p className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300">
					<CalendarCheckIcon className="size-4" aria-hidden />
					{alreadyRecordedLabel(recordedDay, today)}
					です。同じ写真をもう一度登録しようとしていないか確認してください。
				</p>
			) : (
				<p className="text-muted-foreground">
					新しいワインとして登録すると、同じ銘柄が2件になります。既存のワインに
					{encounter.occurredOn
						? `${formatShortCalendarDate(encounter.occurredOn, today)}の`
						: ""}
					記録として追加し、解析に使った写真もそのワインに加えられます。
				</p>
			)}
			<div className="flex flex-wrap gap-2">
				{recordedDay ? (
					<>
						<Button asChild size="sm">
							<Link to="/cellar/$entryId" params={{ entryId: existing.id }}>
								記録済みのワインを見る
							</Link>
						</Button>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={isAdding}
							onClick={() => {
								setError("");
								addToExisting(existing.id);
							}}
						>
							{isAdding ? "追加中…" : addLabel}
						</Button>
					</>
				) : (
					<>
						<Button
							type="button"
							size="sm"
							disabled={isAdding}
							onClick={() => {
								setError("");
								addToExisting(existing.id);
							}}
						>
							{isAdding ? "追加中…" : addLabel}
						</Button>
						<Button asChild variant="outline" size="sm">
							<Link to="/cellar/$entryId" params={{ entryId: existing.id }}>
								既存のワインを見る
							</Link>
						</Button>
					</>
				)}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={isAdding}
					onClick={() => setCreateNew(true)}
				>
					新しいワインとして登録する
				</Button>
			</div>
			<LiveRegion tone="alert">
				{error && <p className="text-destructive">{error}</p>}
			</LiveRegion>
		</div>
	);
}

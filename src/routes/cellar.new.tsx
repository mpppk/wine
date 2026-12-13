import { useQueryClient } from "@tanstack/react-query";
import {
	createFileRoute,
	Link,
	redirect,
	useNavigate,
} from "@tanstack/react-router";
import { ArrowLeftIcon, ImagesIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { DrunkWineForm } from "#/components/cellar/DrunkWineForm";
import { ExistingWineMatchGate } from "#/components/cellar/ExistingWineMatchGate";
import {
	draftFromLabelJobEncounter,
	EMPTY_ENCOUNTER_DRAFT,
	type WineEncounterDraft,
} from "#/components/cellar/encounter-payload";
import { valuesFromSuggestions } from "#/components/cellar/import-candidates";
import { PhotoRegisterWizard } from "#/components/cellar/PhotoRegisterWizard";
import {
	MAX_HANDOFF_PHOTOS,
	type ManualFormStart,
} from "#/components/cellar/single-wine-handoff";
import { LABEL_JOB_BADGE_QUERY_KEY } from "#/components/cellar/use-label-analysis-job";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { todayCalendarDate } from "#/lib/date/calendar-date";
import { DEFAULT_WINE_STATUS } from "#/lib/drunk-wine/status";
import { requireAuthBeforeLoad } from "#/lib/route-guard";
import {
	consumeLabelAnalysisJob,
	getLabelAnalysisJobById,
	getWineListAnalysisPlan,
} from "#/server/ai";
import { getImportBatch, listPlaces } from "#/server/place";

// ワインの登録画面。**写真から始める**のが既定の流れで、手入力は「手動で入力」を
// 選んだときだけ出す。以前は「ワインを記録」(手入力)と「写真からまとめて登録」の
// 2画面に分かれていたが、記録の起点は写真を撮ることなので入口をここに統合した。
//
// 2つのモードは排他だが、**写真ウィザードはアンマウントしない**(hidden にする)。
// 解析済みの候補はAIクレジットを消費して得たものなので、記録フォームへ切り替えて
// から戻ったときに消えていてはいけない(#238)。逆に記録フォームは戻る操作で
// 破棄する——こちらは作り直しにクレジットがかからないため。

/**
 * 一括登録履歴からの再解析(#427)。`?rescan=<batchId>` で開くと、そのバッチの
 * 保存済み写真・場所・見かけた日を初期値にしてウィザードが立ち上がる。
 * **元バッチは書き換えない**(確定すると新しいバッチができる)。
 */
const searchSchema = z.object({
	rescan: z.string().min(1).max(80).optional(),
	/**
	 * 完了したエチケット解析ジョブの受け取り(#462)。`?labelJob=<jobId>` で開くと、
	 * その候補を初期値にした記録フォームが立ち上がる(写真ウィザードは飛ばす)。
	 * マイセラーの解析バッジからの唯一の遷移先。
	 */
	labelJob: z.string().min(1).max(80).optional(),
});

export const Route = createFileRoute("/cellar/new")({
	validateSearch: searchSchema,
	beforeLoad: requireAuthBeforeLoad,
	loaderDeps: ({ search }) => ({
		rescan: search.rescan,
		labelJob: search.labelJob,
	}),
	loader: async ({ deps }) => {
		const [places, wineListPlan, rescanBatch, labelJob] = await Promise.all([
			listPlaces(),
			getWineListAnalysisPlan(),
			// 他人のバッチ・存在しないIDはサービス層が 404 にする。写真が無いバッチは
			// 再解析しようがないので、素の登録画面として開く(URL直打ちの逃げ道)。
			deps.rescan
				? getImportBatch({ data: { batchId: deps.rescan } }).catch(() => null)
				: null,
			// 候補をローダーで**読む**ことで、フォームが空でマウントしてから埋まる一瞬を
			// 作らない。**既読化はここでしない**——ルータは `defaultPreload: "intent"` で、
			// リンクにホバーしただけでローダーが走る。ここに書き込みを混ぜると「バッジの
			// ボタンに触れただけで完了が消える」ことになる(実機確認で実際に起きた)。
			// 他人のジョブ・存在しないIDは 404 になるので、素の登録画面として開く。
			deps.labelJob
				? getLabelAnalysisJobById({ data: { jobId: deps.labelJob } }).catch(
						() => null,
					)
				: null,
		]);
		// 既に記録済みのワインに宛てられた結果は、**新規登録の口を開かない**(#472)。
		// 記録フォームからの投入は開始時点でその内容を記録する(#490)ので、そこから離脱した
		// 回はここに来る。素の登録画面を出すと同じワインが2件できるため、宛先の編集画面へ
		// 送り、候補は差分ダイアログで反映させる。
		if (labelJob?.entryId && labelJob.suggestions) {
			throw redirect({
				to: "/cellar/$entryId/edit",
				params: { entryId: labelJob.entryId },
				search: { labelJob: labelJob.jobId },
			});
		}
		return { places, wineListPlan, rescanBatch, labelJob };
	},
	component: CellarNewPage,
});

function CellarNewPage() {
	const { places, wineListPlan, rescanBatch, labelJob } = Route.useLoaderData();
	// 写真の実体が無いバッチ(登録だけして写真アップロードに失敗した回)は
	// 再解析の材料が無いので、通常の登録画面として扱う
	const rescan =
		rescanBatch && rescanBatch.photoUrls.length > 0
			? {
					batchId: rescanBatch.id,
					photoUrls: rescanBatch.photoUrls,
					placeId: rescanBatch.placeId,
					seenOn: rescanBatch.seenOn,
					createdAt: rescanBatch.createdAt,
				}
			: undefined;
	const navigate = useNavigate();
	// 単体の記録フォームへ切り替えているときだけ荷物が入る。null = 写真ウィザード。
	// 解析が使えない環境では写真の経路自体が無いので、最初から手入力で開く。
	const [manual, setManual] = useState<ManualFormStart | null>(() => {
		// 解析ジョブの受け取り(#462)。候補は既にサーバ側で得ているので、写真ウィザードは
		// 飛ばして記録フォームを候補入りで開く。**写真はフォームの写真UIには載せない**が、
		// 解析に使った写真は読み取り専用のプレビューで見せ(#498)、保存するとサーバ側で
		// このワインの写真として引き継がれる(#474)。写真UIに載せられないのは、実体が
		// R2 にあってブラウザの `File` が無く、フォームが扱えるのは「このエントリの既存
		// キー」か「新規File」の2つだけだから——キーはエントリ確定後でないとこのワインの
		// ものにならないので、保存の後にサーバがまとめて移す。
		//
		// 投入時に入力された場所・撮影日はジョブに残っているので、目撃記録として復元する
		// (#498)。
		if (labelJob?.suggestions) {
			return {
				values: valuesFromSuggestions(
					labelJob.suggestions,
					DEFAULT_WINE_STATUS,
				),
				files: [],
				droppedPhotoCount: 0,
				reason: "label_job",
				...(labelJob.sighting
					? { encounter: draftFromLabelJobEncounter(labelJob.sighting) }
					: {}),
				// 参考サイト・市場価格も記録フォームへ引き継ぐ(保存はフォーム側)。
				...(labelJob.suggestions.referenceLinks?.length ||
				labelJob.suggestions.prices?.length
					? {
							references: {
								...(labelJob.suggestions.referenceLinks?.length
									? { referenceLinks: labelJob.suggestions.referenceLinks }
									: {}),
								...(labelJob.suggestions.prices?.length
									? { prices: labelJob.suggestions.prices }
									: {}),
							},
						}
					: {}),
			};
		}
		return wineListPlan.route
			? null
			: {
					files: [],
					droppedPhotoCount: 0,
					reason: "manual_choice",
				};
	});
	const [confirmBackOpen, setConfirmBackOpen] = useState(false);

	// 解析結果を**実際に画面へ出した**時点で受け取り済みにする(#462)。ローダーではなく
	// ここで行うのは、ルータの `defaultPreload: "intent"` によりローダーがホバーだけで
	// 走るため——書き込みをローダーに置くと、バッジのボタンに触れただけで完了が消える。
	const queryClient = useQueryClient();
	const consumedRef = useRef<string | null>(null);
	useEffect(() => {
		const jobId = labelJob?.jobId;
		if (!jobId || !labelJob.suggestions) return;
		if (consumedRef.current === jobId) return;
		consumedRef.current = jobId;
		consumeLabelAnalysisJob({ data: { jobId } })
			.then(() => {
				// バッジの件数を引き直す(この1件が受け取り待ちから外れる)。
				void queryClient.invalidateQueries({
					queryKey: LABEL_JOB_BADGE_QUERY_KEY,
				});
			})
			.catch(() => {
				// 既読化に失敗しても候補は画面に出ている。バッジに残るだけなので、
				// 利用者の操作を止めるほどのことではない(次に開けば消える)。
			});
	}, [labelJob, queryClient]);

	// 写真ウィザードへ戻れるのは、解析が使える環境で切り替えてきたときだけ
	const canGoBackToPhotos = wineListPlan.route !== null && manual !== null;

	const manualForm = manual && (
		<DrunkWineForm
			initialValues={manual.values}
			initialPhotoFiles={manual.files}
			// 「見かけた記録」の入力欄を出す(#495)。写真ウィザードで場所・
			// 撮影日を入力していれば、その内容が初期値に入っている。
			places={places}
			{...(manual.encounter ? { initialEncounter: manual.encounter } : {})}
			{...(manual.photoDates ? { initialPhotoDates: manual.photoDates } : {})}
			{...(manual.references ? { initialReferences: manual.references } : {})}
			// 保存できた時点で、このジョブが解析に使った写真を引き継ぐ(#474)。
			{...(labelJob?.jobId ? { sourceLabelJobId: labelJob.jobId } : {})}
			// その写真を保存前に見せる(#498)。読み取り専用——実体は R2 にあり、
			// このワインのキーになるのは保存の後。
			{...(labelJob?.photoUrls?.length
				? { sourceLabelJobPhotoUrls: labelJob.photoUrls }
				: {})}
			onSaved={() => {
				void navigate({ to: "/cellar" });
			}}
		/>
	);

	const manualSection = manual && (
		<div className="flex flex-col gap-6">
			<ManualNotice
				start={manual}
				{...(canGoBackToPhotos
					? { onBack: () => setConfirmBackOpen(true) }
					: {})}
			/>
			{manualForm}
		</div>
	);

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
				<h1 className="text-2xl font-bold">
					{rescan ? "一括登録をやり直す" : "ワインを記録"}
				</h1>
			</div>

			{wineListPlan.route && (
				<div hidden={manual !== null}>
					<PhotoRegisterWizard
						places={places}
						route={wineListPlan.route}
						rescan={rescan}
						// バッジから受け取った一括抽出の結果(#474)。投入せずレビューから始まる。
						{...(labelJob?.kind === "wine_list" && labelJob.wineList
							? {
									receivedJob: {
										jobId: labelJob.jobId,
										result: labelJob.wineList,
										// 手元に File が無いので、申告枚数は引き継ぎ元から取る(#482)。
										photoCount: labelJob.photoCount,
										// 投入時に入力した場所・撮影日を選び直させない(#498)。
										...(labelJob.sighting
											? { sighting: labelJob.sighting }
											: {}),
										// 写真ごとの日付(#712)。記録の日付を写っていた写真の日付で決める
										...(labelJob.photoDates
											? { photoDates: labelJob.photoDates }
											: {}),
										// 受け取り回のレビューでも手元写真のサムネイルを出す(#612)。
										// ジョブが解析に使った写真の表示URLで、単体記録フォームの
										// sourceLabelJobPhotoUrls と同じ材料（撮影順なので
										// カードの photoIndexes と並びが一致する）。
										...(labelJob.photoUrls?.length
											? { photoUrls: labelJob.photoUrls }
											: {}),
									},
								}
							: {})}
						active={manual === null}
						onSwitchToManual={setManual}
					/>
				</div>
			)}

			{manual &&
				(manual.reason === "label_job" &&
				labelJob?.suggestions &&
				manual.values ? (
					// 解析結果が既存セラーの銘柄と一致したら、案内とフォームの代わりに
					// 「既存に記録を追加 / 記録済み」を出す(#706)。案内の「内容を確認して
					// 保存してください」は、既定で保存させないこのパネルと食い違うので
					// 一緒に隠す。
					<ExistingWineMatchGate
						jobId={labelJob.jobId}
						suggestions={labelJob.suggestions}
						encounter={encounterForExistingMatch(
							manual.encounter,
							labelJob.createdAt,
						)}
					>
						{manualSection}
					</ExistingWineMatchGate>
				) : (
					manualSection
				))}

			{/*
			  戻る操作は必ず確認を挟む。フォームの未保存判定はフォームの中にあり、
			  外から見えない——「入力済みかどうか」を二重管理するより、稀な操作である
			  戻るを常に確認するほうが取り違えが起きない。
			*/}
			<Dialog open={confirmBackOpen} onOpenChange={setConfirmBackOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>写真からの登録に戻りますか?</DialogTitle>
						<DialogDescription>
							記録フォームに入力した内容は破棄されます。写真の選択と解析結果はそのまま残ります。
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => setConfirmBackOpen(false)}
						>
							入力を続ける
						</Button>
						<Button
							type="button"
							variant="destructive"
							onClick={() => {
								setConfirmBackOpen(false);
								setManual(null);
							}}
						>
							破棄して戻る
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</main>
	);
}

/**
 * 記録フォームの上に出す案内。写真ウィザードから何を引き継ぎ、何を引き継げなかったかを
 * 伝え、写真の経路へ戻る導線を出す。
 */
function ManualNotice({
	start,
	onBack,
}: {
	start: ManualFormStart;
	onBack?: () => void;
}) {
	const fromSingleWine = start.reason === "single_wine";
	const fromLabelJob = start.reason === "label_job";
	// 手入力しか選べない環境(解析が使えない)では案内することが何も無い
	if (!fromSingleWine && !fromLabelJob && !onBack && start.files.length === 0) {
		return null;
	}

	return (
		<div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-4 text-sm">
			{fromLabelJob && (
				// 写真の扱いはフォームの写真欄に出す(#498)。ここで重ねて書くと、
				// プレビューのすぐ上と下で同じことを2回言うことになる。
				<p>
					エチケットの解析結果を反映しました。内容を確認して保存してください。
				</p>
			)}
			{fromSingleWine ? (
				<p>
					1本のワインの写真と判定したため、記録フォームに切り替えました。エチケットを解析してweb検索で裏を取った内容を入力しています。
				</p>
			) : (
				start.files.length > 0 && (
					<p>選んだ写真を{start.files.length}枚引き継ぎました。</p>
				)
			)}
			{start.droppedPhotoCount > 0 && (
				<p className="text-muted-foreground">
					写真は先頭{MAX_HANDOFF_PHOTOS}枚のみ引き継いでいます(
					{start.droppedPhotoCount}
					枚は1件のワインに保存できる上限を超えたため対象外)。
				</p>
			)}
			{start.encounter && (
				<p className="text-muted-foreground">
					写真の場所・撮影日は「記録」に引き継いでいます。
				</p>
			)}
			{onBack && (
				<div>
					<Button type="button" variant="outline" size="sm" onClick={onBack}>
						<ImagesIcon className="size-4" aria-hidden />
						写真からの登録に戻る
					</Button>
				</div>
			)}
		</div>
	);
}

/**
 * 解析ジョブの受け取りで「既存のワインに記録を追加」するときの体験記録(#706)。
 * 投入時の場所・撮影日があればそれを使い、**撮影日が無ければジョブの投入日で埋める**
 * ——「同じ日に記録済み」の判定には日付が要り、受け取りは投入から日をまたぎうるので
 * 今日では代用しない。
 */
function encounterForExistingMatch(
	draft: WineEncounterDraft | undefined,
	jobCreatedAt: number,
): WineEncounterDraft {
	const base = draft ?? EMPTY_ENCOUNTER_DRAFT;
	return base.occurredOn
		? base
		: { ...base, occurredOn: todayCalendarDate(new Date(jobCreatedAt)) };
}

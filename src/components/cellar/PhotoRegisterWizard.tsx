import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	CalendarIcon,
	CopyCheckIcon,
	ListChecksIcon,
	PencilIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	analyzeBlockReason,
	photoSetKey,
} from "#/components/cellar/analysis-gate";
import type { DrunkWineFieldsValue } from "#/components/cellar/drunk-wine-payload";
import {
	EMPTY_ENCOUNTER_DRAFT,
	NEW_PLACE_VALUE,
	type WineEncounterDraft,
} from "#/components/cellar/encounter-payload";
import { ImportCandidateCard } from "#/components/cellar/ImportCandidateCard";
import {
	applyAlreadyRecordedDefaults,
	buildBulkRegisterInput,
	buildImportCards,
	detachExisting,
	type ImportCardState,
	patchImportCard,
	recordedDaysForCard,
	recordedDaysLabel,
	resolveReviewPhotoPreviews,
	summarizeImportCards,
	validateImportCards,
} from "#/components/cellar/import-candidates";
import {
	consumeLabelAnalysisJob,
	submitLabelAnalysisJob,
} from "#/components/cellar/label-analysis";
import { photoTakenOnDates } from "#/components/cellar/photo-exif";
import { photoFingerprint } from "#/components/cellar/photo-fingerprint-client";
import {
	acceptPhotoFiles,
	detachPhotoFiles,
	remainingPhotoSlots,
} from "#/components/cellar/photo-picker";
import {
	photosToLookUp,
	registeredByLocalId,
	splitRegisteredPhotos,
} from "#/components/cellar/registered-photos";
import { fetchBatchPhotoFiles } from "#/components/cellar/rescan-photos";
import {
	buildSingleWineHandoff,
	type ManualFormStart,
	singleWineCandidate,
	takePhotosForEntry,
} from "#/components/cellar/single-wine-handoff";
import { UnsavedChangesGuard } from "#/components/cellar/UnsavedChangesGuard";
import {
	LABEL_JOB_BADGE_QUERY_KEY,
	useLabelAnalysisJob,
} from "#/components/cellar/use-label-analysis-job";
import {
	resolveBatchPhotoFallback,
	uploadImportBatchPhotos,
} from "#/components/cellar/wine-list-analysis";
import { InsufficientCreditsDialog } from "#/components/credit/InsufficientCreditsDialog";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { LiveRegion } from "#/components/ui/live-region";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select";
import { TAP_TARGET_44 } from "#/lib/a11y";
import {
	estimateWineListReserveCharge,
	type WineListRoute,
} from "#/lib/ai/config";
import { costToCredits } from "#/lib/credit/credit-math";
import {
	CREDIT_BALANCE_QUERY_KEY,
	useCreditBalanceValue,
} from "#/lib/credit/use-credit";
import { todayCalendarDate } from "#/lib/date/calendar-date";
import { formatDateTimeJst } from "#/lib/date/display";
import { formatShortCalendarDate } from "#/lib/drunk-wine/already-recorded";
import {
	MAX_PHOTO_SIZE_LABEL,
	PHOTO_ACCEPT_ATTR,
	PHOTO_FORMATS_LABEL_JA,
} from "#/lib/drunk-wine/photo";
import {
	type PhotoFingerprint,
	registeredPhotoLabel,
} from "#/lib/drunk-wine/photo-fingerprint";
import {
	distinctDates,
	latestDate,
	type PhotoDates,
} from "#/lib/import-batch/photo-dates";
import { duplicatePlaceNameMessage } from "#/lib/place/place";
import { MAX_PHOTOS_PER_IMPORT_BATCH } from "#/lib/place/schema";
import type {
	WineListAnalysisOutcome,
	WineListAnalysisSummary,
} from "#/lib/services/ai-service";
import type { LabelJobSighting } from "#/lib/services/label-job-service";
import type { PlaceEntry } from "#/lib/services/place-service";
import { cn } from "#/lib/utils";
import { adoptLabelJobPhotosToBatch } from "#/server/ai";
import {
	findRegisteredPhotos,
	listEncounterDaysForWines,
} from "#/server/drunk-wine";
import { bulkRegisterFromScan, undoImportBatch } from "#/server/place";

// 写真からのワイン登録ウィザード(Issue #358)。「ワインを記録」(/cellar/new)の
// 既定の流れで、3ステップ:
//  1. 撮影/選択 — 写真(≤10枚)+ 写真の場所 + 撮影日 → 解析(AIクレジットを消費)
//  2. レビュー — 検出した銘柄をカードで確認・編集・取捨選択
//  3. 確定 — bulkRegisterFromScan(原子的)→ 写真の実体をアップロード
//
// 1本のワインのエチケットだけが写っていた場合は、2 のレビューではなく単体の記録
// フォームへ切り替える(onSwitchToManual)。ステップ1の「手動で入力」も同じ口から
// 出る——呼び出し側(/cellar/new)がフォームの表示を持ち、このコンポーネントは
// **アンマウントされずに hidden で生き残る**(解析済みの cards はクレジットを
// 消費して得たものなので、戻ってきたときに消えていてはいけない)。
//
// AIクレジットを使うのは Step 1 の解析だけ。Step 2 の内容を失うと**やり直しに
// クレジットがもう一度かかる**ので、離脱ガードを必ず出す(#238 と同じ理由)。

const NEW_PLACE = "__new__";
const NO_PLACE = "__none__";

/**
 * 写真N枚を解析するのに要るクレジット(サーバ側の予約見積と同じ式)。0枚は1枚と同じ。
 * 経路(Luna / Claude)で単価が桁で違うので、実際に走る経路で見積る(#426)。
 */
function creditsForPhotos(route: WineListRoute, count: number): number {
	return costToCredits(estimateWineListReserveCharge(route, count).microUsd);
}

/** 再解析の元になる一括登録バッチ(#427)。 */
interface RescanSource {
	batchId: string;
	/** 保存済み写真の相対URL。**この順が目撃記録の photoIndex の順**。 */
	photoUrls: string[];
	placeId: string | null;
	seenOn: string | null;
	createdAt: number;
}

/** 登録済みの写真の照合結果のキャッシュキー(#707)。登録の完了で捨てる。 */
const REGISTERED_PHOTOS_QUERY_KEY = "registered-photos";

/** 選択中の写真1枚。プレビューURLは解放が要るので localId で同定する。 */
interface PhotoItem {
	localId: string;
	file: File;
	previewUrl: string;
	/**
	 * どこから来た写真か。再解析(#427)は元バッチの写真が入った状態で始まり、
	 * そこへ撮り忘れたページを足せる(#428)。**どれが元の写真かをサムネイルに出す**
	 * ために持つ——足したつもりのページを撮り違えても気付けないため。
	 */
	source: "rescan" | "picked";
	/**
	 * 元ファイルの指紋(#707)。登録済みの写真かを照合する。再解析で読み直した
	 * 保存済みの写真は元ファイルではないので null(照合しない)。
	 */
	fingerprint: PhotoFingerprint | null;
	/**
	 * この写真の日付 "YYYY-MM-DD"(#712)。選んだ時点の EXIF の撮影日で始まり、
	 * サムネイルの下から写真ごとに直せる。null は「日付なし」で、撮影日欄の日付を使う
	 * (再解析で読み直した保存済みの写真は EXIF が消えているので常に null)。
	 * 体験記録の日付は、銘柄が写っていた写真のこの日付で決まる。
	 */
	takenOn: string | null;
}

/** 解析に使った写真1枚ぶんの控え(#712)。登録時に写真ごとの日付を引くのに使う。 */
interface AnalyzedPhoto {
	localId: string;
	/** 解析を投入した時点の日付。写真をもう外していたらこちらを使う */
	takenOn: string | null;
}

export interface PhotoRegisterWizardProps {
	/** 「写真の場所」の候補(ユーザ単位のマスタ)。 */
	places: PlaceEntry[];
	/**
	 * 一括抽出で実際に走る経路(サーバが解決したもの)。必要クレジットの表示に使う。
	 * このコンポーネントは経路が解決できた環境でしか描画されない(#426)。
	 */
	route: WineListRoute;
	/**
	 * 過去の一括登録をやり直す場合の元バッチ(Issue #427)。写真・場所・見かけた日を
	 * ここから初期化する。**元バッチは書き換えない**——確定すると新しいバッチができ、
	 * 既に登録済みの銘柄はレビュー画面に「既存に追加」として出る(distinct の第2段)。
	 */
	rescan?: RescanSource;
	/**
	 * このウィザードが表示されているか。単体の記録フォームへ切り替えている間は
	 * false になり、離脱ガードを黙らせる(フォーム側のガードと二重に出さない)。
	 */
	active: boolean;
	/**
	 * 単体の記録フォームへ切り替える(単一ワイン判定 / 「手動で入力」)。
	 *
	 * 切り替えの時点では**まだ何も登録していない**(バッチも目撃記録も作らない)。
	 * プレビュー用の blob URL も解放しない——このウィザードは hidden で生き残り、
	 * ユーザが戻ってきたときに同じサムネイルを出し直す必要があるため。
	 */
	onSwitchToManual: (start: ManualFormStart) => void;
	/**
	 * バッジから受け取った完了済みの一括抽出ジョブ(#474)。**投入せずに結果だけを持って
	 * 始まる**回で、写真は手元に無い(離脱しているので当然)——登録時はサーバに残っている
	 * 解析用の写真をそのままバッチへ渡す。
	 */
	receivedJob?: {
		jobId: string;
		result: WineListAnalysisOutcome;
		/**
		 * ジョブが解析に使った写真の枚数。**手元の `File` の枚数では代用できない**——
		 * 受け取って開いた回はブラウザに実体が無く0枚だが、候補は `photoIndexes` で
		 * その写真を指しているため、0 を送ると「写真の番号が、送信する写真の枚数を
		 * 超えています」で登録ごと弾かれる(#482 の本番確認で踏んだ)。
		 */
		photoCount: number;
		/**
		 * ジョブが解析に使った写真の表示URL(撮影順・#612)。受け取って開いた回は
		 * 手元に `File` が無いので、レビューカードの `photoPreviews` に使う。
		 * 順序は投入時の写真順で、候補の `photoIndexes` と同じ並び。
		 */
		photoUrls?: string[];
		/**
		 * 投入時に入力されていた「どこで・いつ撮ったか」(#498)。ジョブに残してあるので、
		 * 受け取って開いた回でも場所・撮影日を選び直させずに復元する。
		 */
		sighting?: LabelJobSighting;
		/**
		 * ジョブが解析に使った写真ごとの日付(#712)。`photoCount` と同じ長さ。
		 * 受け取って開いた回は手元に写真が無いので、ここから体験記録の日付を決める。
		 */
		photoDates?: (string | null)[];
	};
}

export function PhotoRegisterWizard({
	places,
	route,
	rescan,
	active,
	onSwitchToManual,
	receivedJob,
}: PhotoRegisterWizardProps) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	const [photos, setPhotos] = useState<PhotoItem[]>([]);
	// 再解析なら元バッチの場所・見かけた日を、受け取って開いた回(#498)なら投入時の
	// 入力を引き継ぐ(どちらも同じ機会の記録なので、選び直させる意味が無い)。
	// 写真の読み込みだけは非同期なので effect で入れる。
	const [placeChoice, setPlaceChoice] = useState<string>(() => {
		if (rescan?.placeId) return rescan.placeId;
		if (receivedJob?.sighting?.placeId) return receivedJob.sighting.placeId;
		if (receivedJob?.sighting?.newPlaceName) return NEW_PLACE;
		return NO_PLACE;
	});
	const [newPlaceName, setNewPlaceName] = useState(
		() => receivedJob?.sighting?.newPlaceName ?? "",
	);
	const [seenOn, setSeenOn] = useState(
		() =>
			rescan?.seenOn ?? receivedJob?.sighting?.seenOn ?? todayCalendarDate(),
	);
	// 保存済み写真の読み込み状態。再解析でないときは常に false / 空。
	const [loadingRescanPhotos, setLoadingRescanPhotos] = useState(!!rescan);
	const [cards, setCards] = useState<ImportCardState[] | null>(null);
	// いま出している画面。**`cards` の有無から導出しない**。以前は「写真の選択に戻る」で
	// `cards` を捨てていたため、戻ると同じ写真のまま解析ボタンが押せて、同じ結果に
	// クレジットをもう一度払えた。結果は残したまま画面だけ切り替える。
	const [step, setStep] = useState<"photos" | "review">("photos");
	// 解析済みの写真の印(`photoSetKey`)。同じ写真での解析の押し直しを止める。
	const [analyzedPhotoKey, setAnalyzedPhotoKey] = useState<string | null>(null);
	/**
	 * **解析に使った写真の枚数**(= ジョブが持っている写真の枚数)。手元の `photos`
	 * の枚数では代用できない: 受け取って開いた回は0枚だし、解析の後に写真を足した回は
	 * 候補の `photoIndexes` が指す配列より多くなる。登録時の申告(`photoCount`)は
	 * **バッチへ載る写真の枚数**でなければならず、それは常にジョブ側の枚数。
	 */
	const [analyzedPhotoCount, setAnalyzedPhotoCount] = useState<number | null>(
		null,
	);
	const [summary, setSummary] = useState<WineListAnalysisSummary | null>(null);
	const [error, setError] = useState("");
	const [showInsufficient, setShowInsufficient] = useState(false);
	// 登録(server fn)が通った後の結果。写真アップロードだけ失敗したときの
	// 再試行で二重登録しないための印でもある
	const [registered, setRegistered] = useState<Awaited<
		ReturnType<typeof bulkRegisterFromScan>
	> | null>(null);
	// 記録+写真まで含めて完了したら true。完了画面(取り消し導線あり)を出す。
	const [completed, setCompleted] = useState(false);
	const [undoOpen, setUndoOpen] = useState(false);
	const [undoError, setUndoError] = useState("");
	const newIdRef = useRef(0);
	const doneRef = useRef(false);
	// 撮影日の初期値(今日)。「ユーザが触ったか」の判定に使う——既定のままなら
	// 記録フォームへ切り替えても失うものは無いので、目撃記録として引き継がない。
	//
	// **復元した値は既定として扱わない**(#498)。再解析の元バッチ・受け取ったジョブから
	// 入った日付は利用者が一度入力したものなので、`todayCalendarDate()` を基準に置いて
	// 「触られた」側に倒す(基準を復元値にすると、同じ日付が黙って落ちる)。
	const defaultSeenOnRef = useRef(todayCalendarDate());

	// ---- 写真ごとの日付(#712) ----
	//
	// 体験記録の日付は「その銘柄が写っていた写真の日付」で決まる(分け方はサーバの
	// `planItemEncounters`)。写真の日付は選んだ時点の EXIF で始まり、サムネイルの下から
	// 写真ごとに直せる。日付の無い写真は撮影日欄の日付を使う。
	//
	// 解析に使った写真の控え。**候補の `photoIndexes` はこの並びを指す**ので、登録時の
	// 写真ごとの日付もこの並びで送る。受け取って開いた回(写真が手元に無い)は null で、
	// ジョブに残した写真ごとの日付を使う。
	const [analyzedPhotos, setAnalyzedPhotos] = useState<AnalyzedPhoto[] | null>(
		null,
	);
	const analyzingPhotosRef = useRef<AnalyzedPhoto[]>([]);
	const [editingDatePhotoId, setEditingDatePhotoId] = useState<string | null>(
		null,
	);
	const setPhotoDate = (localId: string, takenOn: string | null) => {
		setPhotos((prev) =>
			prev.map((p) => (p.localId === localId ? { ...p, takenOn } : p)),
		);
	};

	// ---- 登録済みの写真を既定で外す(#707) ----
	//
	// 選んだ写真の指紋を照合し、登録済みなら解析対象から外す(写真ごとに戻せる)。
	// 解析・見積・記録フォームへの引き渡し・写真の保存は、すべて外した後の
	// `activePhotos` を使う——どこか1つでも `photos` を使うと、外したはずの写真に
	// クレジットを払う・登録してしまう。
	const [includedAnyway, setIncludedAnyway] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const lookups = photosToLookUp(photos);
	const {
		data: registeredResults,
		isLoading: checkingRegistered,
		isError: registeredCheckFailed,
	} = useQuery({
		queryKey: [
			REGISTERED_PHOTOS_QUERY_KEY,
			lookups.map((p) => p.fingerprint.sha256),
		],
		queryFn: () =>
			findRegisteredPhotos({
				data: { fingerprints: lookups.map((p) => p.fingerprint) },
			}),
		enabled: lookups.length > 0,
		// 照合の失敗は「登録済みなし」と同じに倒す(解析の導線を止めない)
		retry: false,
	});
	const registeredPhotos = registeredByLocalId(lookups, registeredResults);
	const { active: activePhotos, excluded: excludedPhotos } =
		splitRegisteredPhotos(photos, registeredPhotos, includedAnyway);

	/**
	 * 解析に使った写真ごとの日付(#712)。登録・同じ日の記録の除外(#706)・記録フォームへの
	 * 引き継ぎが共有する。解析の後に写真の日付を直したらそれを使い、写真をもう外して
	 * いたら解析した時点の日付を使う。
	 */
	const analyzedPhotoDates: PhotoDates | undefined = analyzedPhotos
		? analyzedPhotos.map(({ localId, takenOn }) => {
				const photo = photos.find((p) => p.localId === localId);
				return photo ? photo.takenOn : takenOn;
			})
		: receivedJob?.photoDates;
	// 解析に使う写真の実際の日付(日付なしは撮影日欄の日付)。食い違いの注意に使う
	const activeDates = distinctDates(
		activePhotos.map((p) => p.takenOn ?? (seenOn || null)),
	);

	// 解析を押す前に「この枚数でいくら要るか」を出す。押してから残高不足で弾かれると、
	// 写真を選び直す手間だけが無駄になる(サーバ側の予約 estimateWineListReserveTokens と
	// 同じ式を共有するので、見積を変えても表示だけ古くなることはない)。
	const requiredCredits = creditsForPhotos(route, activePhotos.length);
	// あと何枚足せるか。再解析では元バッチの写真を含めた残りになる(#428)
	const remainingSlots = remainingPhotoSlots(photos.length);
	// いま選んでいる写真の印。解析済みの印と一致する間は「同じ解析」なので押させない。
	// 登録済みとして外した写真は含めない(戻すと別の解析になる)。
	const photoKey = photoSetKey(activePhotos.map((p) => p.localId));
	// null = 未ログイン・取得中・取得失敗。残高0と区別できないので不足判定には使わない
	const balance = useCreditBalanceValue();
	const insufficientCredits = balance !== null && balance < requiredCredits;
	// 枚数を減らせば足りるのか、最小構成でも足りないのかで案内が変わる
	const canFixByFewerPhotos =
		balance !== null && balance >= creditsForPhotos(route, 1);

	// 単一ワイン判定後のエチケット解析の見積は**もう要らない**(#493)。2回目の解析を
	// やめた(#474)ので消費は増えず、見積のためだけに毎回 server fn を叩いていた。

	// 再解析の元写真を読み込む。**1回だけ**走らせる(依存は batchId)——ユーザが
	// 写真を消した後に再取得すると、消したはずの写真が戻ってくる。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 初回の一度だけ読み込む
	useEffect(() => {
		if (!rescan) return;
		let cancelled = false;
		setLoadingRescanPhotos(true);
		fetchBatchPhotoFiles(rescan.photoUrls)
			.then((files) => {
				if (cancelled) return;
				// **置き換えない**。読み込みは非同期なので、待っている間にユーザが
				// 追加の写真を選んでいることがある(#428)。元の写真は先頭に入れる
				// ——この順が目撃記録の photoIndex の順になる
				setPhotos((prev) => [
					...files.map((file) => ({
						localId: `p${newIdRef.current++}`,
						file,
						previewUrl: URL.createObjectURL(file),
						source: "rescan" as const,
						fingerprint: null,
						// 保存済みの写真は EXIF が消えているので日付なし(撮影日欄の日付を使う)
						takenOn: null,
					})),
					...prev,
				]);
			})
			.catch((e: Error) => {
				if (cancelled) return;
				setError(e.message || "保存済みの写真を読み込めませんでした");
			})
			.finally(() => {
				if (!cancelled) setLoadingRescanPhotos(false);
			});
		return () => {
			cancelled = true;
		};
	}, [rescan?.batchId]);

	/**
	 * 記録フォームへ渡す体験記録の下書き。ユーザが場所・撮影日に触っていなければ
	 * undefined(フォームは空の「記録」で開く)。
	 *
	 * 撮影日は既定で今日が入っているので、**触っていない既定値は引き継がない**。
	 * 引き継ぐと、1本のエチケットを撮っただけの回にも「今日そこで出会った」という
	 * 記録が黙って付く。
	 */
	const encounterHandoff = (
		/**
		 * 引き継ぐ写真ごとの日付(#712)。あれば**一番新しい日付**を記録の日付にする
		 * (日付の無い写真は撮影日欄の日付)。食い違いはフォーム側で知らせる。
		 */
		photoDates?: PhotoDates,
	): WineEncounterDraft | undefined => {
		const touchedPlace = placeChoice !== NO_PLACE;
		const date =
			latestDate((photoDates ?? []).map((d) => d ?? seenOn)) ?? seenOn;
		const touchedSeenOn = date !== defaultSeenOnRef.current;
		if (!touchedPlace && !touchedSeenOn) return undefined;
		return {
			...EMPTY_ENCOUNTER_DRAFT,
			...(placeChoice === NEW_PLACE
				? { placeId: NEW_PLACE_VALUE, newPlaceName }
				: touchedPlace
					? { placeId: placeChoice }
					: {}),
			// 場所を選んだ回は、既定のままの撮影日も一緒に渡す(「今日そこで出会った」が
			// この回の記録として意味を持つため)
			occurredOn: date,
		};
	};

	/**
	 * 解析ジョブに残す「どこで・いつ撮ったか」。判定は記録フォームへの引き継ぎと
	 * 同じ(`encounterHandoff`)にする——投入して離脱した回と、留まって切り替えた回で
	 * 残る内容が違うと、同じ操作なのに結果が変わる。
	 */
	const sightingForJob = (): LabelJobSighting | undefined => {
		const draft = encounterHandoff();
		if (!draft) return undefined;
		return {
			...(draft.placeId === NEW_PLACE_VALUE
				? draft.newPlaceName.trim()
					? { newPlaceName: draft.newPlaceName.trim() }
					: {}
				: draft.placeId
					? { placeId: draft.placeId }
					: {}),
			...(draft.occurredOn ? { seenOn: draft.occurredOn } : {}),
		};
	};

	const updateCard = (localId: string, patch: Partial<ImportCardState>) => {
		setCards(
			(prev) =>
				prev?.map((c) =>
					c.localId === localId ? patchImportCard(c, patch) : c,
				) ?? null,
		);
	};

	// ---- 同じ日に記録済みの銘柄を既定で除外する(#706) ----
	//
	// 既存一致した銘柄の体験記録の日付を**レビューを開いた時点で**引き直す。解析
	// ジョブの結果は後から受け取れるので、解析時点の情報で判定すると、その間に
	// 登録した分を見落とす。
	const existingWineIds = [
		...new Set(
			(cards ?? []).flatMap((c) => (c.existing ? [c.existing.id] : [])),
		),
	].sort();
	const { data: encounterDays } = useQuery({
		queryKey: ["encounter-days", existingWineIds],
		queryFn: () =>
			listEncounterDaysForWines({ data: { wineIds: existingWineIds } }),
		enabled: existingWineIds.length > 0,
		// 銘柄を編集して既存一致が外れると ID の集合が変わる。引き直している間に
		// 空の結果で判定すると、自動で外したカードが一瞬選択に戻ってしまう。
		placeholderData: keepPreviousData,
	});
	// 日付が届いたとき・撮影日が変わったとき・カードが変わったときに既定を当て直す。
	// 変化が無ければ同じ配列が返るので、cards を依存に入れてもループしない。
	// biome-ignore lint/correctness/useExhaustiveDependencies: cards は読まないが、新しい解析結果・既存一致の解除のたびに当て直すために依存へ入れる
	useEffect(() => {
		if (!encounterDays) return;
		setCards((prev) =>
			prev
				? applyAlreadyRecordedDefaults(
						prev,
						encounterDays,
						seenOn,
						analyzedPhotoDates,
					)
				: prev,
		);
		// 写真ごとの日付(#712)を直したときも当て直す。配列は毎回作り直すので中身で比べる
	}, [
		encounterDays,
		seenOn,
		cards,
		JSON.stringify(analyzedPhotoDates ?? null),
	]);
	const today = todayCalendarDate();
	const recordedLabelFor = (card: ImportCardState): string | undefined => {
		// 記録の日付は写っていた写真の日付ごとに判定する(#712)。一部の日付だけ
		// 記録済みなら、カードは選択したまま残りの日付の記録だけを足す
		const recorded = encounterDays
			? recordedDaysForCard(card, encounterDays, seenOn, analyzedPhotoDates)
			: null;
		return recorded ? recordedDaysLabel(recorded, today) : undefined;
	};
	const excludedAsRecorded = (cards ?? []).filter(
		(c) => !c.selected && recordedLabelFor(c) !== undefined,
	).length;

	const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(e.target.files ?? []);
		e.target.value = "";
		if (files.length === 0) return;
		// 上限は「今ある枚数 + これから足す枚数」で見る。再解析では元バッチの写真が
		// 既に入っているので、選んだファイルだけで判定すると上限を超える(#428)
		const { accepted, rejectMessage } = acceptPhotoFiles(files, photos.length);
		// **選んだ瞬間に中身を掴む**(#469)。ここは解析→レビュー→確定と数分かかる導線で、
		// 端末側でファイルが回収されると最後の写真アップロードだけが送信前に落ちる。
		const detached = await detachPhotoFiles(accepted);
		// 読めなかった理由を優先して出す。枚数超過より利用者の行動が変わる。
		setError(detached.rejectMessage || rejectMessage);
		if (detached.accepted.length === 0) return;
		// EXIFの撮影日を撮影日欄へ自動入力する(Issue #590)。**利用者が触る前だけ**
		// (既定の今日のままのときだけ)。一度でも変えた日付・再解析や受け取った
		// ジョブから復元した日付は上書きしない。EXIFなし・取得失敗時は黙って
		// 既定のまま(フォールバック)。
		//
		// 写真ごとの日付(#712)もここで読む。撮影日欄に入れるのは**一番新しい**撮影日
		// (記録フォームへの引き継ぎ・記録フォームの自動入力とそろえる)。
		const takenOnDates = await photoTakenOnDates(detached.accepted);
		if (seenOn === defaultSeenOnRef.current) {
			const takenOn = latestDate([
				...photos.map((p) => p.takenOn),
				...takenOnDates,
			]);
			if (takenOn) setSeenOn(takenOn);
		}
		// 元ファイルの指紋(#707)。選んだ時点で求めて、登録済みの写真かを照合する
		const fingerprints = await Promise.all(
			detached.accepted.map((file) => photoFingerprint(file)),
		);
		setPhotos((prev) => [
			...prev,
			...detached.accepted.map((file, index) => ({
				localId: `p${newIdRef.current++}`,
				file,
				previewUrl: URL.createObjectURL(file),
				source: "picked" as const,
				fingerprint: fingerprints[index] ?? null,
				takenOn: takenOnDates[index] ?? null,
			})),
		]);
	};

	const toggleIncludeAnyway = (localId: string) => {
		setIncludedAnyway((prev) => {
			const next = new Set(prev);
			if (next.has(localId)) next.delete(localId);
			else next.add(localId);
			return next;
		});
	};

	const removePhoto = (localId: string) => {
		setPhotos((prev) => {
			const target = prev.find((p) => p.localId === localId);
			if (target) URL.revokeObjectURL(target.previewUrl);
			return prev.filter((p) => p.localId !== localId);
		});
	};

	// ---- 解析はジョブ経路(#474) ----
	//
	// web検索での裏取りが乗って所要時間が伸びたので、同期で画面を拘束せず「投入したら
	// 離れてよい」へ揃える(エチケット解析と同じ基盤)。投入が返った時点でサーバに予約と
	// 写真が載っているので、完了はここでのポーリングか、離脱した場合はマイセラーの
	// バッジから受け取れる。
	// 受け取って開いた回は、投入せずに結果だけを持って始まる(#474)。
	const [jobId, setJobId] = useState<string | null>(receivedJob?.jobId ?? null);
	/**
	 * 投入済みで結果待ちのジョブ。**解析中かどうかをポーリングの `job` から導出しない**。
	 * 投入が返ってから最初のポーリングが返るまで `job` は `undefined` で、その窓だけ
	 * ボタンが有効に戻り、同じ写真の解析を二重に投入できた(記録フォーム側で #490 が
	 * 塞いだのと同じ穴)。通信が一時的に失敗して状態を引けない間も同じ。
	 */
	const [awaitingJobId, setAwaitingJobId] = useState<string | null>(null);
	const { data: job, error: jobError } = useLabelAnalysisJob(
		// 受け取り済みの結果は既に手元にあるので引き直さない。ただし**この画面から
		// 投入し直したジョブは別物**なので、受け取って開いた回でもポーリングする——
		// 「receivedJob があれば常に引かない」にしていたため、受け取ってから解析し直すと
		// 完了が永久に届かず、ボタンだけが有効なまま何度でも投入できた。
		jobId !== null && jobId !== receivedJob?.jobId ? jobId : null,
	);
	// 反映済みのジョブID。**集合で持つ**——1つのrefだと、解析し直して新しいIDを覚えた
	// 時点で受け取り側の effect の番人が外れ、古い受け取り結果で上書きされる。
	const handledJobIdsRef = useRef<Set<string>>(new Set());
	// 投入した時点の写真の印。完了時に「この写真は解析済み」として覚えるのに使う。
	const analyzingPhotoKeyRef = useRef("");

	const { mutate: analyze, isPending: isSubmittingJob } = useMutation({
		mutationFn: () =>
			submitLabelAnalysisJob(
				activePhotos.map((p) => p.file),
				"wine_list",
				// 完了を待たずに離脱しても場所・撮影日を復元できるようジョブに残す(#498)
				sightingForJob(),
				// 写真ごとの日付も残す(#712)。受け取って開いた回に記録の日付を決めるのに使う
				activePhotos.map((p) => p.takenOn),
			),
		onSuccess: (result) => {
			// 投入時点で予約が立つ(=残高が動く)ので、ここで残高表示を更新する。
			void queryClient.invalidateQueries({
				queryKey: CREDIT_BALANCE_QUERY_KEY,
			});
			void queryClient.invalidateQueries({
				queryKey: LABEL_JOB_BADGE_QUERY_KEY,
			});
			if (result.blocked) {
				setShowInsufficient(true);
				return;
			}
			setJobId(result.jobId);
			// ここから完了を反映するまでが「解析中」。ポーリングの状態が引けるより先に
			// 立てる(投入直後にボタンが有効へ戻る窓を作らない)。
			setAwaitingJobId(result.jobId);
		},
		onError: (e: Error) => setError(e.message || "解析の受付に失敗しました"),
	});

	/**
	 * 完了した解析結果を画面へ反映する。ポーリングと受け取りの両方が通る。
	 *
	 * `analyzedKey` は**その結果を得た写真の印**(投入時に控えたもの)。ここで覚えて、
	 * 同じ写真での解析の押し直しを止める。
	 */
	const applyWineListResult = (
		result: WineListAnalysisOutcome,
		analyzedKey: string,
		photoCount: number,
		/** 解析に使った写真の控え(#712)。受け取って開いた回は null(ジョブの日付を使う) */
		analyzed: AnalyzedPhoto[] | null,
	) => {
		setAnalyzedPhotoKey(analyzedKey);
		setAnalyzedPhotoCount(photoCount);
		setAnalyzedPhotos(analyzed);
		if (result.candidates.length === 0) {
			// **空のレビュー画面へは進めない**。読み取れなかった回に要るのは撮り直しの
			// 導線であって、0件のカード一覧ではない。写真の画面に留めたまま理由を出す
			// (この写真は解析済みとして印が付くので、変えるまで押し直せない)。
			setError(
				"写真からワインを読み取れませんでした。ワインリストや棚が写るように撮り直してください。",
			);
			return;
		}
		setSummary(result.summary);
		setCards(buildImportCards(result.candidates));
		// 完了したら結果の画面へ自動で進む。押した本人が見ている回に、写真の画面へ
		// 留まったままにしない。
		setStep("review");
		// 1本のワインのエチケット等を撮った写真だった場合は、レビューではなく単体の
		// 記録フォームへ切り替える(#416)。レビュー画面は裏で組み立て済みなので、
		// 誤判定だった場合はフォームから戻ればそのまま一括登録を続けられる。
		const single = singleWineCandidate(result.candidates, result.summary);
		if (single) {
			// 写真ごとの日付(#712)。記録の日付は一番新しい日付にし、食い違いは
			// 記録フォームで知らせる
			const dates = analyzed
				? analyzed.map((a) => a.takenOn)
				: receivedJob?.photoDates;
			onSwitchToManual(
				buildSingleWineHandoff(
					single,
					activePhotos.map((p) => p.file),
					encounterHandoff(dates),
					dates,
				),
			);
		}
	};

	// 受け取って開いた回(#474)。結果は既に手元にあるので、解析は走らせず反映だけする。
	// 受け取り済みにするのはここ——ローダーではなく画面がマウントされてから(#462 と同じ、
	// `defaultPreload: "intent"` でホバーだけでもローダーが走るため)。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 受け取りは1回だけ
	useEffect(() => {
		if (!receivedJob || handledJobIdsRef.current.has(receivedJob.jobId)) return;
		handledJobIdsRef.current.add(receivedJob.jobId);
		void consumeLabelAnalysisJob(receivedJob.jobId)
			.then(() =>
				queryClient.invalidateQueries({ queryKey: LABEL_JOB_BADGE_QUERY_KEY }),
			)
			.catch(() => {});
		// 受け取った回は手元に写真が無い(離脱しているので当然)。いまの選択(空)を
		// 解析済みの印にしておくと、写真を足すまで解析ボタンが開かない。
		applyWineListResult(
			receivedJob.result,
			photoKey,
			receivedJob.photoCount,
			null,
		);
	}, [receivedJob, queryClient]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 完了の1回だけ処理する
	useEffect(() => {
		if (!job || handledJobIdsRef.current.has(job.jobId)) return;
		if (job.status === "queued" || job.status === "running") return;
		handledJobIdsRef.current.add(job.jobId);
		setAwaitingJobId(null);
		// 実測での確定が済んでいるので残高を引き直す(予約時との差分が戻っている)。
		void queryClient.invalidateQueries({ queryKey: CREDIT_BALANCE_QUERY_KEY });
		void queryClient.invalidateQueries({ queryKey: LABEL_JOB_BADGE_QUERY_KEY });
		if (job.status === "failed" || !job.wineList) {
			// 失敗した回は解析済みの印を付けない(同じ写真でもう一度試せる)。
			setError(job.error || "写真の解析に失敗しました");
			return;
		}
		// **この画面で受け取ったジョブは受け取り済みにする**。しないと、目の前で反映した
		// 結果がマイセラーのバッジに「解析が完了しました」として並び続ける(#472 と同じ)。
		void consumeLabelAnalysisJob(job.jobId).catch(() => {});
		applyWineListResult(
			job.wineList,
			analyzingPhotoKeyRef.current,
			job.photoCount,
			analyzingPhotosRef.current,
		);
	}, [job, queryClient]);

	/** 解析中(投入待ち + 結果待ち)。結果を反映するまで下がらない。 */
	const isAnalyzing = isSubmittingJob || awaitingJobId !== null;
	// 同名の場所は作れない(サーバの prepareNewPlace が 409 で弾く)。ここは解析に
	// クレジットを払ってから登録する経路なので、入力中に気付けるようにする
	// (EncounterFields と同じ文言・同じ出し方)。
	const duplicatePlaceName =
		placeChoice === NEW_PLACE &&
		places.some((place) => place.name === newPlaceName.trim());
	/** 解析を始められない理由。null なら押せる。 */
	const analyzeBlocked = analyzeBlockReason({
		photoKey,
		analyzedPhotoKey,
		photoCount: activePhotos.length,
		analyzing: isAnalyzing,
		// 登録済みかの照合が返るまでは押させない(外すはずの写真に払わせない)
		loadingPhotos: loadingRescanPhotos || checkingRegistered,
		insufficientCredits,
		missingPlaceName: placeChoice === NEW_PLACE && !newPlaceName.trim(),
	});

	const goToCellar = async () => {
		for (const p of photos) URL.revokeObjectURL(p.previewUrl);
		doneRef.current = true;
		await navigate({ to: "/cellar", search: { filter: "spotted" } });
	};

	const { mutate: register, isPending: isRegistering } = useMutation({
		mutationFn: async () => {
			if (!cards) throw new Error("解析結果がありません");
			// **既に登録が通っていれば再登録しない**。この経路は「登録(server fn)→
			// 写真アップロード」の2段階で、後半だけ失敗しうる(実機確認で踏んだ)。
			// そのまま再送するとバッチと目撃記録がもう一組できて二重登録になるため、
			// 確定済みの batchId を持ち回して写真の保存だけをやり直す。
			const result =
				registered ??
				(await bulkRegisterFromScan({
					data: buildBulkRegisterInput(cards, {
						...(placeChoice !== NO_PLACE && placeChoice !== NEW_PLACE
							? { placeId: placeChoice }
							: {}),
						...(placeChoice === NEW_PLACE ? { newPlaceName } : {}),
						...(seenOn ? { seenOn } : {}),
						// 申告枚数は**解析に使った写真の枚数**(= ジョブが持っている枚数)。
						// バッチへ載るのは常にその写真で、候補の `photoIndexes` もその配列を
						// 指している。手元の枚数で申告すると、解析の後に写真を足した回に
						// 「載る写真の枚数」とズレる(#482 / #617)。
						photoCount: analyzedPhotoCount ?? activePhotos.length,
						// 写真ごとの日付(#712)。体験記録の日付をその銘柄が写っていた写真の
						// 日付で決める。並びは解析に使った写真(= 候補の photoIndexes)の順
						...(analyzedPhotoDates ? { photoDates: analyzedPhotoDates } : {}),
						// 一部の日付だけ記録済みの銘柄は、その日付の記録を作らない(#706)
						...(encounterDays ? { encounterDays } : {}),
					}),
				}));
			setRegistered(result);
			// 写真の実体は登録確定後(R2キーが batchId 依存)。ここで失敗しても記録は
			// 残っているので、**そのことが伝わる文言に置き換えてから** throw する
			// (onError 側で判定すると、この実行で setRegistered した結果がまだ
			// クロージャに反映されておらず、初回の失敗を「登録に失敗」と誤って出す)。
			try {
				// **写真は常にジョブから引き継ぐ**(#617)。一括抽出はジョブ経路(#474)
				// なので、手元に File がある回でも同じ写真が投入時点で既に R2 にある。
				// 送り直さないぶん通信も減るが、本質は**経路を1本にすること**——
				// 引き継ぎ経路だけ「銘柄への写真の複製」を通っておらず、レビュー画面には
				// 写真が出るのに登録した銘柄には1枚も付かなかった。
				const adopted = jobId
					? (
							await adoptLabelJobPhotosToBatch({
								data: { jobId, batchId: result.batchId },
							})
						).adopted
					: 0;
				// 引き継げなかった回の逃げ道(判定は `resolveBatchPhotoFallback`)。
				const fallback = resolveBatchPhotoFallback({
					adopted,
					localCount: activePhotos.length,
					analyzedCount: analyzedPhotoCount,
				});
				if (fallback === "unavailable") {
					throw new Error(
						"解析に使った写真がサーバに残っていません。写真を選び直して解析し直してください",
					);
				}
				if (fallback === "upload") {
					await uploadImportBatchPhotos(
						result.batchId,
						activePhotos.map((p) => p.file),
					);
				}
			} catch (e) {
				const detail = e instanceof Error ? e.message : String(e);
				throw new Error(
					`記録の登録は完了しましたが、写真の保存に失敗しました(${detail})。もう一度試すか、写真なしで完了できます。`,
				);
			}
			return result;
		},
		onSuccess: () => {
			// 記録+写真まで保存済みなので、以降の離脱でクレジット消費が無駄になる
			// リスクはもう無い(離脱ガードの対象から外す)。完了画面(取り消し導線)を出す。
			doneRef.current = true;
			setCompleted(true);
			// 登録した写真はもう「登録済み」。続けて同じ写真を選んだら照合し直させる
			void queryClient.invalidateQueries({
				queryKey: [REGISTERED_PHOTOS_QUERY_KEY],
			});
		},
		onError: (e: Error) => setError(e.message || "登録に失敗しました"),
	});

	const { mutate: undoBatch, isPending: isUndoing } = useMutation({
		mutationFn: () => {
			if (!registered) throw new Error("取り消す登録がありません");
			return undoImportBatch({ data: { batchId: registered.batchId } });
		},
		onSuccess: () => void goToCellar(),
		onError: (e: Error) => setUndoError(e.message || "取り消しに失敗しました"),
	});

	const selection = cards ? summarizeImportCards(cards) : null;
	const validation = cards ? validateImportCards(cards) : null;
	// カードの利用画像サムネイル(IMPL-5/#612)に使うプレビュー。解析に渡した順で、
	// カードの photoIndexes と同じ並びにする。選ぶ規則は `resolveReviewPhotoPreviews`
	// の1箇所に寄せる（受け取り回はジョブの写真、手元がある回は手元を優先）。
	const photoPreviews: readonly string[] = resolveReviewPhotoPreviews(
		activePhotos.map((p) => p.previewUrl),
		receivedJob?.photoUrls,
	);

	return (
		<>
			{completed && registered ? (
				<ImportCompletionScreen
					registered={registered}
					rescanned={!!rescan}
					onUndo={() => setUndoOpen(true)}
					onProceed={() => void goToCellar()}
				/>
			) : step === "photos" || cards === null ? (
				<div className="flex flex-col gap-6">
					{rescan && (
						<div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
							<p>
								{formatDateTimeJst(new Date(rescan.createdAt))}の一括登録を
								{loadingRescanPhotos
									? "読み込んでいます…"
									: `やり直します(写真${photos.length}枚)。`}
							</p>
							<p className="mt-1 text-muted-foreground">
								撮り忘れたページがあれば
								<strong className="font-medium">写真を足してから</strong>
								解析できます。解析し直すとAIクレジットを消費します。元の登録は
								そのまま残り、同じ銘柄と判定できたものは「既存に追加」、
								<strong className="font-medium">
									読み取り方が前回と変わった銘柄は新規
								</strong>
								として出るので、重複させたくないものはチェックを外してください。
								不要になったら履歴から取り消せます。
							</p>
						</div>
					)}
					<div className="flex flex-col gap-3">
						<Label htmlFor="register-photo">
							写真(最大{MAX_PHOTOS_PER_IMPORT_BATCH}枚)
						</Label>
						{photos.length > 0 && (
							<ul className="flex flex-wrap gap-3">
								{photos.map((p, index) => {
									const registeredPhoto = registeredPhotos.get(p.localId);
									const excluded = excludedPhotos.includes(p);
									return (
										<li key={p.localId} className="flex w-24 flex-col gap-1">
											<div className="relative h-24 w-24 rounded-md border border-border">
												<img
													src={p.previewUrl}
													alt={`写真${index + 1}`}
													className={cn(
														"h-full w-full rounded-md object-cover",
														// 外した写真は解析に使わないことが一目で分かるように薄くする
														excluded && "opacity-40",
													)}
													width={96}
													height={96}
												/>
												<span className="absolute left-1 top-1 rounded bg-foreground/80 px-1 py-0.5 text-[10px] font-medium leading-none text-background">
													{index + 1}枚目
												</span>
												{p.source === "rescan" && (
													// どれが元バッチの写真かが見えないと、足したつもりの
													// ページを撮り違えても気付けない(#428)
													<span className="absolute inset-x-0 bottom-0 rounded-b-md bg-foreground/70 py-0.5 text-center text-[10px] leading-none text-background">
														元の写真
													</span>
												)}
												<button
													type="button"
													aria-label={`写真${index + 1}を削除`}
													// 解析中は写真を触らせない。走っているのは投入した時点の
													// 写真なので、途中で増減すると結果と手元の写真がずれる。
													disabled={isAnalyzing}
													onClick={() => removePhoto(p.localId)}
													className={cn(
														"absolute right-1 top-1 rounded-full bg-foreground/70 p-1 text-background transition-colors hover:bg-foreground",
														TAP_TARGET_44,
													)}
												>
													<XIcon className="size-4" aria-hidden />
												</button>
												{registeredPhoto && (
													<span className="absolute inset-x-0 bottom-0 rounded-b-md bg-amber-900/80 py-0.5 text-center text-[10px] leading-none text-white">
														{excluded ? "除外中" : "登録済み"}
													</span>
												)}
											</div>
											{/*
											  写真ごとの日付(#712)。体験記録の日付はこの日付で決まるので、
											  違っていればここから直せる。日付なしは撮影日欄の日付を使う
											*/}
											<button
												type="button"
												disabled={isAnalyzing}
												aria-label={`写真${index + 1}の日付を変更(${
													p.takenOn ?? "日付なし"
												})`}
												onClick={() => setEditingDatePhotoId(p.localId)}
												className={cn(
													"inline-flex min-h-6 items-center gap-1 text-left text-[11px] leading-tight underline-offset-2 hover:underline disabled:opacity-50",
													!p.takenOn && "text-muted-foreground",
												)}
											>
												<CalendarIcon className="size-3 shrink-0" aria-hidden />
												{p.takenOn
													? formatShortCalendarDate(p.takenOn, today)
													: "日付なし"}
											</button>
											{registeredPhoto && (
												<>
													<p className="text-[11px] leading-tight text-amber-800 dark:text-amber-300">
														{registeredPhotoLabel(registeredPhoto)}
													</p>
													<button
														type="button"
														disabled={isAnalyzing}
														aria-pressed={!excluded}
														aria-label={`写真${index + 1}を${excluded ? "解析に含める" : "解析から外す"}`}
														onClick={() => toggleIncludeAnyway(p.localId)}
														className="text-left text-[11px] leading-tight underline underline-offset-2 disabled:opacity-50"
													>
														{excluded ? "解析に含める" : "外す"}
													</button>
												</>
											)}
										</li>
									);
								})}
							</ul>
						)}
						{excludedPhotos.length > 0 && (
							<p className="inline-flex items-start gap-1 text-sm text-amber-800 dark:text-amber-300">
								<CopyCheckIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
								<span>
									登録済みの写真{excludedPhotos.length}
									枚を解析から外しました(クレジットの見積にも含めていません)。
									同じ写真から記録し直す場合は、写真の下の「解析に含める」を押してください。
								</span>
							</p>
						)}
						{activeDates.length > 1 && (
							// 別の日の写真が混ざっている(#712)。黙って分けると、1回の登録で
							// 記録が日付ごとに増える理由が分からない
							<p className="inline-flex items-start gap-1 text-sm text-amber-800 dark:text-amber-300">
								<CalendarIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
								<span>
									別の日の写真が混ざっています(
									{activeDates
										.map((date) => formatShortCalendarDate(date, today))
										.join("・")}
									)。銘柄ごとに、写っていた写真の日付で記録します。日付が違う写真は、写真の下の日付から直せます。
								</span>
							</p>
						)}
						{checkingRegistered && (
							<p className="text-xs text-muted-foreground" aria-live="polite">
								登録済みの写真か確認しています…
							</p>
						)}
						{registeredCheckFailed && (
							<p className="text-xs text-muted-foreground">
								登録済みの写真かを確認できませんでした。選んだ写真はすべて解析に使います。
							</p>
						)}
						<Input
							id="register-photo"
							type="file"
							accept={PHOTO_ACCEPT_ATTR}
							multiple
							onChange={(e) => void handleFileChange(e)}
							disabled={
								isAnalyzing || photos.length >= MAX_PHOTOS_PER_IMPORT_BATCH
							}
							className="max-w-xs"
						/>
						<p className="text-xs text-muted-foreground">
							{rescan
								? "撮り忘れたページや棚の続きを足せます。"
								: "ワインのエチケット(ラベル)や、レストランのワインリスト・ショップの棚を撮った写真を選んでください。"}
							{PHOTO_FORMATS_LABEL_JA}、各{MAX_PHOTO_SIZE_LABEL}まで。
							同じワインが複数の写真に写っていても1件にまとめます。
							{/*
							  残り枚数は明示する。無言で disabled にすると「なぜ選べないのか」が
							  分からない——再解析では元バッチの写真で既に枠が埋まっていることがある(#428)
							*/}
							{remainingSlots > 0
								? `あと${remainingSlots}枚まで追加できます。`
								: `写真は最大${MAX_PHOTOS_PER_IMPORT_BATCH}枚までです。追加するには、どれかを外してください。`}
						</p>
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="register-place">写真の場所(任意)</Label>
						<Select value={placeChoice} onValueChange={setPlaceChoice}>
							<SelectTrigger id="register-place" className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={NO_PLACE}>指定しない</SelectItem>
								<SelectItem value={NEW_PLACE}>新しい場所を追加…</SelectItem>
								{places.map((place) => (
									<SelectItem key={place.id} value={place.id}>
										{place.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						{placeChoice === NEW_PLACE && (
							<>
								<Input
									aria-label="新しい場所の名前"
									value={newPlaceName}
									onChange={(e) => setNewPlaceName(e.target.value)}
									placeholder="例: ビストロ・ド・パリ 渋谷店"
									maxLength={100}
									aria-invalid={duplicatePlaceName || undefined}
									className="mt-2"
								/>
								{duplicatePlaceName && (
									<p className="text-sm text-destructive">
										{duplicatePlaceNameMessage(newPlaceName.trim())}
									</p>
								)}
							</>
						)}
					</div>

					<div className="flex flex-col gap-1.5">
						<Label htmlFor="register-seen-on">撮影日</Label>
						<Input
							id="register-seen-on"
							type="date"
							value={seenOn}
							onChange={(e) => setSeenOn(e.target.value)}
							aria-describedby="register-seen-on-hint"
							className="max-w-xs"
						/>
						<p
							id="register-seen-on-hint"
							className="text-xs text-muted-foreground"
						>
							撮影日が分からない写真(スクリーンショットなど)の日付に使います。撮影日が分かる写真は、写真ごとの日付で記録します。
						</p>
					</div>

					<LiveRegion tone="alert" className="empty:-mt-6">
						{error && <p className="text-sm text-destructive">{error}</p>}
					</LiveRegion>

					<div className="flex flex-col gap-1">
						<div className="flex flex-wrap items-center gap-2">
							{/*
							  解析結果は「写真の選択に戻る」でも捨てないので、いつでも見に戻れる。
							  結果があるときはこちらが本筋なので、解析ボタンより前・主ボタンで出す。
							*/}
							{cards && (
								<Button
									type="button"
									onClick={() => {
										setError("");
										setStep("review");
									}}
								>
									<ListChecksIcon className="size-4" aria-hidden />
									解析結果を見る({cards.length}件)
								</Button>
							)}
							<Button
								type="button"
								variant={cards ? "outline" : "default"}
								disabled={analyzeBlocked !== null}
								onClick={() => {
									setError("");
									// 完了時に「この写真は解析済み」と覚えるための控え。
									analyzingPhotoKeyRef.current = photoKey;
									// 解析に使う写真と、その時点の日付の控え(#712)
									analyzingPhotosRef.current = activePhotos.map((p) => ({
										localId: p.localId,
										takenOn: p.takenOn,
									}));
									analyze();
								}}
							>
								<SparklesIcon className="size-4" aria-hidden />
								{isAnalyzing
									? "解析中…"
									: analyzedPhotoKey !== null
										? "写真を解析し直す"
										: "写真を解析する"}
							</Button>
							{/*
							  写真を使わずに全部自分で書きたい場合の逃げ道。選択済みの写真は
							  そのまま記録フォームへ添付するので、選び直しは要らない。
							*/}
							<Button
								type="button"
								variant="ghost"
								disabled={isAnalyzing}
								onClick={() => {
									const dates = activePhotos.map((p) => p.takenOn);
									const encounter = encounterHandoff(dates);
									onSwitchToManual({
										...takePhotosForEntry(
											activePhotos.map((p) => p.file),
											dates,
										),
										reason: "manual_choice",
										...(encounter ? { encounter } : {}),
									});
								}}
							>
								<PencilIcon className="size-4" aria-hidden />
								手動で入力
							</Button>
						</div>
						{isAnalyzing && (
							// 解析はジョブ経路(#474)。投入が返った時点でサーバに予約と写真が
							// 載っているので、ここから先は離れてよいことを明示する。
							<p className="text-sm" aria-live="polite">
								解析には1〜3分ほどかかります。完了したらこの画面が解析結果に切り替わります。完了までこのページを離れても構いません(マイセラーから結果を受け取れます)。
							</p>
						)}
						{isAnalyzing && jobError && (
							// 状態を引けない間もボタンは開けない(二重投入のほうが高くつく)。
							// 完了はバッジからも受け取れるので、詰みではないことを伝える。
							<p className="text-sm text-muted-foreground">
								解析状況を取得できませんでした(再試行しています)。完了した結果はマイセラーからも受け取れます。
							</p>
						)}
						{analyzeBlocked === "already_analyzed" && (
							// なぜ押せないのかを言わずに disabled にしない。同じ写真の解析は
							// クレジットを払って同じ結果を得るだけなので、行き先を示して止める。
							<p className="text-sm text-muted-foreground">
								この写真は解析済みです。
								{cards
									? "「解析結果を見る」から続けるか、"
									: "同じ写真を解析し直しても結果は変わりません。"}
								写真を追加・削除すると解析し直せます。
							</p>
						)}
						<p className="text-xs text-muted-foreground">
							AIが写真からワインを読み取ります。
							{activePhotos.length > 0
								? `この${activePhotos.length}枚の解析で最大${requiredCredits}クレジット`
								: `写真1枚で最大${creditsForPhotos(route, 1)}クレジット、以降1枚ごとに+${
										creditsForPhotos(route, 2) - creditsForPhotos(route, 1)
									}クレジット`}
							を消費します
							{balance !== null && `(残高 ${balance})`}。
						</p>
						{insufficientCredits ? (
							<p className="text-xs text-destructive">
								クレジットが足りません。
								{canFixByFewerPhotos
									? "写真の枚数を減らすと解析できます。"
									: `この機能には最低${creditsForPhotos(route, 1)}クレジットが必要です。翌月の付与をお待ちいただくか、プレミアムプランをご検討ください。`}
								<Link to="/pricing" className="ml-1 underline">
									プレミアムプランを見る
								</Link>
							</p>
						) : (
							<>
								<p className="text-xs text-muted-foreground">
									{/*
									  所要時間はプレビュー実測で 87秒〜5分(web検索での裏取りを挟むぶん
									  振れる)。以前の「30秒ほど」「最大で数分・画面を閉じないでください」は
									  どちらも実態と合っていない。
									*/}
									解析には1〜3分ほどかかります。完了すると解析結果の画面に切り替わります。
								</p>
								{/*
								  単一ワインと判定したときは記録フォームへ自動で切り替わる(#416)。
								  **2回目の解析は走らない**——#474 で一括抽出にも web検索での裏取りが
								  乗り、「解析を2回する」住み分けをやめたため。以前の文言は追加クレジットの
								  消費を予告していたが、実際には消費しない(#493)。
								*/}
								<p className="text-xs text-muted-foreground">
									1本のワインのエチケットだけが写っていた場合は、そのまま記録フォームに切り替えて、読み取った内容を入力しておきます(追加のクレジットは消費しません)。
								</p>
							</>
						)}
					</div>
				</div>
			) : (
				<div className="flex flex-col gap-4">
					{summary && (
						<div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
							<p>
								{summary.detected}銘柄を検出しました
								{summary.mergedDuplicates > 0 &&
									`(重複${summary.mergedDuplicates}件を統合`}
								{summary.mergedDuplicates > 0 &&
									summary.matchedExisting > 0 &&
									"・"}
								{summary.mergedDuplicates === 0 &&
									summary.matchedExisting > 0 &&
									"("}
								{summary.matchedExisting > 0 &&
									`既存セラーと${summary.matchedExisting}件一致`}
								{(summary.mergedDuplicates > 0 ||
									summary.matchedExisting > 0) &&
									")"}
							</p>
							{excludedAsRecorded > 0 && (
								<p className="mt-1">
									うち{excludedAsRecorded}
									件は、同じ日にすでに記録済みのため登録の対象から外しています(チェックを入れると登録できます)。
								</p>
							)}
							{summary.truncated && (
								<p className="mt-1 text-destructive">
									銘柄が多すぎて、すべてを読み取れなかった可能性があります。写真を分けて解析し直すと残りを登録できます。
								</p>
							)}
						</div>
					)}

					{cards.map((card) => (
						<ImportCandidateCard
							key={card.localId}
							card={card}
							// カードの利用画像サムネイル(IMPL-5/#612)に使う。解析に渡した順の
							// プレビューで、カードの photoIndexes と同じ並び。
							// 受け取って開いた回はジョブの写真（サーバ保存）を使う——手元に
							// File が無いため（手元プレビューは空）。web 画像は URL 参照なので
							// 従来どおり出る。
							photoPreviews={photoPreviews}
							alreadyRecordedLabel={recordedLabelFor(card)}
							onChange={(patch) => updateCard(card.localId, patch)}
							onChangeValues={(patch: Partial<DrunkWineFieldsValue>) =>
								setCards(
									(prev) =>
										prev?.map((c) =>
											c.localId === card.localId
												? // 銘柄を編集したら既存一致は外す(表示と実際の動作を一致させる)
													detachExisting({
														...c,
														values: { ...c.values, ...patch },
													})
												: c,
										) ?? null,
								)
							}
						/>
					))}

					<LiveRegion tone="alert" className="empty:-mt-4">
						{error && <p className="text-sm text-destructive">{error}</p>}
					</LiveRegion>

					<div className="sticky bottom-0 flex flex-col gap-1 border-t border-border bg-background py-4">
						{selection && (
							<p className="text-sm text-muted-foreground">
								{selection.selected}件を登録します(新規{selection.create}
								件・既存へ追加
								{selection.attach}件
								{selection.drunk > 0 && `・飲んだ記録${selection.drunk}件`})
							</p>
						)}
						<div className="flex gap-2">
							<Button
								type="button"
								disabled={isRegistering || !!validation}
								onClick={() => {
									setError("");
									register();
								}}
							>
								{isRegistering
									? "登録中…"
									: registered
										? "写真の保存を再試行"
										: "マイセラーに登録する"}
							</Button>
							{registered ? (
								<>
									{/* 記録は登録済みなので、写真を諦めて先に進む逃げ道を必ず残す */}
									<Button
										type="button"
										variant="ghost"
										disabled={isRegistering}
										onClick={() => void goToCellar()}
									>
										写真なしで完了する
									</Button>
									{/* 記録(銘柄・目撃記録)は既にできているので、写真の成否に関わらずここから取り消せる */}
									<Button
										type="button"
										variant="ghost"
										disabled={isRegistering}
										onClick={() => setUndoOpen(true)}
									>
										この登録を取り消す
									</Button>
								</>
							) : (
								<Button
									type="button"
									variant="ghost"
									disabled={isRegistering}
									onClick={() => {
										// **解析結果は捨てない**。捨てると、戻った先で同じ写真の
										// 解析ボタンがそのまま押せて、同じ結果にクレジットを
										// もう一度払える(それがこの導線の元の姿だった)。
										setError("");
										setStep("photos");
									}}
								>
									写真の選択に戻る
								</Button>
							)}
						</div>
						{validation && (
							<p className="text-xs text-destructive">{validation}</p>
						)}
					</div>
				</div>
			)}

			<PhotoDateDialog
				photo={photos.find((p) => p.localId === editingDatePhotoId) ?? null}
				photoNumber={
					photos.findIndex((p) => p.localId === editingDatePhotoId) + 1
				}
				fallbackDate={seenOn}
				onChange={setPhotoDate}
				onClose={() => setEditingDatePhotoId(null)}
			/>

			<InsufficientCreditsDialog
				open={showInsufficient}
				onOpenChange={setShowInsufficient}
			/>

			<Dialog open={undoOpen} onOpenChange={setUndoOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>この登録を取り消しますか?</DialogTitle>
						<DialogDescription>
							{registered
								? `今回新規作成した${registered.createdCount}件の銘柄と、既存の銘柄に追加した目撃記録を取り消します。写真も削除されます。この操作は取り消せません。`
								: "この操作は取り消せません。"}
						</DialogDescription>
					</DialogHeader>
					{undoError && <p className="text-sm text-destructive">{undoError}</p>}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={isUndoing}
							onClick={() => setUndoOpen(false)}
						>
							キャンセル
						</Button>
						<Button
							type="button"
							variant="destructive"
							disabled={isUndoing}
							onClick={() => undoBatch()}
						>
							{isUndoing ? "取り消し中…" : "取り消す"}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{/*
			  解析はクレジットを消費しているので、レビュー中の離脱は必ず警告する(#238)。
			  記録フォームを表示している間(active=false)は、フォーム側のガードが同じ離脱を
			  押さえるので黙る——両方が useBlocker を張ると確認ダイアログが2回出る。
			*/}
			<UnsavedChangesGuard
				shouldBlock={() => active && !doneRef.current && cards !== null}
			/>
		</>
	);
}

/**
 * 登録完了画面(Issue #363 案A)。記録+写真の保存まで終わった直後だけ出す。
 * 「間違った写真をアップロードしてしまった」に対応するため、マイセラーへ進む前に
 * その場で取り消せる導線をここに置く(バッチ一覧・エントリ詳細からの恒常的な
 * 取り消し導線は設けない。実装プランのスコープ決定を参照)。
 */
function ImportCompletionScreen({
	registered,
	rescanned,
	onUndo,
	onProceed,
}: {
	registered: Awaited<ReturnType<typeof bulkRegisterFromScan>>;
	/** 履歴からの再解析だったか(#427)。元バッチの後始末を案内するために要る。 */
	rescanned: boolean;
	onUndo: () => void;
	onProceed: () => void;
}) {
	return (
		<div className="flex flex-col gap-6">
			<div className="rounded-lg border border-border bg-muted/40 p-4 text-sm">
				<p>登録が完了しました。</p>
				<p className="mt-1 text-muted-foreground">
					新規{registered.createdCount}件・既存へ追加{registered.matchedCount}
					件(体験記録{registered.encounterCount}件
					{registered.drankCount > 0 &&
						`・うち飲んだ記録${registered.drankCount}件`}
					)
				</p>
				{rescanned && (
					// 元バッチは黙って残る。放置すると同じ機会の登録が二重に見えるので、
					// 「取り消す」は取り消し導線が既にある履歴側に任せて場所だけ示す。
					<p className="mt-2 text-muted-foreground">
						やり直す前の登録はそのまま残っています。不要なら
						<Link to="/cellar/import/history" className="mx-1 underline">
							一括登録の履歴
						</Link>
						から取り消せます。
					</p>
				)}
			</div>
			<div className="flex gap-2">
				<Button type="button" onClick={onProceed}>
					マイセラーへ
				</Button>
				<Button type="button" variant="ghost" onClick={onUndo}>
					この登録を取り消す
				</Button>
			</div>
		</div>
	);
}

/**
 * 写真1枚の日付を直すダイアログ(#712)。体験記録の日付はこの日付で決まる。
 * 日付を消すと「日付なし」になり、撮影日欄の日付を使う。
 */
function PhotoDateDialog({
	photo,
	photoNumber,
	fallbackDate,
	onChange,
	onClose,
}: {
	photo: { localId: string; takenOn: string | null; previewUrl: string } | null;
	photoNumber: number;
	/** 日付なしのときに使う撮影日欄の日付 */
	fallbackDate: string;
	onChange: (localId: string, takenOn: string | null) => void;
	onClose: () => void;
}) {
	return (
		<Dialog open={photo !== null} onOpenChange={(open) => !open && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>写真{photoNumber}の日付</DialogTitle>
					<DialogDescription>
						この写真に写っていたワインは、この日付で記録します。
					</DialogDescription>
				</DialogHeader>
				{photo && (
					<div className="flex items-start gap-3">
						<img
							src={photo.previewUrl}
							alt={`写真${photoNumber}`}
							className="h-20 w-20 shrink-0 rounded-md border border-border object-cover"
							width={80}
							height={80}
						/>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="photo-date-input">日付</Label>
							<Input
								id="photo-date-input"
								type="date"
								value={photo.takenOn ?? ""}
								onChange={(e) =>
									onChange(photo.localId, e.target.value || null)
								}
								className="max-w-xs"
							/>
							<p className="text-xs text-muted-foreground">
								{photo.takenOn
									? "消すと撮影日欄の日付を使います。"
									: `日付なし: 撮影日欄の日付${
											fallbackDate ? `(${fallbackDate})` : ""
										}を使います。`}
							</p>
						</div>
					</div>
				)}
				<DialogFooter>
					{photo?.takenOn && (
						<Button
							type="button"
							variant="ghost"
							onClick={() => onChange(photo.localId, null)}
						>
							日付を消す
						</Button>
					)}
					<Button type="button" onClick={onClose}>
						閉じる
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

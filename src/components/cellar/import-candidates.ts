import {
	buildCreateInput,
	buildTastingInput,
	type DrunkWineFieldsValue,
	EMPTY_TASTING_DRAFT,
	toFormState,
	type WineTastingDraft,
} from "#/components/cellar/drunk-wine-payload";
import type {
	PhotoKind,
	WineListCandidate,
} from "#/lib/ai/wine-list-extraction";
import {
	alreadyRecordedLabel,
	type EncounterDay,
	type EncounterDaysByWine,
	findSameDayEncounter,
	formatShortCalendarDate,
} from "#/lib/drunk-wine/already-recorded";
import {
	normalizePhotoBoxEntries,
	type PhotoBox,
	type PhotoBoxEntry,
	photoBoxForIndex,
	setPhotoBoxForIndex,
} from "#/lib/drunk-wine/photo-box";
import type { WineStatus } from "#/lib/drunk-wine/status";
import {
	encounterDatesForPhotos,
	type PhotoDates,
} from "#/lib/import-batch/photo-dates";
import type { BulkRegisterFromScanInput } from "#/lib/import-batch/schema";

// 一括登録のレビュー画面(/cellar/import の Step 2)の状態と送信ペイロードの変換。
// 画面本体は server fn 経由で cloudflare:workers に到達するため unit テストできない
// ので、変換だけを純関数として切り出す(drunk-wine-payload.ts と同じ方針)。
//
// **銘柄の入力仕様は DrunkWineFields / drunk-wine-payload の SSOT を再利用する**。
// カードごとにフォームを別実装すると、MCP App のフォームで起きた「photo_urls 対応
// 漏れ」(#185)と同じドリフトが、今度は一括登録の経路で再演する。

/** 見かけただけのワインの既定ステータス。一括登録の主要ケース(Issue #358)。 */
const IMPORT_DEFAULT_STATUS: WineStatus = "spotted";

/** レビュー画面のカード1件ぶんの状態。 */
export interface ImportCardState {
	/** React の key / 入力欄の id 接頭辞。候補の並び順から採番する */
	localId: string;
	/** 登録するか(既定 ON) */
	selected: boolean;
	/** 銘柄の入力値。DrunkWineFields がそのまま扱える形 */
	values: DrunkWineFieldsValue;
	/** 「飲んだ」トグル。ON なら飲用記録を同時に作る */
	drunk: boolean;
	tasting: WineTastingDraft;
	/** その店での売値(円)。銘柄ではなく目撃記録に保存する */
	sightingPrice: string;
	/**
	 * 参考サイトの一覧(IMPL-3)。解析結果の表示用で、フォームへは流し込まない。
	 * カードの展開部で共通コンポーネント(`ReferenceLinksList`)から出す。
	 */
	referenceLinks?: WineListCandidate["referenceLinks"];
	/** 複数ソースの価格一覧(IMPL-3)。同上(`PriceList` から出す)。 */
	prices?: WineListCandidate["prices"];
	/** この銘柄が写っていた写真の番号(0始まり・表示用) */
	photoIndexes: number[];
	/**
	 * 銘柄の写真に使う「適切な写真」の番号(#473)。バッチ写真のうち、その1本だけを
	 * 写しているもの。あればこれを目撃記録の写真番号にも使い、web からは取りに行かない。
	 */
	bottlePhotoIndex?: number;
	/** web から取り込む銘柄写真のURL(#473)。`bottlePhotoIndex` があるときは持たない。 */
	imageUrl?: string;
	/** 取り込む画像と実物のズレの説明(#473)。取り込めたときだけコメントへ追記される。 */
	imageNote?: string;
	/**
	 * 銘柄写真の由来(IMPL-4)。レビューカードが WEB の overlay を出すかの材料。
	 * 候補の `photoKind` を写すだけにする(ここで有無判定を書き直さない。
	 * 判定は `photoKindForPhotoHints` が唯一の入口)。
	 */
	photoKind: PhotoKind;
	/** 既存セラーの同一銘柄。ある場合は新規作成せず目撃記録だけを足す */
	existing?: WineListCandidate["existing"];
	/**
	 * 写真ごとの、この銘柄があった枠(#693)。解析が Jev で求めた値で始まり、
	 * タップダイアログの枠エディタで直せる。登録時に目撃記録へ送る(銘柄写真の
	 * 複製がここから枠を写す)。
	 */
	photoBoxes: PhotoBoxEntry[];
	/**
	 * タップダイアログで選んだ「代表画像」の上書き。未指定なら自動選択
	 * (`displayPhotoForImportCard` の既存規則)。**表示専用**で、登録ペイロード
	 * (`buildBulkRegisterInput` の目撃写真番号)には影響しない——「選択すると
	 * サムネイルに利用される」のはレビューカードの表示の話で、登録する写真の
	 * 組み立ては変えない。
	 */
	primaryPhoto?: PrimaryPhotoSelection;
	/**
	 * 「同じ日に記録済み」で**自動的に**選択を外したか(#706)。利用者がチェックを
	 * 触ったら false になる(`patchImportCard`)。undefined は誰も触っていない状態。撮影日を変えて記録済みでなくなったとき、
	 * 自動で外したカードだけを選択に戻すための印——利用者が自分で外したカードまで
	 * 勝手に戻さない。
	 */
	autoDeselected?: boolean;
}

/**
 * レビューカードの代表画像の指し示し方。ダイアログの一覧とサムネイルの選択が
 * 共有する。`previewIndex` はバッチ写真の通し番号(`photoPreviews` の index)。
 */
export type PrimaryPhotoSelection =
	| { kind: "preview"; previewIndex: number }
	| { kind: "web" };

/**
 * 解析の自動入力候補をフォームの入力値へ変換する。
 *
 * 一括登録のレビューカードと、単一ワインと判定されたときの「ワインを記録」への
 * 引き継ぎ(#416)が共有する。**産地を「最も細かい1つだけ」へ畳む規則をここに
 * 一本化する**のが要点で、経路ごとに書くと片方だけ aopId と countryId を同時に
 * 持つフォーム状態を作ってしまう。
 *
 * @param status 既定のステータス。経路ごとに違う(一括=見かけた / 単体=フォームの既定)
 */
export function valuesFromSuggestions(
	suggestions: WineListCandidate["suggestions"],
	status: WineStatus,
): DrunkWineFieldsValue {
	return {
		name: suggestions.name ?? "",
		status,
		vintage: suggestions.vintage != null ? String(suggestions.vintage) : "",
		producer: suggestions.producer ?? "",
		aopId: suggestions.aopId,
		regionId: suggestions.aopId ? undefined : suggestions.regionId,
		countryId:
			suggestions.aopId || suggestions.regionId
				? undefined
				: suggestions.countryId,
		grapeVarietyIds: suggestions.grapeVarietyIds ?? [],
		// 解析が付けたコメント(#471)。一括登録では生産者の説明だけが載る
		note: suggestions.note ?? "",
	};
}

/**
 * 解析結果の候補をカードの初期状態にする。
 *
 * - ステータスの既定は「見かけた」。写真に写っているワインのほとんどは
 *   飲んでも所有もしていない、というのがこの機能の前提(Issue #358)
 * - 解析で読み取った価格は**目撃記録側**へ入れる。銘柄の price は「そのワインの
 *   値段」だが、リストに載っているのは「その店での売値」で、店ごとに違うため
 * - 既存一致のカードも編集可能な values を持つ。ユーザが名前やヴィンテージを
 *   直せば別の銘柄になるので、そのときは既存一致を外す(detachExisting)
 */
export function buildImportCards(
	candidates: WineListCandidate[],
): ImportCardState[] {
	return candidates.map((candidate, index) => ({
		localId: `c${index}`,
		selected: true,
		// リスト記載の価格は目撃記録側(sightingPrice)へ入れる。銘柄に価格欄は
		// もう無い(#570)
		values: valuesFromSuggestions(candidate.suggestions, IMPORT_DEFAULT_STATUS),
		drunk: false,
		tasting: EMPTY_TASTING_DRAFT,
		sightingPrice: candidate.price != null ? String(candidate.price) : "",
		photoIndexes: candidate.photoIndexes,
		// 参考サイト・価格(IMPL-3)は表示用にそのまま持ち回る(フォームには流し込まない)。
		...(candidate.referenceLinks?.length
			? { referenceLinks: candidate.referenceLinks }
			: {}),
		...(candidate.prices?.length ? { prices: candidate.prices } : {}),
		// 写真の手当て(#473)は解析の判断をそのまま持ち回る。カード上で編集はさせない
		// (「どの写真がこの1本を写しているか」は写真を見ないと決められず、レビュー画面の
		// 目的=銘柄の内容の確認から外れる)。
		...(candidate.bottlePhotoIndex !== undefined
			? { bottlePhotoIndex: candidate.bottlePhotoIndex }
			: {}),
		...(candidate.imageUrl ? { imageUrl: candidate.imageUrl } : {}),
		...(candidate.imageNote ? { imageNote: candidate.imageNote } : {}),
		// 由来は候補の判定をそのまま写す(判定の入口は `photoKindForPhotoHints` の
		// 1箇所。ここで有無判定を書き直すと表示と登録で食い違う)。
		photoKind: candidate.photoKind,
		existing: candidate.existing,
		// 枠(#693)はジョブ結果の JSON から来るので、形を信用せず正規化してから持つ。
		photoBoxes: normalizePhotoBoxEntries(candidate.photoBoxes),
	}));
}

/**
 * レビューカードに表示する「利用画像」(IMPL-5)。**登録時に実際に使われる画像と
 * 一致させる**のが要点で、選ぶ規則をここに一本化する:
 *
 * - 新規作成する web 由来の銘柄だけが web 画像を取り込む(IMPL-4 と同じ条件。
 *   既存一致のカードは目撃記録を足すだけで web 画像を取り込まないので、
 *   imageUrl を持っていても web 画像は出さない)
 * - それ以外は手元のバッチ写真から1枚を自動選択する。番号の決め方は
 *   `buildBulkRegisterInput` の目撃記録の写真番号
 *   (`bottlePhotoIndex ?? photoIndexes[0]`)と**同じ**にする——表示と登録で
 *   違う写真を指すと「この写真で登録される」という表示が嘘になる
 *
 * `photoPreviews` は解析に渡した順のプレビューURL(受け取って開いた回は手元に
 * 写真が無いので空)。該当のプレビューが無ければ null(サムネイルを出さない)。
 */
export interface ImportCardDisplayPhoto {
	/** 表示する画像のURL(blobプレビューまたは web 画像URL) */
	src: string;
	/** WEB由来なら overlay を出す(IMPL-4) */
	isWebPhoto: boolean;
	/** 写真の中のこの銘柄の枠(#693)。web 画像・枠の無い写真は null */
	box: PhotoBox | null;
}

/**
 * レビュー画面のカードへ渡すプレビューURLの一覧(#612)。**選ぶ規則の唯一の
 * 入口**——手元に写真がある回は手元のプレビュー(blob)を優先し、空のとき
 * （受け取って開いた回）だけジョブの写真（サーバ保存）の表示URLを使う。
 * 受け取った後にこの画面で解析し直した回は、候補の写真番号が新しく選んだ写真を
 * 指しているため手元を優先する（登録時の `photoCount` の優先と同じ考え）。
 */
export function resolveReviewPhotoPreviews(
	localPreviews: readonly string[],
	jobPhotoUrls?: readonly string[],
): readonly string[] {
	return localPreviews.length > 0 ? localPreviews : (jobPhotoUrls ?? []);
}

export function displayPhotoForImportCard(
	card: Pick<
		ImportCardState,
		| "photoKind"
		| "imageUrl"
		| "bottlePhotoIndex"
		| "photoIndexes"
		| "existing"
		| "primaryPhoto"
		| "photoBoxes"
	>,
	photoPreviews: readonly string[],
): ImportCardDisplayPhoto | null {
	const selection = resolvePhotoSelection(card, photoPreviews);
	if (!selection) return null;
	if (selection.kind === "web") {
		// resolve が web を返すのは取り込めるカードだけなので imageUrl はある
		return { src: card.imageUrl as string, isWebPhoto: true, box: null };
	}
	return {
		src: photoPreviews[selection.previewIndex] as string,
		isWebPhoto: false,
		box: photoBoxForIndex(card.photoBoxes, selection.previewIndex),
	};
}

/**
 * web 画像を取り込めるカードか(IMPL-4 と同じ条件)。既存一致のカードは目撃記録
 * を足すだけで web 画像を取り込まないので、表示と一覧の両方でこの1箇所を見る。
 */
function canShowWebPhoto(
	card: Pick<ImportCardState, "photoKind" | "imageUrl" | "existing">,
): boolean {
	return !card.existing && card.photoKind === "web" && !!card.imageUrl;
}

/**
 * カードの代表画像を `PrimaryPhotoSelection` として解く。**選ぶ規則の唯一の
 * 入口**——サムネイル(`displayPhotoForImportCard`)とダイアログの初期位置・
 * 代表表示(`dialogIndexForDisplayPhoto`)が共有する。無効な上書き(範囲外の番号・
 * 取り込めない web)は黙って自動選択へ落とす(サムネイルを出さない理由にしない)。
 */
function resolvePhotoSelection(
	card: Pick<
		ImportCardState,
		| "photoKind"
		| "imageUrl"
		| "bottlePhotoIndex"
		| "photoIndexes"
		| "existing"
		| "primaryPhoto"
	>,
	photoPreviews: readonly string[],
): PrimaryPhotoSelection | null {
	const canShowWeb = canShowWebPhoto(card);
	const selection = card.primaryPhoto;
	if (selection?.kind === "web") {
		if (canShowWeb) return selection;
	} else if (selection) {
		if (photoPreviews[selection.previewIndex]) return selection;
	}
	if (canShowWeb) return { kind: "web" };
	const index = card.bottlePhotoIndex ?? card.photoIndexes[0];
	return index != null && photoPreviews[index]
		? { kind: "preview", previewIndex: index }
		: null;
}

/** カードのタップダイアログに出す関連写真1件。 */
export interface ImportCardDialogPhoto {
	src: string;
	isWebPhoto: boolean;
	/** この写真を代表に選んだときにカードへ載せる値 */
	selection: PrimaryPhotoSelection;
	/** 写真の中のこの銘柄の枠(#693)。web 画像・枠の無い写真は null */
	box: PhotoBox | null;
}

/**
 * カードのタップダイアログに出す関連写真の一覧。順序は固定: web 画像(出す
 * カードだけ) → `bottlePhotoIndex` → `photoIndexes` 順(重複除去)。プレビュー
 * の無い番号は落とす(受け取って開いた回は手元写真が出ない)。**現在のサムネイル
 * (`displayPhotoForImportCard` の結果)は必ず含まれる**——ダイアログの初期位置
 * が指す先が無いと切り替えの起点がずれるため。
 */
export function photosForImportCardDialog(
	card: Pick<
		ImportCardState,
		| "photoKind"
		| "imageUrl"
		| "bottlePhotoIndex"
		| "photoIndexes"
		| "existing"
		| "photoBoxes"
	>,
	photoPreviews: readonly string[],
): ImportCardDialogPhoto[] {
	const list: ImportCardDialogPhoto[] = [];
	if (canShowWebPhoto(card) && card.imageUrl) {
		list.push({
			src: card.imageUrl,
			isWebPhoto: true,
			selection: { kind: "web" },
			box: null,
		});
	}
	const seen = new Set<number>();
	const pushPreview = (previewIndex: number) => {
		if (seen.has(previewIndex)) return;
		seen.add(previewIndex);
		const src = photoPreviews[previewIndex];
		if (src) {
			list.push({
				src,
				isWebPhoto: false,
				selection: { kind: "preview", previewIndex },
				box: photoBoxForIndex(card.photoBoxes, previewIndex),
			});
		}
	};
	if (card.bottlePhotoIndex !== undefined) {
		pushPreview(card.bottlePhotoIndex);
	}
	for (const previewIndex of card.photoIndexes) {
		pushPreview(previewIndex);
	}
	return list;
}

/**
 * ダイアログを開く位置(= 現在のサムネイルの位置)。一覧に無いときは先頭。
 */
export function dialogIndexForDisplayPhoto(
	card: Pick<
		ImportCardState,
		| "photoKind"
		| "imageUrl"
		| "bottlePhotoIndex"
		| "photoIndexes"
		| "existing"
		| "primaryPhoto"
		| "photoBoxes"
	>,
	photoPreviews: readonly string[],
): number {
	const selection = resolvePhotoSelection(card, photoPreviews);
	const list = photosForImportCardDialog(card, photoPreviews);
	const index = selection
		? list.findIndex((photo) =>
				selection.kind === "web"
					? photo.selection.kind === "web"
					: photo.selection.kind === "preview" &&
						photo.selection.previewIndex === selection.previewIndex,
			)
		: -1;
	return index >= 0 ? index : 0;
}

/**
 * ダイアログの位置を「代表画像として選択」の値に戻す。一覧に無い位置は null
 * (押せないボタンにしない——呼び出し側が無視する)。
 */
export function primarySelectionForDialogIndex(
	card: Pick<
		ImportCardState,
		| "photoKind"
		| "imageUrl"
		| "bottlePhotoIndex"
		| "photoIndexes"
		| "existing"
		| "photoBoxes"
	>,
	photoPreviews: readonly string[],
	dialogIndex: number,
): PrimaryPhotoSelection | null {
	return (
		photosForImportCardDialog(card, photoPreviews)[dialogIndex]?.selection ??
		null
	);
}

/**
 * ダイアログの位置の写真の枠を差し替えた `photoBoxes` を返す(#693)。web 画像・
 * 一覧に無い位置は枠を持てないので null(呼び出し側は無視する)。
 */
export function photoBoxesForDialogEdit(
	card: Pick<
		ImportCardState,
		| "photoKind"
		| "imageUrl"
		| "bottlePhotoIndex"
		| "photoIndexes"
		| "existing"
		| "photoBoxes"
	>,
	photoPreviews: readonly string[],
	dialogIndex: number,
	box: PhotoBox | null,
): PhotoBoxEntry[] | null {
	const selection = primarySelectionForDialogIndex(
		card,
		photoPreviews,
		dialogIndex,
	);
	if (selection?.kind !== "preview") return null;
	return setPhotoBoxForIndex(card.photoBoxes, selection.previewIndex, box);
}

/**
 * 既存一致を外す(新規作成に切り替える)。ユーザが銘柄の内容を編集したときに使う:
 * 「既存の『シャブリ 2020』に目撃を追加」と表示したまま名前を書き換えられると、
 * 画面の表示と実際に起きること(既存エントリは変更されない)が食い違う。
 */
export function detachExisting(card: ImportCardState): ImportCardState {
	return card.existing ? { ...card, existing: undefined } : card;
}

/**
 * カードへの変更を当てる。**選択を利用者が触ったら自動除外の印を外す**(#706)——
 * 以後は撮影日を変えても、利用者の選んだ状態を上書きしない。
 */
export function patchImportCard(
	card: ImportCardState,
	patch: Partial<ImportCardState>,
): ImportCardState {
	return {
		...card,
		...patch,
		...("selected" in patch ? { autoDeselected: false } : {}),
	};
}

/** カードの銘柄について、作る体験記録の日付と、そのうち記録済みのもの(#706 / #712)。 */
export interface CardRecordedDays {
	/** このカードで作る体験記録の日付(昇順)。写真ごとの日付から決まる */
	dates: string[];
	/** そのうち同じ日に記録済みの日付と、その既存の記録(`dates` の順) */
	recorded: EncounterDay[];
}

/**
 * このカードの銘柄が、登録する日にもう記録済みか(#706)。既存一致のない(新規作成に
 * なる)カード・記録済みの日付が1つも無いカードは null。
 *
 * 登録する日は1つとは限らない(#712): 銘柄が別の日の写真に写っていれば日付ごとに
 * 記録を作るので、その日付それぞれで判定する。日付の決め方はサーバの分割と同じ
 * `encounterDatesForPhotos`、同じ日の判定は `findSameDayEncounter` に寄せる。
 */
export function recordedDaysForCard(
	card: ImportCardState,
	daysByWine: EncounterDaysByWine,
	seenOn: string | null,
	photoDates?: PhotoDates,
): CardRecordedDays | null {
	if (!card.existing) return null;
	const days = daysByWine[card.existing.id];
	const dates = encounterDatesForPhotos(
		registrationPhotoIndexes(card),
		photoDates,
		seenOn,
	);
	const recorded = dates.flatMap((date) => {
		const day = findSameDayEncounter(days, date);
		return day ? [day] : [];
	});
	return recorded.length > 0 ? { dates, recorded } : null;
}

/** 作る記録の日付がすべて記録済みか(= カードごと外す対象)。 */
export function isFullyRecorded(recorded: CardRecordedDays | null): boolean {
	return (
		recorded !== null && recorded.recorded.length === recorded.dates.length
	);
}

/**
 * 「12/3(◯◯店)に記録済み」の文言(#706)。一部の日付だけ記録済みなら、残りの日付の
 * 記録だけを足すことも添える(#712)。`today` はテスト用の差し替え口。
 */
export function recordedDaysLabel(
	recorded: CardRecordedDays,
	today: string,
): string {
	const label = recorded.recorded
		.map((day) => alreadyRecordedLabel(day, today))
		.join("・");
	if (isFullyRecorded(recorded)) return label;
	const recordedDates = new Set(recorded.recorded.map((d) => d.occurredOn));
	const rest = recorded.dates
		.filter((date) => !recordedDates.has(date))
		.map((date) => formatShortCalendarDate(date, today))
		.join("・");
	return `${label}。${rest}の記録だけ追加します`;
}

/**
 * 「同じ日に記録済み」のカードを既定で選択から外す(#706)。体験記録の日付が
 * 届いたとき・撮影日が変わったときに呼ぶ。
 *
 * - 記録済みで選択中のカード → 外して `autoDeselected` の印を付ける
 * - 自動で外したが記録済みでなくなったカード(撮影日を変えた・銘柄を編集して
 *   既存一致が外れた) → 選択に戻す
 * - 利用者が自分で選んだ/外したカード(印なし) → 触らない
 *
 * 変化が無ければ同じ配列を返す(effect からの setState で再描画を回さないため)。
 */
export function applyAlreadyRecordedDefaults(
	cards: ImportCardState[],
	daysByWine: EncounterDaysByWine,
	seenOn: string | null,
	photoDates?: PhotoDates,
): ImportCardState[] {
	let changed = false;
	const next = cards.map((card) => {
		// カードごと外すのは**作る記録の日付がすべて記録済み**のときだけ(#712)。
		// 一部だけなら選択は残し、記録済みの日付の記録だけを作らない(skipDates)。
		const recorded = isFullyRecorded(
			recordedDaysForCard(card, daysByWine, seenOn, photoDates),
		);
		// 印は3値: undefined = 誰も触っていない / true = 自動で外した /
		// false = 利用者が選択を触った(以後は利用者の判断を優先して触らない)。
		if (recorded && card.selected && card.autoDeselected === undefined) {
			changed = true;
			return { ...card, selected: false, autoDeselected: true };
		}
		if (!recorded && card.autoDeselected) {
			changed = true;
			return { ...card, selected: true, autoDeselected: undefined };
		}
		return card;
	});
	return changed ? next : cards;
}

/** レビュー画面のサマリ。 */
export interface ImportSelectionSummary {
	/** 登録対象(チェックON)の件数 */
	selected: number;
	/** うち新規作成する銘柄 */
	create: number;
	/** うち既存エントリへ目撃記録を足すもの */
	attach: number;
	/** うち飲用記録も作るもの */
	drunk: number;
}

export function summarizeImportCards(
	cards: ImportCardState[],
): ImportSelectionSummary {
	const selected = cards.filter((c) => c.selected);
	return {
		selected: selected.length,
		create: selected.filter((c) => !c.existing).length,
		attach: selected.filter((c) => !!c.existing).length,
		drunk: selected.filter((c) => c.drunk).length,
	};
}

/**
 * 送信できない状態なら理由を返す(送信ボタンの無効化と説明に使う)。
 * サーバ側の zod でも弾かれるが、確定前に画面で気づけるほうが手戻りが少ない。
 */
export function validateImportCards(cards: ImportCardState[]): string | null {
	const selected = cards.filter((c) => c.selected);
	if (selected.length === 0) return "登録するワインを1つ以上選んでください";
	if (selected.some((c) => !c.existing && !c.values.name.trim())) {
		return "名前が空のワインがあります(チェックを外すか名前を入れてください)";
	}
	return null;
}

/** 数値入力(文字列)を整数に寄せる。空・数値化できない値は undefined。 */
function toIntOrUndefined(value: string): number | undefined {
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	const n = Number.parseInt(trimmed, 10);
	return Number.isFinite(n) ? n : undefined;
}

/**
 * 登録時に目撃記録へ載せる写真番号の一覧(#574)。AIの画像-ワイン対応
 * (`photoIndexes`)に「その1本だけを写した写真」(`bottlePhotoIndex`)を足した
 * 和集合で、重複を潰して昇順に並べる(解析の `normalizePhotoIndexes` と同じ形)。
 * **表示の自動選択(`displayPhotoForImportCard`)とは別物**——あちらはサムネイルに
 * 出す代表1枚を決める規則で、こちらは登録する写真の集合を決める規則。
 */
export function registrationPhotoIndexes(
	card: Pick<ImportCardState, "bottlePhotoIndex" | "photoIndexes">,
): number[] {
	const out = new Set<number>(card.photoIndexes);
	if (card.bottlePhotoIndex !== undefined) out.add(card.bottlePhotoIndex);
	return [...out].sort((a, b) => a - b);
}

export interface ImportBatchMeta {
	/** 既存の場所を選んだ場合のID */
	placeId?: string;
	/** その場で作る場所の名前(placeId と排他) */
	newPlaceName?: string;
	seenOn?: string;
	/** 後段でアップロードする写真の枚数 */
	photoCount: number;
	/**
	 * 写真ごとの日付(#712)。`photoCount` と同じ長さで、日付の無い写真は null。
	 * 体験記録の日付をその銘柄が写っていた写真の日付で決めるのに使う。
	 */
	photoDates?: PhotoDates;
	/**
	 * 既存の銘柄の体験記録の日付(#706)。一部の日付だけ記録済みのカードは、
	 * その日付の記録を作らない(`skipDates`)。未指定なら除かない。
	 */
	encounterDays?: EncounterDaysByWine;
}

/**
 * カードで作らない記録の日付(#706 / #712)。**一部の日付だけ**記録済みなら、その
 * 日付を除く。すべて記録済みのカードは既定で選択から外れているので、それでも
 * 選ばれているなら利用者が登録すると決めたもの——除かずに全部作る。
 */
function skipDatesForCard(
	card: ImportCardState,
	meta: ImportBatchMeta,
): string[] {
	if (!meta.encounterDays) return [];
	const recorded = recordedDaysForCard(
		card,
		meta.encounterDays,
		meta.seenOn ?? null,
		meta.photoDates,
	);
	if (!recorded || isFullyRecorded(recorded)) return [];
	return recorded.recorded.map((day) => day.occurredOn);
}

/**
 * カード群とバッチ情報を server fn の入力へ変換する。チェックの外れたカードは
 * 落とす。銘柄の入力値は buildCreateInput(= フォームの送信規約の SSOT)を
 * 通して一括登録の item 形に合わせる。飲用記録はカード側の tasting から
 * item.tasting として別に載せる(銘柄側には載せない)。
 *
 * 写真番号は**そのワインが写っていた写真のすべて**を体験記録に持たせる(#574)。
 * 同じ銘柄が複数の写真に写っていても「その店で1回出会った」であって複数回の
 * 体験ではないため、写真ごとに体験記録を作ると encounterCount(何回出会ったか)が
 * 写真の枚数に引きずられて意味を失う——記録は1件のまま、参照する写真だけを複数にする。
 * ただし**写真の日付が違えば**サーバが日付ごとに記録を分ける(#712。実際に別の日に
 * 出会っている)。そのための写真ごとの日付(`meta.photoDates`)もここで載せる。
 */
export function buildBulkRegisterInput(
	cards: ImportCardState[],
	meta: ImportBatchMeta,
): BulkRegisterFromScanInput {
	const items = cards
		.filter((card) => card.selected)
		.map((card) => {
			const sightingPrice = toIntOrUndefined(card.sightingPrice);
			// 目撃記録に持たせる写真は「そのワインが写っていた写真のすべて」(#574)。
			// AIの画像-ワイン対応(`photoIndexes`)に「その1本だけを写した写真」
			// (`bottlePhotoIndex`)を足した和集合で、銘柄の写真の取得元にもなる
			// (saveImportBatchPhotos がバッチ写真から複製する)。`photoIndex` は
			// 先頭1枚の後方互換として残す(デプロイ窓の旧コードが読む)。
			const photoIndexes = registrationPhotoIndexes(card);
			const photoIndex = card.bottlePhotoIndex ?? card.photoIndexes[0];
			// 枠(#693)は目撃記録が参照する写真の分だけ送る(サーバも同じ条件で落とす)。
			const photoBoxes = card.photoBoxes.filter((entry) =>
				photoIndexes.includes(entry.photoIndex),
			);
			const sighting = {
				...(photoIndex != null ? { photoIndex } : {}),
				...(photoIndexes.length > 0 ? { photoIndexes } : {}),
				...(photoBoxes.length > 0 ? { photoBoxes } : {}),
				...(sightingPrice != null ? { price: sightingPrice } : {}),
			};
			const tasting = card.drunk ? buildTastingInput(card.tasting) : undefined;
			// 「飲んだ」トグルが ON なら、全項目が空でも飲用記録は作る(日付・評価を
			// 覚えていなくても「飲んだ」という事実は残す。markWineDrunk と同じ扱い)
			const tastingInput = card.drunk ? (tasting ?? {}) : undefined;
			const base = {
				...(Object.keys(sighting).length > 0 ? { sighting } : {}),
				...(tastingInput ? { tasting: tastingInput } : {}),
				// 参考サイト・市場価格は銘柄に属するので目撃記録とは別に載せる。
				// **DB列の追加まではサーバが受け付けるだけで保存しない**(別PR)。
				...(card.referenceLinks?.length
					? { referenceLinks: card.referenceLinks }
					: {}),
				...(card.prices?.length ? { prices: card.prices } : {}),
			};
			if (card.existing) {
				// 既存エントリには web 写真を送らない(#473)。そのエントリの写真は
				// ユーザのもので、目撃記録を足すだけの操作が差し替えてよいものではない。
				const skipDates = skipDatesForCard(card, meta);
				return {
					existingId: card.existing.id,
					...base,
					...(skipDates.length > 0 ? { skipDates } : {}),
				};
			}
			// 銘柄の入力値はフォームの送信規約の SSOT を通す。
			const wine = buildCreateInput(toFormState(card.values));
			const webPhoto = card.imageUrl
				? {
						webPhoto: {
							url: card.imageUrl,
							...(card.imageNote ? { note: card.imageNote } : {}),
							// 由来は web 固定。webPhoto を送るのは web 画像を取りに
							// 行く銘柄だけで、サーバは webPhoto の有無で採用を決める
							// (card.photoKind と一致する。判定の入口は
							// `photoKindForPhotoHints` の1箇所)。
							photoKind: "web" as const,
						},
					}
				: {};
			return { wine, ...webPhoto, ...base };
		});
	return {
		...(meta.placeId ? { placeId: meta.placeId } : {}),
		...(meta.newPlaceName?.trim()
			? { newPlace: { name: meta.newPlaceName.trim() } }
			: {}),
		...(meta.seenOn ? { seenOn: meta.seenOn } : {}),
		photoCount: meta.photoCount,
		// 長さの合わない配列はどの写真の日付か分からないので送らない(サーバも弾く)。
		// 1枚も日付が無ければ送らない(= 全銘柄が seenOn。従来どおり)
		...(meta.photoDates &&
		meta.photoDates.length === meta.photoCount &&
		meta.photoDates.some((d) => d)
			? { photoDates: [...meta.photoDates] }
			: {}),
		items,
	};
}

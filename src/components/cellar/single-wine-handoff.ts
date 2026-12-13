import type { DrunkWineFieldsValue } from "#/components/cellar/drunk-wine-payload";
import type { WineEncounterDraft } from "#/components/cellar/encounter-payload";
import { valuesFromSuggestions } from "#/components/cellar/import-candidates";
import type { WineListCandidate } from "#/lib/ai/wine-list-extraction";
import { MAX_PHOTOS_PER_ENTRY } from "#/lib/drunk-wine/photo";
import { DEFAULT_WINE_STATUS } from "#/lib/drunk-wine/status";
import type { WineListAnalysisSummary } from "#/lib/services/ai-service";

// 写真からの登録(/cellar/new)で、写真のウィザードから単体の記録フォームへ
// 切り替えるときに渡す荷物と、「写っているのは1本のワインのエチケットだった」の
// 判定(Issue #416)。
//
// 判定は **AIの被写体判定(subject) と 抽出銘柄が1件であること の両方**を要求する。
// subject だけだと「1本のつもりで撮った棚の写真」から他の銘柄が黙って落ち、件数だけ
// だと「1銘柄しか読めなかったワインリスト」まで単体登録へ飛ばしてしまう。
//
// 以前は /cellar/import から /cellar/new への**遷移**をまたぐ受け渡しで、荷物に
// File が含まれるため history.state を使えず、モジュールスコープの箱で渡していた。
// 登録画面を /cellar/new に統合した今は同一画面内のモード切り替えなので、荷物は
// 素直に state として持てる(箱は不要になった)。

/** 引き継げる写真の枚数。エントリ1件の上限(6枚)で、一括登録の上限(10枚)より小さい。 */
export const MAX_HANDOFF_PHOTOS = MAX_PHOTOS_PER_ENTRY;

/** 単体の記録フォームへ切り替えた理由。案内文とエチケット解析の自動実行を分ける。 */
type ManualFormReason =
	/** 解析結果が1本のワインのエチケットだった(自動で切り替わる) */
	| "single_wine"
	/** ユーザが「手動で入力」を選んだ */
	| "manual_choice"
	/**
	 * 完了したエチケット解析ジョブを受け取って開いた(#462)。**`single_wine` と分ける**の
	 * は、あちらが写真ウィザードから来た裏取り済みの候補、こちらがフォームで掛け直した
	 * 解析の結果で、案内文が違うため。
	 */
	| "label_job";

/** 単体の記録フォームへ渡す荷物。 */
export interface ManualFormStart {
	/**
	 * フォームの初期値(解析で読み取った内容)。「手動で入力」では解析を経ていないので
	 * 未指定になり、フォームは空で開く。
	 */
	values?: DrunkWineFieldsValue;
	/** フォームに添付済みにする写真(先頭 MAX_HANDOFF_PHOTOS 枚)。 */
	files: File[];
	/** 引き継げず落とした写真の枚数。0 なら全部引き継げている。 */
	droppedPhotoCount: number;
	reason: ManualFormReason;
	/**
	 * 解析の参考サイト・市場価格。銘柄に属する参考情報で、記録フォームから
	 * 保存するまで持ち回る。
	 *
	 * **DB列の追加までは運ぶだけで保存しない**(別PRのマイグレーション)。
	 * 記録フォーム側の引き継ぎはそのPRで行う。
	 */
	references?: {
		referenceLinks?: WineListCandidate["referenceLinks"];
		prices?: WineListCandidate["prices"];
	};
	/**
	 * ウィザードで入力した写真の場所・撮影日。記録フォームの「記録」
	 * セクションの初期値になる。
	 *
	 * **以前はここで捨てていた**(引き継げない旨を画面で知らせるだけだった)。同じ機会に
	 * 出会った記録なので、単体登録へ切り替えたからといって失う理由が無い。
	 */
	encounter?: WineEncounterDraft;
	/**
	 * 引き継いだ写真ごとの撮影日(#712)。`files` と同じ順(`files` を切り詰めたら
	 * 同じだけ切り詰める)。写真の実体が無い回(受け取ったジョブ)は、解析に使った
	 * 写真の日付がそのまま入る。記録フォームが「別の日の写真が混ざっている」と
	 * 知らせるのに使う(体験記録の日付はウィザードで決めた `encounter` のまま)。
	 */
	photoDates?: (string | null)[];
}

/**
 * 単一ワインとして扱える解析結果か判定し、扱えるならその候補を返す。
 * 扱えない(= 一括登録のレビューを続けるべき)場合は null。
 */
export function singleWineCandidate(
	candidates: WineListCandidate[],
	summary: WineListAnalysisSummary,
): WineListCandidate | null {
	if (summary.subject !== "single_wine") return null;
	// 「1本のワインの写真」なのに複数銘柄が読めた回は、判定のほうを疑う。
	// 一括レビューなら全件を確認できるので、迷ったら情報量の多い側に倒す。
	if (candidates.length !== 1) return null;
	const candidate = candidates[0];
	if (!candidate) return null;
	// **既存セラーに同じ銘柄があれば切り替えない**(#706)。単体の記録フォームは
	// 新規作成しかできないので、切り替えると同じ銘柄のエントリがもう1件できる
	// (以前は「切り替え後の案内で知らせる」としていたが、案内は実装されておらず
	// 黙って重複していた)。一括レビューに留まれば「既存に目撃を追加」のカード1枚
	// として扱え、同じ日の記録があればそのカードは既定で除外される。
	if (candidate.existing) return null;
	return candidate;
}

/**
 * エントリ1件に添付できる枚数まで写真を切り詰める。
 *
 * 一括解析は最大10枚を受け付けるが、銘柄1件に保存できるのは6枚まで。単一ワイン判定の
 * 引き継ぎと「手動で入力」の引き継ぎが同じ切り詰め方をするよう、ここに寄せる。
 */
export function takePhotosForEntry(
	files: File[],
	/** 写真ごとの撮影日(#712)。`files` と同じ順。写真が無ければ解析に使った写真の日付 */
	photoDates?: readonly (string | null)[],
): {
	files: File[];
	droppedPhotoCount: number;
	photoDates?: (string | null)[];
} {
	return {
		files: files.slice(0, MAX_HANDOFF_PHOTOS),
		droppedPhotoCount: Math.max(0, files.length - MAX_HANDOFF_PHOTOS),
		// 写真を切り詰めたら日付も同じだけ切り詰める(落とした写真の日付で注意を出さない)
		...(photoDates?.some((d) => d)
			? {
					photoDates:
						files.length > 0
							? photoDates.slice(0, MAX_HANDOFF_PHOTOS)
							: [...photoDates],
				}
			: {}),
	};
}

/**
 * 候補と選択中の写真から荷物を組み立てる。
 *
 * リスト記載の価格(その店での売値)は引き継がない。銘柄に価格欄はもう無く(#570)、
 * 単一ワインのエチケット写真に「その店での売値」の文脈も無いため、行き先が無い。
 * 一方、参考サイト・市場価格の一覧は銘柄に属する参考情報なので `references` に
 * 載せて持ち回る(保存はDB列の追加を待つ別PR)。
 *
 * ステータスは引き継がない。一括登録の既定は「見かけた」だが、1本のエチケットを
 * わざわざ撮る人は飲んだ/持っている場合が多いので、フォームの既定に委ねる。
 */
export function buildSingleWineHandoff(
	candidate: WineListCandidate,
	files: File[],
	/** ウィザードで入力した場所・撮影日。入力が無ければ未指定 */
	encounter?: WineEncounterDraft,
	/** 写真ごとの撮影日(#712)。`files` と同じ順 */
	photoDates?: readonly (string | null)[],
	// 解析を経た経路なので values は必ず入る(呼び出し側で undefined を考えずに済む)
): ManualFormStart & { values: DrunkWineFieldsValue } {
	const hasReferences =
		(candidate.referenceLinks?.length ?? 0) > 0 ||
		(candidate.prices?.length ?? 0) > 0;
	return {
		values: valuesFromSuggestions(candidate.suggestions, DEFAULT_WINE_STATUS),
		...takePhotosForEntry(files, photoDates),
		reason: "single_wine",
		...(encounter ? { encounter } : {}),
		...(hasReferences
			? {
					references: {
						...(candidate.referenceLinks?.length
							? { referenceLinks: candidate.referenceLinks }
							: {}),
						...(candidate.prices?.length ? { prices: candidate.prices } : {}),
					},
				}
			: {}),
	};
}

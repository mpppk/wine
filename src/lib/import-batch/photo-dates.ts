import { z } from "zod";
import { calendarDateSchema, isCalendarDate } from "#/lib/date/calendar-date";

// 写真ごとの撮影日(#712)。一括登録で、体験記録の日付を「その銘柄が写っていた写真の
// 日付」から決める規則と、写真ごとの日付の送り方の SSOT。
//
// これまでは写真の束(一括登録)に日付が1つ(`seenOn`)しか無く、撮影日の違う写真を
// 混ぜると全銘柄の体験記録が同じ日付になっていた。写真ごとの日付を持ち、登録時に
// サーバが写真番号(`photoIndexes`)と突き合わせて決める:
//
// - その銘柄の写真がすべて同じ日付 → 体験記録は1件(#574「同じ機会は1件」を守る)
// - 日付が違う → 日付ごとに分ける(実際に別の日に出会っている)
// - 日付の無い写真・写真の対応が無い銘柄 → 一括の日付(`seenOn`)を使う
// - 「飲んだ」は一番新しい日付の記録にだけ付ける(それより前は「見かけた」)
//
// 判定をサーバ(分割)とブラウザ(同じ日の記録の除外 #706・食い違いの注意表示)の
// 両方が使うので、ここに寄せる。経路ごとに書くと「表示では2件・登録では1件」の
// ようにドリフトする。ランタイム非依存。

/** 写真ごとの日付。日付の無い写真は null。写真と同じ順・同じ長さ。 */
export type PhotoDates = readonly (string | null)[];

/** 写真ごとの日付の zod パーツ(要素は暦日か null)。 */
export function photoDatesSchema(maxPhotos: number) {
	return z.array(calendarDateSchema.nullable()).max(maxPhotos);
}

// ---- 送り方 ----------------------------------------------------------------

/** 写真ごとの日付を載せる FormData のフィールド名(解析ジョブの投入)。 */
export const PHOTO_DATES_FIELD = "photoDates";

/**
 * FormData の写真ごとの日付を読む。**壊れていたら null**(= 一括の日付にそろう)。
 *
 * 写真ごとの日付は付随的な情報なので、ここで 400 にして解析ごと止めない。長さが
 * 写真の枚数と合わない配列は、どの写真の日付か分からないので全体を捨てる。
 * 要素単位で形が違うものは、その写真だけ日付なしにする。1枚も日付が無ければ null。
 */
export function parsePhotoDatesField(
	raw: unknown,
	photoCount: number,
): (string | null)[] | null {
	if (typeof raw !== "string" || raw.length === 0) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || parsed.length !== photoCount) return null;
	const dates = parsed.map((item) =>
		typeof item === "string" && isCalendarDate(item) ? item : null,
	);
	return dates.some((d) => d !== null) ? dates : null;
}

// ---- 日付の決め方 ------------------------------------------------------------

/** 日付の昇順。null(日付不明)は先頭に置く(どの日付より古いとみなす)。 */
function compareDates(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return -1;
	if (b === null) return 1;
	return a < b ? -1 : 1;
}

/** 写真1枚の日付。写真ごとの日付が無ければ一括の日付。 */
function dateOfPhoto(
	photoDates: PhotoDates | undefined,
	index: number,
	fallback: string | null,
): string | null {
	return photoDates?.[index] ?? fallback;
}

/** 日付ごとの写真のまとまり(日付の昇順)。 */
export interface PhotoDateGroup {
	/** この記録の日付。日付の無い写真だけで一括の日付も無ければ null */
	date: string | null;
	/** この日付の写真番号(昇順) */
	photoIndexes: number[];
}

/**
 * 銘柄が写っていた写真を日付でまとめる。写真の対応が無ければ一括の日付の1組だけ
 * (`photoIndexes` は空)。
 */
export function groupPhotosByDate(
	photoIndexes: readonly number[],
	photoDates: PhotoDates | undefined,
	fallback: string | null,
): PhotoDateGroup[] {
	if (photoIndexes.length === 0) return [{ date: fallback, photoIndexes: [] }];
	const byDate = new Map<string | null, number[]>();
	for (const index of [...new Set(photoIndexes)].sort((a, b) => a - b)) {
		const date = dateOfPhoto(photoDates, index, fallback);
		const group = byDate.get(date);
		if (group) group.push(index);
		else byDate.set(date, [index]);
	}
	return [...byDate.entries()]
		.map(([date, indexes]) => ({ date, photoIndexes: indexes }))
		.sort((a, b) => compareDates(a.date, b.date));
}

/**
 * 銘柄の体験記録の日付の一覧(重複なし・昇順。日付不明は含めない)。
 * 同じ日の記録の除外(#706)で、カードごとに「どの日付の記録を作るか」を知るのに使う。
 */
export function encounterDatesForPhotos(
	photoIndexes: readonly number[],
	photoDates: PhotoDates | undefined,
	fallback: string | null,
): string[] {
	return groupPhotosByDate(photoIndexes, photoDates, fallback).flatMap((g) =>
		g.date ? [g.date] : [],
	);
}

/** 1件の体験記録の作り方。 */
export interface PlannedEncounter {
	occurredOn: string | null;
	/** この記録が参照する写真(日付ごとに振り分けたもの)。空なら写真の参照なし */
	photoIndexes: number[];
	/** 先頭1枚の後方互換(`wine_encounter.photo_index`) */
	photoIndex: number | undefined;
	/** 「飲んだ」記録か。1銘柄につき最大1件 */
	drank: boolean;
}

/**
 * 1銘柄ぶんの体験記録の作り方を決める(#712)。
 *
 * - 写真を日付でまとめ、日付ごとに1件
 * - `skipDates` の日付は作らない(同じ日に記録済み #706)。全部が対象なら0件
 * - 「飲んだ」(`drunk`)なら1件だけ drank にする: 飲んだ日(`drankOn`)と同じ日付の
 *   記録があればそれ、無ければ一番新しい記録(日付は飲んだ日に置き換える)
 * - `photoIndex`(先頭1枚)は元の指定がその記録の写真に含まれていればそれを使う
 */
export function planItemEncounters(input: {
	photoIndex?: number;
	photoIndexes?: readonly number[];
	photoDates?: PhotoDates;
	fallbackDate: string | null;
	skipDates?: readonly string[];
	drunk: boolean;
	drankOn?: string;
}): PlannedEncounter[] {
	const indexes =
		input.photoIndexes && input.photoIndexes.length > 0
			? input.photoIndexes
			: input.photoIndex != null
				? [input.photoIndex]
				: [];
	const skip = new Set(input.skipDates ?? []);
	const groups = groupPhotosByDate(
		indexes,
		input.photoDates,
		input.fallbackDate,
	).filter((g) => g.date === null || !skip.has(g.date));
	const planned: PlannedEncounter[] = groups.map((g) => ({
		occurredOn: g.date,
		photoIndexes: g.photoIndexes,
		photoIndex:
			input.photoIndex != null && g.photoIndexes.includes(input.photoIndex)
				? input.photoIndex
				: g.photoIndexes[0],
		drank: false,
	}));
	if (input.drunk && planned.length > 0) {
		const sameDay = input.drankOn
			? planned.find((p) => p.occurredOn === input.drankOn)
			: undefined;
		const target = sameDay ?? (planned.at(-1) as PlannedEncounter);
		target.drank = true;
		if (input.drankOn) target.occurredOn = input.drankOn;
	}
	return planned;
}

// ---- 表示 ------------------------------------------------------------------

/** 日付の一覧のうち一番新しいもの(無ければ null)。 */
export function latestDate(
	dates: readonly (string | null | undefined)[],
): string | null {
	let latest: string | null = null;
	for (const date of dates) {
		if (date && (latest === null || date > latest)) latest = date;
	}
	return latest;
}

/** 日付の一覧(重複なし・昇順。null は除く)。 */
export function distinctDates(
	dates: readonly (string | null | undefined)[],
): string[] {
	return [...new Set(dates.filter((d): d is string => !!d))].sort();
}

/** 別の日の写真が混ざっているか(日付の無い写真は数えない)。 */
export function hasMixedDates(
	dates: readonly (string | null | undefined)[],
): boolean {
	return distinctDates(dates).length > 1;
}

/**
 * 一括登録の「いつ見かけたか」の表記。体験記録の日付が混ざっていれば期間
 * ("2026-12-01〜2026-12-03")、そろっていればその日付。記録の日付が引けなければ
 * 一括の日付(`seenOn`)。どれも無ければ null。
 */
export function batchSeenOnLabel(
	range: { from: string; to: string } | null,
	seenOn: string | null,
): string | null {
	if (range)
		return range.from === range.to ? range.from : `${range.from}〜${range.to}`;
	return seenOn;
}

/** 日付の一覧の範囲(null は除く)。1つも無ければ null。 */
export function dateRangeOf(
	dates: readonly (string | null | undefined)[],
): { from: string; to: string } | null {
	const sorted = distinctDates(dates);
	const from = sorted[0];
	const to = sorted.at(-1);
	return from && to ? { from, to } : null;
}

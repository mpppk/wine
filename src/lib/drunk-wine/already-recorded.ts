// 「この銘柄はこの日にもう記録してある」の判定(#706)。
//
// どの写真を登録したか忘れて同じ写真をもう一度登録すると、既存の銘柄に同じ日の
// 体験記録がもう1件増える(単体の経路ではエントリごと増えていた)。登録の各経路
// (一括レビュー・解析ジョブの受け取り)がこの判定を共有する——経路ごとに条件を
// 書くと、片方だけ場所まで見る・片方だけ日付未入力を一致扱いする、のようにドリフト
// する(CLAUDE.md「横断的な防御・規約は共通チョークポイントに寄せる」)。
//
// **場所は判定に使わない**。同じ日に同じ銘柄を別の場所で見かけることは稀で、場所を
// 条件に入れると「場所を入れ忘れた2回目」を素通しする。場所は表示にだけ使う。
//
// ランタイム非依存(Web の server fn・ブラウザの両方から使う)。

/** 既存の銘柄の体験記録1件ぶんの「いつ・どこで」。 */
export interface EncounterDay {
	/** 出会った日 "YYYY-MM-DD"。日付未入力の記録はそもそも載せない */
	occurredOn: string;
	/** 場所の名前。場所の指定が無い記録・削除された場所は null */
	placeName: string | null;
}

/** 銘柄ID → その銘柄の体験記録の日付一覧。 */
export type EncounterDaysByWine = Readonly<
	Record<string, readonly EncounterDay[]>
>;

/**
 * `date` と同じ日の体験記録を返す(無ければ null)。
 *
 * `date` が未入力(null / 空)なら判定しない——日付の無い登録と既存の記録は
 * 突き合わせようがなく、ここで一致扱いにすると日付を覚えていないだけの記録が
 * 黙って除外される。同じ日に複数あれば先頭(呼び出し側の並び順)を返す。
 */
export function findSameDayEncounter(
	days: readonly EncounterDay[] | undefined,
	date: string | null | undefined,
): EncounterDay | null {
	if (!date || !days) return null;
	return days.find((d) => d.occurredOn === date) ?? null;
}

/**
 * 暦日 "YYYY-MM-DD" を "12/3" の形にする。年は `today` と違うときだけ付ける
 * (去年の同じ日付と取り違えないため)。
 */
export function formatShortCalendarDate(date: string, today: string): string {
	const [y, m, d] = date.split("-").map(Number);
	return today.slice(0, 4) === date.slice(0, 4)
		? `${m}/${d}`
		: `${y}/${m}/${d}`;
}

/**
 * 「12/3(◯◯店)に記録済み」の文言。`today` はテスト用の差し替え口。
 */
export function alreadyRecordedLabel(day: EncounterDay, today: string): string {
	const place = day.placeName ? `(${day.placeName})` : "";
	return `${formatShortCalendarDate(day.occurredOn, today)}${place}に記録済み`;
}

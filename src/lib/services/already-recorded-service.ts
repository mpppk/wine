import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "#/db";
import { place, wineEncounter } from "#/db/schema";
import type { LabelSuggestions } from "#/lib/ai/label-extraction";
import {
	matchExistingEntries,
	type WineListCandidate,
} from "#/lib/ai/wine-list-extraction";
import type {
	EncounterDay,
	EncounterDaysByWine,
} from "#/lib/drunk-wine/already-recorded";
import { listCellarEntries } from "#/lib/services/drunk-wine-service";

// 「この銘柄はこの日にもう記録してある」の材料を引く(#706)。判定そのものは
// `#/lib/drunk-wine/already-recorded` の純関数が持ち、ここは D1 から材料を集めるだけ。
//
// 材料は**登録の直前に引き直す**前提で作る。解析ジョブの結果は保存されたまま後から
// 受け取れるため、解析の時点で判定を焼き込むと、その間に登録した分を見落とす。

/** 1回に問い合わせる銘柄の上限。一括登録のレビューに並ぶ既存一致の件数で十分。 */
export const MAX_WINES_PER_ENCOUNTER_DAYS_QUERY = 200;

/**
 * 指定した銘柄ごとに、日付のある体験記録の「いつ・どこで」を新しい順で返す。
 *
 * **他人の銘柄IDは黙って空にする**(`user_id` で絞るので結果に出てこない)。
 * 呼び出し元は自分の解析結果の既存一致IDを渡すだけなので、404 で弾くより
 * 「記録が無い」と同じ扱いにしたほうが登録の導線を止めない。
 */
export async function listEncounterDaysForWines(
	userId: string,
	wineIds: readonly string[],
): Promise<EncounterDaysByWine> {
	const ids = [...new Set(wineIds)];
	if (ids.length === 0) return {};
	const rows = await db
		.select({
			drunkWineId: wineEncounter.drunkWineId,
			occurredOn: wineEncounter.occurredOn,
			placeName: place.name,
		})
		.from(wineEncounter)
		.leftJoin(place, eq(place.id, wineEncounter.placeId))
		.where(
			and(
				eq(wineEncounter.userId, userId),
				inArray(wineEncounter.drunkWineId, ids),
				// 日付の無い記録は突き合わせようがない(判定側も日付で比べる)
				isNotNull(wineEncounter.occurredOn),
			),
		)
		.orderBy(desc(wineEncounter.occurredOn), desc(wineEncounter.createdAt));
	const result: Record<string, EncounterDay[]> = {};
	for (const row of rows) {
		if (!row.occurredOn) continue;
		const list = result[row.drunkWineId] ?? [];
		list.push({ occurredOn: row.occurredOn, placeName: row.placeName ?? null });
		result[row.drunkWineId] = list;
	}
	return result;
}

/** 既存セラーで一致した銘柄と、その体験記録の日付。 */
export interface ExistingWineMatch {
	existing: NonNullable<WineListCandidate["existing"]>;
	days: EncounterDay[];
}

/**
 * 解析結果の自動入力候補を既存セラーと照合する(#706)。解析ジョブを受け取って
 * 記録フォームを開く経路が使う。
 *
 * **照合規則は一括抽出の `matchExistingEntries` をそのまま通す**。単体の経路で
 * 別の規則を書くと、同じ写真が経路によって既存一致したりしなかったりする。
 */
export async function findExistingWineMatch(
	userId: string,
	suggestions: Pick<
		LabelSuggestions,
		"name" | "producer" | "vintage" | "aopId"
	>,
): Promise<ExistingWineMatch | null> {
	if (!suggestions.name?.trim()) return null;
	const { entries } = await listCellarEntries(userId);
	const [matched] = matchExistingEntries(
		[{ suggestions, photoIndexes: [], photoKind: "bottle" }],
		entries,
	);
	const existing = matched?.existing;
	if (!existing) return null;
	const days = await listEncounterDaysForWines(userId, [existing.id]);
	return { existing, days: [...(days[existing.id] ?? [])] };
}

import { describe, expect, it } from "vitest";
import {
	alreadyRecordedLabel,
	findSameDayEncounter,
	formatShortCalendarDate,
} from "./already-recorded";

describe("findSameDayEncounter", () => {
	const days = [
		{ occurredOn: "2026-12-03", placeName: "エノテカ" },
		{ occurredOn: "2026-11-01", placeName: null },
	];

	it("同じ日の記録を返す", () => {
		expect(findSameDayEncounter(days, "2026-11-01")).toEqual(days[1]);
	});

	it("場所は判定に使わない(同じ日なら場所が違っても記録済み)", () => {
		// 判定は日付だけ。場所の入れ忘れた2回目を素通しさせないため
		expect(findSameDayEncounter(days, "2026-12-03")?.placeName).toBe(
			"エノテカ",
		);
	});

	it("違う日なら null", () => {
		expect(findSameDayEncounter(days, "2026-12-04")).toBeNull();
	});

	it("登録する日が未入力なら判定しない(日付を覚えていない記録を黙って除外しない)", () => {
		expect(findSameDayEncounter(days, null)).toBeNull();
		expect(findSameDayEncounter(days, "")).toBeNull();
	});

	it("材料が無ければ null", () => {
		expect(findSameDayEncounter(undefined, "2026-12-03")).toBeNull();
	});
});

describe("alreadyRecordedLabel", () => {
	it("今年なら月/日、場所があれば括弧で付ける", () => {
		expect(
			alreadyRecordedLabel(
				{ occurredOn: "2026-12-03", placeName: "エノテカ" },
				"2026-12-05",
			),
		).toBe("12/3(エノテカ)に記録済み");
	});

	it("年が違えば年も付ける(去年の同じ日付と取り違えない)", () => {
		expect(
			alreadyRecordedLabel(
				{ occurredOn: "2025-12-03", placeName: null },
				"2026-12-05",
			),
		).toBe("2025/12/3に記録済み");
	});
});

describe("formatShortCalendarDate", () => {
	it("先頭の0を落とす", () => {
		expect(formatShortCalendarDate("2026-01-05", "2026-12-05")).toBe("1/5");
	});
});

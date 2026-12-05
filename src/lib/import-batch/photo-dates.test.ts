import { describe, expect, it } from "vitest";
import {
	batchSeenOnLabel,
	dateRangeOf,
	encounterDatesForPhotos,
	groupPhotosByDate,
	hasMixedDates,
	latestDate,
	parsePhotoDatesField,
	planItemEncounters,
} from "./photo-dates";

describe("groupPhotosByDate", () => {
	it("日付ごとにまとめ、日付の昇順に並べる", () => {
		expect(
			groupPhotosByDate(
				[2, 0, 1],
				["2026-12-03", "2026-12-01", "2026-12-03"],
				null,
			),
		).toEqual([
			{ date: "2026-12-01", photoIndexes: [1] },
			{ date: "2026-12-03", photoIndexes: [0, 2] },
		]);
	});

	it("日付の無い写真は一括の日付にまとめる", () => {
		expect(
			groupPhotosByDate([0, 1], ["2026-12-01", null], "2026-12-01"),
		).toEqual([{ date: "2026-12-01", photoIndexes: [0, 1] }]);
	});

	it("一括の日付も無ければ日付不明として先頭に置く", () => {
		expect(groupPhotosByDate([0, 1], ["2026-12-01", null], null)).toEqual([
			{ date: null, photoIndexes: [1] },
			{ date: "2026-12-01", photoIndexes: [0] },
		]);
	});

	it("写真の対応が無ければ一括の日付の1組だけ", () => {
		expect(groupPhotosByDate([], ["2026-12-01"], "2026-12-05")).toEqual([
			{ date: "2026-12-05", photoIndexes: [] },
		]);
	});

	it("写真ごとの日付が無ければすべて一括の日付", () => {
		expect(groupPhotosByDate([0, 1], undefined, "2026-12-05")).toEqual([
			{ date: "2026-12-05", photoIndexes: [0, 1] },
		]);
	});
});

describe("encounterDatesForPhotos", () => {
	it("体験記録の日付の一覧(日付不明は含めない)", () => {
		expect(
			encounterDatesForPhotos(
				[0, 1, 2],
				["2026-12-03", null, "2026-12-01"],
				null,
			),
		).toEqual(["2026-12-01", "2026-12-03"]);
	});
});

describe("planItemEncounters", () => {
	const dates = ["2026-12-01", "2026-12-03"];

	it("日付ごとに1件。先頭1枚は元の指定がその記録に含まれていればそれ", () => {
		expect(
			planItemEncounters({
				photoIndex: 1,
				photoIndexes: [0, 1],
				photoDates: dates,
				fallbackDate: null,
				drunk: false,
			}),
		).toEqual([
			{
				occurredOn: "2026-12-01",
				photoIndexes: [0],
				photoIndex: 0,
				drank: false,
			},
			{
				occurredOn: "2026-12-03",
				photoIndexes: [1],
				photoIndex: 1,
				drank: false,
			},
		]);
	});

	it("「飲んだ」は一番新しい日付の記録だけ", () => {
		const planned = planItemEncounters({
			photoIndexes: [0, 1],
			photoDates: dates,
			fallbackDate: null,
			drunk: true,
		});
		expect(planned.map((p) => [p.occurredOn, p.drank])).toEqual([
			["2026-12-01", false],
			["2026-12-03", true],
		]);
	});

	it("飲んだ日と同じ日付の記録があればそれを「飲んだ」にする", () => {
		const planned = planItemEncounters({
			photoIndexes: [0, 1],
			photoDates: dates,
			fallbackDate: null,
			drunk: true,
			drankOn: "2026-12-01",
		});
		expect(planned.map((p) => [p.occurredOn, p.drank])).toEqual([
			["2026-12-01", true],
			["2026-12-03", false],
		]);
	});

	it("飲んだ日がどの記録とも違えば、一番新しい記録の日付を飲んだ日にする", () => {
		const planned = planItemEncounters({
			photoIndexes: [0, 1],
			photoDates: dates,
			fallbackDate: null,
			drunk: true,
			drankOn: "2026-12-04",
		});
		expect(planned.map((p) => [p.occurredOn, p.drank])).toEqual([
			["2026-12-01", false],
			["2026-12-04", true],
		]);
	});

	it("写真の対応が無い「飲んだ」は従来どおり飲んだ日 → 一括の日付", () => {
		expect(
			planItemEncounters({
				fallbackDate: "2026-12-05",
				drunk: true,
				drankOn: "2026-12-04",
			}),
		).toEqual([
			{
				occurredOn: "2026-12-04",
				photoIndexes: [],
				photoIndex: undefined,
				drank: true,
			},
		]);
		expect(
			planItemEncounters({ fallbackDate: "2026-12-05", drunk: true }),
		).toMatchObject([{ occurredOn: "2026-12-05", drank: true }]);
	});

	it("記録済みの日付は作らず、「飲んだ」は残った中で一番新しい記録に付ける", () => {
		const planned = planItemEncounters({
			photoIndexes: [0, 1],
			photoDates: dates,
			fallbackDate: null,
			skipDates: ["2026-12-03"],
			drunk: true,
		});
		expect(planned.map((p) => [p.occurredOn, p.drank])).toEqual([
			["2026-12-01", true],
		]);
	});

	it("全部の日付が記録済みなら0件", () => {
		expect(
			planItemEncounters({
				photoIndexes: [0, 1],
				photoDates: dates,
				fallbackDate: null,
				skipDates: dates,
				drunk: false,
			}),
		).toEqual([]);
	});

	it("先頭1枚だけの旧形も1件で扱う", () => {
		expect(
			planItemEncounters({
				photoIndex: 1,
				photoDates: dates,
				fallbackDate: null,
				drunk: false,
			}),
		).toEqual([
			{
				occurredOn: "2026-12-03",
				photoIndexes: [1],
				photoIndex: 1,
				drank: false,
			},
		]);
	});
});

describe("parsePhotoDatesField", () => {
	it("写真と同じ長さの配列を読む。形の違う要素だけ null にする", () => {
		expect(
			parsePhotoDatesField(JSON.stringify(["2026-12-01", "x", null]), 3),
		).toEqual(["2026-12-01", null, null]);
	});

	it("壊れている・長さが違う・日付が1つも無いものは null", () => {
		expect(parsePhotoDatesField("not json", 1)).toBeNull();
		expect(parsePhotoDatesField(JSON.stringify(["2026-12-01"]), 2)).toBeNull();
		expect(parsePhotoDatesField(JSON.stringify([null, null]), 2)).toBeNull();
		expect(parsePhotoDatesField(null, 1)).toBeNull();
		// 実在しない日付は日付なし
		expect(parsePhotoDatesField(JSON.stringify(["2026-02-31"]), 1)).toBeNull();
	});
});

describe("表示の補助", () => {
	it("latestDate は一番新しい日付(無ければ null)", () => {
		expect(latestDate(["2026-12-01", null, "2026-12-03"])).toBe("2026-12-03");
		expect(latestDate([null, undefined])).toBeNull();
	});

	it("hasMixedDates は日付の無い写真を数えない", () => {
		expect(hasMixedDates(["2026-12-01", null, "2026-12-01"])).toBe(false);
		expect(hasMixedDates(["2026-12-01", "2026-12-03"])).toBe(true);
	});

	it("dateRangeOf / batchSeenOnLabel は期間か単一の日付を出す", () => {
		expect(dateRangeOf([null, "2026-12-03", "2026-12-01"])).toEqual({
			from: "2026-12-01",
			to: "2026-12-03",
		});
		expect(dateRangeOf([null])).toBeNull();
		expect(
			batchSeenOnLabel({ from: "2026-12-01", to: "2026-12-03" }, "2026-12-05"),
		).toBe("2026-12-01〜2026-12-03");
		expect(
			batchSeenOnLabel({ from: "2026-12-01", to: "2026-12-01" }, null),
		).toBe("2026-12-01");
		expect(batchSeenOnLabel(null, "2026-12-05")).toBe("2026-12-05");
		expect(batchSeenOnLabel(null, null)).toBeNull();
	});
});

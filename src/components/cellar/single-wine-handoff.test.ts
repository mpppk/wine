import { describe, expect, it } from "vitest";
import type { WineListCandidate } from "#/lib/ai/wine-list-extraction";
import { DEFAULT_WINE_STATUS } from "#/lib/drunk-wine/status";
import type { WineListAnalysisSummary } from "#/lib/services/ai-service";
import type { WineEncounterDraft } from "./encounter-payload";
import {
	buildSingleWineHandoff,
	MAX_HANDOFF_PHOTOS,
	singleWineCandidate,
	takePhotosForEntry,
} from "./single-wine-handoff";

function candidate(
	partial: Partial<WineListCandidate> = {},
): WineListCandidate {
	return {
		suggestions: { name: "Chablis Les Clos" },
		photoIndexes: [0],
		photoKind: "bottle",
		...partial,
	};
}

function summary(
	partial: Partial<WineListAnalysisSummary> = {},
): WineListAnalysisSummary {
	return {
		detected: 1,
		subject: "single_wine",
		mergedDuplicates: 0,
		matchedExisting: 0,
		truncated: false,
		...partial,
	};
}

function photoFile(name: string): File {
	return new File(["x"], name, { type: "image/jpeg" });
}

describe("singleWineCandidate", () => {
	it("単一ワイン判定 かつ 1銘柄なら候補を返す", () => {
		const c = candidate();
		expect(singleWineCandidate([c], summary())).toBe(c);
	});

	it("リスト・棚と判定されたら候補にしない", () => {
		expect(
			singleWineCandidate([candidate()], summary({ subject: "wine_list" })),
		).toBeNull();
	});

	it("単一ワイン判定でも複数銘柄が読めていたら候補にしない", () => {
		// 「1本のつもりで撮った棚の写真」から他の銘柄が黙って落ちるのを防ぐ
		const candidates = [
			candidate({ suggestions: { name: "Chablis" } }),
			candidate({ suggestions: { name: "Sancerre" } }),
		];
		expect(
			singleWineCandidate(candidates, summary({ detected: 2 })),
		).toBeNull();
	});

	it("銘柄を1件も読み取れなかったら候補にしない", () => {
		expect(singleWineCandidate([], summary({ detected: 0 }))).toBeNull();
	});

	it("既存セラーと一致したら候補にしない(単体フォームでは新規作成になり重複する #706)", () => {
		const c = candidate({
			existing: {
				id: "e1",
				name: "Chablis Les Clos",
				vintage: 2020,
				status: "finished",
			},
		});
		// 一括レビューに留まり「既存に目撃を追加」のカード1枚として扱う
		expect(
			singleWineCandidate([c], summary({ matchedExisting: 1 })),
		).toBeNull();
	});
});

describe("buildSingleWineHandoff", () => {
	it("読み取った内容をフォームの初期値に変換する(ステータスはフォームの既定)", () => {
		const handoff = buildSingleWineHandoff(
			candidate({
				suggestions: {
					name: "Chablis Les Clos",
					producer: "Domaine Testut",
					vintage: 2020,
					aopId: "chablis-grand-cru",
					regionId: "bourgogne",
					countryId: "france",
					grapeVarietyIds: ["chardonnay"],
				},
			}),
			[],
		);
		expect(handoff.values).toMatchObject({
			name: "Chablis Les Clos",
			producer: "Domaine Testut",
			vintage: "2020",
			// 一括登録の既定「見かけた」は引き継がない
			status: DEFAULT_WINE_STATUS,
			grapeVarietyIds: ["chardonnay"],
		});
	});

	it("産地は最も細かい1つだけにする(AOPが取れたら地域・国は落とす)", () => {
		const { values } = buildSingleWineHandoff(
			candidate({
				suggestions: {
					aopId: "chablis-grand-cru",
					regionId: "bourgogne",
					countryId: "france",
				},
			}),
			[],
		);
		expect(values.aopId).toBe("chablis-grand-cru");
		expect(values.regionId).toBeUndefined();
		expect(values.countryId).toBeUndefined();
	});

	it("読み取れた価格は引き継がない(銘柄に価格欄は無い)", () => {
		const { values } = buildSingleWineHandoff(candidate({ price: 12000 }), []);
		expect(values).not.toHaveProperty("price");
	});

	it("参考サイト・市場価格は保存用に引き継ぐ(銘柄に属する参考情報のため)", () => {
		const handoff = buildSingleWineHandoff(
			candidate({
				referenceLinks: [{ url: "https://example.com/a", title: "t" }],
				prices: [{ source: "aaa.com", currency: "USD", amount: 20 }],
			}),
			[],
		);
		expect(handoff.references).toEqual({
			referenceLinks: [{ url: "https://example.com/a", title: "t" }],
			prices: [{ source: "aaa.com", currency: "USD", amount: 20 }],
		});
	});

	it("参考サイト・市場価格が無ければ references を持たない", () => {
		expect(buildSingleWineHandoff(candidate(), []).references).toBeUndefined();
	});

	it("写真は先頭 MAX_HANDOFF_PHOTOS 枚だけ引き継ぎ、落とした枚数を伝える", () => {
		const files = Array.from({ length: MAX_HANDOFF_PHOTOS + 2 }, (_, i) =>
			photoFile(`p${i}.jpg`),
		);
		const handoff = buildSingleWineHandoff(candidate(), files);
		expect(handoff.files).toHaveLength(MAX_HANDOFF_PHOTOS);
		expect(handoff.files[0]?.name).toBe("p0.jpg");
		expect(handoff.droppedPhotoCount).toBe(2);
	});

	it("上限以下なら全部引き継ぐ", () => {
		const handoff = buildSingleWineHandoff(candidate(), [photoFile("p0.jpg")]);
		expect(handoff.files).toHaveLength(1);
		expect(handoff.droppedPhotoCount).toBe(0);
	});

	it("自動切り替えの荷物として印を付ける", () => {
		const handoff = buildSingleWineHandoff(candidate(), []);
		expect(handoff.reason).toBe("single_wine");
		// 場所・撮影日を触っていない回は体験記録の下書きを持たない
		expect(handoff.encounter).toBeUndefined();
	});

	// ウィザードで入力した場所・撮影日を記録フォームの「記録」へ渡す。
	// 以前はここで捨て、引き継げない旨を画面で案内していた。
	it("写真の場所・撮影日を体験記録の下書きとして引き継ぐ", () => {
		const encounter: WineEncounterDraft = {
			drank: false,
			occurredOn: "2026-08-09",
			placeId: "p1",
			newPlaceName: "",
			rating: null,
			price: "",
			memo: "",
		};
		expect(
			buildSingleWineHandoff(candidate(), [], encounter).encounter,
		).toEqual(encounter);
	});
});

describe("takePhotosForEntry", () => {
	it("上限を超えた分は落とし、落とした枚数を伝える", () => {
		const files = Array.from({ length: MAX_HANDOFF_PHOTOS + 3 }, (_, i) =>
			photoFile(`p${i}.jpg`),
		);
		const taken = takePhotosForEntry(files);
		expect(taken.files).toHaveLength(MAX_HANDOFF_PHOTOS);
		expect(taken.files.at(-1)?.name).toBe(`p${MAX_HANDOFF_PHOTOS - 1}.jpg`);
		expect(taken.droppedPhotoCount).toBe(3);
	});

	it("上限以下ならそのまま", () => {
		const taken = takePhotosForEntry([photoFile("a.jpg"), photoFile("b.jpg")]);
		expect(taken.files).toHaveLength(2);
		expect(taken.droppedPhotoCount).toBe(0);
	});

	it("1枚も選んでいなければ空", () => {
		const taken = takePhotosForEntry([]);
		expect(taken.files).toEqual([]);
		expect(taken.droppedPhotoCount).toBe(0);
	});
});

describe("写真ごとの日付の引き継ぎ(#712)", () => {
	it("写真を切り詰めたら日付も同じだけ切り詰める", () => {
		const files = Array.from({ length: MAX_HANDOFF_PHOTOS + 1 }, (_, i) =>
			photoFile(`p${i}.jpg`),
		);
		const dates = files.map((_, i) => `2026-12-0${i + 1}`);
		const taken = takePhotosForEntry(files, dates);
		expect(taken.photoDates).toEqual(dates.slice(0, MAX_HANDOFF_PHOTOS));
	});

	it("写真の実体が無い回(受け取ったジョブ)は日付をそのまま渡す", () => {
		const taken = takePhotosForEntry([], ["2026-12-01", "2026-12-03"]);
		expect(taken.photoDates).toEqual(["2026-12-01", "2026-12-03"]);
	});

	it("日付が1つも無ければ渡さない", () => {
		expect(
			takePhotosForEntry([photoFile("a.jpg")], [null]).photoDates,
		).toBeUndefined();
		expect(takePhotosForEntry([photoFile("a.jpg")]).photoDates).toBeUndefined();
	});

	it("単一ワインの引き継ぎにも写真ごとの日付を載せる", () => {
		const handoff = buildSingleWineHandoff(
			candidate(),
			[photoFile("a.jpg"), photoFile("b.jpg")],
			undefined,
			["2026-12-01", "2026-12-03"],
		);
		expect(handoff.photoDates).toEqual(["2026-12-01", "2026-12-03"]);
	});
});

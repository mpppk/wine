import { describe, expect, it } from "vitest";
import type { WineListCandidate } from "#/lib/ai/wine-list-extraction";
import { bulkRegisterFromScanInput } from "#/lib/import-batch/schema";
import {
	applyAlreadyRecordedDefaults,
	buildBulkRegisterInput,
	buildImportCards,
	detachExisting,
	dialogIndexForDisplayPhoto,
	displayPhotoForImportCard,
	type ImportCardState,
	isFullyRecorded,
	patchImportCard,
	photoBoxesForDialogEdit,
	photosForImportCardDialog,
	primarySelectionForDialogIndex,
	recordedDaysForCard,
	recordedDaysLabel,
	registrationPhotoIndexes,
	resolveReviewPhotoPreviews,
	summarizeImportCards,
	validateImportCards,
} from "./import-candidates";

function candidate(
	partial: Partial<WineListCandidate> = {},
): WineListCandidate {
	return {
		suggestions: { name: "Chablis" },
		photoIndexes: [0],
		photoKind: "bottle",
		...partial,
	};
}

/** カードを1件作って、テストごとに必要なところだけ差し替える。 */
function card(partial: Partial<ImportCardState> = {}): ImportCardState {
	const [base] = buildImportCards([candidate()]);
	if (!base) throw new Error("unreachable");
	return { ...base, ...partial };
}

describe("buildImportCards", () => {
	it("解析結果をカードの初期状態にする(既定は登録ON・見かけた)", () => {
		const [state] = buildImportCards([
			candidate({
				suggestions: {
					name: "Chablis Les Clos",
					producer: "Vincent Dauvissat",
					vintage: 2020,
					aopId: "chablis-grand-cru",
					grapeVarietyIds: ["chardonnay"],
				},
				price: 24000,
				photoIndexes: [0, 1],
			}),
		]);
		expect(state).toMatchObject({
			selected: true,
			drunk: false,
			sightingPrice: "24000",
			photoIndexes: [0, 1],
		});
		expect(state?.values).toMatchObject({
			name: "Chablis Les Clos",
			producer: "Vincent Dauvissat",
			vintage: "2020",
			status: "spotted",
			aopId: "chablis-grand-cru",
			regionId: undefined,
			countryId: undefined,
			grapeVarietyIds: ["chardonnay"],
		});
	});

	it("産地は最も細かい1つだけを初期値にする(AOPがあれば地域・国は落とす)", () => {
		const [withAop] = buildImportCards([
			candidate({
				suggestions: { aopId: "chablis", regionId: "bourgogne" },
			}),
		]);
		expect(withAop?.values.aopId).toBe("chablis");
		expect(withAop?.values.regionId).toBeUndefined();

		const [regionOnly] = buildImportCards([
			candidate({
				suggestions: { regionId: "bourgogne", countryId: "france" },
			}),
		]);
		expect(regionOnly?.values.aopId).toBeUndefined();
		expect(regionOnly?.values.regionId).toBe("bourgogne");
		expect(regionOnly?.values.countryId).toBeUndefined();

		const [countryOnly] = buildImportCards([
			candidate({ suggestions: { countryId: "france" } }),
		]);
		expect(countryOnly?.values.countryId).toBe("france");
	});

	it("リスト記載の価格は目撃記録側に入れる(店ごとに違うため)", () => {
		const [state] = buildImportCards([candidate({ price: 9800 })]);
		expect(state?.sightingPrice).toBe("9800");
		// 銘柄に価格欄は無い(#570)
		expect(state?.values).not.toHaveProperty("price");
	});

	it("参考サイト・価格は表示用に持ち回る(フォームには流し込まない)", () => {
		const [withRefs] = buildImportCards([
			candidate({
				referenceLinks: [{ url: "https://example.com/a", title: "t" }],
				prices: [{ source: "aaa.com", amountJpy: 2000 }],
			}),
		]);
		expect(withRefs?.referenceLinks).toEqual([
			{ url: "https://example.com/a", title: "t" },
		]);
		expect(withRefs?.prices).toEqual([{ source: "aaa.com", amountJpy: 2000 }]);

		const [withoutRefs] = buildImportCards([candidate()]);
		expect(withoutRefs?.referenceLinks).toBeUndefined();
		expect(withoutRefs?.prices).toBeUndefined();
	});

	it("カードごとに異なる localId を振る(入力欄の id 衝突を防ぐ)", () => {
		const cards = buildImportCards([candidate(), candidate(), candidate()]);
		expect(new Set(cards.map((c) => c.localId)).size).toBe(3);
	});
});

describe("detachExisting", () => {
	it("既存一致を外す(編集したら新規作成に切り替わる)", () => {
		const withExisting = card({
			existing: {
				id: "e1",
				name: "Chablis",
				vintage: 2020,
				status: "finished",
			},
		});
		expect(detachExisting(withExisting).existing).toBeUndefined();
	});

	it("既存一致が無ければ同じ参照を返す(不要な再レンダリングを作らない)", () => {
		const plain = card();
		expect(detachExisting(plain)).toBe(plain);
	});
});

describe("summarizeImportCards / validateImportCards", () => {
	it("チェックの入ったカードだけを数える", () => {
		const summary = summarizeImportCards([
			card({ localId: "a" }),
			card({ localId: "b", selected: false }),
			card({
				localId: "c",
				existing: { id: "e1", name: "既存", vintage: null, status: "owned" },
			}),
			card({ localId: "d", drunk: true }),
		]);
		expect(summary).toEqual({ selected: 3, create: 2, attach: 1, drunk: 1 });
	});

	it("1件も選ばれていなければ送信できない", () => {
		expect(validateImportCards([card({ selected: false })])).toContain(
			"1つ以上",
		);
	});

	it("名前が空の新規カードが選ばれていれば送信できない", () => {
		const nameless = card({ values: { ...card().values, name: "  " } });
		expect(validateImportCards([nameless])).toContain("名前");
	});

	it("名前が空でも既存一致なら送信できる(銘柄を作らないため)", () => {
		const attach = card({
			values: { ...card().values, name: "" },
			existing: { id: "e1", name: "既存", vintage: null, status: "spotted" },
		});
		expect(validateImportCards([attach])).toBeNull();
	});
});

describe("buildBulkRegisterInput", () => {
	const meta = { photoCount: 2, seenOn: "2026-08-01" };

	// 受け取って開いた回(#474 のジョブ化)は手元に File が無く、写真はサーバから
	// 引き継ぐ。そこで申告枚数に「手元の File の枚数」= 0 を渡すと、候補が
	// photoIndexes で写真を指しているぶん検証に落ちて**登録ごと弾かれる**
	// (#482 の本番確認で実際に踏んだ)。申告枚数と photoIndex の整合を固定する。
	it("申告枚数が写真番号を下回る入力はスキーマに弾かれる (#482)", () => {
		const built = buildBulkRegisterInput([card({ localId: "a" })], {
			...meta,
			photoCount: 0,
		});
		expect(built.items[0]?.sighting?.photoIndex).toBe(0);
		expect(bulkRegisterFromScanInput.safeParse(built).success).toBe(false);

		// 引き継ぎ元の枚数を渡せば通る(これが修正後の実際の入力)。
		expect(
			bulkRegisterFromScanInput.safeParse(
				buildBulkRegisterInput([card({ localId: "a" })], {
					...meta,
					photoCount: 1,
				}),
			).success,
		).toBe(true);
	});

	it("チェックの外れたカードは送らない", () => {
		const input = buildBulkRegisterInput(
			[card({ localId: "a" }), card({ localId: "b", selected: false })],
			meta,
		);
		expect(input.items).toHaveLength(1);
	});

	it("新規カードは銘柄と目撃記録を送る(銘柄の入力規約は buildCreateInput と共有)", () => {
		const input = buildBulkRegisterInput(
			[
				card({
					values: {
						name: "Barolo Brunate",
						status: "spotted",
						vintage: "2018",
						producer: "Giuseppe Rinaldi",
						aopId: "barolo",
						regionId: undefined,
						countryId: undefined,
						grapeVarietyIds: ["nebbiolo"],
						note: "",
					},
					sightingPrice: "28000",
					photoIndexes: [1],
				}),
			],
			meta,
		);
		expect(input.items[0]).toEqual({
			wine: {
				name: "Barolo Brunate",
				status: "spotted",
				vintage: 2018,
				producer: "Giuseppe Rinaldi",
				aopId: "barolo",
				grapeVarietyIds: ["nebbiolo"],
			},
			sighting: { photoIndex: 1, photoIndexes: [1], price: 28000 },
		});
	});

	it("既存一致のカードは銘柄を作らず existingId で送る", () => {
		const input = buildBulkRegisterInput(
			[
				card({
					existing: {
						id: "entry-1",
						name: "Chablis",
						vintage: 2020,
						status: "finished",
					},
				}),
			],
			meta,
		);
		expect(input.items[0]).toMatchObject({ existingId: "entry-1" });
		expect(input.items[0]).not.toHaveProperty("wine");
	});

	it("参考サイト・市場価格は銘柄の参考情報として送る(目撃記録とは別)", () => {
		const input = buildBulkRegisterInput(
			[
				card({
					referenceLinks: [{ url: "https://example.com/a", title: "t" }],
					prices: [{ source: "aaa.com", amountJpy: 2000 }],
				}),
			],
			meta,
		);
		expect(input.items[0]).toMatchObject({
			referenceLinks: [{ url: "https://example.com/a", title: "t" }],
			prices: [{ source: "aaa.com", amountJpy: 2000 }],
		});
		// サーバの入力境界を通る(DB列の追加までは保存しない)
		expect(bulkRegisterFromScanInput.safeParse(input).success).toBe(true);
	});

	it("参考サイト・市場価格が無ければ送らない", () => {
		const input = buildBulkRegisterInput([card()], meta);
		expect(input.items[0]).not.toHaveProperty("referenceLinks");
		expect(input.items[0]).not.toHaveProperty("prices");
	});

	it("体験記録は1件のまま、対応写真のすべてを番号の一覧で持たせる(#574)", () => {
		const input = buildBulkRegisterInput(
			[card({ photoIndexes: [0, 1] })],
			meta,
		);
		// 写真ごとに体験記録を作ると encounterCount が水増しされるので記録は1件のまま。
		// photoIndex は先頭1枚の後方互換として残す。
		expect(input.items[0]?.sighting?.photoIndex).toBe(0);
		expect(input.items[0]?.sighting?.photoIndexes).toEqual([0, 1]);
		expect(bulkRegisterFromScanInput.safeParse(input).success).toBe(true);
	});

	it("対応写真が無ければ写真番号は載せない", () => {
		const input = buildBulkRegisterInput([card({ photoIndexes: [] })], meta);
		expect(input.items[0]?.sighting?.photoIndex).toBeUndefined();
		expect(input.items[0]?.sighting?.photoIndexes).toBeUndefined();
	});

	it("photoIndexes が申告枚数を超える入力はスキーマに弾かれる", () => {
		const built = buildBulkRegisterInput([card({ photoIndexes: [0, 1] })], {
			...meta,
			photoCount: 1,
		});
		expect(built.items[0]?.sighting?.photoIndexes).toEqual([0, 1]);
		expect(bulkRegisterFromScanInput.safeParse(built).success).toBe(false);
	});

	it("「飲んだ」トグルON なら中身が空でも飲用記録を作る", () => {
		const input = buildBulkRegisterInput([card({ drunk: true })], meta);
		expect(input.items[0]?.tasting).toEqual({});
	});

	it("「飲んだ」トグルOFF なら飲用記録は送らない", () => {
		const input = buildBulkRegisterInput(
			[
				card({
					drunk: false,
					tasting: { drankOn: "2026-07-01", rating: 4, memo: "" },
				}),
			],
			meta,
		);
		expect(input.items[0]?.tasting).toBeUndefined();
	});

	it("場所は既存の選択と新規作成を排他で送る", () => {
		expect(
			buildBulkRegisterInput([card()], { ...meta, placeId: "p1" }),
		).toMatchObject({ placeId: "p1" });
		expect(
			buildBulkRegisterInput([card()], { ...meta, newPlaceName: " ビストロ " }),
		).toMatchObject({ newPlace: { name: "ビストロ" } });
		// 空白だけの名前は新規作成として送らない(サーバの min(1) で弾かれる前に落とす)
		expect(
			buildBulkRegisterInput([card()], { ...meta, newPlaceName: "   " }),
		).not.toHaveProperty("newPlace");
	});
});

describe("registrationPhotoIndexes", () => {
	it("AIの対応と単体の写真の和集合を重複除去・昇順で返す", () => {
		expect(
			registrationPhotoIndexes({ photoIndexes: [2, 0], bottlePhotoIndex: 2 }),
		).toEqual([0, 2]);
		expect(registrationPhotoIndexes({ photoIndexes: [1] })).toEqual([1]);
		expect(registrationPhotoIndexes({ photoIndexes: [] })).toEqual([]);
	});
});

// ---- 銘柄ごとの写真の手当て(#473) ----------------------------------------

describe("写真の手当て", () => {
	const meta = { photoCount: 3 };

	it("その1本だけを写した写真があれば、目撃記録の写真番号にそれを使う", () => {
		// 目撃記録の photoIndex は**銘柄写真の取得元にもなる**(サーバが複製する)ので、
		// 単体の写真があるならそちらを指しておく必要がある。
		const [state] = buildImportCards([
			candidate({ photoIndexes: [0, 2], bottlePhotoIndex: 2 }),
		]);
		if (!state) throw new Error("unreachable");
		const input = buildBulkRegisterInput([state], meta);
		expect(input.items[0]?.sighting?.photoIndex).toBe(2);
		// 登録するのは対応写真のすべて(単体の写真を含む和集合)
		expect(input.items[0]?.sighting?.photoIndexes).toEqual([0, 2]);
		// 手元の写真で足りるので web 画像は送らない
		expect(input.items[0]?.webPhoto).toBeUndefined();
	});

	it("適切な写真が無ければ web 画像のURLと注記を送る", () => {
		const [state] = buildImportCards([
			candidate({
				photoIndexes: [1],
				imageUrl: "https://example.com/barolo.jpg",
				imageNote: "2019年のラベル画像です",
				photoKind: "web",
			}),
		]);
		if (!state) throw new Error("unreachable");
		expect(state.photoKind).toBe("web");
		const input = buildBulkRegisterInput([state], meta);
		expect(input.items[0]?.webPhoto).toEqual({
			url: "https://example.com/barolo.jpg",
			note: "2019年のラベル画像です",
			photoKind: "web",
		});
		// 一括登録の写真へのフォールバック用に、写真番号は従来どおり載る
		expect(input.items[0]?.sighting?.photoIndex).toBe(1);
		expect(bulkRegisterFromScanInput.safeParse(input).success).toBe(true);
	});

	it("既存エントリへの目撃追加には web 画像を送らない(ユーザの写真を差し替えない)", () => {
		const [state] = buildImportCards([
			candidate({
				imageUrl: "https://example.com/barolo.jpg",
				photoKind: "web",
				existing: { id: "e1", name: "Barolo", vintage: 2018, status: "owned" },
			}),
		]);
		if (!state) throw new Error("unreachable");
		const input = buildBulkRegisterInput([state], meta);
		expect(input.items[0]?.existingId).toBe("e1");
		expect(input.items[0]?.webPhoto).toBeUndefined();
	});

	it("手元の写真の銘柄は由来 bottle でカード化し、webPhoto は送らない", () => {
		const [state] = buildImportCards([
			candidate({
				photoIndexes: [0, 2],
				bottlePhotoIndex: 2,
				photoKind: "bottle",
			}),
		]);
		expect(state?.photoKind).toBe("bottle");
	});
});

// ---- 利用画像の自動選択(IMPL-5) ------------------------------------------
//
// 表示する画像は「登録時に実際に使われる画像」と一致させる。番号の決め方は
// buildBulkRegisterInput の目撃記録の写真番号と同じにする。

describe("displayPhotoForImportCard", () => {
	const PREVIEWS = ["blob:photo-0", "blob:photo-1", "blob:photo-2"];

	it("新規の web 由来は web 画像を出す(プレビュー不要)", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [1],
				}),
				[],
			),
		).toEqual({
			src: "https://example.com/barolo.jpg",
			isWebPhoto: true,
			box: null,
		});
	});

	it("bottle_photo_index があればそれを出す(複数関連時の自動選択)", () => {
		expect(
			displayPhotoForImportCard(
				card({ photoIndexes: [0, 2], bottlePhotoIndex: 2 }),
				PREVIEWS,
			),
		).toEqual({ src: "blob:photo-2", isWebPhoto: false, box: null });
	});

	it("無ければ関連写真の先頭を出す(目撃記録の写真番号と同じ)", () => {
		const state = card({ photoIndexes: [1, 2] });
		expect(displayPhotoForImportCard(state, PREVIEWS)).toEqual({
			src: "blob:photo-1",
			isWebPhoto: false,
			box: null,
		});
		// 登録側の番号と一致すること(表示と登録で違う写真を指さない)
		const input = buildBulkRegisterInput([state], { photoCount: 3 });
		expect(input.items[0]?.sighting?.photoIndex).toBe(1);
	});

	it("既存一致の web 由来は web 画像を出さず手元写真に落とす(取り込まないため)", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [0],
					existing: {
						id: "e1",
						name: "Barolo",
						vintage: 2018,
						status: "owned",
					},
				}),
				PREVIEWS,
			),
		).toEqual({ src: "blob:photo-0", isWebPhoto: false, box: null });
	});

	it("既存一致の手元写真は目撃記録の写真を出す", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoIndexes: [2],
					existing: {
						id: "e1",
						name: "Barolo",
						vintage: 2018,
						status: "owned",
					},
				}),
				PREVIEWS,
			),
		).toEqual({ src: "blob:photo-2", isWebPhoto: false, box: null });
	});

	it("該当のプレビューが無ければ null(サムネイルを出さない)", () => {
		// 受け取って開いた回は手元に写真が無い
		expect(displayPhotoForImportCard(card(), [])).toBeNull();
		// 範囲外の番号も null(存在しない写真を指さない)
		expect(
			displayPhotoForImportCard(card({ photoIndexes: [9] }), PREVIEWS),
		).toBeNull();
		expect(
			displayPhotoForImportCard(
				card({ photoIndexes: [0], bottlePhotoIndex: 9 }),
				PREVIEWS,
			),
		).toBeNull();
	});
});

describe("resolveReviewPhotoPreviews", () => {
	it("手元に写真がある回は手元プレビューを優先する", () => {
		expect(
			resolveReviewPhotoPreviews(
				["blob:photo-0"],
				["/api/images/wines/u/job/p0.jpg"],
			),
		).toEqual(["blob:photo-0"]);
	});

	it("受け取って開いた回（手元が空）はジョブの写真を使う", () => {
		const jobUrls = [
			"/api/images/wines/u/job/p0.jpg",
			"/api/images/wines/u/job/p1.jpg",
		];
		expect(resolveReviewPhotoPreviews([], jobUrls)).toEqual(jobUrls);
		// 選ぶ規則は displayPhotoForImportCard と同じ入口に載る——
		// ジョブ写真を渡せば手元写真のカードにサムネイルが出る
		expect(
			displayPhotoForImportCard(
				card({ photoIndexes: [1] }),
				resolveReviewPhotoPreviews([], jobUrls),
			),
		).toEqual({
			src: "/api/images/wines/u/job/p1.jpg",
			isWebPhoto: false,
			box: null,
		});
	});

	it("どちらも無ければ空（サムネイルなし）", () => {
		expect(resolveReviewPhotoPreviews([], undefined)).toEqual([]);
		expect(resolveReviewPhotoPreviews([], [])).toEqual([]);
	});
});

// ---- 代表画像の上書き(#568) -------------------------------------------------
//
// タップダイアログの「代表画像として選択」はカードの表示だけを上書きする。
// 無効な上書き(範囲外・取り込めない web)は黙って自動選択へ落とす。

describe("primaryPhoto による代表画像の上書き", () => {
	const PREVIEWS = ["blob:photo-0", "blob:photo-1", "blob:photo-2"];

	it("手元写真の上書きが自動選択より優先される", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoIndexes: [0, 2],
					bottlePhotoIndex: 2,
					primaryPhoto: { kind: "preview", previewIndex: 0 },
				}),
				PREVIEWS,
			),
		).toEqual({ src: "blob:photo-0", isWebPhoto: false, box: null });
	});

	it("web 由来の新規銘柄は web への上書きができる", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [1],
					primaryPhoto: { kind: "web" },
				}),
				PREVIEWS,
			),
		).toEqual({
			src: "https://example.com/barolo.jpg",
			isWebPhoto: true,
			box: null,
		});
	});

	it("範囲外の番号の上書きは自動選択へ落とす(サムネイルを消さない)", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoIndexes: [1, 2],
					primaryPhoto: { kind: "preview", previewIndex: 9 },
				}),
				PREVIEWS,
			),
		).toEqual({ src: "blob:photo-1", isWebPhoto: false, box: null });
	});

	it("既存一致の web への上書きは手元写真へ落とす(取り込まないため)", () => {
		expect(
			displayPhotoForImportCard(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [0],
					existing: {
						id: "e1",
						name: "Barolo",
						vintage: 2018,
						status: "owned",
					},
					primaryPhoto: { kind: "web" },
				}),
				PREVIEWS,
			),
		).toEqual({ src: "blob:photo-0", isWebPhoto: false, box: null });
	});

	it("上書きしても登録ペイロードの目撃写真番号は変わらない(表示専用)", () => {
		const state = card({
			photoIndexes: [0, 2],
			bottlePhotoIndex: 2,
			primaryPhoto: { kind: "preview", previewIndex: 0 },
		});
		const input = buildBulkRegisterInput([state], { photoCount: 3 });
		expect(input.items[0]?.sighting?.photoIndex).toBe(2);
	});
});

// ---- タップダイアログの一覧と位置(#568) ---------------------------------------

describe("photosForImportCardDialog", () => {
	const PREVIEWS = ["blob:photo-0", "blob:photo-1", "blob:photo-2"];

	it("web 画像 → bottle → 関連順に並べ、重複を除く", () => {
		expect(
			photosForImportCardDialog(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [2, 0, 2],
					bottlePhotoIndex: 1,
				}),
				PREVIEWS,
			).map((photo) => photo.src),
		).toEqual([
			"https://example.com/barolo.jpg",
			"blob:photo-1",
			"blob:photo-2",
			"blob:photo-0",
		]);
	});

	it("既存一致の web 由来は web 画像を入れない(取り込まないため)", () => {
		expect(
			photosForImportCardDialog(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [0],
					existing: {
						id: "e1",
						name: "Barolo",
						vintage: 2018,
						status: "owned",
					},
				}),
				PREVIEWS,
			).map((photo) => photo.src),
		).toEqual(["blob:photo-0"]);
	});

	it("プレビューの無い番号は落とす(受け取って開いた回は web だけ)", () => {
		expect(
			photosForImportCardDialog(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [0],
				}),
				[],
			).map((photo) => photo.src),
		).toEqual(["https://example.com/barolo.jpg"]);
		expect(photosForImportCardDialog(card({ photoIndexes: [0] }), [])).toEqual(
			[],
		);
	});

	it("一覧の各写真は代表選択の値を持つ", () => {
		expect(
			photosForImportCardDialog(
				card({
					photoKind: "web",
					imageUrl: "https://example.com/barolo.jpg",
					photoIndexes: [1],
				}),
				PREVIEWS,
			).map((photo) => photo.selection),
		).toEqual([{ kind: "web" }, { kind: "preview", previewIndex: 1 }]);
	});
});

describe("dialogIndexForDisplayPhoto / primarySelectionForDialogIndex", () => {
	const PREVIEWS = ["blob:photo-0", "blob:photo-1", "blob:photo-2"];

	it("自動選択のサムネイルの位置を指す", () => {
		const state = card({ photoIndexes: [0, 2], bottlePhotoIndex: 2 });
		// 一覧は bottle → 関連順なので bottle(2枚目)が先頭
		expect(dialogIndexForDisplayPhoto(state, PREVIEWS)).toBe(0);
		expect(
			primarySelectionForDialogIndex(
				state,
				PREVIEWS,
				dialogIndexForDisplayPhoto(state, PREVIEWS),
			),
		).toEqual({ kind: "preview", previewIndex: 2 });
	});

	it("上書きした代表の位置を指す", () => {
		const state = card({
			photoIndexes: [0, 2],
			primaryPhoto: { kind: "preview", previewIndex: 0 },
		});
		expect(dialogIndexForDisplayPhoto(state, PREVIEWS)).toBe(0);
	});

	it("web 由来の新規銘柄は web の位置(先頭)を指す", () => {
		const state = card({
			photoKind: "web",
			imageUrl: "https://example.com/barolo.jpg",
			photoIndexes: [1],
		});
		expect(dialogIndexForDisplayPhoto(state, PREVIEWS)).toBe(0);
		expect(primarySelectionForDialogIndex(state, PREVIEWS, 1)).toEqual({
			kind: "preview",
			previewIndex: 1,
		});
	});

	it("一覧に無い位置は null(押せないボタンにしない)", () => {
		const state = card({ photoIndexes: [0] });
		expect(primarySelectionForDialogIndex(state, PREVIEWS, 9)).toBeNull();
	});
});

describe("写真の中の枠(#693)", () => {
	const BOX = { top: 0.1, bottom: 0.3, left: 0.2, right: 0.5 };
	const PREVIEWS = ["blob:photo-0", "blob:photo-1", "blob:photo-2"];

	it("候補の枠を正規化してカードに持たせる(ジョブ結果の JSON を信用しない)", () => {
		const [state] = buildImportCards([
			candidate({
				photoIndexes: [0, 1],
				photoBoxes: [
					{ photoIndex: 1, box: BOX },
					// 壊れた枠は落とす
					{ photoIndex: 0, box: { top: 2, bottom: 2, left: 0, right: 0 } },
				],
			}),
		]);
		expect(state?.photoBoxes).toEqual([{ photoIndex: 1, box: BOX }]);
		const [none] = buildImportCards([candidate()]);
		expect(none?.photoBoxes).toEqual([]);
	});

	it("サムネイルとダイアログに、その写真の枠を出す", () => {
		const state = card({
			photoIndexes: [1, 2],
			photoBoxes: [{ photoIndex: 1, box: BOX }],
		});
		expect(displayPhotoForImportCard(state, PREVIEWS)?.box).toEqual(BOX);
		expect(
			photosForImportCardDialog(state, PREVIEWS).map((p) => p.box),
		).toEqual([BOX, null]);
	});

	it("ダイアログでの編集は写真番号の枠を差し替える。web 画像は枠を持てない", () => {
		const state = card({
			photoKind: "web",
			imageUrl: "https://example.com/a.jpg",
			photoIndexes: [1, 2],
			photoBoxes: [{ photoIndex: 1, box: BOX }],
		});
		// 一覧は web → 写真1 → 写真2
		expect(photoBoxesForDialogEdit(state, PREVIEWS, 0, BOX)).toBeNull();
		expect(photoBoxesForDialogEdit(state, PREVIEWS, 2, BOX)).toEqual([
			{ photoIndex: 1, box: BOX },
			{ photoIndex: 2, box: BOX },
		]);
		expect(photoBoxesForDialogEdit(state, PREVIEWS, 1, null)).toEqual([]);
	});

	it("登録時は目撃記録が参照する写真の枠だけを送る", () => {
		const state = card({
			photoIndexes: [0],
			bottlePhotoIndex: 2,
			photoBoxes: [
				{ photoIndex: 0, box: BOX },
				{ photoIndex: 1, box: BOX },
				{ photoIndex: 2, box: BOX },
			],
		});
		const input = buildBulkRegisterInput([state], { photoCount: 3 });
		expect(input.items[0]?.sighting?.photoBoxes).toEqual([
			{ photoIndex: 0, box: BOX },
			{ photoIndex: 2, box: BOX },
		]);
		// サーバの入力スキーマを通る(枚数の範囲外は弾かれる)
		expect(bulkRegisterFromScanInput.safeParse(input).success).toBe(true);
		expect(
			bulkRegisterFromScanInput.safeParse({ ...input, photoCount: 2 }).success,
		).toBe(false);
		// 枠が無ければ送らない
		const plain = buildBulkRegisterInput([card()], { photoCount: 1 });
		expect(plain.items[0]?.sighting).not.toHaveProperty("photoBoxes");
	});

	it("サーバの入力スキーマは枚数の範囲外を指す枠を弾く", () => {
		const input = {
			photoCount: 1,
			items: [
				{
					wine: { name: "A" },
					sighting: {
						photoIndexes: [0],
						photoBoxes: [{ photoIndex: 1, box: BOX }],
					},
				},
			],
		};
		expect(bulkRegisterFromScanInput.safeParse(input).success).toBe(false);
		expect(
			bulkRegisterFromScanInput.safeParse({ ...input, photoCount: 2 }).success,
		).toBe(true);
	});

	it("既存一致のカードも枠を送る(体験記録のバッチ写真に重ねるため)", () => {
		const state = card({
			existing: { id: "x", name: "A", vintage: null, status: "spotted" },
			photoIndexes: [0],
			photoBoxes: [{ photoIndex: 0, box: BOX }],
		});
		const input = buildBulkRegisterInput([state], { photoCount: 1 });
		expect(input.items[0]?.sighting?.photoBoxes).toEqual([
			{ photoIndex: 0, box: BOX },
		]);
	});
});

describe("同じ日に記録済みのカードの既定除外(#706)", () => {
	const existing = {
		id: "w1",
		name: "Chablis",
		vintage: null,
		status: "spotted" as const,
	};
	const days = {
		w1: [{ occurredOn: "2026-12-03", placeName: "エノテカ" }],
	};

	it("既存一致があり同じ日の記録があるカードを判定する", () => {
		expect(recordedDaysForCard(card({ existing }), days, "2026-12-03")).toEqual(
			{ dates: ["2026-12-03"], recorded: [days.w1[0]] },
		);
		expect(recordedDaysForCard(card({ existing }), days, "2026-12-04")).toBe(
			null,
		);
		// 新規作成になるカードは対象外
		expect(recordedDaysForCard(card(), days, "2026-12-03")).toBeNull();
	});

	it("記録済みのカードを既定で選択から外し、印を付ける", () => {
		const [next] = applyAlreadyRecordedDefaults(
			[card({ existing })],
			days,
			"2026-12-03",
		);
		expect(next).toMatchObject({ selected: false, autoDeselected: true });
	});

	it("記録済みでないカードには触らない(変化が無ければ同じ配列を返す)", () => {
		const cards = [card({ existing }), card()];
		expect(applyAlreadyRecordedDefaults(cards, days, "2026-12-04")).toBe(cards);
	});

	it("撮影日を変えて記録済みでなくなったら、自動で外したカードだけ選択に戻す", () => {
		const auto = applyAlreadyRecordedDefaults(
			[card({ existing }), card({ existing, selected: false })],
			days,
			"2026-12-03",
		);
		const back = applyAlreadyRecordedDefaults(auto, days, "2026-12-04");
		expect(back[0]).toMatchObject({ selected: true });
		expect(back[0]?.autoDeselected).toBeUndefined();
		// 最初から利用者が外していたカードは戻さない
		expect(back[1]?.selected).toBe(false);
	});

	it("銘柄を編集して既存一致が外れたら、自動で外したカードは選択に戻る", () => {
		const [auto] = applyAlreadyRecordedDefaults(
			[card({ existing })],
			days,
			"2026-12-03",
		);
		if (!auto) throw new Error("unreachable");
		const [back] = applyAlreadyRecordedDefaults(
			[detachExisting(auto)],
			days,
			"2026-12-03",
		);
		expect(back?.selected).toBe(true);
	});

	it("利用者が選び直したカードは、記録済みでも外し直さない", () => {
		const [auto] = applyAlreadyRecordedDefaults(
			[card({ existing })],
			days,
			"2026-12-03",
		);
		if (!auto) throw new Error("unreachable");
		const reselected = patchImportCard(auto, { selected: true });
		expect(reselected.autoDeselected).toBe(false);
		const [again] = applyAlreadyRecordedDefaults(
			[reselected],
			days,
			"2026-12-03",
		);
		expect(again?.selected).toBe(true);
	});

	it("選択以外の変更では印を変えない", () => {
		const [auto] = applyAlreadyRecordedDefaults(
			[card({ existing })],
			days,
			"2026-12-03",
		);
		if (!auto) throw new Error("unreachable");
		expect(patchImportCard(auto, { drunk: true }).autoDeselected).toBe(true);
	});
});

describe("写真ごとの日付と同じ日の記録の除外(#712)", () => {
	const existing = {
		id: "w1",
		name: "Chablis",
		vintage: null,
		status: "spotted" as const,
	};
	const days = {
		w1: [{ occurredOn: "2026-12-03", placeName: "エノテカ" }],
	};
	// 写真0 = 12/3、写真1 = 12/5
	const photoDates = ["2026-12-03", "2026-12-05"];
	const twoDays = (partial: Partial<ImportCardState> = {}) =>
		card({ existing, photoIndexes: [0, 1], ...partial });

	it("カードの日付は写っていた写真の日付で決まる", () => {
		const recorded = recordedDaysForCard(
			twoDays(),
			days,
			"2026-12-10",
			photoDates,
		);
		expect(recorded).toEqual({
			dates: ["2026-12-03", "2026-12-05"],
			recorded: [days.w1[0]],
		});
		expect(isFullyRecorded(recorded)).toBe(false);
		// 12/3 の写真にだけ写っていれば、すべて記録済み
		expect(
			isFullyRecorded(
				recordedDaysForCard(
					card({ existing, photoIndexes: [0] }),
					days,
					"2026-12-10",
					photoDates,
				),
			),
		).toBe(true);
	});

	it("一部の日付だけ記録済みならカードは外さず、文言で残りだけ足すと伝える", () => {
		const cards = [twoDays()];
		expect(
			applyAlreadyRecordedDefaults(cards, days, "2026-12-10", photoDates),
		).toBe(cards);
		const recorded = recordedDaysForCard(
			twoDays(),
			days,
			"2026-12-10",
			photoDates,
		);
		if (!recorded) throw new Error("unreachable");
		expect(recordedDaysLabel(recorded, "2026-12-10")).toBe(
			"12/3(エノテカ)に記録済み。12/5の記録だけ追加します",
		);
	});

	it("すべての日付が記録済みならカードごと外す", () => {
		const [next] = applyAlreadyRecordedDefaults(
			[card({ existing, photoIndexes: [0] })],
			days,
			"2026-12-10",
			photoDates,
		);
		expect(next).toMatchObject({ selected: false, autoDeselected: true });
	});

	it("登録の入力に写真ごとの日付と、一部だけ記録済みの日付(skipDates)を載せる", () => {
		const input = buildBulkRegisterInput([twoDays()], {
			photoCount: 2,
			seenOn: "2026-12-10",
			photoDates,
			encounterDays: days,
		});
		expect(input.photoDates).toEqual(photoDates);
		expect(input.items[0]?.skipDates).toEqual(["2026-12-03"]);
		expect(bulkRegisterFromScanInput.safeParse(input).success).toBe(true);
	});

	it("すべて記録済みでも利用者が選んだカードは、除かずに全部作る", () => {
		const input = buildBulkRegisterInput(
			[card({ existing, photoIndexes: [0] })],
			{ photoCount: 2, photoDates, encounterDays: days },
		);
		expect(input.items[0]?.skipDates).toBeUndefined();
	});

	it("写真ごとの日付が1つも無い・枚数と合わないなら送らない", () => {
		expect(
			buildBulkRegisterInput([card()], {
				photoCount: 2,
				photoDates: [null, null],
			}).photoDates,
		).toBeUndefined();
		expect(
			buildBulkRegisterInput([card()], {
				photoCount: 2,
				photoDates: ["2026-12-03"],
			}).photoDates,
		).toBeUndefined();
	});
});

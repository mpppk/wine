import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CELLAR_FILTER_IDS } from "#/lib/drunk-wine/filter";
import { DRUNK_WINE_MAX_PAGE_SIZE } from "#/lib/drunk-wine/pagination";
import {
	MAX_FINGERPRINTS_PER_LOOKUP,
	photoFingerprintSchema,
} from "#/lib/drunk-wine/photo-fingerprint";
import { drunkWineReferenceInputs } from "#/lib/drunk-wine/reference-inputs";
import {
	deleteDrunkWinesInput,
	drunkWineFields,
	entryIdSchema,
	updateDrunkWineInput,
	wineTastingFields,
} from "#/lib/drunk-wine/schema";
import {
	createDrunkWineWithSightingInput,
	createWineEncounterInput,
	updateWineEncounterInput,
} from "#/lib/place/schema";
import * as alreadyRecordedService from "#/lib/services/already-recorded-service";
import * as drunkWineService from "#/lib/services/drunk-wine-service";
import * as photoFingerprintService from "#/lib/services/photo-fingerprint-service";
import { authMiddleware } from "./middleware";

// マイセラーのRPC。全てユーザ固有データなので認証必須。
// 写真アップロードはバイナリを扱うため server fn ではなく
// /api/wine-photos (FormData) で行う。

const entryId = entryIdSchema;

// 作成は銘柄・飲用記録・目撃記録を1リクエストで受ける(#495)。写真から登録した回の
// 「見かけた場所・見かけた日」が、記録フォームへ切り替えた時点で捨てられていた。
export const createDrunkWine = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(createDrunkWineWithSightingInput)
	.handler(({ data, context }) =>
		drunkWineService.createDrunkWine(context.user.id, data),
	);

export const updateDrunkWine = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	// 解析の参考サイト・市場価格。指定されたときだけ置き換える(未指定は変更しない)。
	// 空配列で「取得済みを消す」こともできる。形の定義は `drunkWineReferenceInputs`。
	.inputValidator(updateDrunkWineInput.extend(drunkWineReferenceInputs))
	.handler(({ data, context }) =>
		drunkWineService.updateDrunkWine(context.user.id, data),
	);

export const deleteDrunkWine = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(z.object({ id: entryId }))
	.handler(({ data, context }) =>
		drunkWineService.deleteDrunkWine(context.user.id, data.id),
	);

// 一覧のチェックボックス選択からのまとめ削除(Issue #363 案B)。上限(BULK_DELETE_MAX)は
// 1リクエストの大きさの歯止めで、これを超える選択はクライアントが分割して送る(#400)。
export const deleteDrunkWines = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(deleteDrunkWinesInput)
	.handler(({ data, context }) =>
		drunkWineService.deleteDrunkWines(context.user.id, data.ids),
	);

// 一覧はページネーション付き(#254)。地図は全ピンが要るので limit を渡さない。
export const listDrunkWines = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(
		z
			.object({
				filter: z.enum(CELLAR_FILTER_IDS).optional(),
				limit: z.number().int().min(1).max(DRUNK_WINE_MAX_PAGE_SIZE).optional(),
				cursor: z.string().max(200).nullish(),
			})
			.optional(),
	)
	.handler(({ data, context }) =>
		drunkWineService.listDrunkWines(context.user.id, data ?? {}),
	);

/**
 * 地図の情報パネル(AopDetailPanel)の「マイセラー」欄。表示中のAOPを紐付けた
 * 自分の登録を引く。aopId の完全一致で、件数はAOP単位なのでページングしない。
 */
export const listDrunkWinesByAop = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(z.object({ aopId: drunkWineFields.aopId.unwrap() }))
	.handler(({ data, context }) =>
		drunkWineService.listDrunkWinesByAop(context.user.id, data.aopId),
	);

/**
 * 一覧チップの件数。ページに載っていない行も数えるので集計だけを引く(#254)。
 * 場所で絞り込んでいるときは同じ母集合で数える(チップと一覧の食い違いを防ぐ)。
 */
export const countCellarFilters = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(
		z.object({ placeId: z.string().min(1).max(80).optional() }).optional(),
	)
	.handler(({ data, context }) =>
		drunkWineService.countCellarFilters(context.user.id, data ?? {}),
	);

export const getDrunkWine = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(z.object({ id: entryId }))
	.handler(({ data, context }) =>
		drunkWineService.getDrunkWine(context.user.id, data.id),
	);

// ---- 体験記録(Issue #606) -------------------------------------------------
// 「そのワインに出会った1回」が1行で、飲んだかどうかは drank で表す。
// 旧2テーブル体制の list/add/update/deleteWineTasting・list/add/update/
// deleteWineSighting は PR2 で UI とともに廃止し、サービス層の互換アダプタ
// (MCP 用)だけを残す。

export const listWineEncounters = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(z.object({ drunkWineId: entryId }))
	.handler(({ data, context }) =>
		drunkWineService.listWineEncounters(context.user.id, data.drunkWineId),
	);

export const addWineEncounter = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	// 場所の新規作成(newPlace)も受ける。placeId との排他は
	// createWineEncounterInput の refine が持つ。
	.inputValidator(createWineEncounterInput.extend({ drunkWineId: entryId }))
	.handler(({ data, context }) => {
		const { drunkWineId, ...encounter } = data;
		return drunkWineService.addWineEncounter(
			context.user.id,
			drunkWineId,
			encounter,
		);
	});

export const updateWineEncounter = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(updateWineEncounterInput)
	.handler(({ data, context }) =>
		drunkWineService.updateWineEncounter(context.user.id, data),
	);

export const deleteWineEncounter = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(z.object({ id: entryId }))
	.handler(({ data, context }) =>
		drunkWineService.deleteWineEncounter(context.user.id, data.id),
	);

/** 「飲んだ」ボタン。飲用記録の追加と status='finished' を1操作で行う。 */
export const markWineDrunk = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(z.object({ id: entryId, ...wineTastingFields }))
	.handler(({ data, context }) => {
		const { id, ...tasting } = data;
		return drunkWineService.markWineDrunk(context.user.id, id, tasting);
	});

// ---- 「同じ日に記録済み」の材料(#706) --------------------------------------
// どの写真を登録したか忘れて同じものをもう一度登録しようとしたとき、登録画面が
// 既定で除外するための材料。判定は `#/lib/drunk-wine/already-recorded` が持つ。

/** 一括登録のレビューに並ぶ既存一致の銘柄について、体験記録の日付を引く。 */
export const listEncounterDaysForWines = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(
		z.object({
			wineIds: z
				.array(entryId)
				.max(alreadyRecordedService.MAX_WINES_PER_ENCOUNTER_DAYS_QUERY),
		}),
	)
	.handler(({ data, context }) =>
		alreadyRecordedService.listEncounterDaysForWines(
			context.user.id,
			data.wineIds,
		),
	);

/**
 * 選んだ写真が登録済みかを指紋で照合する(#707)。結果は入力と同じ順。
 *
 * 読み取りだが POST にする。指紋は1枚あたり100字ほどあり、写真ウィザードの上限まで
 * 選ぶと GET のクエリ文字列には長すぎる。
 */
export const findRegisteredPhotos = createServerFn({ method: "POST" })
	.middleware([authMiddleware])
	.inputValidator(
		z.object({
			fingerprints: z
				.array(photoFingerprintSchema)
				.max(MAX_FINGERPRINTS_PER_LOOKUP),
		}),
	)
	.handler(({ data, context }) =>
		photoFingerprintService.findRegisteredPhotos(
			context.user.id,
			data.fingerprints,
		),
	);

/**
 * 解析結果の自動入力候補を既存セラーと照合する(解析ジョブの受け取り経路)。
 * 照合規則は一括抽出と同じ(`matchExistingEntries`)。
 */
export const findExistingWineMatch = createServerFn({ method: "GET" })
	.middleware([authMiddleware])
	.inputValidator(
		z.object({
			name: z.string().max(200),
			producer: z.string().max(200).optional(),
			vintage: z.number().int().min(1800).max(2100).optional(),
			aopId: z.string().max(120).optional(),
		}),
	)
	.handler(({ data, context }) =>
		alreadyRecordedService.findExistingWineMatch(context.user.id, data),
	);

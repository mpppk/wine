import { createFileRoute } from "@tanstack/react-router";
import {
	PHOTO_FINGERPRINTS_FIELD,
	parsePhotoFingerprintsField,
} from "#/lib/drunk-wine/photo-fingerprint";
import { HttpError } from "#/lib/errors";
import {
	apiJson,
	apiJsonError,
	readImageFormData,
	readPhotoFiles,
	requireApiSession,
} from "#/lib/images/form-api";
import { reportServerException } from "#/lib/observability/server-exception";
import { MAX_PHOTOS_PER_IMPORT_BATCH } from "#/lib/place/schema";
import { saveImportBatchPhotos } from "#/lib/services/import-batch-service";
import { recordPhotoFingerprints } from "#/lib/services/photo-fingerprint-service";

// 一括登録バッチの写真アップロード(Issue #358 の2段階目)。R2キーが batchId 依存
// なので、bulkRegisterFromScan でバッチが確定してからこちらへ送る。
//
// /api/wine-photos との違い:
//  - 全置換の同期ではなく**1回きりの保存**(目撃記録の photoIndex が既に配列を
//    指しているため、差し替え・並べ替えの概念が無い)。保存済みなら 409
//  - 枚数上限が MAX_PHOTOS_PER_IMPORT_BATCH(10枚)
//  - 一覧用サムネイルは送らない。リスト写真を並べる画面が無く、表示は目撃履歴の
//    1枚だけなので、配信側の原寸フォールバックで足りる
//
// FormData:
//  - batchId=対象バッチID(本人所有のみ。所有権はサービス層で userId と突合)
//  - photo=File(撮影順。この順が photoIndex になる)
//  - fingerprints=元写真の指紋の JSON 配列(photo と同じ順・任意。#707)

export const Route = createFileRoute("/api/import-batch-photos")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const session = await requireApiSession(request);
				if (session instanceof Response) return session;

				const formData = await readImageFormData(
					request,
					MAX_PHOTOS_PER_IMPORT_BATCH,
				);
				if (formData instanceof Response) return formData;

				const batchId = formData.get("batchId");
				if (typeof batchId !== "string" || batchId.length === 0) {
					return apiJsonError("No batchId provided", 400);
				}

				const files = readPhotoFiles(formData, MAX_PHOTOS_PER_IMPORT_BATCH);
				if (files instanceof Response) return files;

				try {
					const batch = await saveImportBatchPhotos(
						session.user.id,
						batchId,
						await Promise.all(
							files.map(async (file) => ({
								bytes: await file.arrayBuffer(),
								mimeType: file.type,
							})),
						),
					);
					// 登録の確定なので元写真の指紋も記録する(#707)。所有権は
					// saveImportBatchPhotos が確かめ済み。失敗しても写真の保存は成功のまま
					await recordPhotoFingerprints(
						session.user.id,
						parsePhotoFingerprintsField(
							formData.get(PHOTO_FINGERPRINTS_FIELD),
							files.length,
						),
						{ batchId },
					);
					return apiJson({ batch });
				} catch (e) {
					// サービス層の HttpError(404/409/400)は status と文言を透過する(#153)
					if (e instanceof HttpError) {
						return apiJsonError(e.message, e.status);
					}
					reportServerException(
						"import batch photo save failed",
						{
							userId: session.user.id,
							batchId,
							err: e,
						},
						{ source: "api", tags: { route: "/api/import-batch-photos" } },
					);
					return apiJsonError("写真の保存に失敗しました", 500);
				}
			},
		},
	},
});

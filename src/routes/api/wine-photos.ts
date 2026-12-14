import { createFileRoute } from "@tanstack/react-router";
import { MAX_PHOTO_BYTES, MAX_PHOTOS_PER_ENTRY } from "#/lib/drunk-wine/photo";
import {
	PHOTO_FINGERPRINTS_FIELD,
	parsePhotoFingerprintsField,
} from "#/lib/drunk-wine/photo-fingerprint";
import { HttpError } from "#/lib/errors";
import {
	API_ERROR_MESSAGES,
	apiJson,
	apiJsonError,
	readImageFormData,
	requireApiSession,
	validateDeclaredPhotoFiles,
} from "#/lib/images/form-api";
import { reportServerException } from "#/lib/observability/server-exception";
import {
	type PhotoLayoutItem,
	syncCellarEntryPhotos,
} from "#/lib/services/drunk-wine-service";
import { recordPhotoFingerprints } from "#/lib/services/photo-fingerprint-service";

// マイセラーのワイン写真アップロード。/api/upload(アバター専用・ユーザ毎1キー固定)
// とはキー体系が異なるため別ルートにする。写真集合を「最終並び順」で全置換で同期する
// (追加・削除・並べ替え・差し替えを1回のPOSTで反映)。
// FormData:
//  - entryId=対象エントリID(本人所有のみ。所有権はサービス層で userId と突合)
//  - photo=File(新規追加ぶん。0個以上。順序は layout の new.index が参照する)
//  - thumb=File(任意。photo と同じ順の一覧用サムネイル。#237)
//  - fingerprints=元写真の指紋の JSON 配列(任意。photo と同じ順。#707)
//  - layout=JSON文字列。最終並び順の配列で各要素は
//      { "type": "existing", "key": R2キー } … 既存写真を保持
//      { "type": "new", "index": number }    … photo[index] を新規追加
// R2キーの実体はサービス層が採番するため、クライアントは new を index で指す。

type LayoutEntry =
	| { type: "existing"; key: string }
	| { type: "new"; index: number };

/** layout JSON をパース・検証する。不正なら null を返す(呼び出し側で400)。 */
function parseLayout(raw: unknown, fileCount: number): LayoutEntry[] | null {
	if (typeof raw !== "string") return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed)) return null;
	const out: LayoutEntry[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== "object") return null;
		const rec = item as Record<string, unknown>;
		if (rec.type === "existing") {
			if (typeof rec.key !== "string" || rec.key.length === 0) return null;
			out.push({ type: "existing", key: rec.key });
		} else if (rec.type === "new") {
			if (
				typeof rec.index !== "number" ||
				!Number.isInteger(rec.index) ||
				rec.index < 0 ||
				rec.index >= fileCount
			) {
				return null;
			}
			out.push({ type: "new", index: rec.index });
		} else {
			return null;
		}
	}
	return out;
}

export const Route = createFileRoute("/api/wine-photos")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const session = await requireApiSession(request);
				if (session instanceof Response) return session;

				const formData = await readImageFormData(request);
				if (formData instanceof Response) return formData;

				const entryId = formData.get("entryId");
				if (typeof entryId !== "string" || entryId.length === 0) {
					return apiJsonError("No entryId provided", 400);
				}

				const files = formData
					.getAll("photo")
					.filter((f): f is File => f instanceof File);
				// 一覧用サムネイル(#237)。photo と同じ順で並ぶ想定で、生成できなかった
				// ぶんは欠けうる。無ければ配信ルートが原寸へフォールバックするので必須にしない。
				const thumbs = formData
					.getAll("thumb")
					.filter((f): f is File => f instanceof File);
				const invalid = validateDeclaredPhotoFiles(files);
				if (invalid) return invalid;

				const layout = parseLayout(formData.get("layout"), files.length);
				if (!layout) {
					return apiJsonError("Invalid layout", 400);
				}
				if (layout.length > MAX_PHOTOS_PER_ENTRY) {
					return apiJsonError(API_ERROR_MESSAGES.tooManyPhotos, 400);
				}

				// layout(index参照)を実バイト列へ解決してサービス層の PhotoLayoutItem に変換
				const items: PhotoLayoutItem[] = [];
				for (const entry of layout) {
					if (entry.type === "existing") {
						items.push({ kind: "existing", key: entry.key });
						continue;
					}
					const file = files[entry.index];
					if (!file) return apiJsonError("Invalid layout", 400);
					const thumb = thumbs[entry.index];
					items.push({
						kind: "new",
						bytes: await file.arrayBuffer(),
						mimeType: file.type,
						// サムネイルは原寸より大きくならない前提だが、念のため上限は共有する
						...(thumb && thumb.size <= MAX_PHOTO_BYTES
							? { thumbBytes: await thumb.arrayBuffer() }
							: {}),
					});
				}

				try {
					const entry = await syncCellarEntryPhotos(
						session.user.id,
						entryId,
						items,
					);
					// 新しく足した写真の元写真の指紋を記録する(#707)。`photo` と同じ順。
					// 所有権は syncCellarEntryPhotos が確かめ済み。失敗しても保存は成功のまま
					await recordPhotoFingerprints(
						session.user.id,
						parsePhotoFingerprintsField(
							formData.get(PHOTO_FINGERPRINTS_FIELD),
							files.length,
						),
						{ drunkWineId: entryId },
					);
					return apiJson({ entry });
				} catch (e) {
					// サービス層が投げる HttpError(404/400等)は status とメッセージを透過する。
					// 文字列一致でstatusを決める従来方式は文言変更で壊れるため廃止(#153)。
					if (e instanceof HttpError) {
						return apiJsonError(e.message, e.status);
					}
					// 想定外の内部失敗は文脈付きで記録し、生メッセージは出さず500で返す(#156)。
					reportServerException(
						"wine photo sync failed",
						{
							userId: session.user.id,
							err: e,
						},
						{ source: "api", tags: { route: "/api/wine-photos" } },
					);
					return apiJsonError("写真の保存に失敗しました", 500);
				}
			},
		},
	},
});

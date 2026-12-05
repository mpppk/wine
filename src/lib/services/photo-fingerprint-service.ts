import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "#/db";
import { photoFingerprint } from "#/db/schema";
import {
	isSamePhoto,
	MAX_FINGERPRINTS_PER_LOOKUP,
	type PhotoFingerprint,
	type RegisteredPhoto,
} from "#/lib/drunk-wine/photo-fingerprint";
import { BadRequestError } from "#/lib/errors";
import { logWarn } from "#/lib/logger";

// 写真の指紋(#707)の記録と照合。値の形・照合規則は
// `#/lib/drunk-wine/photo-fingerprint` が SSOT で、ここは D1 への出し入れだけ。
//
// **記録は登録の確定時だけ**(解析しただけの写真は登録済みにしない)。確定の
// チョークポイントは3つで、どれもここを呼ぶ:
//   - 解析ジョブの写真をバッチ・ワインへ引き継いだとき(label-job-service)
//   - ワインの写真として保存したとき(/api/wine-photos)
//   - 一括登録の写真を手元から保存したとき(/api/import-batch-photos)

/** 指紋の登録元。どちらか一方。 */
export type PhotoFingerprintOwner =
	| { batchId: string }
	| { drunkWineId: string };

/**
 * 登録を確定した写真の指紋を記録する。
 *
 * **失敗しても throw しない**(warn を残して黙る)。指紋は付随的な機能で、ここで
 * 落とすと写真の保存・登録そのものが失敗したように見える。呼び出し側は登録元の
 * 所有権を確かめた後に呼ぶ(ここでは再確認しない)。null 要素(指紋の無い写真)と
 * 同じ写真の重複は飛ばす。
 */
export async function recordPhotoFingerprints(
	userId: string,
	fingerprints: readonly (PhotoFingerprint | null)[] | null | undefined,
	owner: PhotoFingerprintOwner,
): Promise<void> {
	const unique = new Map<string, PhotoFingerprint>();
	for (const f of fingerprints ?? []) {
		if (f && !unique.has(f.sha256)) unique.set(f.sha256, f);
	}
	if (unique.size === 0) return;
	try {
		await db.insert(photoFingerprint).values(
			[...unique.values()].map((f) => ({
				id: crypto.randomUUID(),
				userId,
				sha256: f.sha256,
				takenAt: f.takenAt,
				batchId: "batchId" in owner ? owner.batchId : null,
				drunkWineId: "drunkWineId" in owner ? owner.drunkWineId : null,
			})),
		);
	} catch (err) {
		logWarn("failed to record photo fingerprints", {
			userId,
			...owner,
			count: unique.size,
			err,
		});
	}
}

/**
 * 選んだ写真が登録済みかを照合する。結果は入力と同じ順・同じ長さで、登録済みでなければ
 * null。**本人の指紋だけ**を見る(他人が同じ写真を登録していても関係ない)。
 */
export async function findRegisteredPhotos(
	userId: string,
	fingerprints: readonly PhotoFingerprint[],
): Promise<(RegisteredPhoto | null)[]> {
	if (fingerprints.length === 0) return [];
	if (fingerprints.length > MAX_FINGERPRINTS_PER_LOOKUP) {
		throw new BadRequestError(
			`照合できる写真は最大${MAX_FINGERPRINTS_PER_LOOKUP}枚までです`,
		);
	}
	const shas = [...new Set(fingerprints.map((f) => f.sha256))];
	const takenAts = [
		...new Set(fingerprints.flatMap((f) => (f.takenAt ? [f.takenAt] : []))),
	];
	const rows = await db
		.select({
			sha256: photoFingerprint.sha256,
			takenAt: photoFingerprint.takenAt,
			createdAt: photoFingerprint.createdAt,
		})
		.from(photoFingerprint)
		.where(
			and(
				eq(photoFingerprint.userId, userId),
				takenAts.length > 0
					? or(
							inArray(photoFingerprint.sha256, shas),
							inArray(photoFingerprint.takenAt, takenAts),
						)
					: inArray(photoFingerprint.sha256, shas),
			),
		);
	return fingerprints.map((f) => {
		let latest: number | null = null;
		for (const row of rows) {
			if (!isSamePhoto(f, row)) continue;
			const at = row.createdAt.getTime();
			if (latest === null || at > latest) latest = at;
		}
		return latest === null ? null : { registeredAt: latest };
	});
}

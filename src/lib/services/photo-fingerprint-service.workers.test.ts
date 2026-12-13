import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "#/db";
import { user } from "#/db/auth-schema";
import { drunkWine, importBatch, photoFingerprint } from "#/db/schema";
import { MAX_FINGERPRINTS_PER_LOOKUP } from "#/lib/drunk-wine/photo-fingerprint";
import {
	findRegisteredPhotos,
	recordPhotoFingerprints,
} from "./photo-fingerprint-service";

// 写真の指紋(#707)の記録と照合を実D1で確認する。見たいのは (a) 照合が「sha256 か
// 撮影日時のどちらか」で、本人の指紋に閉じること、(b) 登録元(バッチ・ワイン)を消すと
// 指紋も消える(消した記録の写真を「登録済み」と言い続けない)こと、(c) 記録の失敗で
// 写真の保存・登録を落とさないこと。

let seq = 0;
async function freshUser(): Promise<string> {
	seq += 1;
	const id = `photo-fingerprint-test-${seq}`;
	await db.insert(user).values({
		id,
		name: "photo fingerprint tester",
		email: `${id}@example.com`,
		emailVerified: false,
	});
	return id;
}

async function seedBatch(userId: string): Promise<string> {
	const id = crypto.randomUUID();
	await db.insert(importBatch).values({ id, userId });
	return id;
}

async function seedEntry(userId: string): Promise<string> {
	const id = crypto.randomUUID();
	await db.insert(drunkWine).values({ id, userId, name: "Chablis" });
	return id;
}

const sha = (c: string) => c.repeat(64);

describe("findRegisteredPhotos", () => {
	let userId: string;
	beforeEach(async () => {
		userId = await freshUser();
	});

	it("sha256 か撮影日時のどちらかが一致すれば登録済み(入力と同じ順で返す)", async () => {
		const batchId = await seedBatch(userId);
		await recordPhotoFingerprints(
			userId,
			[
				{ sha256: sha("a"), takenAt: "2026-12-03T19:04:05.123" },
				{ sha256: sha("b"), takenAt: null },
			],
			{ batchId },
		);

		const result = await findRegisteredPhotos(userId, [
			// 同じファイル
			{ sha256: sha("a"), takenAt: null },
			// 未登録
			{ sha256: sha("c"), takenAt: "2026-12-03T19:04:05.999" },
			// バイト列は違うが撮影日時が同じ(HEIC→JPEG 変換)
			{ sha256: sha("d"), takenAt: "2026-12-03T19:04:05.123" },
			// sha256 だけで記録した写真
			{ sha256: sha("b"), takenAt: null },
		]);
		expect(result.map((r) => r !== null)).toEqual([true, false, true, true]);
		expect(result[0]?.registeredAt).toEqual(expect.any(Number));
	});

	it("他人が登録した同じ写真は登録済みにしない", async () => {
		const stranger = await freshUser();
		await recordPhotoFingerprints(
			stranger,
			[{ sha256: sha("a"), takenAt: "2026-12-03T19:04:05" }],
			{ batchId: await seedBatch(stranger) },
		);
		expect(
			await findRegisteredPhotos(userId, [
				{ sha256: sha("a"), takenAt: "2026-12-03T19:04:05" },
			]),
		).toEqual([null]);
	});

	it("空なら問い合わせずに空、上限を超えたら 400", async () => {
		expect(await findRegisteredPhotos(userId, [])).toEqual([]);
		await expect(
			findRegisteredPhotos(
				userId,
				Array.from({ length: MAX_FINGERPRINTS_PER_LOOKUP + 1 }, () => ({
					sha256: sha("a"),
					takenAt: null,
				})),
			),
		).rejects.toMatchObject({ status: 400 });
	});
});

describe("recordPhotoFingerprints", () => {
	let userId: string;
	beforeEach(async () => {
		userId = await freshUser();
	});

	const rowsOf = (uid: string) =>
		db.select().from(photoFingerprint).where(eq(photoFingerprint.userId, uid));

	it("指紋の無い写真と同じ写真の重複は飛ばす", async () => {
		await recordPhotoFingerprints(
			userId,
			[
				{ sha256: sha("a"), takenAt: null },
				null,
				{ sha256: sha("a"), takenAt: null },
			],
			{ drunkWineId: await seedEntry(userId) },
		);
		expect(await rowsOf(userId)).toHaveLength(1);
	});

	it("バッチを取り消す・ワインを消すと指紋も消える(登録し直す導線を塞がない)", async () => {
		const batchId = await seedBatch(userId);
		const entryId = await seedEntry(userId);
		await recordPhotoFingerprints(
			userId,
			[{ sha256: sha("a"), takenAt: null }],
			{
				batchId,
			},
		);
		await recordPhotoFingerprints(
			userId,
			[{ sha256: sha("b"), takenAt: null }],
			{
				drunkWineId: entryId,
			},
		);
		expect(await rowsOf(userId)).toHaveLength(2);

		await db.delete(importBatch).where(eq(importBatch.id, batchId));
		await db.delete(drunkWine).where(eq(drunkWine.id, entryId));
		expect(await rowsOf(userId)).toEqual([]);
	});

	it("記録に失敗しても throw しない(写真の保存・登録を落とさない)", async () => {
		// 存在しない登録元 → 外部キー違反
		await expect(
			recordPhotoFingerprints(userId, [{ sha256: sha("a"), takenAt: null }], {
				batchId: "missing-batch",
			}),
		).resolves.toBeUndefined();
		expect(await rowsOf(userId)).toEqual([]);
	});
});

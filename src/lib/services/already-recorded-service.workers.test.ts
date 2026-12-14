import { beforeEach, describe, expect, it } from "vitest";
import { db } from "#/db";
import { user } from "#/db/auth-schema";
import {
	findExistingWineMatch,
	listEncounterDaysForWines,
} from "./already-recorded-service";
import { addWineEncounter, createCellarEntry } from "./drunk-wine-service";
import { createPlace } from "./place-service";

// 「同じ日に記録済み」の材料(#706)。実D1で確認したいのは (a) 他人の銘柄を
// 混ぜても結果に出ない(user_id で閉じる)こと、(b) 日付の無い記録を落とし、
// 場所の名前を JOIN で引けること、(c) 単体の経路の照合が一括抽出と同じ規則で
// 既存一致を返すこと。

let seq = 0;
async function freshUser(): Promise<string> {
	seq += 1;
	const id = `already-recorded-test-${seq}`;
	await db.insert(user).values({
		id,
		name: "already recorded tester",
		email: `${id}@example.com`,
		emailVerified: false,
	});
	return id;
}

describe("listEncounterDaysForWines", () => {
	let userId: string;
	beforeEach(async () => {
		userId = await freshUser();
	});

	it("銘柄ごとに日付のある体験記録を新しい順で返し、場所の名前も付ける", async () => {
		const wine = await createCellarEntry(userId, {
			name: "Chablis",
			status: "spotted",
		});
		const shop = await createPlace(userId, { name: "エノテカ" });
		await addWineEncounter(userId, wine.id, {
			drank: false,
			occurredOn: "2026-11-01",
		});
		await addWineEncounter(userId, wine.id, {
			drank: false,
			occurredOn: "2026-12-03",
			placeId: shop.id,
		});
		// 日付の無い記録は突き合わせようがないので載せない
		await addWineEncounter(userId, wine.id, { drank: false });

		const days = await listEncounterDaysForWines(userId, [wine.id]);
		expect(days[wine.id]).toEqual([
			{ occurredOn: "2026-12-03", placeName: "エノテカ" },
			{ occurredOn: "2026-11-01", placeName: null },
		]);
	});

	it("他人の銘柄IDを渡しても結果に出ない(404 にせず、記録が無い扱い)", async () => {
		const stranger = await freshUser();
		const theirs = await createCellarEntry(stranger, {
			name: "Chablis",
			status: "spotted",
		});
		await addWineEncounter(stranger, theirs.id, {
			drank: false,
			occurredOn: "2026-12-03",
		});
		expect(await listEncounterDaysForWines(userId, [theirs.id])).toEqual({});
	});

	it("空の配列なら問い合わせずに空を返す", async () => {
		expect(await listEncounterDaysForWines(userId, [])).toEqual({});
	});
});

describe("findExistingWineMatch", () => {
	let userId: string;
	beforeEach(async () => {
		userId = await freshUser();
	});

	it("同じ銘柄があれば既存一致と体験記録の日付を返す", async () => {
		const wine = await createCellarEntry(userId, {
			name: "Chablis Les Clos",
			producer: "Domaine Testut",
			vintage: 2020,
			status: "spotted",
		});
		await addWineEncounter(userId, wine.id, {
			drank: false,
			occurredOn: "2026-12-03",
		});
		const match = await findExistingWineMatch(userId, {
			name: "Chablis Les Clos",
			producer: "Domaine Testut",
			vintage: 2020,
		});
		expect(match?.existing.id).toBe(wine.id);
		expect(match?.days).toEqual([
			{ occurredOn: "2026-12-03", placeName: null },
		]);
	});

	it("ヴィンテージが違えば一致しない", async () => {
		await createCellarEntry(userId, {
			name: "Chablis Les Clos",
			producer: "Domaine Testut",
			vintage: 2020,
			status: "spotted",
		});
		expect(
			await findExistingWineMatch(userId, {
				name: "Chablis Les Clos",
				producer: "Domaine Testut",
				vintage: 2021,
			}),
		).toBeNull();
	});

	it("他人のセラーとは照合しない", async () => {
		const stranger = await freshUser();
		await createCellarEntry(stranger, { name: "Chablis", status: "spotted" });
		expect(await findExistingWineMatch(userId, { name: "Chablis" })).toBeNull();
	});

	it("名前が空なら照合しない", async () => {
		await createCellarEntry(userId, { name: "Chablis", status: "spotted" });
		expect(await findExistingWineMatch(userId, { name: "  " })).toBeNull();
	});
});

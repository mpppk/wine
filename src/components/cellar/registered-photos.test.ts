import { describe, expect, it } from "vitest";
import {
	photosToLookUp,
	registeredByLocalId,
	splitRegisteredPhotos,
} from "./registered-photos";

const fp = (c: string) => ({ sha256: c.repeat(64), takenAt: null });

describe("登録済みの写真の除外 (#707)", () => {
	const photos = [
		{ localId: "p0", fingerprint: fp("a") },
		// 再解析で読み直した保存済みの写真は指紋を持たない(照合しない)
		{ localId: "p1", fingerprint: null },
		{ localId: "p2", fingerprint: fp("b") },
	];

	it("指紋のある写真だけ照合し、結果は照合した順で写真に戻す", () => {
		const lookups = photosToLookUp(photos);
		expect(lookups.map((p) => p.localId)).toEqual(["p0", "p2"]);
		const registered = registeredByLocalId(lookups, [
			null,
			{ registeredAt: 1 },
		]);
		expect([...registered.keys()]).toEqual(["p2"]);
	});

	it("照合前(結果なし)は何も登録済みにしない", () => {
		expect(registeredByLocalId(photosToLookUp(photos), undefined).size).toBe(0);
	});

	it("登録済みは既定で外し、並びは保つ", () => {
		const registered = new Map([["p0", { registeredAt: 1 }]]);
		const { active, excluded } = splitRegisteredPhotos(
			photos,
			registered,
			new Set(),
		);
		expect(active.map((p) => p.localId)).toEqual(["p1", "p2"]);
		expect(excluded.map((p) => p.localId)).toEqual(["p0"]);
	});

	it("「解析に含める」を押した写真は登録済みでも使う", () => {
		const registered = new Map([["p0", { registeredAt: 1 }]]);
		const { active, excluded } = splitRegisteredPhotos(
			photos,
			registered,
			new Set(["p0"]),
		);
		expect(active.map((p) => p.localId)).toEqual(["p0", "p1", "p2"]);
		expect(excluded).toEqual([]);
	});
});

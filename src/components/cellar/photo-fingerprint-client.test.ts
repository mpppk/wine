import { describe, expect, it } from "vitest";
import {
	appendPhotoFingerprints,
	markStoredPhotoCopy,
	photoFingerprint,
} from "./photo-fingerprint-client";

function file(bytes: number[], type = "image/jpeg"): File {
	return new File([new Uint8Array(bytes)], "p.jpg", { type });
}

describe("photoFingerprint (#707)", () => {
	it("元ファイルの SHA-256 を16進小文字で返す(EXIF が無ければ撮影日時は null)", async () => {
		// "abc" の SHA-256(FIPS 180-2 のテストベクタ)
		const fp = await photoFingerprint(file([0x61, 0x62, 0x63]));
		expect(fp).toEqual({
			sha256:
				"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
			takenAt: null,
		});
	});

	it("同じファイルは1回だけ読む(選んだときと送るときで同じ結果)", () => {
		const f = file([1, 2, 3]);
		expect(photoFingerprint(f)).toBe(photoFingerprint(f));
	});

	it("保存済みの写真の複製は指紋を取らない(再解析で元の写真が登録済みにならない)", async () => {
		const f = file([1, 2, 3]);
		markStoredPhotoCopy(f);
		expect(await photoFingerprint(f)).toBeNull();
	});
});

describe("appendPhotoFingerprints", () => {
	it("送る写真と同じ順・同じ長さで添え、File でない写真は null にする", async () => {
		const form = new FormData();
		await appendPhotoFingerprints(form, [
			{ url: "/api/images/x" },
			file([0x61, 0x62, 0x63]),
		]);
		const parsed = JSON.parse(String(form.get("fingerprints")));
		expect(parsed).toHaveLength(2);
		expect(parsed[0]).toBeNull();
		expect(parsed[1].sha256).toMatch(/^ba7816bf/);
	});

	it("1枚も指紋が無ければフィールドごと付けない", async () => {
		const form = new FormData();
		const copy = file([4, 5, 6]);
		markStoredPhotoCopy(copy);
		await appendPhotoFingerprints(form, [copy, { url: "/x" }]);
		expect(form.has("fingerprints")).toBe(false);
	});
});

import { describe, expect, it } from "vitest";
import {
	exifTakenAt,
	isSamePhoto,
	type PhotoFingerprint,
	parsePhotoFingerprintsField,
	registeredPhotoLabel,
} from "./photo-fingerprint";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

describe("exifTakenAt", () => {
	it("撮影日時とサブ秒をつなぐ", () => {
		expect(exifTakenAt("2026:12:03 19:04:05", "123")).toBe(
			"2026-12-03T19:04:05.123",
		);
	});

	it("サブ秒が無ければ秒まで", () => {
		expect(exifTakenAt("2026:12:03 19:04:05", null)).toBe(
			"2026-12-03T19:04:05",
		);
		expect(exifTakenAt("2026:12:03 19:04:05", "")).toBe("2026-12-03T19:04:05");
	});

	it("サブ秒の数字以外(末尾の空白など)は落とす", () => {
		expect(exifTakenAt("2026:12:03 19:04:05", "45  ")).toBe(
			"2026-12-03T19:04:05.45",
		);
	});

	it("形式違い・未設定(0000年)は null", () => {
		expect(exifTakenAt("2026-12-03 19:04:05", null)).toBeNull();
		expect(exifTakenAt("0000:00:00 00:00:00", null)).toBeNull();
		expect(exifTakenAt(null, "123")).toBeNull();
	});
});

describe("isSamePhoto", () => {
	const fp = (sha256: string, takenAt: string | null): PhotoFingerprint => ({
		sha256,
		takenAt,
	});

	it("sha256 が一致すれば同じ写真", () => {
		expect(isSamePhoto(fp(SHA_A, null), fp(SHA_A, "2026-12-03T19:04:05"))).toBe(
			true,
		);
	});

	it("バイト列が変わっても撮影日時が一致すれば同じ写真(HEIC→JPEG 変換)", () => {
		expect(
			isSamePhoto(
				fp(SHA_A, "2026-12-03T19:04:05.123"),
				fp(SHA_B, "2026-12-03T19:04:05.123"),
			),
		).toBe(true);
	});

	it("撮影日時が両方無いだけでは一致にしない(EXIF の無い写真が全部一致してしまう)", () => {
		expect(isSamePhoto(fp(SHA_A, null), fp(SHA_B, null))).toBe(false);
	});

	it("どちらも違えば別の写真", () => {
		expect(
			isSamePhoto(
				fp(SHA_A, "2026-12-03T19:04:05.123"),
				fp(SHA_B, "2026-12-03T19:04:05.124"),
			),
		).toBe(false);
	});
});

describe("parsePhotoFingerprintsField", () => {
	const valid = { sha256: SHA_A, takenAt: "2026-12-03T19:04:05" };

	it("写真と同じ長さの配列を読む(指紋の無い写真は null)", () => {
		expect(
			parsePhotoFingerprintsField(JSON.stringify([valid, null]), 2),
		).toEqual([valid, null]);
	});

	it("形の違う要素はその写真だけ指紋なしにする", () => {
		expect(
			parsePhotoFingerprintsField(
				JSON.stringify([valid, { sha256: "XYZ", takenAt: null }]),
				2,
			),
		).toEqual([valid, null]);
	});

	it("長さが合わない・壊れた JSON・未指定は全体を捨てる(写真の保存は止めない)", () => {
		expect(parsePhotoFingerprintsField(JSON.stringify([valid]), 2)).toBeNull();
		expect(parsePhotoFingerprintsField("{", 1)).toBeNull();
		expect(parsePhotoFingerprintsField(null, 1)).toBeNull();
		expect(parsePhotoFingerprintsField(JSON.stringify(valid), 1)).toBeNull();
	});
});

describe("registeredPhotoLabel", () => {
	it("登録した日を「12/3 に登録済み」で出す(年が違えば年も付ける)", () => {
		const at = new Date(2026, 11, 3, 21, 0).getTime();
		expect(registeredPhotoLabel({ registeredAt: at }, "2026-12-05")).toBe(
			"12/3 に登録済み",
		);
		expect(registeredPhotoLabel({ registeredAt: at }, "2027-01-02")).toBe(
			"2026/12/3 に登録済み",
		);
	});
});

import { parseExifFromBytes } from "#/components/cellar/photo-exif";
import {
	PHOTO_FINGERPRINTS_FIELD,
	type PhotoFingerprint,
} from "#/lib/drunk-wine/photo-fingerprint";

// 写真の指紋(#707)をブラウザで求める。値の形・照合規則は
// `#/lib/drunk-wine/photo-fingerprint` が SSOT で、ここは元ファイルから値を取るだけ。
//
// **縮小前の元ファイルから取る**。解析・保存に送る写真は縮小・EXIF除去されるので、
// 送った後のバイト列からは同じ指紋が出ない。写真を送る各経路(解析ジョブの投入・
// ワインの写真の保存・一括登録の写真の保存)は、送る直前にここで元ファイルの指紋を
// 添える。経路ごとに求め方を書くと、片方だけ EXIF を見ない、のようにドリフトする。

const cache = new WeakMap<Blob, Promise<PhotoFingerprint | null>>();
const storedCopies = new WeakSet<Blob>();

/**
 * サーバに保存済みの写真を読み直したファイルだと印を付ける(指紋を取らない)。
 *
 * 再解析(#427)は保存済みのバッチ写真を `File` にして解析し直す。これは縮小・
 * EXIF除去を経た**複製**で、元写真の指紋とは一致しない。そのまま指紋を記録すると、
 * 次に同じバッチを再解析したときに元の写真が全部「登録済み」で外れてしまう。
 */
export function markStoredPhotoCopy(file: Blob): void {
	storedCopies.add(file);
}

function toHex(buffer: ArrayBuffer): string {
	return Array.from(new Uint8Array(buffer), (b) =>
		b.toString(16).padStart(2, "0"),
	).join("");
}

async function computeFingerprint(
	file: Blob,
): Promise<PhotoFingerprint | null> {
	try {
		const buffer = await file.arrayBuffer();
		const digest = await crypto.subtle.digest("SHA-256", buffer);
		const { takenAt } = parseExifFromBytes(new Uint8Array(buffer));
		return { sha256: toHex(digest), takenAt };
	} catch {
		// 指紋は付随的な機能。求められない(古い端末・読めないファイル)なら指紋なしで続ける
		return null;
	}
}

/**
 * 元ファイルの指紋。同じ `File` は1回だけ読む(選んだ時点の照合と、送るときの添付で
 * 2回求めるため)。保存済みの写真の複製・求められなかった写真は null。
 */
export function photoFingerprint(file: Blob): Promise<PhotoFingerprint | null> {
	if (storedCopies.has(file)) return Promise.resolve(null);
	let pending = cache.get(file);
	if (!pending) {
		pending = computeFingerprint(file);
		cache.set(file, pending);
	}
	return pending;
}

/**
 * 写真を送る FormData に、写真と同じ順・同じ長さの指紋を添える。
 * `sources` の各要素は送る写真1枚に対応し、`File` でないもの(保存済みの写真のURL)は
 * null 要素になる。1枚も指紋が無ければフィールドごと付けない。
 */
export async function appendPhotoFingerprints(
	form: FormData,
	sources: readonly unknown[],
): Promise<void> {
	const fingerprints = await Promise.all(
		sources.map((source) =>
			source instanceof Blob ? photoFingerprint(source) : null,
		),
	);
	if (fingerprints.every((f) => f === null)) return;
	form.append(PHOTO_FINGERPRINTS_FIELD, JSON.stringify(fingerprints));
}

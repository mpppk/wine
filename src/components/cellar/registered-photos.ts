import type {
	PhotoFingerprint,
	RegisteredPhoto,
} from "#/lib/drunk-wine/photo-fingerprint";

// 写真ウィザードで、登録済みの写真(#707)を解析対象から既定で外す判定。
//
// 「登録済み」の写真は**既定で外し、写真ごとに戻せる**。除外は状態として持たず、
// 照合結果と「それでも含める」の印から毎回導出する——照合結果が後から届くので、
// 届いた時点で除外を書き込む形にすると、利用者が先に戻した写真を上書きしうる。

/** 照合の対象になる写真1枚。 */
export interface FingerprintedPhoto {
	localId: string;
	/** 元ファイルの指紋。保存済みの写真の複製・求められなかった写真は null */
	fingerprint: PhotoFingerprint | null;
}

/**
 * 照合結果 → 写真ごとの「登録済み」。指紋の無い写真・照合前の写真は載らない。
 * `results` は `lookups` と同じ順(`findRegisteredPhotos` の契約)。
 */
export function registeredByLocalId(
	lookups: readonly FingerprintedPhoto[],
	results: readonly (RegisteredPhoto | null)[] | undefined,
): ReadonlyMap<string, RegisteredPhoto> {
	const map = new Map<string, RegisteredPhoto>();
	if (!results) return map;
	for (const [index, photo] of lookups.entries()) {
		const registered = results[index];
		if (registered) map.set(photo.localId, registered);
	}
	return map;
}

/** 照合に掛ける写真(指紋のあるもの)。並びは選んだ順のまま。 */
export function photosToLookUp<T extends FingerprintedPhoto>(
	photos: readonly T[],
): (T & { fingerprint: PhotoFingerprint })[] {
	return photos.filter(
		(p): p is T & { fingerprint: PhotoFingerprint } => p.fingerprint !== null,
	);
}

/**
 * 解析に使う写真と、登録済みとして外す写真に分ける。並びは保つ(解析に使う写真の
 * 並びが候補の `photoIndexes` の並びになる)。
 */
export function splitRegisteredPhotos<T extends { localId: string }>(
	photos: readonly T[],
	registered: ReadonlyMap<string, RegisteredPhoto>,
	includedAnyway: ReadonlySet<string>,
): { active: T[]; excluded: T[] } {
	const active: T[] = [];
	const excluded: T[] = [];
	for (const photo of photos) {
		if (registered.has(photo.localId) && !includedAnyway.has(photo.localId)) {
			excluded.push(photo);
		} else {
			active.push(photo);
		}
	}
	return { active, excluded };
}

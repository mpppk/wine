import { z } from "zod";
import { todayCalendarDate } from "#/lib/date/calendar-date";
import { formatShortCalendarDate } from "#/lib/drunk-wine/already-recorded";

// 写真の指紋(#707)。登録を確定した写真の指紋を残し、同じ写真をもう一度選んだら
// AI解析の**前に**「登録済み」と分かるようにする。値の形・照合規則・送り方の SSOT。
//
// 指紋は**縮小前の元ファイル**から取る。保存される写真は縮小・EXIF除去済みなので、
// 選んだ時点の元ファイルからしか取れない(取り方はブラウザ側の
// `src/components/cellar/photo-fingerprint-client.ts`)。
//
// **sha256 か takenAt のどちらかが一致すれば同じ写真**とみなす。iPhone の HEIC→JPEG
// 変換のように選び方でバイト列が変わっても、EXIF の撮影日時(サブ秒まで)は残るため。
// 連写で同じ秒に撮った別の写真が一致しうるが、写真ごとに解析対象へ戻せるので、
// 取りこぼし(クレジットを払ってから気付く)より誤一致に倒す。
//
// ランタイム非依存(Web の server fn・API ルート・ブラウザのどこからでも使う)。

/** EXIF の撮影日時 "YYYY-MM-DDTHH:MM:SS(.サブ秒)"。 */
const TAKEN_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?$/;

export const photoFingerprintSchema = z.object({
	/** 元ファイルの SHA-256(16進小文字) */
	sha256: z.string().regex(/^[0-9a-f]{64}$/),
	/** EXIF の撮影日時。EXIF の無い写真(スクリーンショット等)は null */
	takenAt: z.string().regex(TAKEN_AT_PATTERN).nullable(),
});

export type PhotoFingerprint = z.infer<typeof photoFingerprintSchema>;

/** 1回の照合で受ける指紋の上限。写真ウィザードが一度に持てる枚数で足りる。 */
export const MAX_FINGERPRINTS_PER_LOOKUP = 20;

/**
 * EXIF の DateTimeOriginal("YYYY:MM:DD HH:MM:SS")と SubSecTimeOriginal("123")から
 * 指紋の撮影日時を作る。形式違いは null(指紋は sha256 だけになる)。
 *
 * サブ秒は数字以外を落とす(機種によって末尾に空白が入る)。
 */
export function exifTakenAt(
	dateTimeOriginal: string | null,
	subSec: string | null,
): string | null {
	if (!dateTimeOriginal) return null;
	const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(
		dateTimeOriginal,
	);
	if (!m) return null;
	// 撮影日時が未設定のカメラは "0000:00:00 00:00:00" を入れる。全写真が一致してしまう
	if (m[1] === "0000") return null;
	const digits = (subSec ?? "").replace(/\D/g, "").slice(0, 9);
	const takenAt = `${m[1]}-${m[2]}-${m[3]}T${m[4]}${digits ? `.${digits}` : ""}`;
	return TAKEN_AT_PATTERN.test(takenAt) ? takenAt : null;
}

/**
 * 2つの指紋が同じ写真か。**sha256 か takenAt のどちらかが一致**(takenAt は両方に
 * あるときだけ比べる——null 同士を一致扱いにすると EXIF の無い写真が全部一致する)。
 */
export function isSamePhoto(a: PhotoFingerprint, b: PhotoFingerprint): boolean {
	if (a.sha256 === b.sha256) return true;
	return a.takenAt !== null && a.takenAt === b.takenAt;
}

// ---- 送り方 ----------------------------------------------------------------
//
// 写真を送る FormData に、写真と**同じ順・同じ長さ**の JSON 配列で載せる。指紋の
// 無い写真は null 要素。経路ごとに別の名前・別の形で送ると、受け取り側の解釈が
// ドリフトする。

/** 指紋の配列を載せる FormData のフィールド名。 */
export const PHOTO_FINGERPRINTS_FIELD = "fingerprints";

/**
 * FormData の指紋フィールドを読む。**壊れていたら null**(= 記録しない)。
 *
 * 指紋は付随的な機能なので、ここで 400 にして写真の保存ごと止めない。長さが写真の
 * 枚数と合わない配列も、どの写真の指紋か分からないので全体を捨てる。
 * 要素単位で形が違うものは、その写真だけ指紋なしにする。
 */
export function parsePhotoFingerprintsField(
	raw: unknown,
	photoCount: number,
): (PhotoFingerprint | null)[] | null {
	if (typeof raw !== "string" || raw.length === 0) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || parsed.length !== photoCount) return null;
	return parsed.map((item) => {
		const result = photoFingerprintSchema.safeParse(item);
		return result.success ? result.data : null;
	});
}

// ---- 表示 ------------------------------------------------------------------

/** 登録済みの写真1枚ぶんの「いつ登録したか」。 */
export interface RegisteredPhoto {
	/** 指紋を記録した時刻(ms)。複数一致すれば最も新しいもの */
	registeredAt: number;
}

/**
 * 「12/3 に登録済み」の文言。日付は端末のローカル日付(登録した利用者の手元の日付)。
 * `today` はテスト用の差し替え口。
 */
export function registeredPhotoLabel(
	photo: RegisteredPhoto,
	today: string = todayCalendarDate(),
): string {
	const date = todayCalendarDate(new Date(photo.registeredAt));
	return `${formatShortCalendarDate(date, today)} に登録済み`;
}

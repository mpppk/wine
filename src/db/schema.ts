import { sql } from "drizzle-orm";
import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	unique,
} from "drizzle-orm/sqlite-core";
import type { AdminAuditAction } from "#/lib/admin/audit";
import type {
	LabelEngineKey,
	LabelRoute,
	ReasoningEffortKey,
} from "#/lib/ai/config";
import type { LabelPrice, LabelReferenceLink } from "#/lib/ai/label-extraction";
import type { LabelJobKind, LabelJobStatus } from "#/lib/ai/label-job";
import type { PhotoKind } from "#/lib/ai/wine-list-extraction";
import type { CreditLedgerType } from "#/lib/credit/types";
import type { PhotoFingerprint } from "#/lib/drunk-wine/photo-fingerprint";
import { DEFAULT_WINE_STATUS, type WineStatus } from "#/lib/drunk-wine/status";
import { DEFAULT_PLACE_KIND, type PlaceKind } from "#/lib/place/place";
import { user } from "./auth-schema";

// ワイン学習アプリのドメインスキーマ。AOP等のコンテンツデータは静的ファイル
// (src/lib/wine/)で持ち、D1にはユーザ固有の学習状態のみを保存する。

/**
 * クイズ解答実績(ユーザ×問題キー)。問題は静的AOPデータから自動生成されるため
 * 問題テーブルは持たず、キー文字列(例 "variety:gamay:morgon")が表す
 * 「テストされる事実」単位で集計する。quizType/regionId はキーから導出可能だが、
 * 進捗ページの GROUP BY のために非正規化して持つ。
 */
export const quizQuestionStat = sqliteTable(
	"quiz_question_stat",
	{
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		questionKey: text("question_key").notNull(),
		quizType: text("quiz_type").notNull(),
		regionId: text("region_id").notNull(),
		correctCount: integer("correct_count").notNull().default(0),
		incorrectCount: integer("incorrect_count").notNull().default(0),
		/** 連続正解数(不正解で0にリセット)。直近の出来を表す */
		streak: integer("streak").notNull().default(0),
		lastAnsweredAt: integer("last_answered_at", {
			mode: "timestamp_ms",
		}).notNull(),
		lastCorrectAt: integer("last_correct_at", { mode: "timestamp_ms" }),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	// 複合PKのインデックスが user_id 前方一致検索も担うため、単独indexは不要
	(table) => [primaryKey({ columns: [table.userId, table.questionKey] })],
);

/**
 * 直前のクイズ解答の取り消し(revertAnswer)用に、回答前の行スナップショットを
 * サーバ側に短命に保持する(Issue #544)。
 *
 * 従来は recordAnswer が返したスナップショットをクライアントが持ち回って
 * revertAnswer へ送り返していたが、サーバが検証しない申告値をそのまま
 * UPDATE/DELETE していたため、自分の成績・活動記録を任意に書き換えられた。
 * 現在は recordAnswer がこの表へ上書き保存し、revertAnswer は questionKey
 * だけを受けてここから復元する。クライアント申告値は使わない。
 *
 * PK を userId 単独にして「取り消せるのは直前(全体で最後)の1回答だけ」に絞る。
 * 新しい解答が来たら上書きされ、古い取り消しは無効になる。revert 成功時は行を
 * 削除して消費するので二重取り消しは弾かれる。退会時は user 行の削除に連動する。
 */
export const quizPendingRevert = sqliteTable("quiz_pending_revert", {
	userId: text("user_id")
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	/** 直前に解答した問題キー。revert はこのキーと一致したときだけ通す */
	questionKey: text("question_key").notNull(),
	/** 解答前に対象行が存在したか */
	existed: integer("existed", { mode: "boolean" }).notNull(),
	/** 以下、解答前の行の値。!existed のときは 0 / null */
	correctCount: integer("correct_count").notNull().default(0),
	incorrectCount: integer("incorrect_count").notNull().default(0),
	streak: integer("streak").notNull().default(0),
	lastAnsweredAt: integer("last_answered_at", { mode: "timestamp_ms" }),
	lastCorrectAt: integer("last_correct_at", { mode: "timestamp_ms" }),
	/** この解答を計上した日次集計の日(JST "YYYY-MM-DD")。revert時の減算対象 */
	activityDay: text("activity_day").notNull(),
	/** この解答が正解だったか。revert時に correctCount を戻すために保持 */
	activityWasCorrect: integer("activity_was_correct", {
		mode: "boolean",
	}).notNull(),
	/** 解答適用後の lastAnsweredAt。対象行が上書きされていないことの確認用 */
	answeredAt: integer("answered_at", { mode: "timestamp_ms" }).notNull(),
	createdAt: integer("created_at", { mode: "timestamp_ms" })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

/**
 * ユーザのマイセラー(銘柄/ボトル)。AOP・ブドウ品種は静的マスタ
 * (src/lib/wine/)への文字列参照でFKは張れないため、存在検証はサービス層で行う。
 * 写真は複数枚をR2(AVATARSバケット)にキー "wines/{userId}/{id}/{photoId}.{ext}" で
 * 保存し、photoKeys にそのキーの配列(表示順。先頭=代表サムネイル)を持つ。
 * (旧単一列 photo_key の既存データはマイグレーションで配列へ退避しており、
 * フラット形式の旧キーも配列内にそのまま入りうる。)
 *
 * 飲んだ日・評価・メモの旧列(drank_on / rating / memo)は wine_tasting へ移して
 * drizzle/0019 で削除済み(Issue #205)。評価・メモは集計ではなく「最新1件の値」
 * なので非正規化せず、読み取り時に相関サブクエリで導出する。
 *
 * 所有状態(status)と体験記録(wineEncounter の 1:N)は**直交する2軸**で持つ(Issue #195)。
 * 「以前飲んだワインをもう一度購入した」= status='owned' かつ 飲用記録あり、のように
 * 組み合わせがそのまま実際の状況に対応する。単一の enum に潰すとこれが表現できない。
 *
 * 体験記録(wineEncounter)は**第2の軸**(Issue #606)。「店で見かけた」は所有でも
 * 飲用でもないため既存2軸のどちらにも畳めない、という #358 の整理を一歩進め、
 * 「そのワインに出会った1回」を1行で持ち、「その回に飲んだか」を drank フラグで
 * 表す。同じワインを複数の店で見かけたら 1エントリ + 体験記録 × N になり、
 * 一括登録の distinct(重複統合)要件の受け皿になる。レストランで飲んだ回には
 * 場所・価格・写真も付く(旧2テーブル体制では飲用記録に場所を持てなかった)。
 *
 * lastDrankOn / tastingCount(飲用条件付き)と lastEncounteredOn / encounterCount
 * (全体験)は wine_encounter の集計キャッシュ。一覧・地図・ダッシュボードがいずれも
 * drunk_wine の単表クエリで、JOIN + GROUP BY にすると3経路すべてに波及するため
 * 非正規化する(dailyActivity と同じ理由付け)。更新は
 * recomputeDrunkWineAggregates(drunk-wine-service.ts)が4列まとめて全再計算で行い、
 * 体験記録の書き換えと同一の db.batch に必ず含める.
 */
export const drunkWine = sqliteTable(
	"drunk_wine",
	{
		/** crypto.randomUUID()。写真URLの推測不能性もこのIDに依存する */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		/** 所有状態。値のSSOTは src/lib/drunk-wine/status.ts */
		status: text("status")
			.notNull()
			.$type<WineStatus>()
			.default(DEFAULT_WINE_STATUS),
		/**
		 * 最新の飲用回の日 = max(wine_encounter.occurred_on where drank=1)。飲用記録が無い、
		 * または全件が日付未入力なら null。
		 */
		lastDrankOn: text("last_drank_on"),
		/** 飲用記録の件数 = count(wine_encounter where drank=1)。0 なら「まだ飲んだことがない」 */
		tastingCount: integer("tasting_count").notNull().default(0),
		/**
		 * 最新の体験記録の見かけた日 = max(wine_encounter.occurred_on)。体験記録が無い、
		 * または全件が日付未入力なら null。
		 *
		 * **旧 last_seen_on の後継**。「飲んだ = 必ず出会った」を採るので飲んだ回も数える。
		 * 旧列(last_seen_on / sighting_count)は drizzle/0041 で削除済み(Issue #606)。
		 */
		lastEncounteredOn: text("last_encountered_on"),
		/** 体験記録の件数。0 なら「どこでも出会っていない」。旧 sighting_count の後継 */
		encounterCount: integer("encounter_count").notNull().default(0),
		/** 静的AOPマスタの Aop.id(任意) */
		aopId: text("aop_id"),
		/**
		 * 産地の粗い紐付け(AOPまで特定できないワイン用)。静的マスタの Region.id /
		 * WineCountry.id を参照する。aop_id とあわせて「最も細かい1つだけを保存する」
		 * 排他をサービス層で強制する(aop_id があれば両方 NULL、region_id があれば
		 * country_id は NULL。読み取り時は細→粗へ導出する)。
		 */
		regionId: text("region_id"),
		countryId: text("country_id"),
		/** ヴィンテージ(収穫年) */
		vintage: integer("vintage"),
		/** 静的品種マスタの GrapeVariety.id の配列 */
		grapeVarietyIds: text("grape_variety_ids", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		producer: text("producer"),
		/**
		 * 銘柄についてのコメント(香り・味わい・生産者の説明)。解析が付与し、利用者が
		 * 編集できる(Issue #471)。
		 *
		 * **体験記録の memo とは別物**。memo は「その回に出会ったときの記録」で
		 * wine_encounter に属する(Issue #195 / #606)。こちらは銘柄そのものの説明なので、
		 * まだ飲んでいない(spotted / wishlist)エントリにも付く。
		 */
		note: text("note"),
		/** 円 */
		price: integer("price"),
		/**
		 * 解析の参考サイトの一覧(drizzle/0039)。web検索で裏取りしたページで、
		 * 上限3件の JSON 配列。NULL = 取得していない(読み取りは空配列へ退避)。
		 */
		referenceLinks: text("reference_links", { mode: "json" }).$type<
			LabelReferenceLink[]
		>(),
		/**
		 * 解析の市場価格の一覧(drizzle/0039)。複数ソースの販売価格で、上限3件の
		 * JSON 配列。NULL = 取得していない(読み取りは空配列へ退避)。
		 */
		marketPrices: text("market_prices", { mode: "json" }).$type<LabelPrice[]>(),
		/** R2キーの配列。表示順で、先頭が代表(サムネイル)。空配列=写真なし
		 *
		 * **Issue #645 の移行中**: 読み取りの正本は `winePhoto` 子テーブルに移った。
		 * この列は旧コードとの互換のために書き込みの二重化先として残し、子テーブルが
		 * 空の行のフォールバックにだけ使う。DROP は次PR(expand-and-contract)。
		 */
		photoKeys: text("photo_keys", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		/**
		 * 写真ごとの由来(`photo_keys` と同じ順・同じ長さの `"bottle" | "web"` 配列。
		 * PR #561 草案の適用・drizzle/0035)。
		 *
		 * **Issue #645 の移行中**: `photoKeys` と同じく二重化先・フォールバック専用。
		 * 正本は `winePhoto.kind`。
		 *
		 * - `bottle`: 利用者自身が撮った写真(手元のボトル・解析ジョブ写真・
		 *   バッチ写真の複製)。overlay を出さない
		 * - `web`: web で見つけたボトル/エチケット画像。別ヴィンテージ等のズレが
		 *   ありうるため、表示では WEB 由来であることを overlay で示す
		 *
		 * 読み取りは `resolveStoredPhotoKinds` が `photo_keys` と同じ長さに正規化し、
		 * パース失敗・長さ不一致・未知値は由来不明扱い(overlay なし)に倒す。
		 */
		photoKinds: text("photo_kinds", { mode: "json" })
			.$type<PhotoKind[]>()
			.notNull()
			.default(sql`'[]'`),
		/**
		 * 由来の一括登録バッチ(Issue #363 案A)。手動登録・単体登録では null。
		 * バッチ経由でも「既存エントリに目撃記録を足しただけ」(wine の指定が無い
		 * 一致項目)は null のまま——このエントリ自体は当該バッチで新規作成されて
		 * いないため。バッチ単位の取り消しは、この列を持つエントリだけを削除対象にする
		 * ことで、無関係な過去のデータ(目撃記録が増えただけの既存エントリ)を守る。
		 */
		batchId: text("batch_id").references(() => importBatch.id, {
			onDelete: "set null",
		}),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [
		index("drunk_wine_user_created_idx").on(table.userId, table.createdAt),
	],
);

/**
 * 銘柄の写真1枚(Issue #645)。`drunk_wine.photo_keys` / `photo_kinds` の並列 JSON
 * 配列を expand-and-contract で移す先(drizzle/0045)。
 *
 * 旧2列は「同じ順・同じ長さ」の不変条件をコードでしか守れず、更新が配列丸ごとの
 * read-modify-write になるため並行更新で写真を失った(#637)。行単位になれば
 * 追加・削除が1行の INSERT / DELETE になり、その競合は起きない。
 *
 * **移行中(このPR)の読み書き規則**:
 * - 読み取りの正本はこの表(`listEntryPhotosBulk` が position 順で引く唯一の入口)。
 *   子テーブルが空の行に限り旧列へフォールバックする
 *   (デプロイ時の「新スキーマ×旧コード」の window で旧コードが書いた写真の
 *   取りこぼし防止。`resolveEntryPhotos` が warn 付きで吸収する)。
 * - 書き込みは旧列とこの表の両方へ二重化する(旧列の DROP は次PR)。
 * - 写真の由来(kind)の値の定義は `src/lib/ai/wine-list-extraction.ts` の
 *   PhotoKind が SSOT。未知値は読み取りで `"bottle"` に倒す。
 *
 * R2キーは `wines/{userId}/{drunkWineId}/{photoId}.{ext}` で、エントリ削除は
 * ON DELETE CASCADE でこの表ごと消える。R2実体の掃除は削除経路が子テーブルの
 * キーで行う(cleanupPhotoObjects)。
 */
export const winePhoto = sqliteTable(
	"wine_photo",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		drunkWineId: text("drunk_wine_id")
			.notNull()
			.references(() => drunkWine.id, { onDelete: "cascade" }),
		/** 所有権チェックを JOIN 無しで行うため冗長に持つ(WHERE id AND user_id の規約) */
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** R2キー。サムネイルは原寸キーからの導出なので列を持たない */
		r2Key: text("r2_key").notNull(),
		/** 由来。値のSSOTは src/lib/ai/wine-list-extraction.ts の PhotoKind */
		kind: text("kind").notNull().$type<PhotoKind>().default("bottle"),
		/** 表示順(0始まり)。先頭=代表サムネイル */
		position: integer("position").notNull().default(0),
		/**
		 * 写真に重ねる枠(#693・drizzle/0046)。一括登録の全体写真を複製した写真にだけ
		 * 入り、その銘柄が写真のどこにあったかを示す。NULL = 枠なし。**読み取りは必ず
		 * `normalizePhotoBox` を通す**(JSON 列に CHECK は無い)。
		 */
		box: text("box", { mode: "json" }).$type<unknown>(),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(table) => [
		// 同じ写真キーの二重引き継ぎを制約で弾く(append の INSERT OR IGNORE の衝突先)
		unique("wine_photo_entry_r2_key_uq").on(table.drunkWineId, table.r2Key),
		// 「この銘柄の写真を position 順」で引くための複合index
		index("wine_photo_entry_position_idx").on(
			table.drunkWineId,
			table.position,
		),
	],
);

/**
 * 場所(ユーザ単位のマスタ)。「どの店でそのワインを見かけたか」を持つ(Issue #358)。
 *
 * **unique 制約を張らない**。同名の重複を作らせない判断はサービス層
 * (`prepareNewPlace`)に置く——場所を作る全経路がそこを通り、同名なら 409 と
 * 「一覧から選んでください」という直し方をユーザに返せる。DB の制約で弾くと
 * 文言を選べないうえ、同名が既にある既存データの利用者を登録不能にしてしまう。
 * (当初は「同名の別店舗(チェーンの支店)もあるので重複を許す」方針だったが、
 * 目撃記録のたびに場所を作れるようになり、表記ゆれの抑制を UI の努力目標に
 * するのをやめた。支店は「〇〇 渋谷店」のように名前で区別する。)
 *
 * 静的マスタ(AOP・品種)と違い、これはユーザが自分で増やすデータなので D1 に置く
 * (docs/architecture.md「静的マスタと D1 ユーザ状態の分離」の後者)。
 */
export const place = sqliteTable(
	"place",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		/** 区分。値のSSOTは src/lib/place/place.ts */
		kind: text("kind").notNull().$type<PlaceKind>().default(DEFAULT_PLACE_KIND),
		memo: text("memo"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	// 一覧・サジェストが「自分の場所を名前順」で引くので、その形の複合index
	(table) => [index("place_user_name_idx").on(table.userId, table.name)],
);

/**
 * 一括登録1回ぶんの写真の保管単位(Issue #358)。レストランのワインリストや
 * ショップの棚を撮った写真は**1枚に数十銘柄が写る**ため、エントリごとに複製添付
 * するのは不適切。バッチに1回だけ置き、体験記録(wineEncounter)から photoIndex で
 * 参照する。drunk_wine.photoKeys はボトル写真用として独立のまま。
 *
 * **写真のR2キーは `wines/{userId}/{batchId}/{photoId}.{ext}`**。エントリ写真と
 * 同じ `wines/` 接頭辞に載せるのは、非公開画像の認可・署名URL・退会時の一括削除が
 * すべてこのレイアウトを前提に書かれているため(images/signed-url.ts の
 * ownerOfPrivateImageKey / privateImagePrefixForUser、routes/api/images/$.ts の
 * isAllowedImageKey、user-deletion-service の R2 掃除)。専用接頭辞を新設すると
 * この4箇所を同時に広げる必要があり、1つでも漏らすと
 * docs/architecture.md が警告する「所有者判定と削除範囲のズレで、消したはずの
 * 個人データがR2に残る」に直行する。batchId も drunkWine.id も
 * crypto.randomUUID() なので、中間セグメントの名前空間は衝突しない。
 */
export const importBatch = sqliteTable(
	"import_batch",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 撮影した場所。任意(場所を入力せずに一括登録できる) */
		placeId: text("place_id").references(() => place.id, {
			onDelete: "set null",
		}),
		/** 見かけた日 "YYYY-MM-DD"。バッチ内の目撃記録の既定値になる */
		seenOn: text("seen_on"),
		/** R2キーの配列。撮影順(photoIndex がこの配列の添字) */
		photoKeys: text("photo_keys", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		/**
		 * 登録時に申告された写真の枚数(#405)。**2段階目のアップロードで
		 * 「申告どおりの枚数が来たか」を検証するために要る**。
		 *
		 * 目撃記録は photoIndex でこの配列を指すので、申告より少ない枚数が入ると
		 * 添字が範囲外になる(写真が出ない)か、**別の写真を指す**(前段が抜けて
		 * 後続が繰り上がる)。登録時の zod も `photoIndex < photoCount` を見ているが、
		 * その値がここに残っていないと後段は同じ前提を確認できない。
		 *
		 * `null` は **この列を持つ前に作られた既存バッチ**を意味し、その場合は
		 * 検証をスキップする(申告枚数は遡って復元できない)。
		 */
		photoCount: integer("photo_count"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(table) => [
		index("import_batch_user_created_idx").on(table.userId, table.createdAt),
	],
);

/**
 * 体験記録。「そのワインに出会った1回」が1行で、飲んだかどうかは drank フラグで
 * 表す(Issue #606)。旧 wine_tasting + wine_sighting の統合先。
 *
 * - レストランで飲んだ → drank=1 + place_id の**1行**
 * - 店で見かけただけ → drank=0 の1行
 * - 見かけた日に買って後日飲んだ → 2行(実際に別の出来事なので、これは正しい表現)
 *
 * occurredOn は nullable。旧 drank_on / seen_on と同じく「出会ったが日付を
 * 覚えていない」記録を取りこぼすと集計から消えるため。
 *
 * rating は drank=1 のときだけ意味を持つ。price は銘柄側(drunk_wine.price)とは
 * 別物で「その場での売値」。memo は旧2テーブルの memo を1本に統合したもの。
 *
 * userId は drunkWine 経由で辿れるが、所有権チェックを JOIN 無しの
 * `WHERE id AND userId` で行う規約(docs/architecture.md)のため冗長に持つ。
 */
export const wineEncounter = sqliteTable(
	"wine_encounter",
	{
		id: text("id").primaryKey(),
		drunkWineId: text("drunk_wine_id")
			.notNull()
			.references(() => drunkWine.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 出会った場所。任意。場所を消しても出会った事実は残すので set null */
		placeId: text("place_id").references(() => place.id, {
			onDelete: "set null",
		}),
		/** 由来の一括登録バッチ。手動で足した体験記録では null */
		batchId: text("batch_id").references(() => importBatch.id, {
			onDelete: "set null",
		}),
		/** バッチの photoKeys の添字(0始まり)。どの写真に写っていたか */
		photoIndex: integer("photo_index"),
		/**
		 * そのワインが写っていたバッチ写真の番号の一覧(#574)。AIの画像-ワイン対応
		 * を登録まで持ち回るための配列で、`photoIndex`(先頭1枚の後方互換)と
		 * 併存する。NULL = 先頭1枚だけの従来行(読み取りは `photoIndex` へ退避)。
		 */
		photoIndexes: text("photo_indexes", { mode: "json" }).$type<number[]>(),
		/**
		 * バッチ写真ごとの、その銘柄があった枠(#693・drizzle/0046)。解析ジョブが Jev で
		 * 求め、レビュー画面で手直しされた値。銘柄写真の複製がここから枠を写す。
		 * NULL = 枠なし。**読み取りは必ず `normalizePhotoBoxEntries` を通す**
		 * (JSON 列に CHECK は無い)。
		 */
		photoBoxes: text("photo_boxes", { mode: "json" }).$type<unknown>(),
		/** 出会った日 "YYYY-MM-DD"。覚えていない場合は null */
		occurredOn: text("occurred_on"),
		/** この回に飲んだか */
		drank: integer("drank", { mode: "boolean" }).notNull().default(false),
		/** 1–5。drank=1 のときだけ意味を持つ */
		rating: integer("rating"),
		/** その場での売値(円) */
		price: integer("price"),
		memo: text("memo"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [
		index("wine_encounter_entry_idx").on(
			table.drunkWineId,
			table.drank,
			table.occurredOn,
		),
		index("wine_encounter_user_occurred_idx").on(
			table.userId,
			table.occurredOn,
		),
		// 「この場所での体験一覧」用。所有権の user_id を先頭に置く
		index("wine_encounter_user_place_idx").on(table.userId, table.placeId),
	],
);

/**
 * 日次の学習活動サマリー(ユーザ×暦日)。quiz_question_stat は問題ごとに最新解答時刻
 * しか持たない(再解答で上書き)ため、日別の学習量・連続学習日数・履歴ヒートマップを
 * 正確に出せない。そこで解答1回ごとにこの表を JST の暦日単位でインクリメントする。
 * day は "YYYY-MM-DD"(JST)。wine_tasting.drankOn と同じく zone を持たない text-date。
 */
export const dailyActivity = sqliteTable(
	"daily_activity",
	{
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** JSTの暦日 "YYYY-MM-DD" */
		day: text("day").notNull(),
		/** その日の延べ解答数 */
		answeredCount: integer("answered_count").notNull().default(0),
		/** その日の延べ正解数 */
		correctCount: integer("correct_count").notNull().default(0),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [primaryKey({ columns: [table.userId, table.day] })],
);

/**
 * キャンペーンコードによる期間延長の引換記録。既存プレミアム会員が延長コードを
 * 入力すると Stripe サブスクの次回請求日を延長し、ここに1行記録する。
 * unique(userId, code) で「同一コードは会員ごとに1回」を保証し、多重送信・再利用を防ぐ。
 * 延長コードは Stripe のプロモコードではなくアプリ側で定義するため、FKは Stripe 側に張れない。
 */
export const couponRedemption = sqliteTable(
	"coupon_redemption",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 正規化済み(大文字)の入力コード */
		code: text("code").notNull(),
		/** このコードで延長した日数 */
		extendedDays: integer("extended_days").notNull(),
		redeemedAt: integer("redeemed_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(table) => [
		unique("coupon_redemption_user_code_uq").on(table.userId, table.code),
	],
);

/**
 * AIクレジットの増減を記録する追記専用台帳。付与(grant)/消費(consume)/返却(refund)を
 * すべて1行として残し、履歴・監査・二重計上防止を一枚岩で解く。残高そのものは
 * credit_balance にキャッシュし、この台帳とは db.batch で整合させて更新する。
 * amount は符号付きの「表示クレジット」(付与+ / 消費- / 返却+)で、**1クレジット =
 * $0.001 の量子化された実原価**(#355)。costMicroUsd は量子化前の実原価、tokenAmount は
 * トークン数で、どちらも課金の根拠ではなく観測値。requestId は冪等キーで、付与は
 * grant:{userId}:{YYYY-MM}、消費・返却は予約IDから導出する。
 * unique(requestId) が再送・二重付与を弾く。
 */
export const creditLedger = sqliteTable(
	"credit_ledger",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 符号付き表示クレジット。付与+ / 消費- / 返却+ */
		amount: integer("amount").notNull(),
		/** 台帳種別。値の定義は src/lib/credit/types.ts の CREDIT_LEDGER_TYPES が SSOT */
		type: text("type").notNull().$type<CreditLedgerType>(),
		/** 冪等キー。再送・二重付与を弾く */
		requestId: text("request_id").notNull(),
		/** 対象付与月 "YYYY-MM"(JST) */
		periodMonth: text("period_month").notNull(),
		/** 実測/見積トークン(consume/settle時)。grant時はnull。観測値で課金の根拠ではない */
		tokenAmount: integer("token_amount"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		/**
		 * 量子化前の実原価(µUSD)。**列の順序を変えないこと**: `reserveCredits` と
		 * `reservationMarkerInsert` の `INSERT ... SELECT` はテーブル定義と同じ列順・
		 * 列数を要求し、`drizzle/0025` の `ALTER TABLE ADD COLUMN` は物理的に末尾へ
		 * 足すので、ここは createdAt より後ろでなければならない。
		 *
		 * トークン基準で計上していた頃(#355 以前)の行は null。
		 */
		costMicroUsd: integer("cost_micro_usd"),
	},
	(table) => [
		unique("credit_ledger_request_id_uq").on(table.requestId),
		index("credit_ledger_user_created_idx").on(table.userId, table.createdAt),
		// 障害補填(#116)の対象抽出 findConsumersInRange は type='consume' AND created_at
		// BETWEEN で検索する。user_id 先頭の索引では効かず全表走査になるため専用の索引を張る(#164)。
		index("credit_ledger_type_created_idx").on(table.type, table.createdAt),
	],
);

/**
 * 現在残高のキャッシュ(台帳SUMの都度計算を避ける)。台帳追記と同一 db.batch で更新し
 * 常に整合させる。periodMonth はこの残高が属する付与月で、月が変わると付与時に balance を
 * その月の付与額へリセットする(繰越なし)。消費はこの balance を条件付きUPDATEで直接引く。
 */
export const creditBalance = sqliteTable("credit_balance", {
	userId: text("user_id")
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	/** 現在残高(表示クレジット)。負にはならない(消費は balance>=n を条件に引く) */
	balance: integer("balance").notNull().default(0),
	/** この残高が属する付与月 "YYYY-MM"(JST) */
	periodMonth: text("period_month").notNull(),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

/**
 * エチケット解析の非同期ジョブ(Issue #460)。「投入したらページを離れてよく、後から
 * 完了が分かる」ための状態の置き場。
 *
 * **クライアントには置けない**。ページを閉じた時点でエージェントループを進める主体が
 * 消えるため、写真(R2)・状態(この表)・進行のすべてをサーバが持つ以外に選択肢が無い。
 * 画像そのものは D1 に入れず、R2キーだけをここに持つ(`wines/{userId}/{jobId}/…`。
 * マイセラー写真と同じ接頭辞に載せることで、非公開画像の認可・署名URL・退会時の一括削除が
 * そのまま効く。専用接頭辞の新設はその4箇所の同時拡張を要求する。import_batch と同じ判断)。
 *
 * クレジットは**投入時に予約**し、コンシューマが実測で確定する(runMeteredInference を
 * begin/finish に開いたのはこのため)。行が存在する = 予約は成立している、が不変条件で、
 * 残高不足は行を作らず投入APIがその場で返す。
 */
export const labelAnalysisJob = sqliteTable(
	"label_analysis_job",
	{
		/** crypto.randomUUID()。R2キーの推測不能性もこのIDに依存する */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 状態。値のSSOTは src/lib/ai/label-job.ts の LABEL_JOB_STATUSES */
		status: text("status").notNull().$type<LabelJobStatus>().default("queued"),
		/**
		 * 解析の種別(#474)。値のSSOTは src/lib/ai/label-job.ts の LABEL_JOB_KINDS。
		 * `label` = エチケット解析(1本)、`wine_list` = 一括抽出(N銘柄)。
		 * 予約・写真・状態機械・受け取りは種別によらず共通で、違うのは推論の中身と
		 * 結果の置き場(`suggestions` / `wineListResult`)だけ。
		 */
		kind: text("kind").notNull().$type<LabelJobKind>().default("label"),
		/**
		 * 解析対象のR2キー(撮影順)。
		 *
		 * **成功した回は終端でも残す**(#474)。利用者が撮ったのはそのワインの写真で、
		 * 解析のためだけの使い捨てではないため、記録の確定時に
		 * `adoptLabelJobPhotos` がエントリ/バッチへ引き継ぐ(引き継いだ時点で空配列)。
		 * 失敗した回は終端で削除するので空配列になる。引き取り手が現れないまま
		 * 受け取り済みになった回は `sweepConsumedJobPhotos` が回収する。
		 */
		photoKeys: text("photo_keys", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		/**
		 * 申告枚数。`photoKeys` は完了後に空になるため、実行記録の photoCount と
		 * 見積の再計算にはこちらを使う(枚数は経路の単価に効く)。
		 */
		photoCount: integer("photo_count").notNull(),
		/**
		 * クレジット台帳の request_id(予約の冪等キー)。settle / refund はここから導出
		 * されるので、ジョブと台帳を突き合わせる唯一のキーでもある。
		 */
		requestId: text("request_id").notNull(),
		/** 予約した表示クレジット。確定・返却に必要 */
		reservedCredits: integer("reserved_credits").notNull(),
		/** 予約した原価(µUSD)。実測が取れなかった回の床の計算に使う */
		reservedMicroUsd: integer("reserved_micro_usd").notNull(),
		/** ユーザがプロフィールで選んでいたエンジン。実行記録の selected に載る */
		selectedEngine: text("selected_engine").notNull().$type<LabelEngineKey>(),
		/** 予約時に解決した実行経路。**コンシューマは再解決せずこれを使う**(予約と食い違わせない) */
		route: text("route").notNull().$type<LabelRoute>(),
		/**
		 * 投入時に確定した推論の深さ(drizzle/0038)。値のSSOTは ai/config.ts の
		 * REASONING_EFFORT_KEYS。**コンシューマは再解決せずこれを使う**(予約はこの
		 * effortの見積で立っているため)。既存行・旧コードのINSERTは 'low'(現行挙動)。
		 */
		effort: text("effort").notNull().$type<ReasoningEffortKey>().default("low"),
		/**
		 * 成功時の自動入力候補(LabelSuggestions)。未完了・失敗なら null。
		 * **`kind = 'label'` のときだけ入る**(一括抽出は `wineListResult` 側)。
		 */
		suggestions: text("suggestions", { mode: "json" }).$type<unknown>(),
		/**
		 * 一括抽出の結果(候補配列 + サマリ)。**`kind = 'wine_list'` のときだけ入る**(#474)。
		 * `suggestions` と列を分けるのは形が違うため——同じ列に両方入れると、読む側が
		 * 毎回種別で分岐しながら unknown を絞ることになる。
		 */
		wineListResult: text("wine_list_result", { mode: "json" }).$type<unknown>(),
		/** 成功時の実測トークン。観測値で課金の根拠ではない */
		actualTokens: integer("actual_tokens"),
		/** 失敗時の利用者向け文言。詳細(モデル都合の例外)はサーバ側のログにだけ残す */
		error: text("error"),
		/** `running` に遷移した時刻。LABEL_JOB_STALE_MS の起点 */
		startedAt: integer("started_at", { mode: "timestamp_ms" }),
		/** 終端(succeeded/failed)に到達した時刻 */
		finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
		/**
		 * 利用者が結果を画面で受け取った時刻(#462)。null = 未受け取り。
		 *
		 * **`status` とは別の軸**。status は「推論がどうなったか」で、こちらは「その結果を
		 * もう見せなくてよいか」。混ぜると `isTerminalLabelJobStatus` の意味が二重になり、
		 * ポーリングの停止条件が濁る。マイセラーの完了バッジは
		 * `status = 'succeeded' AND consumed_at IS NULL` を数える。
		 */
		consumedAt: integer("consumed_at", { mode: "timestamp_ms" }),
		/**
		 * この解析結果が宛てられている既存エントリ(#472)。null = 宛先なし(新規登録向け)。
		 *
		 * 解析中に記録フォームを保存して離脱すると、完了の受け取り
		 * (`/cellar/new?labelJob=<id>`)が新規作成モードで開き、同じワインが2件登録される。
		 * ここに保存先を残すことで、受け取りを「そのワインを編集」へ振り分けられる。
		 *
		 * **`consumedAt` とは別の軸**。あちらは「利用者が結果を画面で見たか」、こちらは
		 * 「その結果が既存エントリに宛てられているか」。受け取らずに離脱した回は
		 * `consumedAt` が null のまま `entryId` だけ入り、新規登録として受け取った回は
		 * `consumedAt` だけが入る。混ぜると受け取り導線の分岐がどちらの意味でも読める。
		 *
		 * 宛先が削除されたら参照だけ外れる(ON DELETE set null)。受け取りは新規作成モードへ
		 * 素直に戻り、解析結果そのものは捨てずに済む。
		 */
		entryId: text("entry_id").references(() => drunkWine.id, {
			onDelete: "set null",
		}),
		/**
		 * 投入時に写真ウィザードで入力された「見かけた場所」(#498)。完了を待たずに
		 * 離脱した回でも、受け取った記録フォームの目撃記録へ復元するために持つ。
		 *
		 * 場所を消してもジョブと解析結果は残す(受け取りが「場所の指定なし」に落ちる
		 * だけ)ので ON DELETE set null。
		 */
		placeId: text("place_id").references(() => place.id, {
			onDelete: "set null",
		}),
		/**
		 * 「その場で新しい場所を作る」を選んで入力された名前(#498)。**`placeId` と
		 * 排他**で、この時点では place 行を作らない——記録せずに離脱した回のぶんだけ
		 * 空の場所がマスタに増えるため、名前のまま持ち回って記録の確定時に作る
		 * (一括登録が確定時に作るのと同じ流儀)。
		 */
		newPlaceName: text("new_place_name"),
		/** 投入時に入力された撮影日 "YYYY-MM-DD"。目撃記録の見かけた日になる(#498) */
		seenOn: text("seen_on"),
		/**
		 * 解析に使った写真の指紋(#707)。**`photoKeys` と同じ順・同じ長さ**で、指紋の
		 * 無い写真(再解析で読み直した保存済みの写真など)は null 要素。
		 *
		 * 解析しただけでは登録済みにしないので、写真をバッチ・ワインへ引き継ぐ時点
		 * (`adoptLabelJobPhotos*`)まで持ち回り、そこで `photo_fingerprint` へ記録する。
		 * 旧コードが作った行・指紋を送らなかった投入は null(= 記録しない)。
		 */
		photoFingerprints: text("photo_fingerprints", {
			mode: "json",
		}).$type<(PhotoFingerprint | null)[]>(),
		/**
		 * 解析に使った写真ごとの日付 "YYYY-MM-DD"(#712)。**`photoKeys` と同じ順・同じ
		 * 長さ**で、日付の無い写真は null 要素。EXIF の撮影日か、利用者が写真ごとに
		 * 直した日付。受け取って開いた回(#498)に写真ごとの日付を復元するために持つ。
		 * 旧コードが作った行・日付を送らなかった投入は null(= `seenOn` にそろう)。
		 */
		photoDates: text("photo_dates", { mode: "json" }).$type<
			(string | null)[]
		>(),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [
		// 予約の冪等キーと1対1。二重投入で同じ予約に2つのジョブがぶら下がらない
		unique("label_analysis_job_request_id_uq").on(table.requestId),
		// 「このユーザの未終端ジョブ」(同時実行上限・stale の走査)と「最近のジョブ一覧」
		index("label_analysis_job_user_status_idx").on(table.userId, table.status),
		index("label_analysis_job_user_created_idx").on(
			table.userId,
			table.createdAt,
		),
	],
);

/**
 * Web Push の購読(Issue #466)。1ユーザ×複数端末なので 1:N。
 *
 * **`endpoint` が購読の同一性**。同じブラウザで再購読すると同じ endpoint が返るので、
 * ここに unique を張って upsert の衝突先にする(同じ端末へ2通送らない)。
 *
 * 鍵(`p256dh` / `auth`)はブラウザの `PushSubscription.getKey()` から取る、その購読へ
 * 送るためだけの値。他の購読やユーザには流用できない。
 */
export const pushSubscription = sqliteTable(
	"push_subscription",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** プッシュサービスのURL。購読の同一性はこれで決まる */
		endpoint: text("endpoint").notNull(),
		/** RFC 8291 の受信側公開鍵(base64url) */
		p256dh: text("p256dh").notNull(),
		/** RFC 8291 の共有秘密(base64url) */
		auth: text("auth").notNull(),
		/** 購読した端末の目安(User-Agent の抜粋)。複数端末を見分ける表示用 */
		userAgent: text("user_agent"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		/** 最後に送信が成功した時刻。送れていない購読の棚卸し用 */
		lastNotifiedAt: integer("last_notified_at", { mode: "timestamp_ms" }),
	},
	(table) => [
		unique("push_subscription_endpoint_uq").on(table.endpoint),
		index("push_subscription_user_idx").on(table.userId),
	],
);

/**
 * ユーザが村・畑・地方・シャトー(AOP)ごとに貼り付ける参考リンク(非公開)。
 * 例: シャンパーニュ「アンボネイ」を見ながら、webで見つけた解説記事のURLを保存する。
 * AOPは静的マスタ(src/lib/wine/)への文字列参照でFKは張れないため、aopIdの存在検証は
 * サービス層(reference-link-service)で getAop() により行う。1つのAOPに複数リンク可
 * (unique制約なし)。title はユーザ入力、未入力ならリンク先ページから自動取得した値
 * (取得失敗時は null で、表示側が URL/ホスト名で代替する)。
 */
export const aopReferenceLink = sqliteTable(
	"aop_reference_link",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 静的AOPマスタの Aop.id(スラッグ) */
		aopId: text("aop_id").notNull(),
		url: text("url").notNull(),
		/** 表示名。null なら表示側が URL/ホスト名で代替する */
		title: text("title"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	// 「このAOPの自分のリンク一覧」を引くための複合index
	(table) => [
		index("aop_reference_link_user_aop_idx").on(table.userId, table.aopId),
	],
);

/**
 * 監査ログ detail の型。action 固有の付随情報をフラットな JSON プリミティブの連想配列で持つ。
 * server fn のシリアライザが通るよう値は string/number/boolean/null に限定する(ネスト不可)。
 */
export type AdminAuditDetail = Record<string, string | number | boolean | null>;

/**
 * 管理操作の監査ログ(汎用)。管理画面からの価値のある/破壊的な操作(クレジット付与・
 * 期間延長・BAN・セッション失効 等)を1操作1行で追記記録する。actorUserId は操作した
 * 管理者、targetUserId は対象ユーザ。金銭的価値を扱う操作の証跡であり、ユーザ削除で
 * 消えては困るため user への FK は張らず userId 文字列参照で保持する
 * (subscription.referenceId と同方針)。detail は action 固有の付随情報
 * (例: クレジット付与なら {amount, requestId, periodMonth})を JSON で持つ。
 */
export const adminAuditLog = sqliteTable(
	"admin_audit_log",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		/** 操作した管理者の user.id(FKなし=証跡保全) */
		actorUserId: text("actor_user_id").notNull(),
		/** 対象ユーザの user.id。ユーザに紐づかない操作は null(将来用) */
		targetUserId: text("target_user_id"),
		/** 操作種別。値の定義は src/lib/admin/audit.ts の ADMIN_AUDIT_ACTIONS が SSOT */
		action: text("action").notNull().$type<AdminAuditAction>(),
		/** action 固有の付随情報(JSON)。無い操作は null */
		detail: text("detail", { mode: "json" }).$type<AdminAuditDetail>(),
		/** 操作理由(クレジット付与など理由必須の操作で入力)。 */
		reason: text("reason"),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(table) => [
		// 「対象ユーザの操作履歴」を新しい順に引くための複合index
		index("admin_audit_log_target_created_idx").on(
			table.targetUserId,
			table.createdAt,
		),
		// 「特定管理者の操作履歴」を引くための複合index
		index("admin_audit_log_actor_created_idx").on(
			table.actorUserId,
			table.createdAt,
		),
	],
);

/**
 * 地域Q&Aの会話(Issue #603)。ログイン必須で、地域を起点に複数作れる。
 *
 * 会話の地域・AOPは作成時の文脈として固定する(別地域の履歴を引き継がない)。
 * 同時実行制御は `activeRunId` の条件付き更新で行う——同一会話で未完了runを
 * 複数作らないことをD1の制約で担保し、競合に負けたリクエストは課金・推論を
 * 開始しない。会話単位の削除はメッセージ/runへ cascade するが、課金台帳には
 * 触れない(台帳は request_id 文字列参照のみでFKを持たない)。
 */
export const aiConversation = sqliteTable(
	"ai_conversation",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 静的マスタの Region.id(作成時の文脈。FKは張らずサービス層で検証) */
		regionId: text("region_id").notNull(),
		/** 静的マスタの Aop.id(任意。作成時の文脈。FKは張らずサービス層で検証) */
		aopId: text("aop_id"),
		/** 最初の質問の先頭切り出し(LLM不使用) */
		title: text("title").notNull(),
		/** 現在実行中の run の id。NULL = アイドル(送信・再試行・削除可) */
		activeRunId: text("active_run_id"),
		/** 実行中の試行の期限。Worker中断後の再試行可否の判定に使う */
		activeRunExpiresAt: integer("active_run_expires_at", {
			mode: "timestamp_ms",
		}),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [
		// 履歴一覧は「自分の会話を更新日時降順」で引く
		index("ai_conversation_user_updated_idx").on(table.userId, table.updatedAt),
		// 地域絞り込み付きの一覧用。所有権の user_id を先頭に置く
		index("ai_conversation_user_region_updated_idx").on(
			table.userId,
			table.regionId,
			table.updatedAt,
		),
	],
);

/** 地域Q&Aの試行の状態。値のSSOTは src/lib/ai/chat.ts の CHAT_RUN_STATUSES。 */
export type AiChatRunStatus =
	| "running"
	| "succeeded"
	| "failed"
	| "blocked"
	| "interrupted";

/**
 * 地域Q&Aの送信/試行(Issue #603)。質問の実行状態をメッセージから分離し、
 * 質問本文を重複追加せずに再試行できるようにする。
 *
 * - `sendId` はクライアント採番の冪等キー。同一送信IDの再送は再推論・再課金しない
 * - `billingRequestId` はクレジット台帳の request_id。settle / refund はここから導出
 * - 明示的な再試行は新しい試行ID・課金requestIdを使い、質問(run.question)を参照する
 */
export const aiChatRun = sqliteTable(
	"ai_chat_run",
	{
		/** 試行ID。初回は送信と1対1、再試行は新しいID */
		id: text("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => aiConversation.id, { onDelete: "cascade" }),
		/** 所有権チェックを JOIN 無しで行うため冗長に持つ(WHERE id AND user_id の規約) */
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** クライアント採番の送信ID。冪等キー */
		sendId: text("send_id").notNull(),
		/** 状態。値のSSOTは src/lib/ai/chat.ts */
		status: text("status")
			.notNull()
			.$type<AiChatRunStatus>()
			.default("running"),
		/** 対象の質問(再試行用のスナップショット。本文の正本はメッセージ側) */
		question: text("question").notNull(),
		/** 回答対象のユーザ発言の sequence */
		userSequence: integer("user_sequence").notNull(),
		/** 解決済みのモデルキー(例: gemma4) */
		modelKey: text("model_key").notNull(),
		/** 実際に呼ぶ OpenRouter モデルID */
		modelId: text("model_id").notNull(),
		/** 実行したプロンプトの版。fallback の回は version が NULL */
		promptName: text("prompt_name"),
		promptVersion: integer("prompt_version"),
		promptSource: text("prompt_source"),
		/** クレジット台帳の request_id(予約の冪等キー) */
		billingRequestId: text("billing_request_id").notNull(),
		/** 予約した表示クレジット・原価(µUSD)。確定・返却に必要 */
		reservedCredits: integer("reserved_credits"),
		reservedMicroUsd: integer("reserved_micro_usd"),
		/** 成功時の実測(観測値で課金の根拠ではない) */
		actualTokens: integer("actual_tokens"),
		actualMicroUsd: integer("actual_micro_usd"),
		/** 失敗時の利用者向けの種別。詳細はサーバ側のログにだけ残す */
		errorKind: text("error_kind"),
		/** この試行の実行期限。過ぎた running は中断へ遷移させ再試行可能にする */
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		/** 終端(succeeded/failed/blocked/interrupted)に到達した時刻 */
		finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [
		// 送信IDの冪等キー。スコープは「このユーザのこの送信」で、
		// 他ユーザの send_id とは衝突しない(Issue #643)。二重クリック・通信再送・
		// 2タブ競合をここで弾く
		unique("ai_chat_run_user_send_id_uq").on(table.userId, table.sendId),
		// 課金予約の冪等キーと1対1。二重送信で同じ予約に2つの run がぶら下がらない
		unique("ai_chat_run_billing_request_id_uq").on(table.billingRequestId),
		// 会話の試行履歴(再試行の対象列挙・再接続時の状態復元)
		index("ai_chat_run_conv_created_idx").on(
			table.conversationId,
			table.createdAt,
		),
		// 期限切れ run の走査用
		index("ai_chat_run_status_expires_idx").on(table.status, table.expiresAt),
	],
);

/**
 * 地域Q&Aの会話内の発言(Issue #603)。ユーザの質問は推論開始前に保存し、
 * assistant本文は完了時に保存する。
 *
 * `runId` はこの発言を生んだ試行で、失敗試行の assistant 発言を履歴から除外する
 * 手掛かり。runを消しても発言自体は残す(削除は会話単位の cascade に任せる)。
 */
export const aiChatMessage = sqliteTable(
	"ai_chat_message",
	{
		/** crypto.randomUUID() */
		id: text("id").primaryKey(),
		conversationId: text("conversation_id")
			.notNull()
			.references(() => aiConversation.id, { onDelete: "cascade" }),
		/** 所有権チェックを JOIN 無しで行うため冗長に持つ(WHERE id AND user_id の規約) */
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 発言者。値のSSOTは src/lib/ai/region-qa.ts の ChatMessage */
		role: text("role").notNull().$type<"user" | "assistant">(),
		content: text("content").notNull(),
		/** 会話内の順序。1始まりの連番 */
		sequence: integer("sequence").notNull(),
		/** この発言を生んだ run */
		runId: text("run_id").references(() => aiChatRun.id, {
			onDelete: "set null",
		}),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(table) => [
		// 会話内の順序付けと一意性の両方を担う
		unique("ai_chat_message_conv_seq_uq").on(
			table.conversationId,
			table.sequence,
		),
		// run から生まれた発言の引き当て(成功時の回答の復元・失敗試行の除外)
		index("ai_chat_message_run_idx").on(table.runId),
	],
);

/**
 * 登録を確定した元写真1枚ぶんの指紋(Issue #707)。写真を選んだ時点で「この写真は
 * 登録済み」と分かるようにし、AI解析の**前に**既定で除外するために持つ。
 *
 * 照合は「`sha256` か `takenAt` のどちらかが一致」(規則は
 * `src/lib/drunk-wine/photo-fingerprint.ts` が SSOT)。**解析しただけの写真は載せない**
 * ——登録の確定(バッチ・ワインへの写真の保存/引き継ぎ)のときだけ記録する。
 *
 * 登録元は `batchId` か `drunkWineId` のどちらか一方。取り消し・削除で指紋も消える
 * (消した記録の写真を「登録済み」と言い続けると、登録し直す導線を塞ぐ)。
 */
export const photoFingerprint = sqliteTable(
	"photo_fingerprint",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** 縮小前の元ファイルの SHA-256(16進小文字) */
		sha256: text("sha256").notNull(),
		/** EXIF の撮影日時 "YYYY-MM-DDTHH:MM:SS(.サブ秒)"。無い写真は null */
		takenAt: text("taken_at"),
		/** 一括登録バッチへ登録した写真 */
		batchId: text("batch_id").references(() => importBatch.id, {
			onDelete: "cascade",
		}),
		/** ワインの写真として登録した写真 */
		drunkWineId: text("drunk_wine_id").references(() => drunkWine.id, {
			onDelete: "cascade",
		}),
		createdAt: integer("created_at", { mode: "timestamp_ms" })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(table) => [
		index("photo_fingerprint_user_sha256_idx").on(table.userId, table.sha256),
		index("photo_fingerprint_user_taken_at_idx").on(
			table.userId,
			table.takenAt,
		),
		index("photo_fingerprint_batch_idx").on(table.batchId),
		index("photo_fingerprint_drunk_wine_idx").on(table.drunkWineId),
	],
);

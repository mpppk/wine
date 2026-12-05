-- Issue #707: 登録済みの写真を、AI解析の**前に**既定で除外する(写真の指紋)。
--
-- どの写真を登録したか忘れて同じ写真をもう一度選ぶと、解析のクレジットを払ってから
-- 重複に気付く。銘柄×日付の既定除外(#706)は解析の後の判定なので、クレジットの
-- 無駄までは防げない。写真を選んだ時点で「この写真は登録済み」と分かるように、
-- 登録を確定した写真の指紋を残す。
--
--  - photo_fingerprint: 登録を確定した元写真1枚ぶんの指紋
--    - sha256: **縮小前の元ファイル**のバイト列の SHA-256(16進小文字)。保存される写真は
--      縮小・EXIF除去済みなので、指紋は選んだ時点の元ファイルからしか取れない
--    - taken_at: EXIF の撮影日時 "YYYY-MM-DDTHH:MM:SS(.サブ秒)"。無い写真は NULL。
--      iPhone の HEIC→JPEG 変換のようにバイト列が変わっても同じ写真と分かるよう、
--      照合は「sha256 か taken_at のどちらかが一致」で行う(値の形は
--      src/lib/drunk-wine/photo-fingerprint.ts が SSOT)
--    - batch_id / drunk_wine_id: 登録元(どちらか一方)。**登録を取り消す・ワインを
--      消すと指紋も消える**(ON DELETE CASCADE)——消した記録の写真を「登録済み」と
--      言い続けると、登録し直す導線を塞ぐ
--  - label_analysis_job.photo_fingerprints: 解析ジョブの写真(photo_keys と同じ順)の
--    指紋。解析しただけでは登録済みにしない(登録の確定時にだけ記録する)ので、
--    写真をバッチ・ワインへ引き継ぐ時点まで持ち回る。指紋の無い写真は null 要素
--
-- 新規テーブル + NULL 許容列の追加だけなので、旧コードの INSERT もそのまま通る
-- (expand-and-contract の対象ではない)。過去に登録した写真には指紋が無く、
-- そちらは #706 の銘柄×日付の判定がカバーする。
CREATE TABLE IF NOT EXISTS `photo_fingerprint` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`sha256` text NOT NULL,
	`taken_at` text,
	`batch_id` text,
	`drunk_wine_id` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`batch_id`) REFERENCES `import_batch`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`drunk_wine_id`) REFERENCES `drunk_wine`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- 照合は「このユーザの sha256 か taken_at」なので、その2つの形の複合index
CREATE INDEX IF NOT EXISTS `photo_fingerprint_user_sha256_idx` ON `photo_fingerprint` (`user_id`,`sha256`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `photo_fingerprint_user_taken_at_idx` ON `photo_fingerprint` (`user_id`,`taken_at`);
--> statement-breakpoint
-- 登録元の削除(CASCADE)で子を引くための index
CREATE INDEX IF NOT EXISTS `photo_fingerprint_batch_idx` ON `photo_fingerprint` (`batch_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `photo_fingerprint_drunk_wine_idx` ON `photo_fingerprint` (`drunk_wine_id`);
--> statement-breakpoint
ALTER TABLE `label_analysis_job` ADD COLUMN `photo_fingerprints` text;

-- brumby-collector: 0001 以降で使う PostGIS 拡張を有効にする。
-- 物件テーブルの location 列（geography 型、st_setsrid / st_makepoint）が PostGIS に依存している。
-- 開発で使っていたローカルの Supabase には拡張がすでに入っていたため、0001〜0007 には
-- この処理が無かった。新しく作ったクラウドのプロジェクトでは最初にこれを流す。
-- Supabase の推奨に従い extensions スキーマに入れる。すでに入っている場合は何もしない。

create extension if not exists postgis with schema extensions;

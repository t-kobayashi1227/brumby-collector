-- 解決できた丁目・番町（算用数字ラベル、例: "姥ケ山5丁目"）を保存する列。
-- geo_precision が 'chome' のときだけ値が入り、それ以外は null。
alter table public.suumo_listings add column chome text;

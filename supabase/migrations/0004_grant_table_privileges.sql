-- brumby-collector: 0003 で作ったテーブルに、ロールごとの権限を明示的に付与する。
-- このプロジェクトでは新しいテーブルに既定の権限が付かないため、0003 だけでは
-- service_role でも読み書きできなかった（permission denied for table scrape_runs）。
-- 取り込み関数 apply_suumo_import は security invoker なので、service_role 自身に書き込み権限が必要。
-- このツールのテーブルだけを対象にする（共用プロジェクトの他のテーブルには触れない）。何度実行しても結果は同じ。

-- 取り込み（サーバー側の鍵）：読み書き
grant select, insert, update, delete on table
  public.scrape_runs,
  public.scrape_run_areas,
  public.suumo_snapshots,
  public.suumo_listings
to service_role;

-- 別プロジェクトや分析からの参照：読み取りのみ（行の公開範囲は RLS の read ポリシーで制御）
grant select on table
  public.scrape_runs,
  public.scrape_run_areas,
  public.suumo_snapshots,
  public.suumo_listings
to anon, authenticated;

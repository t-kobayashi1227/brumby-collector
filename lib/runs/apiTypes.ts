import type { Manifest } from './manifest';
import type { LockInfo } from './lock';

export interface FetchStatusResponse {
  active: LockInfo | null;
  // 実行中の回、無ければ最新の回
  run_id: string | null;
  manifest: Manifest | null;
  log_tail: string[];
  cancel_requested: boolean;
  // 取得を始められるか（アットホームは .env.local で有効にしない限り始められない）
  fetch_enabled: boolean;
  fetch_disabled_reason: string | null;
}

export interface RunSummary {
  run_id: string;
  manifest: Manifest | null;
  error: string | null;
  // manifest が running のまま取得プロセスが無い（途中で落ちた）回
  stale: boolean;
  imported: boolean;
  importable: boolean;
  import_error: string | null;
  warnings: string[];
}

export interface ImportHistoryRow {
  run_id: string;
  fetched_on: string;
  status: string;
  csv_rows: number;
  new_count: number;
  updated_count: number;
  ended_count: number;
  reappeared_count: number;
  imported_at: string;
}

export interface RunsResponse {
  db_configured: boolean;
  db_error: string | null;
  runs: RunSummary[];
  imports: ImportHistoryRow[];
  // 最後に取り込んだ回のエリアごとの件数（件数が大きく減ったエリアを強調するため）
  last_imported_area_rows: Record<string, number>;
}

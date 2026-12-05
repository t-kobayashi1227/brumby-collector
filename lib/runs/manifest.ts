import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StopReason } from '../collector/stopReason';
import { RUN_ID_PATTERN } from './time';

export const MANIFEST_FILE = 'manifest.json';
export const CSV_FILE = 'listings.csv';
export const LOG_FILE = 'fetch.log';
export const CANCEL_FILE = 'cancel';

export type Site = 'suumo' | 'athome';

export type RunStatus = 'running' | 'completed' | 'partial' | 'aborted';

export interface AreaResult {
  area_key: string;
  targets: { city: string; ward: string }[];
  pages_fetched: number;
  stop_reason: StopReason;
  stop_detail: string | null;
  // 正常に終了したか（上限到達を含む）。回全体の completed / partial の判定に使う。
  succeeded: boolean;
  // 最後のページまで取り切れたか。掲載終了の判定はこれが真のエリアだけで行う。
  fully_covered: boolean;
  row_count: number;
  duplicates: number;
  skipped_no_id: number;
  skipped_no_data: number;
  excluded_area: number;
}

export interface Manifest {
  schema_version: 1;
  site: Site;
  run_id: string;
  fetched_on: string;
  started_at: string;
  finished_at: string | null;
  status: RunStatus;
  status_detail: string | null;
  max_pages: number;
  csv_rows: number;
  total_areas: number;
  areas: AreaResult[];
}

// UI が取得中に読みに来るため、一時ファイルに書いてから置き換え、書きかけを読まれないようにする。
export function writeManifest(runDir: string, manifest: Manifest): void {
  const target = join(runDir, MANIFEST_FILE);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
  renameSync(tmp, target);
}

export type ReadManifestResult = { ok: true; manifest: Manifest } | { ok: false; error: string };

export function readManifest(runDir: string): ReadManifestResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(runDir, MANIFEST_FILE), 'utf8'));
  } catch (err) {
    return { ok: false, error: `manifestを読めません: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: 'manifestの形式が不正です' };
  }
  const m = parsed as Partial<Manifest>;
  if (m.schema_version !== 1) {
    return { ok: false, error: `対応していないmanifestの形式です（schema_version: ${String(m.schema_version)}）` };
  }
  if ((m.site !== 'suumo' && m.site !== 'athome') || typeof m.run_id !== 'string' || !RUN_ID_PATTERN.test(m.run_id)) {
    return { ok: false, error: 'manifestのsiteまたはrun_idが不正です' };
  }
  if (!Array.isArray(m.areas) || typeof m.csv_rows !== 'number' || typeof m.started_at !== 'string') {
    return { ok: false, error: 'manifestの項目が不足しています' };
  }
  return { ok: true, manifest: m as Manifest };
}

export function decideRunStatus(areas: AreaResult[], aborted: boolean): Exclude<RunStatus, 'running'> {
  if (aborted) return 'aborted';
  if (areas.some((a) => !a.succeeded)) return 'partial';
  return 'completed';
}

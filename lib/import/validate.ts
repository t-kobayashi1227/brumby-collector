import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { csvToRows, type CsvRow } from '../suumo/snapshotCsv';
import { CSV_FILE, readManifest, type Manifest, type Site } from '../runs/manifest';
import { FLOAT_COLUMNS, INT_COLUMNS, toNullableFloat, toNullableInt } from './records';

export interface LoadedRun {
  manifest: Manifest;
  rows: CsvRow[];
}

export interface ImportedRunRef {
  run_id: string;
  started_at: string;
}

export type LoadRunResult = { ok: true; run: LoadedRun } | { ok: false; error: string };

export function loadRun(runDir: string, site: Site = 'suumo'): LoadRunResult {
  const m = readManifest(runDir);
  if (!m.ok) return m;
  const manifest = m.manifest;
  // 取り込み先のテーブルはサイトごとに分かれているため、別サイトの回を取り込まない。
  if (manifest.site !== site) {
    return { ok: false, error: `${site} の取り込みに、${manifest.site} の回は使えません` };
  }
  if (manifest.status === 'running') {
    return { ok: false, error: '取得中、または途中で異常終了した回です' };
  }

  const csvPath = join(runDir, CSV_FILE);
  if (!existsSync(csvPath)) return { ok: false, error: 'CSVファイルがありません' };
  const parsed = csvToRows(readFileSync(csvPath, 'utf8'));
  if (!parsed.ok) return parsed;
  const rows = parsed.rows;

  if (rows.length === 0) return { ok: false, error: '取り込む行がありません' };
  if (rows.length !== manifest.csv_rows) {
    return { ok: false, error: `CSVの行数（${rows.length}）がmanifestの件数（${manifest.csv_rows}）と一致しません` };
  }

  const seen = new Set<string>();
  for (const row of rows) {
    if (row.run_id !== manifest.run_id) {
      return { ok: false, error: `CSVのrun_id（${row.run_id}）がmanifest（${manifest.run_id}）と違います` };
    }
    if (!row.listing_id) return { ok: false, error: '物件IDが空の行があります' };
    if (seen.has(row.listing_id)) return { ok: false, error: `同じ物件IDが複数行あります: ${row.listing_id}` };
    seen.add(row.listing_id);

    // 空でないのに数値にならない値は、DB では null になって気づけないため、ここで止める。
    for (const col of INT_COLUMNS) {
      if (row[col] !== '' && toNullableInt(row[col]) === null) {
        return { ok: false, error: `数値として読めない値があります（物件ID ${row.listing_id}, ${col}: ${row[col]}）` };
      }
    }
    for (const col of FLOAT_COLUMNS) {
      if (row[col] !== '' && toNullableFloat(row[col]) === null) {
        return { ok: false, error: `数値として読めない値があります（物件ID ${row.listing_id}, ${col}: ${row[col]}）` };
      }
    }
  }

  return { ok: true, run: { manifest, rows } };
}

export type CheckImportableResult = { ok: true; warnings: string[] } | { ok: false; error: string };

export function checkImportable(
  manifest: Manifest,
  state: { latest: ImportedRunRef | null; alreadyImported: boolean }
): CheckImportableResult {
  if (manifest.status === 'running') {
    return { ok: false, error: '取得中、または途中で異常終了した回です' };
  }
  if (state.alreadyImported) {
    return { ok: false, error: 'この回はすでに取り込まれています' };
  }
  // 古い回を後から取り込むと、最終確認日や掲載終了の判定が崩れるため、古い順にしか取り込まない。
  if (state.latest && Date.parse(state.latest.started_at) >= Date.parse(manifest.started_at)) {
    return {
      ok: false,
      error: `取り込み済みの最新の回（${state.latest.run_id}）より古い回は取り込めません`,
    };
  }

  const warnings: string[] = [];
  if (manifest.status === 'partial') {
    warnings.push('一部のエリアが失敗した回です。失敗したエリアでは掲載終了の判定をしません');
  }
  if (manifest.status === 'aborted') {
    warnings.push(
      `途中で中断した回です（${manifest.status_detail ?? '理由不明'}）。取得できなかったエリアでは掲載終了の判定をしません`
    );
  }
  const capped = manifest.areas.filter((a) => a.stop_reason === 'max_pages_reached').map((a) => a.area_key);
  if (capped.length > 0) {
    warnings.push(
      `MAX_PAGESの上限に達したエリアがあります（${capped.join(', ')}）。このエリアでは掲載終了の判定をしません`
    );
  }
  return { ok: true, warnings };
}

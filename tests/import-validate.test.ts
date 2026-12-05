import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCsvFile } from '../lib/collector/csv';
import { SNAPSHOT_CSV_COLUMNS, type CsvRow } from '../lib/collector/snapshotCsv';
import { CSV_FILE, writeManifest, type AreaResult, type Manifest } from '../lib/runs/manifest';
import { checkImportable, loadRun } from '../lib/import/validate';

function area(overrides: Partial<AreaResult> = {}): AreaResult {
  return {
    area_key: 'niigatashichuo',
    targets: [{ city: '新潟市', ward: '中央区' }],
    pages_fetched: 1,
    stop_reason: 'last_page_reached',
    stop_detail: null,
    succeeded: true,
    fully_covered: true,
    row_count: 1,
    duplicates: 0,
    skipped_no_id: 0,
    skipped_no_data: 0,
    excluded_area: 0,
    ...overrides,
  };
}

function manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: '20261205-143012',
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: '2026-12-05T15:00:00+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 1,
    total_areas: 1,
    areas: [area()],
    ...overrides,
  };
}

function csvRow(overrides: Partial<CsvRow> = {}): CsvRow {
  return {
    run_id: '20261205-143012',
    area_key: 'niigatashichuo',
    fetched_on: '2026-12-05',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/x/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '東大通',
    chome: '',
    address_raw: '新潟市中央区東大通1丁目',
    price_man: '2480',
    land_area_m2: '',
    building_area_m2: '',
    layout: '',
    layout_rooms: '',
    layout_type: '',
    layout_storage: '',
    built_ym: '',
    station_raw: '',
    walk_minutes: '',
    image_url: '',
    lat: '',
    lng: '',
    geo_precision: '',
    ...overrides,
  };
}

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

function writeRun(m: Manifest, rows: CsvRow[]) {
  dir = mkdtempSync(join(tmpdir(), 'import-validate-test-'));
  writeManifest(dir, m);
  writeCsvFile(join(dir, CSV_FILE), rows, SNAPSHOT_CSV_COLUMNS);
}

describe('loadRun', () => {
  it('manifestとCSVを読み込む', () => {
    writeRun(manifest(), [csvRow()]);
    const result = loadRun(dir, 'suumo');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.run.rows[0].listing_id).toBe('1001');
  });

  it('指定したサイトと違うサイトの回は読み込まない', () => {
    writeRun(manifest({ site: 'athome' }), [csvRow()]);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: 'suumo の取り込みに、athome の回は使えません' });
    expect(loadRun(dir, 'athome').ok).toBe(true);
  });

  it('取得中の回は読み込まない', () => {
    writeRun(manifest({ status: 'running' }), [csvRow()]);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: '取得中、または途中で異常終了した回です' });
  });

  it('行数がmanifestと合わなければエラー', () => {
    writeRun(manifest({ csv_rows: 2 }), [csvRow()]);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: 'CSVの行数（1）がmanifestの件数（2）と一致しません' });
  });

  it('CSVのrun_idがmanifestと違えばエラー', () => {
    writeRun(manifest(), [csvRow({ run_id: '20261205-000000' })]);
    expect(loadRun(dir, 'suumo').ok).toBe(false);
  });

  it('同じlisting_idが2行あればエラー', () => {
    writeRun(manifest({ csv_rows: 2 }), [csvRow(), csvRow()]);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: '同じ物件IDが複数行あります: 1001' });
  });

  it('0件の回はエラー', () => {
    writeRun(manifest({ csv_rows: 0 }), []);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: '取り込む行がありません' });
  });

  it('CSVが無ければエラー', () => {
    dir = mkdtempSync(join(tmpdir(), 'import-validate-test-'));
    writeManifest(dir, manifest());
    expect(loadRun(dir, 'suumo').ok).toBe(false);
  });

  it('CSVの数値項目が数値として読めなければエラー', () => {
    writeRun(manifest(), [csvRow({ price_man: 'abc' })]);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: '数値として読めない値があります（物件ID 1001, price_man: abc）' });
  });

  it('数値項目が空白だけならエラー', () => {
    writeRun(manifest(), [csvRow({ price_man: ' ' })]);
    expect(loadRun(dir, 'suumo').ok).toBe(false);
  });

  it('小数の項目が数値として読めなければエラー', () => {
    writeRun(manifest(), [csvRow({ lat: 'x' })]);
    expect(loadRun(dir, 'suumo')).toEqual({ ok: false, error: '数値として読めない値があります（物件ID 1001, lat: x）' });
  });
});

describe('checkImportable', () => {
  it('初回は取り込める', () => {
    expect(checkImportable(manifest(), { latest: null, alreadyImported: false })).toEqual({ ok: true, warnings: [] });
  });

  it('取り込み済みなら取り込めない', () => {
    expect(checkImportable(manifest(), { latest: null, alreadyImported: true })).toEqual({
      ok: false,
      error: 'この回はすでに取り込まれています',
    });
  });

  it('最新の取り込み済みの回より古ければ取り込めない', () => {
    const result = checkImportable(manifest(), {
      latest: { run_id: '20261206-090000', started_at: '2026-12-06T00:00:00+00:00' },
      alreadyImported: false,
    });
    expect(result.ok).toBe(false);
  });

  it('最新の取り込み済みの回より新しければ取り込める', () => {
    const result = checkImportable(manifest(), {
      latest: { run_id: '20261204-090000', started_at: '2026-12-04T00:00:00+00:00' },
      alreadyImported: false,
    });
    expect(result.ok).toBe(true);
  });

  it('一部失敗・中断・上限到達は警告を付けて取り込める', () => {
    const result = checkImportable(
      manifest({
        status: 'partial',
        areas: [area({ stop_reason: 'max_pages_reached', fully_covered: false }), area({ area_key: 'x', succeeded: false })],
      }),
      { latest: null, alreadyImported: false }
    );
    expect(result).toEqual({
      ok: true,
      warnings: [
        '一部のエリアが失敗した回です。失敗したエリアでは掲載終了の判定をしません',
        'MAX_PAGESの上限に達したエリアがあります（niigatashichuo）。このエリアでは掲載終了の判定をしません',
      ],
    });
  });

  it('取得中の回は取り込めない', () => {
    expect(checkImportable(manifest({ status: 'running' }), { latest: null, alreadyImported: false }).ok).toBe(false);
  });
});

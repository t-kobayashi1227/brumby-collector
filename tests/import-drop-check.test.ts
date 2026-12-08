import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { writeCsvFile } from '../lib/collector/csv';
import { SNAPSHOT_CSV_COLUMNS, type CsvRow } from '../lib/collector/snapshotCsv';
import { importRun } from '../lib/import/apply';
import { CSV_FILE, writeManifest, type Manifest } from '../lib/runs/manifest';

const RUN_ID = '20261205-143012';
const PREVIOUS_RUN_ID = '20261201-100000';

function manifest(rowCount: number): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: RUN_ID,
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: '2026-12-05T15:00:00+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: rowCount,
    total_areas: 1,
    areas: [
      {
        area_key: 'niigatashichuo',
        targets: [{ city: '新潟市', ward: '中央区' }],
        pages_fetched: 1,
        stop_reason: 'last_page_reached',
        stop_detail: null,
        succeeded: true,
        fully_covered: true,
        row_count: rowCount,
        duplicates: 0,
        skipped_no_id: 0,
        skipped_no_data: 0,
        excluded_area: 0,
      },
    ],
  };
}

function csvRow(id: string): CsvRow {
  return {
    run_id: RUN_ID,
    area_key: 'niigatashichuo',
    fetched_on: '2026-12-05',
    listing_id: id,
    listing_url: `https://suumo.jp/x/nc_${id}/`,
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
  };
}

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

function writeRun(rowCount: number) {
  dir = mkdtempSync(join(tmpdir(), 'import-drop-test-'));
  writeManifest(dir, manifest(rowCount));
  writeCsvFile(
    join(dir, CSV_FILE),
    Array.from({ length: rowCount }, (_, i) => csvRow(String(1000 + i))),
    SNAPSHOT_CSV_COLUMNS
  );
}

// 前回の取り込み（PREVIOUS_RUN_ID）でエリアに previousRows 件あった状態の DB を模したクライアント。
function mockClient(previousRows: number) {
  const rpc = vi.fn(async () => ({ error: null }));
  const from = (table: string) => {
    const eqs: Record<string, unknown> = {};
    const builder = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      eq: (col: string, value: unknown) => {
        eqs[col] = value;
        return builder;
      },
      range: async () => ({ data: [], error: null }),
      then: (resolve: (v: unknown) => unknown) => {
        let data: unknown[] = [];
        if (table === 'scrape_runs') {
          data = eqs.run_id === RUN_ID ? [] : [{ run_id: PREVIOUS_RUN_ID, started_at: '2026-12-01T10:00:00+09:00' }];
        } else if (table === 'scrape_run_areas' && eqs.run_id === PREVIOUS_RUN_ID) {
          data = [{ area_key: 'niigatashichuo', row_count: previousRows }];
        }
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return builder;
  };
  return { client: { from, rpc } as unknown as SupabaseClient, rpc };
}

describe('importRun の件数の大幅減の確認', () => {
  it('前回より大きく減ったエリアがあれば、確認なしでは取り込まない', async () => {
    writeRun(2);
    const { client, rpc } = mockClient(10);
    const result = await importRun(client, dir, 'suumo');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.droppedAreas).toEqual(['niigatashichuo']);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('allowDrop を付ければ、警告付きで取り込む', async () => {
    writeRun(2);
    const { client, rpc } = mockClient(10);
    const result = await importRun(client, dir, 'suumo', { allowDrop: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.result.warnings.some((w) => w.includes('niigatashichuo'))).toBe(true);
    expect(rpc).toHaveBeenCalledOnce();
  });

  it('大きく減っていなければ、そのまま取り込む', async () => {
    writeRun(9);
    const { client, rpc } = mockClient(10);
    const result = await importRun(client, dir, 'suumo');
    expect(result.ok).toBe(true);
    expect(rpc).toHaveBeenCalledOnce();
  });
});

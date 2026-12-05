import { describe, expect, it } from 'vitest';
import { rowsToCsv } from '../lib/collector/csv';
import { csvToRows, SNAPSHOT_CSV_COLUMNS, type CsvRow } from '../lib/collector/snapshotCsv';

function makeCsvRow(overrides: Partial<CsvRow> = {}): CsvRow {
  return {
    run_id: '20261205-143012',
    area_key: 'niigatashichuo',
    fetched_on: '2026-12-05',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/chukoikkodate/niigata/sc_niigatashichuo/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '東大通',
    chome: '東大通1丁目',
    address_raw: '新潟市中央区東大通1丁目1-1',
    price_man: '2480',
    land_area_m2: '150.5',
    building_area_m2: '98.2',
    layout: '4LDK',
    layout_rooms: '4',
    layout_type: 'LDK',
    layout_storage: '0',
    built_ym: '1998-05',
    station_raw: 'JR信越本線「新潟」徒歩15分',
    walk_minutes: '15',
    image_url: '',
    lat: '37.9',
    lng: '139.06',
    geo_precision: 'chome',
    ...overrides,
  };
}

describe('SNAPSHOT_CSV_COLUMNS', () => {
  it('run_idとarea_keyを先頭に持つ', () => {
    expect(SNAPSHOT_CSV_COLUMNS.slice(0, 2)).toEqual(['run_id', 'area_key']);
  });

  it('列名に重複がない', () => {
    expect(new Set(SNAPSHOT_CSV_COLUMNS).size).toBe(SNAPSHOT_CSV_COLUMNS.length);
  });
});

describe('csvToRows', () => {
  it('書き出したCSVを読み戻せる', () => {
    const rows = [makeCsvRow(), makeCsvRow({ listing_id: '1002', price_man: '' })];
    const result = csvToRows(rowsToCsv(rows, SNAPSHOT_CSV_COLUMNS));
    expect(result).toEqual({ ok: true, rows });
  });

  it('ヘッダーが想定と違えばエラーにする', () => {
    const result = csvToRows('listing_id,price_man\r\n1001,2480\r\n');
    expect(result.ok).toBe(false);
  });

  it('列数が足りない行があればエラーにする', () => {
    const header = SNAPSHOT_CSV_COLUMNS.join(',');
    const result = csvToRows(`${header}\r\n20261205-143012,niigatashichuo\r\n`);
    expect(result).toEqual({ ok: false, error: '2行目の列数が想定と違います' });
  });

  it('空のテキストはエラーにする', () => {
    expect(csvToRows('').ok).toBe(false);
  });

  it('image_url を書き出して読み戻せる', () => {
    const rows = [makeCsvRow({ image_url: 'https://img01.suumo.com/jj/resizeImage?src=a&w=192&h=144' })];
    expect(SNAPSHOT_CSV_COLUMNS).toContain('image_url');
    expect(csvToRows(rowsToCsv(rows, SNAPSHOT_CSV_COLUMNS))).toEqual({ ok: true, rows });
  });

  it('image_url 列がない旧形式のCSVも読み、image_url を空文字にする', () => {
    const legacyColumns = SNAPSHOT_CSV_COLUMNS.filter((c) => c !== 'image_url');
    const row = makeCsvRow();
    const result = csvToRows(rowsToCsv([row], legacyColumns));
    expect(result).toEqual({ ok: true, rows: [{ ...row, image_url: '' }] });
  });
});

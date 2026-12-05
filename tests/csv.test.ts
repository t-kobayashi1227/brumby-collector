import { describe, expect, it, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { escapeCsvField, parseCsv, rowsToCsv, writeCsvFile } from '../lib/collector/csv';
import type { Row } from '../lib/collector/row';

// rowsToCsv は列の並びを呼び出し側から受け取る。テストでは Row の列を任意の順に並べたものを使う。
const CSV_COLUMNS: (keyof Row)[] = [
  'fetched_on',
  'listing_id',
  'listing_url',
  'city',
  'ward',
  'town',
  'address_raw',
  'price_man',
  'land_area_m2',
  'building_area_m2',
  'layout',
  'built_ym',
  'station_raw',
  'layout_rooms',
  'layout_type',
  'layout_storage',
  'walk_minutes',
];

function makeRow(overrides: Partial<Row> = {}): Row {
  return {
    fetched_on: '2026-11-20',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/chukoikkodate/niigata/sc_niigatashichuo/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '東大通',
    address_raw: '新潟市中央区東大通1丁目1-1',
    price_man: '2480',
    land_area_m2: '150.5',
    building_area_m2: '98.2',
    layout: '4LDK',
    built_ym: '1998-05',
    station_raw: 'JR信越本線「新潟」徒歩15分',
    layout_rooms: '4',
    layout_type: 'LDK',
    layout_storage: '0',
    walk_minutes: '15',
    image_url: '',
    ...overrides,
  };
}

describe('escapeCsvField', () => {
  it('カンマを含む値は引用符で囲む', () => {
    expect(escapeCsvField('a,b')).toBe('"a,b"');
  });

  it('ダブルクォートを含む値はエスケープして引用符で囲む', () => {
    expect(escapeCsvField('a"b')).toBe('"a""b"');
  });

  it('改行を含む値は引用符で囲む', () => {
    expect(escapeCsvField('a\nb')).toBe('"a\nb"');
  });

  it('特殊文字がない値はそのまま返す', () => {
    expect(escapeCsvField('abc')).toBe('abc');
  });

  it('空文字はそのまま空文字を返す', () => {
    expect(escapeCsvField('')).toBe('');
  });
});

describe('rowsToCsv', () => {
  it('ヘッダー行と指定した列順でCSVを生成する', () => {
    const csv = rowsToCsv([makeRow()], CSV_COLUMNS);
    const lines = csv.split('\r\n').filter(Boolean);
    expect(lines[0]).toBe(
      'fetched_on,listing_id,listing_url,city,ward,town,address_raw,price_man,land_area_m2,building_area_m2,layout,built_ym,station_raw,layout_rooms,layout_type,layout_storage,walk_minutes'
    );
    expect(lines[1]).toContain('2480');
  });

  it('欠損値は0に変換せず空文字のまま出力する', () => {
    const csv = rowsToCsv([makeRow({ building_area_m2: '', built_ym: '' })], CSV_COLUMNS);
    const fields = csv.split('\r\n')[1].split(',');
    // building_area_m2 は10列目（index 9）、built_ym は12列目（index 11）
    expect(fields[9]).toBe('');
    expect(fields[11]).toBe('');
  });

  it('0は欠損と区別して出力する', () => {
    const csv = rowsToCsv([makeRow({ land_area_m2: '0' })], CSV_COLUMNS);
    const fields = csv.split('\r\n')[1].split(',');
    expect(fields[8]).toBe('0');
  });

  it('カンマや改行を含む所在地もCSVとして正しくエスケープする', () => {
    const csv = rowsToCsv([
      makeRow({ address_raw: '新潟市中央区東大通1丁目1-1、2号棟\n（角地）' }),
    ], CSV_COLUMNS);
    expect(csv).toContain('"新潟市中央区東大通1丁目1-1、2号棟\n（角地）"');
  });

  it('ヘッダーのみの場合は0件でも正常にCSVを生成する', () => {
    const csv = rowsToCsv([], CSV_COLUMNS);
    const lines = csv.split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(1);
  });
});

describe('writeCsvFile', () => {
  let tmpDir: string;

  afterEach(() => {
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('BOM付きUTF-8でファイルを書き出す', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'suumo-csv-test-'));
    const filePath = join(tmpDir, 'out.csv');
    writeCsvFile(filePath, [makeRow()], CSV_COLUMNS);

    const buffer = readFileSync(filePath);
    expect(buffer[0]).toBe(0xef);
    expect(buffer[1]).toBe(0xbb);
    expect(buffer[2]).toBe(0xbf);

    const text = readFileSync(filePath, 'utf8');
    expect(text.startsWith('﻿')).toBe(true);
    expect(text).toContain('listing_id');
  });
});

describe('parseCsv', () => {
  it('BOMとCRLFを扱い、行と列に分ける', () => {
    expect(parseCsv('﻿a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('引用符で囲まれたカンマ・改行・二重引用符を復元する', () => {
    expect(parseCsv('a,b\r\n"x,y","1\n2""3"\r\n')).toEqual([
      ['a', 'b'],
      ['x,y', '1\n2"3'],
    ]);
  });

  it('空の項目を空文字として保持する', () => {
    expect(parseCsv('a,b,c\r\n,,\r\n')).toEqual([
      ['a', 'b', 'c'],
      ['', '', ''],
    ]);
  });

  it('末尾に改行がなくても最後の行を読む', () => {
    expect(parseCsv('a\r\n1')).toEqual([['a'], ['1']]);
  });

  it('rowsToCsvの出力を読み戻すと元の値になる', () => {
    const row = makeRow({ address_raw: '新潟市中央区東大通1丁目1-1、2号棟\n（角地）' });
    const parsed = parseCsv(rowsToCsv([row], CSV_COLUMNS));
    expect(parsed[0]).toEqual([...CSV_COLUMNS]);
    expect(parsed[1][CSV_COLUMNS.indexOf('address_raw')]).toBe(row.address_raw);
  });
});

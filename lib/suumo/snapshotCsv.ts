import { parseCsv } from './csv';
import type { Row } from './parse';

// 取り込み用 CSV の1行。解析結果の Row に、どの回・どのエリアで見つかったかと、
// 取得時に計算したジオコーディング結果を加えたもの。値はすべて CSV 上の文字列（欠損は空文字）。
export interface CsvRow extends Row {
  run_id: string;
  area_key: string;
  chome: string;
  lat: string;
  lng: string;
  geo_precision: string;
}

export const SNAPSHOT_CSV_COLUMNS: readonly (keyof CsvRow)[] = [
  'run_id',
  'area_key',
  'fetched_on',
  'listing_id',
  'listing_url',
  'city',
  'ward',
  'town',
  'chome',
  'address_raw',
  'price_man',
  'land_area_m2',
  'building_area_m2',
  'layout',
  'layout_rooms',
  'layout_type',
  'layout_storage',
  'built_ym',
  'station_raw',
  'walk_minutes',
  'lat',
  'lng',
  'geo_precision',
  'image_url',
];

// image_url を追加する前に書き出した CSV（取得済みの回）も取り込めるよう、旧形式のヘッダーも受け付ける。
const LEGACY_CSV_COLUMNS = SNAPSHOT_CSV_COLUMNS.filter((c) => c !== 'image_url');

export type CsvToRowsResult = { ok: true; rows: CsvRow[] } | { ok: false; error: string };

export function csvToRows(text: string): CsvToRowsResult {
  const table = parseCsv(text);
  if (table.length === 0) return { ok: false, error: 'CSVが空です' };

  const [header, ...body] = table;
  const isCurrent = header.join(',') === SNAPSHOT_CSV_COLUMNS.join(',');
  const isLegacy = header.join(',') === LEGACY_CSV_COLUMNS.join(',');
  if (!isCurrent && !isLegacy) {
    return { ok: false, error: `CSVの列が想定と違います: ${header.join(',')}` };
  }

  const rows: CsvRow[] = [];
  for (const [index, fields] of body.entries()) {
    if (fields.length !== header.length) {
      return { ok: false, error: `${index + 2}行目の列数が想定と違います` };
    }
    const row: Record<string, string> = {};
    header.forEach((col, j) => {
      row[col] = fields[j];
    });
    if (isLegacy) row.image_url = '';
    rows.push(row as unknown as CsvRow);
  }
  return { ok: true, rows };
}

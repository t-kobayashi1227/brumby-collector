import { geocodeAddress, type GeocodeResult } from '../geocode/townPoints';
import type { Row } from './parse';
import type { CsvRow } from './snapshotCsv';

export type GeocodeFn = (addressRaw: string | null, city: string, ward: string) => GeocodeResult | null;

// 取得時点でジオコーディングまで済ませ、CSV だけで中身が完結するようにする。
// town は、住所と位置参照情報の突き合わせで解決できればそれを優先する（ver1.0.0 の取り込み時と同じ方針）。
export function toCsvRow(
  row: Row,
  runId: string,
  areaKey: string,
  geocode: GeocodeFn = (a, c, w) => geocodeAddress(a, c, w)
): CsvRow {
  const geo = geocode(row.address_raw || null, row.city, row.ward);
  return {
    ...row,
    run_id: runId,
    area_key: areaKey,
    town: geo?.town ?? row.town,
    chome: geo?.chome ?? '',
    lat: geo ? String(geo.lat) : '',
    lng: geo ? String(geo.lng) : '',
    geo_precision: geo?.precision ?? '',
  };
}

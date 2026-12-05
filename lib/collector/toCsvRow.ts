import { geocodeAddress, type GeocodeResult } from '../geocode/townPoints';
import type { Row } from './row';
import type { CsvRow } from './snapshotCsv';

export type GeocodeFn = (addressRaw: string | null, city: string, ward: string) => GeocodeResult | null;

// 取得時点でジオコーディングまで済ませ、CSV だけで中身が完結するようにする。
// town は、ジオコーディング（住所と位置参照情報の町名・丁目の一覧との突き合わせ）で解決できればそちらを優先する。
// extractTown() は「丁目」の表記がある住所しか町名を切り出せないが、ジオコーディングは番町表記や
// 丁目を省略した住所（例:「姥ケ山５」）でも、位置参照情報に実在する町名として解決できるため。
// 解決できなかった場合は extractTown() の結果（空のこともある）をそのまま使う。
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

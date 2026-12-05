import type { CsvRow } from '../collector/snapshotCsv';

export interface SnapshotRecord {
  listing_id: string;
  observed_on: string;
  area_key: string;
  listing_url: string;
  city: string;
  ward: string;
  town: string | null;
  chome: string | null;
  address_raw: string | null;
  price_man: number | null;
  land_area_m2: number | null;
  building_area_m2: number | null;
  layout: string | null;
  layout_rooms: number | null;
  layout_type: string | null;
  layout_storage: number | null;
  built_ym: string | null;
  station_raw: string | null;
  walk_minutes: number | null;
  lat: number | null;
  lng: number | null;
  geo_precision: string | null;
  image_url: string | null;
}

export type ListingUpsert = Omit<SnapshotRecord, 'observed_on'> & {
  first_seen_on: string;
  last_seen_on: string;
  last_run_id: string;
};

export const INT_COLUMNS = ['price_man', 'layout_rooms', 'layout_storage', 'walk_minutes'] as const;
export const FLOAT_COLUMNS = ['land_area_m2', 'building_area_m2', 'lat', 'lng'] as const;

// Number() は ' ' を 0、'0x10' を 16、'1e3' を 1000 にしてしまうため、書式を先に確かめる。
export function toNullableInt(value: string): number | null {
  if (value === '') return null;
  if (!/^-?\d+$/.test(value)) return null;
  return Number(value);
}

export function toNullableFloat(value: string): number | null {
  if (value === '') return null;
  if (!/^-?\d+(\.\d+)?$/.test(value)) return null;
  return Number(value);
}

function toNullableText(value: string): string | null {
  return value === '' ? null : value;
}

export function toSnapshotRecord(row: CsvRow): SnapshotRecord {
  return {
    listing_id: row.listing_id,
    observed_on: row.fetched_on,
    area_key: row.area_key,
    listing_url: row.listing_url,
    city: row.city,
    ward: row.ward,
    town: toNullableText(row.town),
    chome: toNullableText(row.chome),
    address_raw: toNullableText(row.address_raw),
    price_man: toNullableInt(row.price_man),
    land_area_m2: toNullableFloat(row.land_area_m2),
    building_area_m2: toNullableFloat(row.building_area_m2),
    layout: toNullableText(row.layout),
    layout_rooms: toNullableInt(row.layout_rooms),
    layout_type: toNullableText(row.layout_type),
    layout_storage: toNullableInt(row.layout_storage),
    built_ym: toNullableText(row.built_ym),
    station_raw: toNullableText(row.station_raw),
    walk_minutes: toNullableInt(row.walk_minutes),
    lat: toNullableFloat(row.lat),
    lng: toNullableFloat(row.lng),
    geo_precision: toNullableText(row.geo_precision),
    image_url: toNullableText(row.image_url),
  };
}

// first_seen_on は新規のときだけ使われる（既存の物件では DB 関数が元の値を残す）。
export function toListingUpsert(snapshot: SnapshotRecord, runId: string): ListingUpsert {
  const { observed_on, ...rest } = snapshot;
  return { ...rest, first_seen_on: observed_on, last_seen_on: observed_on, last_run_id: runId };
}

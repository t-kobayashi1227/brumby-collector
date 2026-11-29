import type { SupabaseClient } from '@supabase/supabase-js';
import type { Row } from '../suumo/parse';
import type { AreaTarget } from '../suumo/areas';
import { geocodeAddress, type GeoPrecision } from '../geocode/townPoints';

const TABLE = 'suumo_listings';

export interface ListingRecord {
  listing_id: string;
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
  geo_precision: GeoPrecision | null;
  is_active: boolean;
  first_seen_on: string;
  last_seen_on: string;
}

function toNullableInt(value: string): number | null {
  if (value === '') return null;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : null;
}

function toNullableFloat(value: string): number | null {
  if (value === '') return null;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

export function toListingRecord(row: Row, fetchedOn: string): ListingRecord {
  const geo = geocodeAddress(row.address_raw || null, row.city, row.ward);

  return {
    listing_id: row.listing_id,
    listing_url: row.listing_url,
    city: row.city,
    ward: row.ward,
    // address_rawとの突き合わせで町名が解決できればそれを優先する。CSV出力用の
    // extractTown()（丁目表記以外は安全側で空にする）より解決できる範囲が広い。
    town: geo?.town ?? (row.town || null),
    chome: geo?.chome ?? null,
    address_raw: row.address_raw || null,
    price_man: toNullableInt(row.price_man),
    land_area_m2: toNullableFloat(row.land_area_m2),
    building_area_m2: toNullableFloat(row.building_area_m2),
    layout: row.layout || null,
    layout_rooms: toNullableInt(row.layout_rooms),
    layout_type: row.layout_type || null,
    layout_storage: toNullableInt(row.layout_storage),
    built_ym: row.built_ym || null,
    station_raw: row.station_raw || null,
    walk_minutes: toNullableInt(row.walk_minutes),
    lat: geo?.lat ?? null,
    lng: geo?.lng ?? null,
    geo_precision: geo?.precision ?? null,
    is_active: true,
    first_seen_on: fetchedOn,
    last_seen_on: fetchedOn,
  };
}

// Upsert overwrites every provided column, including first_seen_on, so an
// existing listing's original first_seen_on is looked up first and spliced
// back in here — otherwise a weekly re-run would reset "how long it's been
// listed" every time.
export function mergeFirstSeenOn(
  records: ListingRecord[],
  existingFirstSeen: Map<string, string>
): ListingRecord[] {
  return records.map((record) => {
    const existing = existingFirstSeen.get(record.listing_id);
    return existing ? { ...record, first_seen_on: existing } : record;
  });
}

export interface DbResult {
  error: string | null;
}

export async function upsertListings(
  client: SupabaseClient,
  records: ListingRecord[]
): Promise<DbResult> {
  if (records.length === 0) return { error: null };

  const ids = records.map((r) => r.listing_id);
  const { data: existingRows, error: selectError } = await client
    .from(TABLE)
    .select('listing_id, first_seen_on')
    .in('listing_id', ids);

  if (selectError) {
    return { error: `既存データの取得に失敗しました: ${selectError.message}` };
  }

  const existingFirstSeen = new Map<string, string>(
    ((existingRows ?? []) as { listing_id: string; first_seen_on: string }[]).map((r) => [
      r.listing_id,
      r.first_seen_on,
    ])
  );

  const merged = mergeFirstSeenOn(records, existingFirstSeen);

  const { error: upsertError } = await client.from(TABLE).upsert(merged, { onConflict: 'listing_id' });

  if (upsertError) {
    return { error: `upsertに失敗しました: ${upsertError.message}` };
  }
  return { error: null };
}

// Only call this once an area's crawl has fully completed (see collect.ts's
// NORMAL_STOP_REASONS) — a partial/failed run must not mark untouched
// listings in that area as no-longer-listed.
export async function deactivateStaleListings(
  client: SupabaseClient,
  targets: AreaTarget[],
  fetchedOn: string
): Promise<DbResult> {
  for (const target of targets) {
    const { error } = await client
      .from(TABLE)
      .update({ is_active: false })
      .eq('city', target.city)
      .eq('ward', target.ward)
      .eq('is_active', true)
      .lt('last_seen_on', fetchedOn);

    if (error) {
      return {
        error: `掲載終了フラグの更新に失敗しました（${target.city}${target.ward}）: ${error.message}`,
      };
    }
  }
  return { error: null };
}

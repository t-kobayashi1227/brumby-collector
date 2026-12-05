import { describe, expect, it } from 'vitest';
import type { CsvRow } from '../lib/collector/snapshotCsv';
import { toListingUpsert, toNullableFloat, toNullableInt, toSnapshotRecord } from '../lib/import/records';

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
    land_area_m2: '150.5',
    building_area_m2: '',
    layout: '',
    layout_rooms: '',
    layout_type: '',
    layout_storage: '',
    built_ym: '',
    station_raw: '',
    walk_minutes: '',
    image_url: '',
    lat: '37.91',
    lng: '',
    geo_precision: '',
    ...overrides,
  };
}

describe('toSnapshotRecord', () => {
  it('空文字はテキスト・整数・小数のいずれもnullになる', () => {
    const r = toSnapshotRecord(csvRow());
    expect(r.chome).toBeNull();
    expect(r.layout).toBeNull();
    expect(r.layout_rooms).toBeNull();
    expect(r.walk_minutes).toBeNull();
    expect(r.building_area_m2).toBeNull();
    expect(r.lng).toBeNull();
    expect(r.image_url).toBeNull();
  });

  it('image_url をそのまま入れる', () => {
    const r = toSnapshotRecord(csvRow({ image_url: 'https://img01.suumo.com/x.jpg' }));
    expect(r.image_url).toBe('https://img01.suumo.com/x.jpg');
  });

  it('整数と小数を数値に変換し、fetched_onをobserved_onに入れる', () => {
    const r = toSnapshotRecord(csvRow({ price_man: '-1', land_area_m2: '150.5' }));
    expect(r.price_man).toBe(-1);
    expect(r.land_area_m2).toBe(150.5);
    expect(toSnapshotRecord(csvRow({ price_man: '2480' })).price_man).toBe(2480);
    expect(r.observed_on).toBe('2026-12-05');
  });
});

describe('toNullableInt', () => {
  it('整数の書式だけを受け付ける', () => {
    expect(toNullableInt('')).toBeNull();
    expect(toNullableInt(' ')).toBeNull();
    expect(toNullableInt('0x10')).toBeNull();
    expect(toNullableInt('1e3')).toBeNull();
    expect(toNullableInt('1.5')).toBeNull();
    expect(toNullableInt('-1')).toBe(-1);
    expect(toNullableInt('2480')).toBe(2480);
  });
});

describe('toNullableFloat', () => {
  it('小数の書式だけを受け付ける', () => {
    expect(toNullableFloat('')).toBeNull();
    expect(toNullableFloat(' ')).toBeNull();
    expect(toNullableFloat('1e3')).toBeNull();
    expect(toNullableFloat('abc')).toBeNull();
    expect(toNullableFloat('37.91')).toBe(37.91);
  });
});

describe('toListingUpsert', () => {
  it('observed_onを外し、first_seen_on・last_seen_on・last_run_idを入れる', () => {
    const snapshot = toSnapshotRecord(csvRow());
    const upsert = toListingUpsert(snapshot, '20261205-143012');
    expect(upsert).not.toHaveProperty('observed_on');
    expect(upsert.first_seen_on).toBe('2026-12-05');
    expect(upsert.last_seen_on).toBe('2026-12-05');
    expect(upsert.last_run_id).toBe('20261205-143012');
    expect(upsert.listing_id).toBe('1001');
  });
});

import { describe, expect, it } from 'vitest';
import type { Row } from '../lib/collector/row';
import { toCsvRow } from '../lib/collector/toCsvRow';

function baseRow(overrides: Partial<Row> = {}): Row {
  return {
    fetched_on: '2026-12-05',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/chukoikkodate/niigata/sc_niigatashichuo/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '',
    address_raw: '新潟市中央区東大通１丁目1-1',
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

describe('toCsvRow', () => {
  it('ジオコーディング結果とrun_id・area_keyを付ける', () => {
    const row = toCsvRow(baseRow(), '20261205-143012', 'niigatashichuo', () => ({
      lat: 37.91,
      lng: 139.06,
      precision: 'chome',
      town: '東大通',
      chome: '東大通1丁目',
    }));
    expect(row.run_id).toBe('20261205-143012');
    expect(row.area_key).toBe('niigatashichuo');
    expect(row.town).toBe('東大通');
    expect(row.chome).toBe('東大通1丁目');
    expect(row.lat).toBe('37.91');
    expect(row.lng).toBe('139.06');
    expect(row.geo_precision).toBe('chome');
    expect(row.price_man).toBe('2480');
  });

  it('町名を解決できなければ解析時のtownを残す', () => {
    const row = toCsvRow(baseRow({ town: '東大通' }), '20261205-143012', 'niigatashichuo', () => ({
      lat: 37.9,
      lng: 139.0,
      precision: 'ward',
      town: null,
      chome: null,
    }));
    expect(row.town).toBe('東大通');
    expect(row.chome).toBe('');
    expect(row.geo_precision).toBe('ward');
  });

  it('座標が求まらなければ位置の列は空文字', () => {
    const row = toCsvRow(baseRow(), '20261205-143012', 'niigatashichuo', () => null);
    expect(row.lat).toBe('');
    expect(row.lng).toBe('');
    expect(row.geo_precision).toBe('');
  });

  it('ジオコーダーには住所・市・区を渡す', () => {
    const calls: unknown[][] = [];
    toCsvRow(baseRow({ address_raw: '' }), '20261205-143012', 'niigatashichuo', (...args) => {
      calls.push(args);
      return null;
    });
    expect(calls[0]).toEqual([null, '新潟市', '中央区']);
  });
});

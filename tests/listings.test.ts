import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  deactivateStaleListings,
  mergeFirstSeenOn,
  toListingRecord,
  upsertListings,
  type ListingRecord,
} from '../lib/db/listings';
import type { Row } from '../lib/suumo/parse';

function baseRow(overrides: Partial<Row> = {}): Row {
  return {
    fetched_on: '2026-11-27',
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
    station_raw: 'JR白新線「新潟」徒歩12分',
    layout_rooms: '4',
    layout_type: 'LDK',
    layout_storage: '0',
    walk_minutes: '12',
    ...overrides,
  };
}

describe('toListingRecord', () => {
  it('文字列の行をDB用の型に変換する', () => {
    const record = toListingRecord(baseRow(), '2026-11-27');
    expect(record.listing_id).toBe('1001');
    expect(record.price_man).toBe(2480);
    expect(record.land_area_m2).toBe(150.5);
    expect(record.layout_rooms).toBe(4);
    expect(record.walk_minutes).toBe(12);
    expect(record.is_active).toBe(true);
    expect(record.first_seen_on).toBe('2026-11-27');
    expect(record.last_seen_on).toBe('2026-11-27');
  });

  it('位置参照データに存在しない市区町村は座標なしになる', () => {
    const record = toListingRecord(
      baseRow({ city: '存在しない市', ward: '', town: '存在しない町' }),
      '2026-11-27'
    );
    expect(record.lat).toBeNull();
    expect(record.lng).toBeNull();
    expect(record.geo_precision).toBeNull();
  });

  it('空文字の数値項目はnullになる', () => {
    const record = toListingRecord(baseRow({ price_man: '', walk_minutes: '' }), '2026-11-27');
    expect(record.price_man).toBeNull();
    expect(record.walk_minutes).toBeNull();
  });
});

describe('mergeFirstSeenOn', () => {
  it('既存のfirst_seen_onがあれば保持する', () => {
    const records: ListingRecord[] = [
      toListingRecord(baseRow({ listing_id: '1001' }), '2026-11-27'),
      toListingRecord(baseRow({ listing_id: '1002' }), '2026-11-27'),
    ];
    const existing = new Map([['1001', '2026-10-01']]);

    const merged = mergeFirstSeenOn(records, existing);
    expect(merged.find((r) => r.listing_id === '1001')?.first_seen_on).toBe('2026-10-01');
    expect(merged.find((r) => r.listing_id === '1002')?.first_seen_on).toBe('2026-11-27');
  });
});

interface FakeCall {
  type: string;
  [key: string]: unknown;
}

function createFakeClient(options: {
  selectResult?: { data: unknown[] | null; error: { message: string } | null };
  upsertError?: { message: string } | null;
  updateError?: { message: string } | null;
} = {}) {
  const calls: FakeCall[] = [];
  const selectResult = options.selectResult ?? { data: [], error: null };
  const upsertError = options.upsertError ?? null;
  const updateError = options.updateError ?? null;

  const from = vi.fn((table: string) => ({
    select: vi.fn((columns: string) => ({
      in: vi.fn((column: string, values: string[]) => {
        calls.push({ type: 'select', table, columns, column, values });
        return Promise.resolve(selectResult);
      }),
    })),
    upsert: vi.fn((rows: unknown[], opts: unknown) => {
      calls.push({ type: 'upsert', table, rows, opts });
      return Promise.resolve({ error: upsertError });
    }),
    update: vi.fn((patch: unknown) => {
      const chain = {
        eq: vi.fn((column: string, value: unknown) => {
          calls.push({ type: 'eq', column, value });
          return chain;
        }),
        lt: vi.fn((column: string, value: unknown) => {
          calls.push({ type: 'update', table, patch, column, value });
          return Promise.resolve({ error: updateError });
        }),
      };
      return chain;
    }),
  }));

  return { client: { from } as unknown as SupabaseClient, calls };
}

describe('upsertListings', () => {
  it('既存first_seen_onを取得してupsertする', async () => {
    const { client, calls } = createFakeClient({
      selectResult: { data: [{ listing_id: '1001', first_seen_on: '2026-10-01' }], error: null },
    });
    const records = [toListingRecord(baseRow({ listing_id: '1001' }), '2026-11-27')];

    const result = await upsertListings(client, records);

    expect(result.error).toBeNull();
    const upsertCall = calls.find((c) => c.type === 'upsert');
    expect(upsertCall).toBeDefined();
    const upsertedRows = upsertCall!.rows as ListingRecord[];
    expect(upsertedRows[0].first_seen_on).toBe('2026-10-01');
    expect(upsertCall!.opts).toEqual({ onConflict: 'listing_id' });
  });

  it('レコードが空なら何もしない', async () => {
    const { client, calls } = createFakeClient();
    const result = await upsertListings(client, []);
    expect(result.error).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('upsertエラーをメッセージとして返す', async () => {
    const { client } = createFakeClient({ upsertError: { message: 'boom' } });
    const records = [toListingRecord(baseRow(), '2026-11-27')];
    const result = await upsertListings(client, records);
    expect(result.error).toContain('boom');
  });
});

describe('deactivateStaleListings', () => {
  it('対象ごとにis_active更新クエリを発行する', async () => {
    const { client, calls } = createFakeClient();
    const targets = [
      { city: '新潟市', ward: '中央区' },
      { city: '新潟市', ward: '東区' },
    ];

    const result = await deactivateStaleListings(client, targets, '2026-11-27');

    expect(result.error).toBeNull();
    const updateCalls = calls.filter((c) => c.type === 'update');
    expect(updateCalls).toHaveLength(2);
  });

  it('更新エラーをメッセージとして返す', async () => {
    const { client } = createFakeClient({ updateError: { message: 'nope' } });
    const result = await deactivateStaleListings(client, [{ city: '新潟市', ward: '中央区' }], '2026-11-27');
    expect(result.error).toContain('nope');
  });
});

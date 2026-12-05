import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Manifest } from '../lib/runs/manifest';
import type { ImportPlan } from '../lib/import/plan';
import { buildPayload, fetchExistingListings } from '../lib/import/apply';

const manifest: Manifest = {
  schema_version: 1,
  site: 'suumo',
  run_id: '20261215-100000',
  fetched_on: '2026-12-15',
  started_at: '2026-12-15T10:00:00+09:00',
  finished_at: '2026-12-15T10:30:00+09:00',
  status: 'completed',
  status_detail: null,
  max_pages: 100,
  csv_rows: 1,
  total_areas: 1,
  areas: [
    {
      area_key: 'chuo',
      targets: [{ city: '新潟市', ward: '中央区' }],
      pages_fetched: 2,
      stop_reason: 'last_page_reached',
      stop_detail: null,
      succeeded: true,
      fully_covered: true,
      row_count: 1,
      duplicates: 0,
      skipped_no_id: 0,
      skipped_no_data: 0,
      excluded_area: 0,
    },
  ],
};

const plan: ImportPlan = {
  snapshots: [],
  listings: [],
  endedListingIds: ['B'],
  counts: { new: 1, updated: 2, reappeared: 3, ended: 1 },
};

describe('buildPayload', () => {
  it('DB関数が受け取る形に組み立てる', () => {
    const payload = buildPayload({ manifest, rows: [] }, plan, '20261208-100000');
    expect(payload.expected_latest_run_id).toBe('20261208-100000');
    expect(payload.run).toEqual({
      run_id: '20261215-100000',
      fetched_on: '2026-12-15',
      started_at: '2026-12-15T10:00:00+09:00',
      finished_at: '2026-12-15T10:30:00+09:00',
      status: 'completed',
      csv_rows: 1,
      new_count: 1,
      updated_count: 2,
      ended_count: 1,
      reappeared_count: 3,
    });
    expect(payload.areas).toEqual([
      {
        area_key: 'chuo',
        pages_fetched: 2,
        stop_reason: 'last_page_reached',
        stop_detail: null,
        fully_covered: true,
        row_count: 1,
      },
    ]);
    expect(payload.ended_listing_ids).toEqual(['B']);
    expect(payload.manifest).toBe(manifest);
  });
});

describe('fetchExistingListings', () => {
  it('件数の上限を超えてもページを分けて全件取得する', async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ listing_id: `L${i}`, is_active: true, area_key: 'chuo' }));
    const range = vi.fn((from: number, to: number) => Promise.resolve({ data: all.slice(from, to + 1), error: null }));
    const client = {
      from: vi.fn(() => ({ select: vi.fn(() => ({ order: vi.fn(() => ({ range })) })) })),
    } as unknown as SupabaseClient;

    const result = await fetchExistingListings(client, 'suumo_listings', 2);
    expect(result).toEqual(all);
    expect(range.mock.calls).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
      [5, 6],
    ]);
  });

  it('サーバー側の上限がpageSizeより小さくても全件取得する', async () => {
    const all = Array.from({ length: 3 }, (_, i) => ({ listing_id: `L${i}`, is_active: true, area_key: 'chuo' }));
    const range = vi.fn((from: number) => Promise.resolve({ data: all.slice(from, from + 1), error: null }));
    const client = {
      from: vi.fn(() => ({ select: vi.fn(() => ({ order: vi.fn(() => ({ range })) })) })),
    } as unknown as SupabaseClient;

    expect(await fetchExistingListings(client, 'suumo_listings', 2)).toEqual(all);
  });

  it('エラーなら例外にする', async () => {
    const range = vi.fn(() => Promise.resolve({ data: null, error: { message: 'denied' } }));
    const client = {
      from: vi.fn(() => ({ select: vi.fn(() => ({ order: vi.fn(() => ({ range })) })) })),
    } as unknown as SupabaseClient;
    await expect(fetchExistingListings(client, 'suumo_listings', 2)).rejects.toThrow('denied');
  });
});

import { describe, expect, it } from 'vitest';
import type { CsvRow } from '../lib/collector/snapshotCsv';
import type { AreaResult, Manifest } from '../lib/runs/manifest';
import { planImport, type ExistingListing } from '../lib/import/plan';

function area(key: string, fullyCovered: boolean): AreaResult {
  return {
    area_key: key,
    targets: [],
    pages_fetched: 1,
    stop_reason: fullyCovered ? 'last_page_reached' : 'fetch_error',
    stop_detail: null,
    succeeded: fullyCovered,
    fully_covered: fullyCovered,
    row_count: 0,
    duplicates: 0,
    skipped_no_id: 0,
    skipped_no_data: 0,
    excluded_area: 0,
  };
}

function manifest(areas: AreaResult[]): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: '20261215-100000',
    fetched_on: '2026-12-15',
    started_at: '2026-12-15T10:00:00+09:00',
    finished_at: '2026-12-15T10:30:00+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 0,
    total_areas: areas.length,
    areas,
  };
}

function row(id: string, areaKey: string, price = '1900'): CsvRow {
  return {
    run_id: '20261215-100000',
    area_key: areaKey,
    fetched_on: '2026-12-15',
    listing_id: id,
    listing_url: `https://suumo.jp/x/nc_${id}/`,
    city: '新潟市',
    ward: '中央区',
    town: '',
    chome: '',
    address_raw: '',
    price_man: price,
    land_area_m2: '',
    building_area_m2: '',
    layout: '',
    layout_rooms: '',
    layout_type: '',
    layout_storage: '',
    built_ym: '',
    station_raw: '',
    walk_minutes: '',
    image_url: '',
    lat: '',
    lng: '',
    geo_precision: '',
  };
}

const existing = (id: string, areaKey: string, isActive = true): ExistingListing => ({
  listing_id: id,
  area_key: areaKey,
  is_active: isActive,
});

describe('planImport', () => {
  it('設計書（docs/design.md）5.3の例: A更新・B掲載終了・C継続', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('A', 'chuo'), row('C', 'chuo', '980')] },
      [existing('A', 'chuo'), existing('B', 'chuo'), existing('C', 'chuo')]
    );
    expect(plan.counts).toEqual({ new: 0, updated: 2, reappeared: 0, ended: 1 });
    expect(plan.endedListingIds).toEqual(['B']);
    expect(plan.snapshots.map((s) => [s.listing_id, s.price_man, s.observed_on])).toEqual([
      ['A', 1900, '2026-12-15'],
      ['C', 980, '2026-12-15'],
    ]);
    expect(plan.listings.map((l) => [l.listing_id, l.last_seen_on, l.last_run_id])).toEqual([
      ['A', '2026-12-15', '20261215-100000'],
      ['C', '2026-12-15', '20261215-100000'],
    ]);
  });

  it('DBに無い物件は新規', () => {
    const plan = planImport({ manifest: manifest([area('chuo', true)]), rows: [row('N', 'chuo')] }, []);
    expect(plan.counts).toEqual({ new: 1, updated: 0, reappeared: 0, ended: 0 });
    expect(plan.listings[0].first_seen_on).toBe('2026-12-15');
  });

  it('掲載終了だった物件がまた見えたら再掲載', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('B', 'chuo')] },
      [existing('B', 'chuo', false)]
    );
    expect(plan.counts).toEqual({ new: 0, updated: 0, reappeared: 1, ended: 0 });
  });

  it('取り切れていないエリアでは掲載終了にしない', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', false), area('kita', true)]), rows: [row('K1', 'kita')] },
      [existing('C1', 'chuo'), existing('K1', 'kita'), existing('K2', 'kita')]
    );
    expect(plan.endedListingIds).toEqual(['K2']);
  });

  it('今回の回で取得しなかったエリアの物件は掲載終了にしない', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('C1', 'chuo')] },
      [existing('C1', 'chuo'), existing('N1', 'nagaoka')]
    );
    expect(plan.endedListingIds).toEqual([]);
  });

  it('すでに掲載終了の物件は再度終了にしない', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('C1', 'chuo')] },
      [existing('C1', 'chuo'), existing('OLD', 'chuo', false)]
    );
    expect(plan.endedListingIds).toEqual([]);
  });

  it('別エリアに移って見えた物件は終了にせず更新する', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true), area('kita', true)]), rows: [row('X', 'kita')] },
      [existing('X', 'chuo')]
    );
    expect(plan.endedListingIds).toEqual([]);
    expect(plan.counts.updated).toBe(1);
    expect(plan.listings[0].area_key).toBe('kita');
  });

  it('日付ではなく今回含まれたかで判定する（同じ日の2回目でも誤判定しない）', () => {
    // 既存側に日付の情報が無くても、今回のCSVに含まれる物件は終了にならない
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('A', 'chuo')] },
      [existing('A', 'chuo')]
    );
    expect(plan.endedListingIds).toEqual([]);
  });
});

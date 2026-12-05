import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AreaConfig } from '../lib/collector/types';
import type { AreaRunSummary } from '../lib/collector/collect';
import type { RawListingItem } from '../lib/collector/types';
import { runCollection, type RunCollectionDeps } from '../lib/collector/runCollection';
import { toCsvRow } from '../lib/collector/toCsvRow';
import { csvToRows } from '../lib/collector/snapshotCsv';
import { CANCEL_FILE, CSV_FILE, readManifest } from '../lib/runs/manifest';

const CHUO: AreaConfig = {
  key: 'niigatashichuo',
  listPath: '/chukoikkodate/niigata/sc_niigatashichuo/',
  targets: [{ city: '新潟市', ward: '中央区' }],
};
const KITA: AreaConfig = {
  key: 'niigatashikita',
  listPath: '/chukoikkodate/niigata/sc_niigatashikita/',
  targets: [{ city: '新潟市', ward: '北区' }],
};

function item(id: string, address: string): RawListingItem {
  return {
    listingId: id,
    listingUrl: `https://suumo.jp/x/nc_${id}/`,
    addressRaw: address,
    priceText: '2480万円',
    landAreaText: '150.5m2',
    buildingAreaText: '98.2m2',
    layoutText: '4LDK',
    builtText: '1998年5月',
    stationText: 'JR信越本線「新潟」徒歩15分',
  };
}

function summary(area: AreaConfig, overrides: Partial<AreaRunSummary> = {}): AreaRunSummary {
  return {
    area,
    pagesFetched: 1,
    stopReason: 'last_page_reached',
    rawItems: [],
    sawNoResults: false,
    ...overrides,
  };
}

let runDir: string;
afterEach(() => {
  if (runDir && existsSync(runDir)) rmSync(runDir, { recursive: true, force: true });
});

function setup(collect: RunCollectionDeps['collectArea'], robotsAllowed = true) {
  runDir = mkdtempSync(join(tmpdir(), 'run-collection-test-'));
  const deps: RunCollectionDeps = {
    checkRobots: vi.fn(async () =>
      robotsAllowed ? { allowed: true as const } : { allowed: false as const, reason: 'disallowed' as const, detail: '/x' }
    ),
    collectArea: vi.fn(collect),
    toCsvRow: (row, runId, areaKey) => toCsvRow(row, runId, areaKey, () => null),
    now: () => new Date('2026-12-05T06:00:00Z'),
    log: () => {},
  };
  const opts = {
    runId: '20261205-143012',
    runDir,
    areas: [CHUO, KITA],
    maxPages: 100,
    startedAt: new Date('2026-12-05T05:30:12Z'),
    site: 'suumo' as const,
  };
  return { deps, opts };
}

function readCsv() {
  const result = csvToRows(readFileSync(join(runDir, CSV_FILE), 'utf8'));
  if (!result.ok) throw new Error(result.error);
  return result.rows;
}

describe('runCollection', () => {
  it('全エリアを取得してCSVとmanifestを書き出す', async () => {
    const { deps, opts } = setup(async (area) =>
      area.key === CHUO.key
        ? summary(area, { rawItems: [item('1', '新潟市中央区東大通1丁目'), item('2', '新潟市中央区古町通')] })
        : summary(area, { rawItems: [item('3', '新潟市北区松浜')] })
    );
    const manifest = await runCollection(opts, deps);

    expect(manifest.status).toBe('completed');
    expect(manifest.fetched_on).toBe('2026-12-05');
    expect(manifest.started_at).toBe('2026-12-05T14:30:12+09:00');
    expect(manifest.finished_at).toBe('2026-12-05T15:00:00+09:00');
    expect(manifest.csv_rows).toBe(3);
    expect(manifest.areas.map((a) => [a.area_key, a.row_count, a.fully_covered])).toEqual([
      ['niigatashichuo', 2, true],
      ['niigatashikita', 1, true],
    ]);
    expect(readManifest(runDir)).toEqual({ ok: true, manifest });

    const rows = readCsv();
    expect(rows.map((r) => [r.listing_id, r.area_key, r.run_id])).toEqual([
      ['1', 'niigatashichuo', '20261205-143012'],
      ['2', 'niigatashichuo', '20261205-143012'],
      ['3', 'niigatashikita', '20261205-143012'],
    ]);
  });

  it('robots.txtで禁止されていれば取得せずabortedにする', async () => {
    const { deps, opts } = setup(async (area) => summary(area), false);
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(manifest.status_detail).toContain('robots.txt');
    expect(deps.collectArea).not.toHaveBeenCalled();
    expect(readCsv()).toEqual([]);
  });

  it('ブロックを検知したら残りのエリアを取得せずabortedにする（取れた分は残す）', async () => {
    const { deps, opts } = setup(async (area) =>
      summary(area, { stopReason: 'blocked', stopDetail: 'HTTP 403', rawItems: [item('1', '新潟市中央区東大通1丁目')] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(deps.collectArea).toHaveBeenCalledTimes(1);
    expect(manifest.areas[0]).toMatchObject({ succeeded: false, fully_covered: false, row_count: 1 });
    expect(readCsv()).toHaveLength(1);
  });

  it('通信エラーのエリアがあっても次へ進みpartialにする', async () => {
    const { deps, opts } = setup(async (area) =>
      area.key === CHUO.key
        ? summary(area, { stopReason: 'fetch_error', stopDetail: 'HTTP 500' })
        : summary(area, { rawItems: [item('3', '新潟市北区松浜')] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('partial');
    expect(manifest.areas).toHaveLength(2);
    expect(manifest.areas[0].fully_covered).toBe(false);
  });

  it('上限到達のエリアはcompletedだがfully_coveredにしない', async () => {
    const { deps, opts } = setup(async (area) =>
      summary(area, { stopReason: 'max_pages_reached', rawItems: [item(area.key, `新潟市${area.targets[0].ward}x`)] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('completed');
    expect(manifest.areas.every((a) => a.succeeded && !a.fully_covered)).toBe(true);
  });

  it('物件はあるのに有効な行が0件のエリアは失敗扱い', async () => {
    const { deps, opts } = setup(async (area) =>
      area.key === CHUO.key
        ? summary(area, { rawItems: [item('9', '長岡市どこか')] })
        : summary(area, { rawItems: [item('3', '新潟市北区松浜')] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.areas[0]).toMatchObject({ succeeded: false, fully_covered: false, excluded_area: 1 });
    expect(manifest.status).toBe('partial');
  });

  it('cancelファイルがあれば次のエリアに進まずabortedにする', async () => {
    const { deps, opts } = setup(async (area) => {
      writeFileSync(join(runDir, CANCEL_FILE), '');
      return summary(area, { rawItems: [item('1', '新潟市中央区東大通1丁目')] });
    });
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(deps.collectArea).toHaveBeenCalledTimes(1);
    expect(manifest.csv_rows).toBe(1);
  });

  it('collectAreaにcancelファイルを確認する関数を渡す', async () => {
    // collectArea内のexpectは例外としてrunCollectionに握りつぶされるため、結果を外に取り出して検証する。
    let before: boolean | undefined;
    let after: boolean | undefined;
    const { deps, opts } = setup(async (area, shouldCancel) => {
      before = shouldCancel();
      writeFileSync(join(runDir, CANCEL_FILE), '');
      after = shouldCancel();
      return summary(area, { stopReason: 'cancelled' });
    });
    const manifest = await runCollection(opts, deps);
    expect(before).toBe(false);
    expect(after).toBe(true);
    expect(manifest.status).toBe('aborted');
    expect(manifest.status_detail).not.toContain('予期しない');
    expect(manifest.status_detail).toBe('中止が要求されたため停止しました');
  });

  it('複数エリアに同じ物件が出たら最初のエリアの行だけ残す', async () => {
    const { deps, opts } = setup(async (area) =>
      summary(area, {
        rawItems: [item('1', `新潟市${area.targets[0].ward}x`)],
      })
    );
    const manifest = await runCollection(opts, deps);
    expect(readCsv().map((r) => r.area_key)).toEqual(['niigatashichuo']);
    expect(manifest.areas[1]).toMatchObject({ row_count: 0, duplicates: 1, succeeded: true });
  });

  it('予期しない例外でもabortedとしてmanifestを書き出す', async () => {
    const { deps, opts } = setup(async () => {
      throw new Error('boom');
    });
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(manifest.status_detail).toContain('boom');
    expect(readManifest(runDir).ok).toBe(true);
  });
});

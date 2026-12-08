import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decideRunStatus,
  MANIFEST_FILE,
  readManifest,
  renameWithRetry,
  writeManifest,
  type AreaResult,
  type Manifest,
} from '../lib/runs/manifest';

export function makeArea(overrides: Partial<AreaResult> = {}): AreaResult {
  return {
    area_key: 'niigatashichuo',
    targets: [{ city: '新潟市', ward: '中央区' }],
    pages_fetched: 3,
    stop_reason: 'last_page_reached',
    stop_detail: null,
    succeeded: true,
    fully_covered: true,
    row_count: 50,
    duplicates: 0,
    skipped_no_id: 0,
    skipped_no_data: 0,
    excluded_area: 0,
    ...overrides,
  };
}

export function makeManifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: '20261205-143012',
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: '2026-12-05T15:02:40+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 50,
    total_areas: 1,
    areas: [makeArea()],
    ...overrides,
  };
}

let tmpDir: string | null = null;
afterEach(() => {
  if (tmpDir && existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = null;
});

describe('writeManifest / readManifest', () => {
  it('書いた内容を読み戻せる', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    const manifest = makeManifest();
    writeManifest(tmpDir, manifest);
    expect(readManifest(tmpDir)).toEqual({ ok: true, manifest });
  });

  it('ファイルが無ければエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    expect(readManifest(tmpDir).ok).toBe(false);
  });

  it('JSONとして壊れていればエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    writeFileSync(join(tmpDir, MANIFEST_FILE), '{', 'utf8');
    expect(readManifest(tmpDir).ok).toBe(false);
  });

  it('schema_versionが対応外ならエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    writeFileSync(join(tmpDir, MANIFEST_FILE), JSON.stringify({ ...makeManifest(), schema_version: 2 }), 'utf8');
    const result = readManifest(tmpDir);
    expect(result).toEqual({ ok: false, error: '対応していないmanifestの形式です（schema_version: 2）' });
  });

  it('run_idの形式が不正ならエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    writeFileSync(join(tmpDir, MANIFEST_FILE), JSON.stringify(makeManifest({ run_id: 'x' })), 'utf8');
    expect(readManifest(tmpDir).ok).toBe(false);
  });
});

describe('decideRunStatus', () => {
  it('中断されていればaborted', () => {
    expect(decideRunStatus([makeArea()], true)).toBe('aborted');
  });

  it('失敗したエリアがあればpartial', () => {
    expect(decideRunStatus([makeArea(), makeArea({ succeeded: false })], false)).toBe('partial');
  });

  it('すべて成功ならcompleted（上限到達で取り切れていなくても）', () => {
    expect(decideRunStatus([makeArea({ stop_reason: 'max_pages_reached', fully_covered: false })], false)).toBe(
      'completed'
    );
  });
});

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

describe('renameWithRetry', () => {
  it('EPERM など一時的な失敗は、やり直して成功させる', () => {
    const rename = vi
      .fn()
      .mockImplementationOnce(() => {
        throw errnoError('EPERM');
      })
      .mockImplementationOnce(() => {
        throw errnoError('EBUSY');
      })
      .mockImplementation(() => {});
    renameWithRetry('a', 'b', rename);
    expect(rename).toHaveBeenCalledTimes(3);
  });

  it('一時的でない失敗は、やり直さずにそのまま投げる', () => {
    const rename = vi.fn(() => {
      throw errnoError('ENOENT');
    });
    expect(() => renameWithRetry('a', 'b', rename)).toThrow('ENOENT');
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('やり直しても失敗し続ければ、上限で投げる', () => {
    const rename = vi.fn(() => {
      throw errnoError('EPERM');
    });
    expect(() => renameWithRetry('a', 'b', rename)).toThrow('EPERM');
    expect(rename).toHaveBeenCalledTimes(10);
  });
});

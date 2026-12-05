import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listRuns, readLogTail } from '../lib/runs/listRuns';
import { LOG_FILE, writeManifest, type Manifest } from '../lib/runs/manifest';

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

function manifest(runId: string): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: runId,
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: null,
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 0,
    total_areas: 0,
    areas: [],
  };
}

describe('listRuns', () => {
  it('run_id形式のフォルダだけを新しい順に返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    for (const id of ['20261204-100000', '20261205-100000']) {
      mkdirSync(join(dir, id));
      writeManifest(join(dir, id), manifest(id));
    }
    mkdirSync(join(dir, 'not-a-run'));
    writeFileSync(join(dir, '.lock'), '{}');

    const runs = listRuns(dir);
    expect(runs.map((r) => r.run_id)).toEqual(['20261205-100000', '20261204-100000']);
    expect(runs[0].manifest?.run_id).toBe('20261205-100000');
    expect(runs[0].error).toBeNull();
  });

  it('manifestが読めない回はエラーとして返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    mkdirSync(join(dir, '20261205-100000'));
    const runs = listRuns(dir);
    expect(runs[0].manifest).toBeNull();
    expect(runs[0].error).not.toBeNull();
  });

  it('フォルダが無ければ空', () => {
    expect(listRuns(join(tmpdir(), 'does-not-exist-xyz'))).toEqual([]);
  });
});

describe('readLogTail', () => {
  it('ログの末尾を指定行数だけ返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    writeFileSync(join(dir, LOG_FILE), 'a\nb\nc\n', 'utf8');
    expect(readLogTail(dir, 2)).toEqual(['b', 'c']);
  });

  it('ログが無ければ空', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    expect(readLogTail(dir)).toEqual([]);
  });
});

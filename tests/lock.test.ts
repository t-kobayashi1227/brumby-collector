import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearLock, getActiveLock, isProcessAlive, readLock, writeLock } from '../lib/runs/lock';

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

const INFO = { pid: 12345, run_id: '20261205-143012', started_at: '2026-12-05T05:30:12.000Z' };

describe('lock', () => {
  it('書いたロックを読める', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    expect(readLock(dir)).toEqual(INFO);
  });

  it('ロックが無ければnull', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    expect(readLock(dir)).toBeNull();
    expect(getActiveLock(dir)).toBeNull();
  });

  it('プロセスが生きていれば有効なロックとして返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    expect(getActiveLock(dir, () => true)).toEqual(INFO);
  });

  it('プロセスが無ければ古いロックとして片付ける', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    expect(getActiveLock(dir, () => false)).toBeNull();
    expect(readLock(dir)).toBeNull();
  });

  it('clearLockはrun_idが一致するときだけ消す', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    clearLock(dir, '20261205-000000');
    expect(readLock(dir)).toEqual(INFO);
    clearLock(dir, INFO.run_id);
    expect(readLock(dir)).toBeNull();
  });

  it('run_idの形式が不正なロックはnullとして読む', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeFileSync(join(dir, '.lock'), JSON.stringify({ ...INFO, run_id: '../x' }), 'utf8');
    expect(readLock(dir)).toBeNull();
  });

  it('isProcessAliveは自分自身のプロセスを生きていると判定する', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
  });
});

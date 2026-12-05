import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_ID_PATTERN } from './time';

export interface LockInfo {
  pid: number;
  run_id: string;
  started_at: string;
}

const LOCK_FILE = '.lock';

function lockPath(dataDir: string): string {
  return join(dataDir, LOCK_FILE);
}

export function readLock(dataDir: string): LockInfo | null {
  const path = lockPath(dataDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockInfo>;
    if (typeof parsed.pid !== 'number' || typeof parsed.run_id !== 'string') return null;
    if (!RUN_ID_PATTERN.test(parsed.run_id)) return null;
    return { pid: parsed.pid, run_id: parsed.run_id, started_at: String(parsed.started_at ?? '') };
  } catch {
    return null;
  }
}

export function writeLock(dataDir: string, info: LockInfo): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(lockPath(dataDir), JSON.stringify(info), 'utf8');
}

export function clearLock(dataDir: string, runId: string): void {
  const current = readLock(dataDir);
  if (current && current.run_id !== runId) return;
  rmSync(lockPath(dataDir), { force: true });
}

// シグナル0は存在確認だけを行う。EPERM は「存在するが権限がない」なので生存とみなす。
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// PCの再起動や異常終了で残ったロックは、プロセスが無ければ片付けて null を返す。
export function getActiveLock(
  dataDir: string,
  isAlive: (pid: number) => boolean = isProcessAlive
): LockInfo | null {
  const lock = readLock(dataDir);
  if (!lock) return null;
  if (isAlive(lock.pid)) return lock;
  rmSync(lockPath(dataDir), { force: true });
  return null;
}

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CANCEL_FILE, type Site } from './manifest';
import { getActiveLock, writeLock } from './lock';
import { runDirOf } from './paths';
import { makeRunId } from './time';
import { SITE_CONFIGS } from '../sites';
import { getAthomeFetchGate } from '../athome/enabled';

const TSX_CLI = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');

export type FetchAvailability = { enabled: true } | { enabled: false; reason: string };

// アットホームは、.env.local で有効にしない限り取得しない（lib/athome/enabled.ts）。
export function getFetchAvailability(site: Site): FetchAvailability {
  if (site === 'athome') {
    const gate = getAthomeFetchGate();
    return gate.enabled ? { enabled: true } : { enabled: false, reason: gate.reason };
  }
  return { enabled: true };
}

export type StartFetchResult = { ok: true; runId: string } | { ok: false; error: string };

// 取得は数十分かかるため、UI のサーバーから切り離した別プロセスで動かす
// （ブラウザを閉じたり再読み込みしたりしても止まらない）。
export function startFetch(site: Site = 'suumo'): StartFetchResult {
  const config = SITE_CONFIGS[site];
  const availability = getFetchAvailability(site);
  if (!availability.enabled) return { ok: false, error: availability.reason };

  const active = getActiveLock(config.dataDir);
  if (active) return { ok: false, error: `別の取得が実行中です（run_id: ${active.run_id}）` };

  const startedAt = new Date();
  const runId = makeRunId(startedAt);
  const runDir = runDirOf(runId, config.dataDir);
  mkdirSync(runDir, { recursive: true });

  // 通常のログはスクリプト自身が fetch.log に書く。ここでは異常終了時のエラー出力だけを残す。
  const stderrFd = openSync(join(runDir, 'fetch.stderr.log'), 'a');
  try {
    const child = spawn(process.execPath, [TSX_CLI, config.fetchScript, ...config.fetchArgs, '--run-id', runId], {
      cwd: process.cwd(),
      detached: true,
      stdio: ['ignore', 'ignore', stderrFd],
      windowsHide: true,
      env: process.env,
    });
    // 非同期の起動エラーでNextサーバーを落とさない。失敗は manifest が無いこと・中断表示（stale）で分かる。
    child.on('error', () => {});
    child.unref();
    if (!child.pid) return { ok: false, error: '取得プロセスを起動できませんでした' };
    // スクリプトが自分でロックを書く前に二度押しされても弾けるよう、起動直後に同じ pid で書いておく。
    writeLock(config.dataDir, { pid: child.pid, run_id: runId, started_at: startedAt.toISOString() });
    return { ok: true, runId };
  } finally {
    closeSync(stderrFd);
  }
}

export type RequestCancelResult = { ok: true } | { ok: false; error: string };

// Windows ではシグナルでの安全な停止ができないため、cancel ファイルで伝える。
// 取得側はページごとに確認し、取れた分を書き出してから止まる。
export function requestCancel(site: Site = 'suumo'): RequestCancelResult {
  const { dataDir } = SITE_CONFIGS[site];
  const active = getActiveLock(dataDir);
  if (!active) return { ok: false, error: '実行中の取得はありません' };
  writeFileSync(join(runDirOf(active.run_id, dataDir), CANCEL_FILE), new Date().toISOString(), 'utf8');
  return { ok: true };
}

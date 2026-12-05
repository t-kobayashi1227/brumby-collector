import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkRobotsAllowed } from '../lib/collector/fetch';
import { runCollection } from '../lib/collector/runCollection';
import { toCsvRow } from '../lib/collector/toCsvRow';
import type { AreaConfig } from '../lib/collector/types';
import { ALL_AREAS, BASE_URL, findAreaByKey } from '../lib/suumo/areas';
import { collectArea } from '../lib/suumo/collect';
import { getUserAgent } from '../lib/suumo/userAgent';
import { LOG_FILE } from '../lib/runs/manifest';
import { SUUMO_DATA_DIR, runDirOf } from '../lib/runs/paths';
import { makeRunId, RUN_ID_PATTERN } from '../lib/runs/time';
import { clearLock, getActiveLock, writeLock } from '../lib/runs/lock';

// tsx で直接実行するため、Node 組み込みのローダーで .env.local を読む（設定済みの環境変数は上書きしない）。
try {
  process.loadEnvFile(join(process.cwd(), '.env.local'));
} catch {
  // .env.local が無い場合はそのまま
}

const MAX_PAGES_DEFAULT = 100;

function getMaxPages(): number {
  const raw = process.env.MAX_PAGES;
  if (!raw) return MAX_PAGES_DEFAULT;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return MAX_PAGES_DEFAULT;
  return parsed;
}

function parseArgs(argv: string[]): { areaArgs: string[]; runId: string | null } {
  const areaArgs: string[] = [];
  let runId: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--run-id') {
      runId = argv[i + 1] ?? null;
      i += 1;
    } else {
      areaArgs.push(argv[i]);
    }
  }
  return { areaArgs, runId };
}

function resolveAreas(args: string[]): AreaConfig[] | { error: string } {
  if (args.length === 0 || (args.length === 1 && args[0] === 'all')) return ALL_AREAS;
  const areas: AreaConfig[] = [];
  for (const key of args) {
    const area = findAreaByKey(key);
    if (!area) return { error: `不明なエリアキーです: ${key}` };
    areas.push(area);
  }
  return areas;
}

async function main(): Promise<number> {
  const { areaArgs, runId: givenRunId } = parseArgs(process.argv.slice(2));
  const areasOrError = resolveAreas(areaArgs);
  if ('error' in areasOrError) {
    console.log(areasOrError.error);
    console.log('使い方: npx tsx scripts/fetch-niigata.ts [all|<area-key...>] [--run-id YYYYMMDD-HHmmss]');
    return 1;
  }
  if (givenRunId !== null && !RUN_ID_PATTERN.test(givenRunId)) {
    console.log(`run_idの形式が不正です: ${givenRunId}`);
    return 1;
  }

  const startedAt = new Date();
  const runId = givenRunId ?? makeRunId(startedAt);

  // UI から起動された場合、UI が先にロックを書いている。ただし UI が記録する pid は起動した tsx CLI のもので、
  // tsx はスクリプトを子の node プロセスで再起動するため pid は一致しない。
  // そこで --run-id で渡された run_id が同じなら同じ回とみなし、別の run_id のロックが生きていれば止める。
  const active = getActiveLock(SUUMO_DATA_DIR);
  if (active && active.run_id !== runId) {
    console.log(`別の取得が実行中です（run_id: ${active.run_id}, pid: ${active.pid}）`);
    return 1;
  }
  writeLock(SUUMO_DATA_DIR, { pid: process.pid, run_id: runId, started_at: startedAt.toISOString() });

  const runDir = runDirOf(runId, SUUMO_DATA_DIR);
  mkdirSync(runDir, { recursive: true });
  const log = (line: string) => {
    console.log(line);
    appendFileSync(join(runDir, LOG_FILE), `${line}\n`, 'utf8');
  };

  try {
    const userAgent = getUserAgent();
    const maxPages = getMaxPages();
    log(`run_id: ${runId}`);
    log(`User-Agent: ${userAgent}`);
    log(`対象エリア数: ${areasOrError.length} / MAX_PAGES: ${maxPages}`);

    const manifest = await runCollection(
      { runId, runDir, areas: areasOrError, maxPages, startedAt, site: 'suumo' },
      {
        checkRobots: (paths) => checkRobotsAllowed(BASE_URL, paths, userAgent),
        collectArea: (area, shouldCancel) => collectArea(area, userAgent, maxPages, shouldCancel),
        toCsvRow: (row, rid, areaKey) => toCsvRow(row, rid, areaKey),
        now: () => new Date(),
        log,
      }
    );
    log(`出力先: ${runDir}`);
    return manifest.status === 'completed' ? 0 : 1;
  } finally {
    clearLock(SUUMO_DATA_DIR, runId);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('予期しないエラーが発生しました:', err);
    process.exitCode = 1;
  });

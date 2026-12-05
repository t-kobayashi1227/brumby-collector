import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkRobotsAllowed } from '../lib/collector/fetch';
import { runCollection } from '../lib/collector/runCollection';
import { toCsvRow } from '../lib/collector/toCsvRow';
import type { AreaConfig } from '../lib/collector/types';
import { ATHOME_AREAS, ATHOME_BASE_URL, findAthomeAreaByKey } from '../lib/athome/areas';
import { collectAthomeArea } from '../lib/athome/collect';
import { getAthomeFetchGate } from '../lib/athome/enabled';
import { LOG_FILE } from '../lib/runs/manifest';
import { ATHOME_DATA_DIR, runDirOf } from '../lib/runs/paths';
import { makeRunId, RUN_ID_PATTERN } from '../lib/runs/time';
import { clearLock, getActiveLock, writeLock } from '../lib/runs/lock';

try {
  process.loadEnvFile(join(process.cwd(), '.env.local'));
} catch {
  // .env.local が無い場合はそのまま
}

// SUUMO より控えめにする。新潟市中央区でも数十ページ程度のため、通常はこれで足りる。
const MAX_PAGES_DEFAULT = 50;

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
  if (args.length === 0 || (args.length === 1 && args[0] === 'all')) return ATHOME_AREAS;
  const areas: AreaConfig[] = [];
  for (const key of args) {
    const area = findAthomeAreaByKey(key);
    if (!area) return { error: `不明なエリアキーです: ${key}（使えるキー: ${ATHOME_AREAS.map((a) => a.key).join(', ')}）` };
    areas.push(area);
  }
  return areas;
}

async function main(): Promise<number> {
  const gate = getAthomeFetchGate();
  if (!gate.enabled) {
    console.log(gate.reason);
    return 1;
  }

  const { areaArgs, runId: givenRunId } = parseArgs(process.argv.slice(2));
  const areasOrError = resolveAreas(areaArgs);
  if ('error' in areasOrError) {
    console.log(areasOrError.error);
    console.log('使い方: npx tsx scripts/fetch-athome.ts [all|<area-key...>] [--run-id YYYYMMDD-HHmmss]');
    return 1;
  }
  if (givenRunId !== null && !RUN_ID_PATTERN.test(givenRunId)) {
    console.log(`run_idの形式が不正です: ${givenRunId}`);
    return 1;
  }

  const startedAt = new Date();
  const runId = givenRunId ?? makeRunId(startedAt);
  // 画面から起動された場合は、画面側が同じ run_id でロックを書いている（fetch-niigata.ts と同じ扱い）。
  const active = getActiveLock(ATHOME_DATA_DIR);
  if (active && active.run_id !== runId) {
    console.log(`別の取得が実行中です（run_id: ${active.run_id}, pid: ${active.pid}）`);
    return 1;
  }
  writeLock(ATHOME_DATA_DIR, { pid: process.pid, run_id: runId, started_at: startedAt.toISOString() });

  const runDir = runDirOf(runId, ATHOME_DATA_DIR);
  mkdirSync(runDir, { recursive: true });
  const log = (line: string) => {
    console.log(line);
    appendFileSync(join(runDir, LOG_FILE), `${line}\n`, 'utf8');
  };

  try {
    const { userAgent } = gate;
    const maxPages = getMaxPages();
    log(`run_id: ${runId}`);
    log(`User-Agent: ${userAgent}`);
    log(`対象エリア数: ${areasOrError.length} / MAX_PAGES: ${maxPages}`);

    const manifest = await runCollection(
      { runId, runDir, areas: areasOrError, maxPages, startedAt, site: 'athome' },
      {
        checkRobots: (paths) => checkRobotsAllowed(ATHOME_BASE_URL, paths, userAgent),
        collectArea: (area, shouldCancel) => collectAthomeArea(area, userAgent, maxPages, shouldCancel),
        toCsvRow: (row, rid, areaKey) => toCsvRow(row, rid, areaKey),
        now: () => new Date(),
        log,
      }
    );
    log(`出力先: ${runDir}`);
    return manifest.status === 'completed' ? 0 : 1;
  } finally {
    clearLock(ATHOME_DATA_DIR, runId);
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

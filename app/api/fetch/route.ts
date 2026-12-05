import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { connection, type NextRequest } from 'next/server';
import { getActiveLock } from '@/lib/runs/lock';
import { listRuns, readLogTail } from '@/lib/runs/listRuns';
import { CANCEL_FILE } from '@/lib/runs/manifest';
import { runDirOf } from '@/lib/runs/paths';
import { isAllowedLocalRequest } from '@/lib/runs/requestGuard';
import { getFetchAvailability, startFetch } from '@/lib/runs/startFetch';
import { SITE_CONFIGS, parseSiteParam } from '@/lib/sites';
import type { FetchStatusResponse } from '@/lib/runs/apiTypes';

export async function GET(req: NextRequest) {
  await connection();
  const site = parseSiteParam(req.nextUrl.searchParams.get('site'));
  if (!site) return Response.json({ error: '不明なサイトです' }, { status: 400 });
  const { dataDir } = SITE_CONFIGS[site];

  const active = getActiveLock(dataDir);
  const runs = listRuns(dataDir);
  const target = active ? runs.find((r) => r.run_id === active.run_id) : runs[0];
  const runId = active?.run_id ?? target?.run_id ?? null;
  const availability = getFetchAvailability(site);

  const body: FetchStatusResponse = {
    active,
    run_id: runId,
    manifest: target?.manifest ?? null,
    log_tail: runId ? readLogTail(runDirOf(runId, dataDir)) : [],
    cancel_requested: runId ? existsSync(join(runDirOf(runId, dataDir), CANCEL_FILE)) : false,
    fetch_enabled: availability.enabled,
    fetch_disabled_reason: availability.enabled ? null : availability.reason,
  };
  return Response.json(body);
}

export async function POST(req: NextRequest) {
  if (!isAllowedLocalRequest(req.headers)) {
    return Response.json({ error: '許可されていない送信元からのリクエストです' }, { status: 403 });
  }
  const site = parseSiteParam(req.nextUrl.searchParams.get('site'));
  if (!site) return Response.json({ error: '不明なサイトです' }, { status: 400 });
  const result = startFetch(site);
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ run_id: result.runId });
}

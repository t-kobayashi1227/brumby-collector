import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { connection } from 'next/server';
import { getActiveLock } from '@/lib/runs/lock';
import { listRuns, readLogTail } from '@/lib/runs/listRuns';
import { CANCEL_FILE } from '@/lib/runs/manifest';
import { SUUMO_DATA_DIR, runDirOf } from '@/lib/runs/paths';
import { isAllowedLocalRequest } from '@/lib/runs/requestGuard';
import { startFetch } from '@/lib/runs/startFetch';
import type { FetchStatusResponse } from '@/lib/runs/apiTypes';

export async function GET() {
  await connection();
  const active = getActiveLock(SUUMO_DATA_DIR);
  const runs = listRuns(SUUMO_DATA_DIR);
  const target = active ? runs.find((r) => r.run_id === active.run_id) : runs[0];
  const runId = active?.run_id ?? target?.run_id ?? null;

  const body: FetchStatusResponse = {
    active,
    run_id: runId,
    manifest: target?.manifest ?? null,
    log_tail: runId ? readLogTail(runDirOf(runId)) : [],
    cancel_requested: runId ? existsSync(join(runDirOf(runId), CANCEL_FILE)) : false,
  };
  return Response.json(body);
}

export async function POST(req: Request) {
  if (!isAllowedLocalRequest(req.headers)) {
    return Response.json({ error: '許可されていない送信元からのリクエストです' }, { status: 403 });
  }
  const result = startFetch();
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ run_id: result.runId });
}

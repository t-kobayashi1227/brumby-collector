import type { NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/db/supabaseClient';
import { importRun } from '@/lib/import/apply';
import { runDirOf } from '@/lib/runs/paths';
import { RUN_ID_PATTERN } from '@/lib/runs/time';

export async function POST(_req: NextRequest, ctx: RouteContext<'/api/runs/[runId]/import'>) {
  const { runId } = await ctx.params;
  if (!RUN_ID_PATTERN.test(runId)) {
    return Response.json({ error: `run_idの形式が不正です: ${runId}` }, { status: 400 });
  }
  const client = createServiceClient();
  if (!client) {
    return Response.json({ error: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です' }, { status: 500 });
  }
  const result = await importRun(client, runDirOf(runId));
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json(result.result);
}

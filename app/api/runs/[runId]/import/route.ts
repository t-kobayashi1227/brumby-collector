import type { NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/db/supabaseClient';
import { importRun } from '@/lib/import/apply';
import { runDirOf } from '@/lib/runs/paths';
import { isAllowedLocalRequest } from '@/lib/runs/requestGuard';
import { RUN_ID_PATTERN } from '@/lib/runs/time';
import { SITE_CONFIGS, parseSiteParam } from '@/lib/sites';

export async function POST(req: NextRequest, ctx: RouteContext<'/api/runs/[runId]/import'>) {
  if (!isAllowedLocalRequest(req.headers)) {
    return Response.json({ error: '許可されていない送信元からのリクエストです' }, { status: 403 });
  }
  const site = parseSiteParam(req.nextUrl.searchParams.get('site'));
  if (!site) return Response.json({ error: '不明なサイトです' }, { status: 400 });
  const { runId } = await ctx.params;
  if (!RUN_ID_PATTERN.test(runId)) {
    return Response.json({ error: `run_idの形式が不正です: ${runId}` }, { status: 400 });
  }
  const client = createServiceClient();
  if (!client) {
    return Response.json({ error: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です' }, { status: 500 });
  }
  // 件数の大幅減は、一覧の警告として確認ダイアログに出したうえで送られてくるため、ここでは止めない。
  const result = await importRun(client, runDirOf(runId, SITE_CONFIGS[site].dataDir), site, { allowDrop: true });
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json(result.result);
}

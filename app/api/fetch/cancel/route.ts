import type { NextRequest } from 'next/server';
import { isAllowedLocalRequest } from '@/lib/runs/requestGuard';
import { requestCancel } from '@/lib/runs/startFetch';
import { parseSiteParam } from '@/lib/sites';

export async function POST(req: NextRequest) {
  if (!isAllowedLocalRequest(req.headers)) {
    return Response.json({ error: '許可されていない送信元からのリクエストです' }, { status: 403 });
  }
  const site = parseSiteParam(req.nextUrl.searchParams.get('site'));
  if (!site) return Response.json({ error: '不明なサイトです' }, { status: 400 });
  const result = requestCancel(site);
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ ok: true });
}

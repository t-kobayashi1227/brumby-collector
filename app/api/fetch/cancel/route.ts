import { isAllowedLocalRequest } from '@/lib/runs/requestGuard';
import { requestCancel } from '@/lib/runs/startFetch';

export async function POST(req: Request) {
  if (!isAllowedLocalRequest(req.headers)) {
    return Response.json({ error: '許可されていない送信元からのリクエストです' }, { status: 403 });
  }
  const result = requestCancel();
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ ok: true });
}

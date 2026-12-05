import { requestCancel } from '@/lib/runs/startFetch';

export async function POST() {
  const result = requestCancel();
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ ok: true });
}

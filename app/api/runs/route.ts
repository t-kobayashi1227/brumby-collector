import { connection, type NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/db/supabaseClient';
import { checkImportable, type ImportedRunRef } from '@/lib/import/validate';
import { findDroppedAreas } from '@/lib/runs/dropCheck';
import { getActiveLock } from '@/lib/runs/lock';
import { listRuns } from '@/lib/runs/listRuns';
import { SITE_CONFIGS, parseSiteParam } from '@/lib/sites';
import type { ImportHistoryRow, RunSummary, RunsResponse } from '@/lib/runs/apiTypes';

export async function GET(req: NextRequest) {
  await connection();
  const site = parseSiteParam(req.nextUrl.searchParams.get('site'));
  if (!site) return Response.json({ error: '不明なサイトです' }, { status: 400 });
  const { dataDir } = SITE_CONFIGS[site];
  const client = createServiceClient();
  let imports: (ImportHistoryRow & { started_at: string })[] = [];
  let lastImportedAreaRows: Record<string, number> = {};
  let dbError: string | null = null;

  if (client) {
    const res = await client
      .from('scrape_runs')
      .select(
        'run_id, started_at, fetched_on, status, csv_rows, new_count, updated_count, ended_count, reappeared_count, imported_at'
      )
      .eq('site', site)
      .order('started_at', { ascending: false });
    if (res.error) {
      dbError = res.error.message;
    } else {
      imports = (res.data ?? []) as (ImportHistoryRow & { started_at: string })[];
      if (imports.length > 0) {
        const areaRes = await client
          .from('scrape_run_areas')
          .select('area_key, row_count')
          .eq('site', site)
          .eq('run_id', imports[0].run_id);
        if (areaRes.error) dbError = areaRes.error.message;
        else {
          lastImportedAreaRows = Object.fromEntries(
            ((areaRes.data ?? []) as { area_key: string; row_count: number }[]).map((a) => [a.area_key, a.row_count])
          );
        }
      }
    }
  }

  const importedIds = new Set(imports.map((i) => i.run_id));
  const latest: ImportedRunRef | null = imports[0] ? { run_id: imports[0].run_id, started_at: imports[0].started_at } : null;
  const canCheck = client !== null && dbError === null;

  const active = getActiveLock(dataDir);

  const runs: RunSummary[] = listRuns(dataDir).map((base) => {
    // manifest が running のまま、動いている取得プロセスも無い回は、途中で落ちた回。
    const stale = base.manifest?.status === 'running' && active?.run_id !== base.run_id;
    const entry = { ...base, stale };
    const imported = importedIds.has(entry.run_id);
    if (!entry.manifest) {
      return { ...entry, imported, importable: false, import_error: entry.error, warnings: [] };
    }
    if (!canCheck) {
      return {
        ...entry,
        imported,
        importable: false,
        import_error: client ? `DBに接続できません: ${dbError}` : 'Supabaseの接続情報が未設定です',
        warnings: [],
      };
    }
    const check = checkImportable(entry.manifest, { latest, alreadyImported: imported });
    if (check.ok) {
      const dropped = findDroppedAreas(entry.manifest, lastImportedAreaRows);
      const warnings =
        dropped.length > 0
          ? [...check.warnings, `前回の取り込みより件数が大きく減ったエリアがあります（${dropped.join(', ')}）。取り込む前に詳細を確認してください`]
          : check.warnings;
      return { ...entry, imported, importable: true, import_error: null, warnings };
    }
    return { ...entry, imported, importable: false, import_error: check.error, warnings: [] };
  });

  const body: RunsResponse = {
    db_configured: client !== null,
    db_error: dbError,
    runs,
    imports: imports.slice(0, 30).map((i) => ({
      run_id: i.run_id,
      fetched_on: i.fetched_on,
      status: i.status,
      csv_rows: i.csv_rows,
      new_count: i.new_count,
      updated_count: i.updated_count,
      ended_count: i.ended_count,
      reappeared_count: i.reappeared_count,
      imported_at: i.imported_at,
    })),
    last_imported_area_rows: lastImportedAreaRows,
  };
  return Response.json(body);
}

import { connection } from 'next/server';
import { createServiceClient } from '@/lib/db/supabaseClient';
import { checkImportable, type ImportedRunRef } from '@/lib/import/validate';
import { listRuns } from '@/lib/runs/listRuns';
import { SUUMO_DATA_DIR } from '@/lib/runs/paths';
import type { ImportHistoryRow, RunSummary, RunsResponse } from '@/lib/runs/apiTypes';

export async function GET() {
  await connection();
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
      .eq('site', 'suumo')
      .order('started_at', { ascending: false });
    if (res.error) {
      dbError = res.error.message;
    } else {
      imports = (res.data ?? []) as (ImportHistoryRow & { started_at: string })[];
      if (imports.length > 0) {
        const areaRes = await client
          .from('scrape_run_areas')
          .select('area_key, row_count')
          .eq('site', 'suumo')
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

  const runs: RunSummary[] = listRuns(SUUMO_DATA_DIR).map((entry) => {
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
    return check.ok
      ? { ...entry, imported, importable: true, import_error: null, warnings: check.warnings }
      : { ...entry, imported, importable: false, import_error: check.error, warnings: [] };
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

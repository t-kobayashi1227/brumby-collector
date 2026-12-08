import type { SupabaseClient } from '@supabase/supabase-js';
import { findDroppedAreas } from '../runs/dropCheck';
import type { Manifest, Site } from '../runs/manifest';
import { SITE_CONFIGS } from '../sites';
import { checkImportable, loadRun, type ImportedRunRef, type LoadedRun } from './validate';
import { planImport, type ExistingListing, type ImportCounts, type ImportPlan } from './plan';
import type { ListingUpsert, SnapshotRecord } from './records';

export interface ApplyPayload {
  expected_latest_run_id: string | null;
  run: {
    run_id: string;
    fetched_on: string;
    started_at: string;
    finished_at: string | null;
    status: Manifest['status'];
    csv_rows: number;
    new_count: number;
    updated_count: number;
    ended_count: number;
    reappeared_count: number;
  };
  manifest: Manifest;
  areas: {
    area_key: string;
    pages_fetched: number;
    stop_reason: string;
    stop_detail: string | null;
    fully_covered: boolean;
    row_count: number;
  }[];
  snapshots: SnapshotRecord[];
  listings: ListingUpsert[];
  ended_listing_ids: string[];
}

export function buildPayload(run: LoadedRun, plan: ImportPlan, expectedLatestRunId: string | null): ApplyPayload {
  const m = run.manifest;
  return {
    expected_latest_run_id: expectedLatestRunId,
    run: {
      run_id: m.run_id,
      fetched_on: m.fetched_on,
      started_at: m.started_at,
      finished_at: m.finished_at,
      status: m.status,
      csv_rows: m.csv_rows,
      new_count: plan.counts.new,
      updated_count: plan.counts.updated,
      ended_count: plan.counts.ended,
      reappeared_count: plan.counts.reappeared,
    },
    manifest: m,
    areas: m.areas.map((a) => ({
      area_key: a.area_key,
      pages_fetched: a.pages_fetched,
      stop_reason: a.stop_reason,
      stop_detail: a.stop_detail,
      fully_covered: a.fully_covered,
      row_count: a.row_count,
    })),
    snapshots: plan.snapshots,
    listings: plan.listings,
    ended_listing_ids: plan.endedListingIds,
  };
}

// Supabase（PostgREST）は1回の取得件数に上限（既定1000件）があるため、ページを分けて全件読む。
export async function fetchExistingListings(
  client: SupabaseClient,
  table: string,
  pageSize = 1000
): Promise<ExistingListing[]> {
  const result: ExistingListing[] = [];
  for (let from = 0; ; ) {
    const { data, error } = await client
      .from(table)
      .select('listing_id, is_active, area_key')
      .order('listing_id')
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`既存の物件の取得に失敗しました: ${error.message}`);
    const page = (data ?? []) as ExistingListing[];
    result.push(...page);
    // 上限（max-rows）が pageSize より小さいサーバーでも欠けないよう、空ページで止める。
    if (page.length === 0) break;
    // 返ってきた件数だけ進める（上限で切られても読み飛ばさない）。
    from += page.length;
  }
  return result;
}

export async function fetchImportState(
  client: SupabaseClient,
  runId: string,
  site: Site
): Promise<{ latest: ImportedRunRef | null; alreadyImported: boolean }> {
  const latestRes = await client
    .from('scrape_runs')
    .select('run_id, started_at')
    .eq('site', site)
    .order('started_at', { ascending: false })
    .limit(1);
  if (latestRes.error) throw new Error(`取り込み履歴の取得に失敗しました: ${latestRes.error.message}`);

  const existsRes = await client
    .from('scrape_runs')
    .select('run_id')
    .eq('site', site)
    .eq('run_id', runId)
    .limit(1);
  if (existsRes.error) throw new Error(`取り込み履歴の取得に失敗しました: ${existsRes.error.message}`);

  const latest = ((latestRes.data ?? []) as ImportedRunRef[])[0] ?? null;
  return { latest, alreadyImported: (existsRes.data ?? []).length > 0 };
}

// 前回取り込んだ回の、エリアごとの件数（件数の大幅減の確認に使う）。
export async function fetchLastImportedAreaRows(
  client: SupabaseClient,
  site: Site,
  latestRunId: string
): Promise<Record<string, number>> {
  const res = await client
    .from('scrape_run_areas')
    .select('area_key, row_count')
    .eq('site', site)
    .eq('run_id', latestRunId);
  if (res.error) throw new Error(`前回の取り込み件数の取得に失敗しました: ${res.error.message}`);
  return Object.fromEntries(
    ((res.data ?? []) as { area_key: string; row_count: number }[]).map((a) => [a.area_key, a.row_count])
  );
}

export function droppedAreasWarning(dropped: string[]): string {
  return `前回の取り込みより件数が大きく減ったエリアがあります（${dropped.join(', ')}）。取り込む前に詳細を確認してください`;
}

export interface ImportOptions {
  // 件数が大きく減ったエリアがあっても取り込む（UI の確認ダイアログや CLI の --force で確認済みのとき）。
  allowDrop?: boolean;
}

export interface ImportResult {
  run_id: string;
  counts: ImportCounts;
  warnings: string[];
}

export async function importRun(
  client: SupabaseClient,
  runDir: string,
  site: Site,
  options: ImportOptions = {}
): Promise<{ ok: true; result: ImportResult } | { ok: false; error: string; droppedAreas?: string[] }> {
  const config = SITE_CONFIGS[site];
  const loaded = loadRun(runDir, site);
  if (!loaded.ok) return loaded;
  const run = loaded.run;

  try {
    const state = await fetchImportState(client, run.manifest.run_id, site);
    const check = checkImportable(run.manifest, state);
    if (!check.ok) return check;

    // 解析の不具合で件数が激減した回を取り込むと、大量の物件が誤って掲載終了になるため、確認なしでは止める。
    const warnings = [...check.warnings];
    if (state.latest) {
      const previous = await fetchLastImportedAreaRows(client, site, state.latest.run_id);
      const dropped = findDroppedAreas(run.manifest, previous);
      if (dropped.length > 0) {
        if (!options.allowDrop) {
          return {
            ok: false,
            error: `前回の取り込みより件数が大きく減ったエリアがあります（${dropped.join(', ')}）。内容を確認のうえ、取り込む場合は確認付きで実行してください`,
            droppedAreas: dropped,
          };
        }
        warnings.push(droppedAreasWarning(dropped));
      }
    }

    const existing = await fetchExistingListings(client, config.listingsTable);
    const plan = planImport(run, existing);
    const payload = buildPayload(run, plan, state.latest?.run_id ?? null);

    // 書き込みは DB 関数の中で1トランザクションにまとめる（途中で失敗すれば何も反映されない）。
    const { error } = await client.rpc(config.importFunction, { payload });
    if (error) return { ok: false, error: `取り込みに失敗しました（何も反映されていません）: ${error.message}` };

    return { ok: true, result: { run_id: run.manifest.run_id, counts: plan.counts, warnings } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

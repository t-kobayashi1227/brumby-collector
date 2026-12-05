import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AreaConfig } from './areas';
import type { AreaRunSummary } from './collect';
import type { RobotsCheckResult } from './fetch';
import { buildRow, dedupeByListingId, type Row } from './parse';
import { writeCsvFile } from './csv';
import { SNAPSHOT_CSV_COLUMNS, type CsvRow } from './snapshotCsv';
import { FULLY_COVERED_STOP_REASONS, NORMAL_STOP_REASONS, formatStopReason } from './stopReason';
import {
  CANCEL_FILE,
  CSV_FILE,
  decideRunStatus,
  writeManifest,
  type AreaResult,
  type Manifest,
  type Site,
} from '../runs/manifest';
import { jstDateString, jstIsoString } from '../runs/time';

export interface RunCollectionOptions {
  runId: string;
  runDir: string;
  areas: AreaConfig[];
  maxPages: number;
  startedAt: Date;
  // 行の組み立て（buildRow）と CSV の形式はサイト間で共通。manifest にどのサイトの回かを残す。
  site?: Site;
}

// 通信・ジオコーディング・時刻は注入し、テストでは偽物に差し替える。
export interface RunCollectionDeps {
  checkRobots: (paths: string[]) => Promise<RobotsCheckResult>;
  collectArea: (area: AreaConfig, shouldCancel: () => boolean) => Promise<AreaRunSummary>;
  toCsvRow: (row: Row, runId: string, areaKey: string) => CsvRow;
  now: () => Date;
  log: (line: string) => void;
}

const CANCELLED_DETAIL = '中止が要求されたため停止しました';

function summarizeArea(
  summary: AreaRunSummary,
  runId: string,
  fetchedOn: string,
  seenIds: Set<string>,
  toRow: RunCollectionDeps['toCsvRow']
): { result: AreaResult; rows: CsvRow[] } {
  const dedup = dedupeByListingId(summary.rawItems);
  let duplicates = dedup.duplicateCount;
  let skippedNoId = 0;
  let skippedNoData = 0;
  let excludedArea = 0;
  let validCount = 0;
  const rows: CsvRow[] = [];

  for (const item of dedup.items) {
    const built = buildRow(item, { fetchedOn, targets: summary.area.targets });
    if (built.status === 'ok') {
      validCount += 1;
      // snapshots の主キーが (run_id, listing_id) なので、別エリアで既に出た物件は残さない。
      if (seenIds.has(built.row.listing_id)) {
        duplicates += 1;
        continue;
      }
      seenIds.add(built.row.listing_id);
      rows.push(toRow(built.row, runId, summary.area.key));
    } else if (built.status === 'skip_no_id') {
      skippedNoId += 1;
    } else if (built.status === 'skip_no_data') {
      skippedNoData += 1;
    } else if (built.status === 'exclude_area') {
      excludedArea += 1;
    }
  }

  // 他エリアとの重複で行が0件になった場合は、構造の変化ではないので失敗扱いにしない。
  const zeroValidDespiteListings = summary.rawItems.length > 0 && validCount === 0 && !summary.sawNoResults;

  return {
    result: {
      area_key: summary.area.key,
      targets: summary.area.targets,
      pages_fetched: summary.pagesFetched,
      stop_reason: summary.stopReason,
      stop_detail: summary.stopDetail ?? null,
      succeeded: NORMAL_STOP_REASONS.includes(summary.stopReason) && !zeroValidDespiteListings,
      fully_covered: FULLY_COVERED_STOP_REASONS.includes(summary.stopReason) && !zeroValidDespiteListings,
      row_count: rows.length,
      duplicates,
      skipped_no_id: skippedNoId,
      skipped_no_data: skippedNoData,
      excluded_area: excludedArea,
    },
    rows,
  };
}

export async function runCollection(opts: RunCollectionOptions, deps: RunCollectionDeps): Promise<Manifest> {
  mkdirSync(opts.runDir, { recursive: true });
  const manifest: Manifest = {
    schema_version: 1,
    site: opts.site ?? 'suumo',
    run_id: opts.runId,
    fetched_on: jstDateString(opts.startedAt),
    started_at: jstIsoString(opts.startedAt),
    finished_at: null,
    status: 'running',
    status_detail: null,
    max_pages: opts.maxPages,
    csv_rows: 0,
    total_areas: opts.areas.length,
    areas: [],
  };
  const csvPath = join(opts.runDir, CSV_FILE);
  const allRows: CsvRow[] = [];
  writeCsvFile(csvPath, allRows, SNAPSHOT_CSV_COLUMNS);
  writeManifest(opts.runDir, manifest);

  const shouldCancel = () => existsSync(join(opts.runDir, CANCEL_FILE));
  let aborted = false;

  try {
    const robots = await deps.checkRobots(opts.areas.map((a) => a.listPath));
    if (!robots.allowed) {
      aborted = true;
      manifest.status_detail =
        robots.reason === 'disallowed'
          ? `robots.txtにより対象パスが禁止されています（${robots.detail}）`
          : `robots.txtを取得できずルールを確認できませんでした（${robots.detail}）`;
    } else {
      const seenIds = new Set<string>();
      for (const [index, area] of opts.areas.entries()) {
        if (shouldCancel()) {
          aborted = true;
          manifest.status_detail = CANCELLED_DETAIL;
          break;
        }
        deps.log(`--- [${index + 1}/${opts.areas.length}] ${area.key} ---`);
        const summary = await deps.collectArea(area, shouldCancel);
        const { result, rows } = summarizeArea(summary, opts.runId, manifest.fetched_on, seenIds, deps.toCsvRow);

        manifest.areas.push(result);
        allRows.push(...rows);
        manifest.csv_rows = allRows.length;
        // エリアごとに書き出し、途中で止まってもそこまでの結果が残るようにする。
        writeCsvFile(csvPath, allRows, SNAPSHOT_CSV_COLUMNS);
        writeManifest(opts.runDir, manifest);
        deps.log(
          `取得ページ数: ${result.pages_fetched} / 出力件数: ${result.row_count} / 重複: ${result.duplicates} / ` +
            `除外: ${result.excluded_area} / 終了理由: ${formatStopReason(result.stop_reason, result.stop_detail)}`
        );

        if (summary.stopReason === 'blocked') {
          aborted = true;
          manifest.status_detail = `ブロックを検知したため全体を停止しました（${summary.stopDetail ?? ''}）`;
          break;
        }
        if (summary.stopReason === 'cancelled') {
          aborted = true;
          manifest.status_detail = CANCELLED_DETAIL;
          break;
        }
      }
    }
  } catch (err) {
    aborted = true;
    manifest.status_detail = `予期しないエラー: ${err instanceof Error ? err.message : String(err)}`;
  }

  manifest.status = decideRunStatus(manifest.areas, aborted);
  manifest.finished_at = jstIsoString(deps.now());
  writeManifest(opts.runDir, manifest);
  deps.log(
    `終了: ${manifest.status}${manifest.status_detail ? `（${manifest.status_detail}）` : ''} / CSV ${manifest.csv_rows}件`
  );
  return manifest;
}

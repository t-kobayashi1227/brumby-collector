import { join } from 'node:path';
import { checkRobotsAllowed, getUserAgent } from '../lib/suumo/fetch';
import { buildRow, dedupeByListingId, CSV_COLUMNS, type Row } from '../lib/suumo/parse';
import { writeCsvFile } from '../lib/suumo/csv';
import { ALL_AREAS, BASE_URL, findAreaByKey, type AreaConfig } from '../lib/suumo/areas';
import { collectArea, FULLY_COVERED_STOP_REASONS, NORMAL_STOP_REASONS, type StopReason } from '../lib/suumo/collect';
import { createServiceClient } from '../lib/db/supabaseClient';
import { toListingRecord, upsertListings, deactivateStaleListings } from '../lib/db/listings';

// next dev/build はNext.js自身が.env.localを読むが、このスクリプトはtsxで直接
// 実行するため、Node組み込みのローダーで読み込む（既に設定済みの環境変数は上書きしない）。
try {
  process.loadEnvFile(join(__dirname, '..', '.env.local'));
} catch {
  // .env.local が無い場合はそのまま（CI等でOS側の環境変数を使う場合を想定）
}

const DATA_DIR = join(__dirname, '..', 'data');
const MAX_PAGES_DEFAULT = 30;

function getMaxPages(): number {
  const raw = process.env.MAX_PAGES;
  if (!raw) return MAX_PAGES_DEFAULT;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return MAX_PAGES_DEFAULT;
  return parsed;
}

function getJstDateString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function resolveAreas(args: string[]): AreaConfig[] | { error: string } {
  if (args.length === 0) {
    return {
      error:
        '対象エリアを指定してください（例: niigatashichuo、複数可、全域は all）。' +
        '使い方: npx tsx scripts/fetch-niigata.ts <area-key...>|all',
    };
  }
  if (args.length === 1 && args[0] === 'all') {
    return ALL_AREAS;
  }

  const areas: AreaConfig[] = [];
  for (const key of args) {
    const area = findAreaByKey(key);
    if (!area) return { error: `不明なエリアキーです: ${key}` };
    areas.push(area);
  }
  return areas;
}

function formatStopReason(reason: StopReason, detail?: string): string {
  switch (reason) {
    case 'max_pages_reached':
      return 'MAX_PAGESの上限に到達しました';
    case 'last_page_reached':
      return '最終ページに到達しました（次ページなし）';
    case 'no_results':
      return '先頭ページで「該当物件なし」と判定されました';
    case 'blocked':
      return `403/429/CAPTCHA等を検知したため中止しました（${detail ?? ''}）`;
    case 'fetch_error':
      return `通信エラーのため中止しました（${detail ?? ''}）`;
    case 'parse_unrecognized':
      return `一覧構造を認識できなかったため中止しました（${detail ?? ''}）`;
    default:
      return reason;
  }
}

async function main(): Promise<number> {
  const userAgent = getUserAgent();
  console.log(`User-Agent: ${userAgent}`);

  const areasOrError = resolveAreas(process.argv.slice(2));
  if ('error' in areasOrError) {
    console.log(areasOrError.error);
    return 1;
  }
  const areas = areasOrError;

  const robotsCheck = await checkRobotsAllowed(
    BASE_URL,
    areas.map((a) => a.listPath),
    userAgent
  );
  if (!robotsCheck.allowed) {
    console.log(
      robotsCheck.reason === 'disallowed'
        ? `robots.txtにより対象パスが禁止されています（${robotsCheck.detail}）`
        : `robots.txtを取得できずルールを確認できませんでした（${robotsCheck.detail}）`
    );
    return 1;
  }

  const maxPages = getMaxPages();
  const fetchedOn = getJstDateString();
  const dbClient = createServiceClient();
  if (!dbClient) {
    console.log(
      'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定のため、Supabaseへの書き込みはスキップします（CSVのみ出力します）。'
    );
  }

  const allRows: Row[] = [];
  let overallOk = true;

  for (const area of areas) {
    console.log(`--- ${area.key} ---`);
    const summary = await collectArea(area, userAgent, maxPages);
    const dedup = dedupeByListingId(summary.rawItems);

    const rows: Row[] = [];
    let skippedNoId = 0;
    let skippedNoData = 0;
    let excludedArea = 0;

    for (const item of dedup.items) {
      const result = buildRow(item, { fetchedOn, targets: area.targets });
      if (result.status === 'ok') {
        rows.push(result.row);
      } else if (result.status === 'skip_no_id') {
        skippedNoId += 1;
      } else if (result.status === 'skip_no_data') {
        skippedNoData += 1;
      } else if (result.status === 'exclude_area') {
        excludedArea += 1;
      }
    }

    const hadAnyRawItems = summary.rawItems.length > 0;
    const zeroValidDespiteListings = hadAnyRawItems && rows.length === 0 && !summary.sawNoResults;
    const stoppedNormally = NORMAL_STOP_REASONS.includes(summary.stopReason);
    const succeeded = stoppedNormally && !zeroValidDespiteListings;
    // deactivateStaleListingsは「このエリアを最後まで取り切れた」ときだけ呼ぶ。
    // MAX_PAGESの上限で打ち切った場合、まだ取れていない後半ページの物件を
    // 誤って掲載終了扱いにしてしまうため、succeededより厳しい条件にする。
    const fullyCovered = FULLY_COVERED_STOP_REASONS.includes(summary.stopReason) && !zeroValidDespiteListings;

    console.log(`取得ページ数: ${summary.pagesFetched}`);
    console.log(`出力件数: ${rows.length}`);
    console.log(`重複件数: ${dedup.duplicateCount}`);
    console.log(`スキップ件数（ID不明）: ${skippedNoId}`);
    console.log(`スキップ件数（データなし・ウィジェットリンク等）: ${skippedNoData}`);
    console.log(`除外件数（対象区外）: ${excludedArea}`);
    console.log(`終了理由: ${formatStopReason(summary.stopReason, summary.stopDetail)}`);

    if (!succeeded) overallOk = false;
    allRows.push(...rows);

    if (dbClient) {
      if (rows.length > 0) {
        const records = rows.map((row) => toListingRecord(row, fetchedOn));
        const { error } = await upsertListings(dbClient, records);
        if (error) {
          console.log(`Supabase upsertエラー: ${error}`);
          overallOk = false;
        }
      }

      if (fullyCovered) {
        const { error } = await deactivateStaleListings(dbClient, area.targets, fetchedOn);
        if (error) {
          console.log(`Supabase 掲載終了フラグ更新エラー: ${error}`);
        }
      } else if (summary.stopReason === 'max_pages_reached') {
        console.log(
          'MAX_PAGESの上限でこのエリアを最後まで取り切れていないため、掲載終了フラグの更新はスキップしました。'
        );
      } else {
        console.log('このエリアは正常終了しなかったため、掲載終了フラグの更新はスキップしました。');
      }
    }
  }

  if (allRows.length > 0) {
    const fileName = overallOk
      ? `niigata_used_houses_${fetchedOn}.csv`
      : `niigata_used_houses_${fetchedOn}_partial.csv`;
    const filePath = join(DATA_DIR, fileName);
    writeCsvFile(filePath, allRows);
    console.log(`出力先: ${filePath}`);
    console.log(`CSV列: ${CSV_COLUMNS.join(',')}`);
  } else {
    console.log('有効な行が1件もないため、CSVは出力しませんでした。');
  }

  return overallOk ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('予期しないエラーが発生しました:', err);
    process.exitCode = 1;
  });

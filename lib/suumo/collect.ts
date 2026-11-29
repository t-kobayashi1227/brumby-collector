import { fetchPage } from './fetch';
import { parseListingPage, type RawListingItem } from './parse';
import { BASE_URL, type AreaConfig } from './areas';

export type StopReason =
  | 'max_pages_reached'
  | 'last_page_reached'
  | 'no_results'
  | 'blocked'
  | 'fetch_error'
  | 'parse_unrecognized';

export const NORMAL_STOP_REASONS: StopReason[] = [
  'max_pages_reached',
  'last_page_reached',
  'no_results',
];

// 'max_pages_reached' はまだ次ページが残っている状態での打ち切りなので、エリアを
// 完全に取り切れたとは言えない（CSV出力としては正常扱いでよいが、is_activeの
// 更新にはこれだけでは不十分 — 取れなかった後半ページの物件を誤って掲載終了
// 扱いにしてしまう）。
export const FULLY_COVERED_STOP_REASONS: StopReason[] = ['last_page_reached', 'no_results'];

export interface AreaRunSummary {
  area: AreaConfig;
  pagesFetched: number;
  stopReason: StopReason;
  stopDetail?: string;
  rawItems: RawListingItem[];
  sawNoResults: boolean;
}

function pageUrl(listPath: string, page: number): string {
  if (page <= 1) return new URL(listPath, BASE_URL).toString();
  return new URL(`${listPath}?page=${page}`, BASE_URL).toString();
}

export async function collectArea(
  area: AreaConfig,
  userAgent: string,
  maxPages: number
): Promise<AreaRunSummary> {
  const rawItems: RawListingItem[] = [];
  let sawNoResults = false;
  let pagesFetched = 0;
  let stopReason: StopReason = 'last_page_reached';
  let stopDetail: string | undefined;

  for (let page = 1; page <= maxPages; page += 1) {
    const url = pageUrl(area.listPath, page);
    const result = await fetchPage(url, userAgent);

    if (result.status === 'blocked') {
      stopReason = 'blocked';
      stopDetail = result.reason;
      break;
    }
    if (result.status === 'error') {
      stopReason = 'fetch_error';
      stopDetail = result.reason;
      break;
    }

    pagesFetched += 1;
    const parsed = parseListingPage(result.html, BASE_URL, area.listPath);

    if (!parsed.recognized) {
      stopReason = 'parse_unrecognized';
      stopDetail = `${page}ページ目の一覧構造を認識できませんでした`;
      break;
    }

    if (parsed.noResults) {
      sawNoResults = true;
      stopReason = 'no_results';
      break;
    }

    rawItems.push(...parsed.items);

    if (!parsed.hasNextPage) {
      stopReason = 'last_page_reached';
      break;
    }
    if (page === maxPages) {
      stopReason = 'max_pages_reached';
      break;
    }
  }

  return { area, pagesFetched, stopReason, stopDetail, rawItems, sawNoResults };
}

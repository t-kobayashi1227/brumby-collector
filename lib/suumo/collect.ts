import { fetchPage, type FetchResult } from './fetch';
import { parseListingPage, type ParsedPage, type RawListingItem } from './parse';
import { BASE_URL, type AreaConfig } from './areas';
import type { StopReason } from './stopReason';

export {
  FULLY_COVERED_STOP_REASONS,
  NORMAL_STOP_REASONS,
  formatStopReason,
  type StopReason,
} from './stopReason';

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

// サイトごとに違うのは「ページの URL」「取得」「解析」だけなので、それを差し替えられるようにしている。
export interface PageSource {
  pageUrl: (listPath: string, page: number) => string;
  fetch: (url: string) => Promise<FetchResult>;
  parse: (html: string, area: AreaConfig) => ParsedPage;
}

export async function collectArea(
  area: AreaConfig,
  userAgent: string,
  maxPages: number,
  shouldCancel: () => boolean = () => false
): Promise<AreaRunSummary> {
  return collectAreaPages(area, maxPages, shouldCancel, {
    pageUrl,
    fetch: (url) => fetchPage(url, userAgent),
    parse: (html, a) => parseListingPage(html, BASE_URL, a.listPath),
  });
}

export async function collectAreaPages(
  area: AreaConfig,
  maxPages: number,
  shouldCancel: () => boolean,
  source: PageSource
): Promise<AreaRunSummary> {
  const rawItems: RawListingItem[] = [];
  let sawNoResults = false;
  let pagesFetched = 0;
  let stopReason: StopReason = 'last_page_reached';
  let stopDetail: string | undefined;

  for (let page = 1; page <= maxPages; page += 1) {
    // UI からの中止はページ単位で確認する（1エリアが数分かかるため、エリア単位では遅い）。
    if (shouldCancel()) {
      stopReason = 'cancelled';
      break;
    }
    const url = source.pageUrl(area.listPath, page);
    const result = await source.fetch(url);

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
    const parsed = source.parse(result.html, area);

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

import type { FetchResult } from './fetch';
import type { StopReason } from './stopReason';
import type { AreaConfig, ParsedPage, RawListingItem } from './types';

// 1エリア分を取得した結果。
export interface AreaRunSummary {
  area: AreaConfig;
  pagesFetched: number;
  stopReason: StopReason;
  stopDetail?: string;
  rawItems: RawListingItem[];
  sawNoResults: boolean;
}

// サイトごとに違うのは「ページの URL」「取得」「解析」だけなので、それを差し替えられるようにしている。
export interface PageSource {
  pageUrl: (listPath: string, page: number) => string;
  fetch: (url: string) => Promise<FetchResult>;
  parse: (html: string, area: AreaConfig) => ParsedPage;
}

// 1エリアの一覧を1ページ目から順に取得する。次のいずれかで止まる。
// 最終ページ・該当なし・上限（maxPages）・ブロック・通信エラー・構造を認識できない・中止の要求。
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

import { fetchPage, type FetchResult } from '../collector/fetch';
import { collectAreaPages, type AreaRunSummary } from '../collector/collect';
import type { AreaConfig } from '../collector/types';
import { ATHOME_BASE_URL, athomePageUrl } from './areas';
import { parseAthomeListingPage } from './parse';

// 取得は SUUMO と同じ fetchPage を使う（3秒間隔・リトライ・403/429/画像認証で止まる）。テストでは fetch を差し替える。
export async function collectAthomeArea(
  area: AreaConfig,
  userAgent: string,
  maxPages: number,
  shouldCancel: () => boolean = () => false,
  fetch: (url: string) => Promise<FetchResult> = (url) => fetchPage(url, userAgent)
): Promise<AreaRunSummary> {
  return collectAreaPages(area, maxPages, shouldCancel, {
    pageUrl: athomePageUrl,
    fetch,
    parse: (html) => parseAthomeListingPage(html, ATHOME_BASE_URL),
  });
}

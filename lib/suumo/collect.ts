import { collectAreaPages, type AreaRunSummary } from '../collector/collect';
import { fetchPage } from '../collector/fetch';
import type { AreaConfig } from '../collector/types';
import { BASE_URL } from './areas';
import { parseListingPage } from './parse';

// 1ページ目は listPath そのもの、2ページ目以降は ?page=N を付ける。
function pageUrl(listPath: string, page: number): string {
  if (page <= 1) return new URL(listPath, BASE_URL).toString();
  return new URL(`${listPath}?page=${page}`, BASE_URL).toString();
}

// SUUMO の1エリアを取得する（3秒間隔・リトライ・403/429/画像認証で止まる処理は共通の fetchPage）。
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

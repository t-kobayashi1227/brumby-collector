import * as cheerio from 'cheerio';
import type { ParsedPage, RawListingItem } from '../collector/types';

const NO_RESULTS_TEXT = '該当する物件は0件';
const LISTING_ID_PATTERN = /^\/kodate\/(\d+)\//;
const IMAGE_PATH_PATTERN = /^(?:https?:\/\/[^/]+)?\/image_files\//;

function clean(text: string): string | null {
  const value = text.replace(/\s+/g, ' ').trim();
  return value.length > 0 ? value : null;
}

// 一覧のカードの写真は遅延読み込みで、HTML の時点では src が読み込み中の画像（loading_g.gif）になっている。
// 本来の URL は、ページに埋め込まれたデータ（script#serverApp-state の JSON）の物件ごとの images に入っている。
// その1件目がメイン画像（カードに最初に表示される写真）。写真のない物件では images が空。
// データの形が多少変わっても読めるよう、bukkenNo と images を持つオブジェクトを全体から探す（値の中に文字列化された JSON もある）。
function extractStateImages($: cheerio.CheerioAPI): Map<string, string | null> {
  const result = new Map<string, string | null>();
  const raw = $('script#serverApp-state').first().text();
  if (!raw) return result;

  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      const text = value.trim();
      if (text.startsWith('{') || text.startsWith('[')) {
        try {
          walk(JSON.parse(text));
        } catch {
          // JSON ではない文字列
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      if (typeof obj.bukkenNo === 'string' && Array.isArray(obj.images) && !result.has(obj.bukkenNo)) {
        const first = obj.images[0] as { originalImageUrl?: unknown } | undefined;
        const url = typeof first?.originalImageUrl === 'string' ? first.originalImageUrl : null;
        result.set(obj.bukkenNo, url && IMAGE_PATH_PATTERN.test(url) ? url : null);
      }
      Object.values(obj).forEach(walk);
    }
  };

  try {
    walk(JSON.parse(raw));
  } catch {
    // 埋め込みデータが読めなくても、カードの img から拾える分だけで続ける
  }
  return result;
}

// アットホームの一覧ページを、SUUMO と同じ RawListingItem に揃える。
// こうしておくと、行の組み立て（buildRow）・重複の除去・CSV の書き出しを SUUMO と共通にできる。
export function parseAthomeListingPage(html: string, baseUrl: string): ParsedPage {
  const $ = cheerio.load(html);
  const cards = $('div.card-box');
  const noResults = cards.length === 0 && $('body').text().includes(NO_RESULTS_TEXT);
  const hasPagination = $('.pagination').length > 0;

  if (cards.length === 0 && !noResults) {
    return { recognized: false, noResults: false, items: [], hasNextPage: false };
  }
  if (noResults) {
    return { recognized: true, noResults: true, items: [], hasNextPage: false };
  }

  const stateImages = extractStateImages($);
  const items: RawListingItem[] = cards
    .map((_, el): RawListingItem => {
      const card = $(el);
      const table: Record<string, string | null> = {};
      card.find('.property-detail-table__block').each((_, block) => {
        const label = clean($(block).find('strong').first().text());
        if (label) table[label] = clean($(block).find('span').first().text());
      });

      const href = card.find('a[href^="/kodate/"]').first().attr('href') ?? null;
      const idMatch = href ? href.match(LISTING_ID_PATTERN) : null;
      const listingId = idMatch ? idMatch[1] : null;

      // 埋め込みデータに無い場合は、カードの img がすでに本来の URL になっていればそれを使う。
      const cardImage = card
        .find('img')
        .map((_, img) => $(img).attr('src') ?? '')
        .get()
        .find((src) => IMAGE_PATH_PATTERN.test(src));
      const imagePath = (listingId ? stateImages.get(listingId) : undefined) ?? cardImage ?? null;

      return {
        listingId,
        // 一覧から付く追跡用のクエリは捨て、物件ごとに変わらない URL にする。
        listingUrl: listingId ? new URL(`/kodate/${listingId}/`, baseUrl).toString() : null,
        addressRaw: table['所在地'] ?? null,
        priceText: clean(card.find('.property-price').first().text())?.replace(/\s/g, '') ?? null,
        landAreaText: table['土地面積'] ?? null,
        buildingAreaText: table['建物面積'] ?? null,
        layoutText: table['間取り'] ?? null,
        builtText: table['築年月'] ?? null,
        stationText: table['交通'] ?? null,
        imageUrl: imagePath ? new URL(imagePath, baseUrl).toString() : null,
      };
    })
    .get();

  // 次ページへのリンクは、ページ番号の並びの中にある右向き矢印のアイコン。最終ページには無い。
  const hasNextPage =
    hasPagination &&
    $('.pagination__list-item a').filter((_, a) => $(a).find('.icon_darkgray-right').length > 0).length > 0;

  return { recognized: true, noResults: false, items, hasNextPage };
}

import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { ParsedPage, RawListingItem } from '../collector/types';

// SUUMO の一覧ページの解析。読み取った値は共通の RawListingItem にそろえ、
// 行の組み立て（lib/collector/row.ts）以降はアットホームと同じ処理を通す。

const NO_RESULTS_PHRASES = [
  '該当する物件はありませんでした',
  '該当する物件が見つかりませんでした',
  '条件に一致する物件が見つかりませんでした',
  '該当件数0件',
  '条件にあう物件がありません',
];

const LISTING_HREF_PATTERN = /\/nc_([A-Za-z0-9]+)\/?/;
const NEXT_PAGE_SELECTOR_TEXT = /^(次へ|次の\d+件|next)$/i;

const LABELS = {
  address: /^(所在地)$/,
  price: /^(価格|販売価格)$/,
  landArea: /^土地面積/,
  buildingArea: /^建物面積/,
  layout: /^間取り?$/,
  built: /^築年月$/,
  station: /^沿線[・･]?駅$|^最寄り?駅$/,
};

function resolveUrl(href: string, baseUrl: string): string | null {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return null;
  }
}

// SUUMO の物件写真は gazo/bukken 配下にある（担当者の写真は gazo/kaisha、動画アイコンは別ドメイン）。
// 一覧の写真は遅延読み込みで、本来の URL は rel 属性に入り、src は 1px の data: 画像になっている。
const LISTING_PHOTO_PATTERN = /gazo(?:\/|%2F)bukken(?:\/|%2F)/i;
// 写真のない掲載には、同じ gazo/bukken 配下の共通ダミー画像（gazo/bukken/system/img/Dummy_Photo_...）が出る。
const PLACEHOLDER_PHOTO_PATTERN = /gazo(?:\/|%2F)bukken(?:\/|%2F)system(?:\/|%2F)|Dummy_Photo/i;

function extractMainImageUrl(
  $: cheerio.CheerioAPI,
  scope: cheerio.Cheerio<AnyNode>,
  baseUrl: string
): string | null {
  for (const el of scope.find('img').toArray()) {
    for (const attr of ['rel', 'src', 'data-src']) {
      const value = $(el).attr(attr)?.trim();
      if (!value || value.startsWith('data:')) continue;
      if (!LISTING_PHOTO_PATTERN.test(value)) continue;
      if (PLACEHOLDER_PHOTO_PATTERN.test(value)) continue;
      const absolute = resolveUrl(value, baseUrl);
      if (absolute) return absolute;
    }
  }
  return null;
}

// 物件詳細へのリンクから親要素をたどり、ほかの物件へのリンクを含まない最も外側の要素を、その物件の範囲とする。
// 一覧の HTML 構造（クラス名など）に頼らないため、多少の構造の変更では壊れにくい。
function findItemScope($: cheerio.CheerioAPI, anchor: AnyNode) {
  let current = $(anchor);
  let best = current;

  while (true) {
    const parent = current.parent();
    if (parent.length === 0 || parent.get(0)?.type !== 'tag') break;

    const distinctUrlsInParent = new Set<string>();
    parent.find('a[href]').each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      const match = href.match(LISTING_HREF_PATTERN);
      if (match) distinctUrlsInParent.add(match[0]);
    });

    if (distinctUrlsInParent.size > 1) break;

    best = parent;
    current = parent;
    if (parent.get(0)?.tagName?.toLowerCase() === 'body') break;
  }

  return best;
}

function extractLabeledValue(
  $: cheerio.CheerioAPI,
  scope: cheerio.Cheerio<AnyNode>,
  labelPattern: RegExp
): string | null {
  let found: string | null = null;
  scope.find('dt, th').each((_, el) => {
    if (found !== null) return;
    const label = $(el).text().trim();
    if (!labelPattern.test(label)) return;
    const value = $(el).nextAll('dd, td').first();
    const text = value.length > 0 ? value.text().trim() : null;
    if (text) found = text;
  });
  return found;
}

// 最寄り駅が複数ある物件では、「沿線・駅」のように同じ見出しの dt/dd が複数並ぶため、すべて集める。
function extractAllLabeledValues(
  $: cheerio.CheerioAPI,
  scope: cheerio.Cheerio<AnyNode>,
  labelPattern: RegExp
): string[] {
  const values: string[] = [];
  scope.find('dt, th').each((_, el) => {
    const label = $(el).text().trim();
    if (!labelPattern.test(label)) return;
    const value = $(el).nextAll('dd, td').first();
    const text = value.length > 0 ? value.text().trim() : '';
    if (text) values.push(text);
  });
  return values;
}

export function parseListingPage(html: string, baseUrl: string, listPathPrefix: string): ParsedPage {
  const $ = cheerio.load(html);
  const bodyText = $('body').text();

  const noResults = NO_RESULTS_PHRASES.some((phrase) => bodyText.includes(phrase));

  // ページには、ほかの区・エリアの物件を紹介する欄もあり、そのリンクも同じ nc_ID の形をしている。
  // このページ自身の一覧パスの下にあるリンクだけを、対象エリアの物件として扱う。
  const anchors = $('a[href]')
    .toArray()
    .filter((el) => {
      const href = $(el).attr('href');
      if (!href || !LISTING_HREF_PATTERN.test(href)) return false;
      const absolute = resolveUrl(href, baseUrl);
      if (!absolute) return false;
      return new URL(absolute).pathname.startsWith(listPathPrefix);
    });

  const seenUrls = new Set<string>();
  const uniqueAnchors: AnyNode[] = [];

  for (const el of anchors) {
    const href = $(el).attr('href')!;
    const absolute = resolveUrl(href, baseUrl);
    if (!absolute) continue;
    if (seenUrls.has(absolute)) continue;
    seenUrls.add(absolute);
    uniqueAnchors.push(el);
  }

  const items: RawListingItem[] = uniqueAnchors.map((anchor) => {
    const href = $(anchor).attr('href')!;
    const absoluteUrl = resolveUrl(href, baseUrl);
    const idMatch = href.match(LISTING_HREF_PATTERN);
    const listingId = idMatch ? idMatch[1] : null;

    const scope = findItemScope($, anchor);

    const addressRaw = extractLabeledValue($, scope, LABELS.address);
    const priceText = extractLabeledValue($, scope, LABELS.price);
    const landAreaText = extractLabeledValue($, scope, LABELS.landArea);
    const buildingAreaText = extractLabeledValue($, scope, LABELS.buildingArea);
    const layoutText = extractLabeledValue($, scope, LABELS.layout);
    const builtText = extractLabeledValue($, scope, LABELS.built);
    const stationValues = extractAllLabeledValues($, scope, LABELS.station);
    const stationText = stationValues.length > 0 ? stationValues.join('／') : null;
    const imageUrl = extractMainImageUrl($, scope, baseUrl);

    return {
      listingId,
      listingUrl: absoluteUrl,
      stationText,
      addressRaw,
      priceText,
      landAreaText,
      buildingAreaText,
      layoutText,
      builtText,
      imageUrl,
    };
  });

  const hasNextPage =
    $('a')
      .toArray()
      .some((el) => NEXT_PAGE_SELECTOR_TEXT.test($(el).text().trim())) ||
    $('a[rel="next"]').length > 0;

  const recognized = items.length > 0 || noResults;

  return { recognized, noResults, items, hasNextPage };
}

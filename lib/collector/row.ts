import type { AreaTarget, RawListingItem } from './types';

// 一覧の1件を、CSV に書く形（値はすべて文字列、欠損は空文字）にしたもの。SUUMO・アットホームで共通。
export interface Row {
  fetched_on: string;
  listing_id: string;
  listing_url: string;
  city: string;
  ward: string;
  town: string;
  address_raw: string;
  price_man: string;
  land_area_m2: string;
  building_area_m2: string;
  layout: string;
  built_ym: string;
  station_raw: string;
  layout_rooms: string;
  layout_type: string;
  layout_storage: string;
  walk_minutes: string;
  image_url: string;
}

const FULLWIDTH_DIGITS = '０１２３４５６７８９';

export function toHalfWidthDigits(input: string): string {
  return input.replace(/[０-９]/g, (ch) => String(FULLWIDTH_DIGITS.indexOf(ch)));
}

export function parsePriceMan(text: string | null): number | null {
  if (!text) return null;
  const normalized = toHalfWidthDigits(text).replace(/,/g, '');
  const match = normalized.match(/(?:(\d+)億)?(?:(\d+)万)?円/);
  if (!match) return null;
  const oku = match[1] ? parseInt(match[1], 10) : 0;
  const man = match[2] ? parseInt(match[2], 10) : 0;
  if (!match[1] && !match[2]) return null;
  return oku * 10000 + man;
}

export function parseAreaM2(text: string | null): number | null {
  if (!text) return null;
  const normalized = toHalfWidthDigits(text).replace(/,/g, '');
  const match = normalized.match(/(\d+(?:\.\d+)?)\s*(?:m2|m²|㎡)/i);
  if (!match) return null;
  return parseFloat(match[1]);
}

export function parseBuiltYm(text: string | null): string | null {
  if (!text) return null;
  const normalized = toHalfWidthDigits(text);
  const match = normalized.match(/(\d{4})年\s*(\d{1,2})月/);
  if (!match) return null;
  const year = match[1];
  const month = match[2].padStart(2, '0');
  return `${year}-${month}`;
}

export interface Layout {
  rooms: number;
  type: string;
  storage: number;
}

// NFKC 正規化で全角（４ＬＤＫ＋Ｓ）を半角にそろえ、1つのパターンで両方を読む。
// 「S」（納戸）は建築基準法上の居室ではないため、部屋数には含めず storage として別に数える。
// アットホームは納戸を部屋数の直後に書く（5SLDK = 5LDK+S）ため、その形も受け付ける。
const LAYOUT_PATTERN = /^(?:(\d+)(S?)([LDK]+)|ワンルーム)(?:\+(\d*)S)?/;

export function parseLayout(text: string | null): Layout | null {
  if (!text) return null;
  const match = text.normalize('NFKC').trim().match(LAYOUT_PATTERN);
  if (!match) return null;
  const plusStorage = match[4] === undefined ? 0 : match[4] === '' ? 1 : parseInt(match[4], 10);
  const storage = plusStorage + (match[2] === 'S' ? 1 : 0);
  if (match[1] === undefined) {
    return { rooms: 1, type: 'R', storage };
  }
  return { rooms: parseInt(match[1], 10), type: match[3], storage };
}

// 「徒歩N分」だけを数える。「バスN分停歩N分」（バスに乗った後の停留所からの徒歩）や
// 「車Nkm」は駅からの徒歩距離ではないため無視する。
// なお、バス路線の停留所（例: 新潟交通「…」徒歩3分）は、サイトの掲載どおり駅と同じ扱いで含める。
// 複数の駅が載っている場合は、最も短い徒歩分数を返す。
export function parseWalkMinutes(text: string | null): number | null {
  if (!text) return null;
  let best: number | null = null;
  for (const entry of text.normalize('NFKC').split('/')) {
    const match = entry.match(/徒歩(\d+)分/);
    if (!match) continue;
    const minutes = parseInt(match[1], 10);
    if (best === null || minutes < best) best = minutes;
  }
  return best;
}

const DIGIT_PATTERN = /[0-9０-９]/;

export function extractTown(addressRaw: string | null, cityWardPrefix: string): string | null {
  if (!addressRaw) return null;
  const prefixIndex = addressRaw.indexOf(cityWardPrefix);
  if (prefixIndex === -1) return null;
  const remainder = addressRaw.slice(prefixIndex + cityWardPrefix.length).trim();
  if (!remainder) return null;

  const chomeMatch = remainder.match(/^(.+?)[0-9０-９]+丁目/);
  if (chomeMatch) {
    const town = chomeMatch[1].trim();
    return town || null;
  }

  if (!DIGIT_PATTERN.test(remainder)) {
    return remainder;
  }

  // 数字はあるが「丁目」の表記が無い場合、その数字が町名の一部か番地かを
  // 確実には区別できないため、町名は空にしておく（位置の解決は geocode 側で別途行う）。
  return null;
}

export function matchesCityWard(addressRaw: string | null, cityWardPrefix: string): boolean {
  if (!addressRaw) return false;
  return addressRaw.includes(cityWardPrefix);
}

// 1つの一覧ページに複数の市町村が載ることがある（例: SUUMO の郡単位のページに複数の町村が載る）ため、
// 候補を順に試し、住所に「市＋区」が含まれる最初の候補を返す。
export function matchAnyCityWard(
  addressRaw: string | null,
  targets: AreaTarget[]
): AreaTarget | null {
  if (!addressRaw) return null;
  for (const target of targets) {
    if (matchesCityWard(addressRaw, `${target.city}${target.ward}`)) {
      return target;
    }
  }
  return null;
}

export interface BuildRowContext {
  fetchedOn: string;
  targets: AreaTarget[];
}

export type BuildRowResult =
  | { status: 'ok'; row: Row }
  | { status: 'skip_no_id' }
  | { status: 'skip_no_data' }
  | { status: 'exclude_area' };

export function buildRow(item: RawListingItem, ctx: BuildRowContext): BuildRowResult {
  if (!item.listingId || !item.listingUrl) {
    return { status: 'skip_no_id' };
  }

  // おすすめ欄（例:「こんな物件も見られています」）のリンクは物件詳細と同じ形の URL だが、
  // 住所も価格も持たないため、一覧に載っている物件ではないとみなして除く。
  if (!item.addressRaw && !item.priceText) {
    return { status: 'skip_no_data' };
  }

  const matched = matchAnyCityWard(item.addressRaw, ctx.targets);
  if (item.addressRaw && !matched) {
    return { status: 'exclude_area' };
  }
  const target = matched ?? ctx.targets[0];

  const cityWardPrefix = `${target.city}${target.ward}`;
  const town = extractTown(item.addressRaw, cityWardPrefix);
  const priceMan = parsePriceMan(item.priceText);
  const landArea = parseAreaM2(item.landAreaText);
  const buildingArea = parseAreaM2(item.buildingAreaText);
  const builtYm = parseBuiltYm(item.builtText);
  const layout = parseLayout(item.layoutText);
  const walkMinutes = parseWalkMinutes(item.stationText);

  const row: Row = {
    fetched_on: ctx.fetchedOn,
    listing_id: item.listingId,
    listing_url: item.listingUrl,
    city: target.city,
    ward: target.ward,
    town: town ?? '',
    address_raw: item.addressRaw ?? '',
    price_man: priceMan !== null ? String(priceMan) : '',
    land_area_m2: landArea !== null ? String(landArea) : '',
    building_area_m2: buildingArea !== null ? String(buildingArea) : '',
    layout: item.layoutText ?? '',
    built_ym: builtYm ?? '',
    station_raw: item.stationText ?? '',
    layout_rooms: layout ? String(layout.rooms) : '',
    layout_type: layout ? layout.type : '',
    layout_storage: layout ? String(layout.storage) : '',
    walk_minutes: walkMinutes !== null ? String(walkMinutes) : '',
    image_url: item.imageUrl ?? '',
  };

  return { status: 'ok', row };
}

export interface DedupeResult {
  items: RawListingItem[];
  duplicateCount: number;
}

export function dedupeByListingId(items: RawListingItem[]): DedupeResult {
  const seen = new Set<string>();
  const result: RawListingItem[] = [];
  let duplicateCount = 0;

  for (const item of items) {
    if (!item.listingId) {
      result.push(item);
      continue;
    }
    if (seen.has(item.listingId)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(item.listingId);
    result.push(item);
  }

  return { items: result, duplicateCount };
}

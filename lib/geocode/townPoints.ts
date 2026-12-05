import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toHalfWidthDigits } from '../collector/row';

export interface TownPoint {
  city: string;
  ward: string;
  town: string;
  lat: number;
  lng: number;
}

export interface ChomePoint {
  city: string;
  ward: string;
  label: string;
  town: string;
  lat: number;
  lng: number;
}

export type GeoPrecision = 'chome' | 'town' | 'ward' | 'city';

export interface GeocodeResult {
  lat: number;
  lng: number;
  precision: GeoPrecision;
  // 解決できた町名（丁目・番町は含まない）。区・市単位の代表点にフォールバック
  // した場合は特定の町に紐づかないため null になる。
  town: string | null;
  // 解決できた丁目・番町（算用数字ラベル、例: "姥ケ山5丁目"）。precisionが
  // 'chome' のときだけ値が入り、それ以外は null になる。
  chome: string | null;
}

export const TOWN_POINTS_COLUMNS = ['city', 'ward', 'town', 'lat', 'lng'] as const;
export const CHOME_POINTS_COLUMNS = ['city', 'ward', 'label', 'town', 'lat', 'lng'] as const;

// 位置参照情報では町村が「北蒲原郡聖籠町」のように郡名付きで入っているが、取得側のエリア設定と
// 住所の照合は郡名なしの「聖籠町」で行う。郡名を落として揃えないと、町村の物件はどの精度でも一致しない。
export function stripGunPrefix(city: string): string {
  return city.replace(/^.+?郡(?=.+[町村]$)/, '');
}

export function parseTownPointsCsv(csv: string): TownPoint[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const [header, ...rows] = lines;
  const columns = header.split(',');
  const cityIdx = columns.indexOf('city');
  const wardIdx = columns.indexOf('ward');
  const townIdx = columns.indexOf('town');
  const latIdx = columns.indexOf('lat');
  const lngIdx = columns.indexOf('lng');

  return rows.map((line) => {
    const cells = line.split(',');
    return {
      city: stripGunPrefix(cells[cityIdx] ?? ''),
      ward: cells[wardIdx] ?? '',
      town: cells[townIdx] ?? '',
      lat: parseFloat(cells[latIdx]),
      lng: parseFloat(cells[lngIdx]),
    };
  });
}

export function parseChomePointsCsv(csv: string): ChomePoint[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const [header, ...rows] = lines;
  const columns = header.split(',');
  const cityIdx = columns.indexOf('city');
  const wardIdx = columns.indexOf('ward');
  const labelIdx = columns.indexOf('label');
  const townIdx = columns.indexOf('town');
  const latIdx = columns.indexOf('lat');
  const lngIdx = columns.indexOf('lng');

  return rows.map((line) => {
    const cells = line.split(',');
    return {
      city: stripGunPrefix(cells[cityIdx] ?? ''),
      ward: cells[wardIdx] ?? '',
      label: cells[labelIdx] ?? '',
      town: cells[townIdx] ?? '',
      lat: parseFloat(cells[latIdx]),
      lng: parseFloat(cells[lngIdx]),
    };
  });
}

function townKey(city: string, ward: string, town: string): string {
  return `${city}\u0000${ward}\u0000${town}`;
}

function cityWardKey(city: string, ward: string): string {
  return `${city}\u0000${ward}`;
}

// remainder の先頭に一致する候補のうち、最も長いものを返す。
// 最長一致にすることで、例えば「古町通」が、より詳しい「古町通十三番町」より先に一致してしまうのを防ぐ。
function longestPrefixMatch(remainder: string, candidates: Iterable<string>): string | null {
  let best: string | null = null;
  for (const candidate of candidates) {
    if (candidate && remainder.startsWith(candidate) && (!best || candidate.length > best.length)) {
      best = candidate;
    }
  }
  return best;
}

// 町名単位の代表点と、市・区単位の代表点（その市・区に属する町の代表点の平均）を持つ索引。
// 町名が住所から取り出せない、または位置参照情報に無い物件は、市・区単位の代表点にフォールバックする。
export class TownPointIndex {
  private readonly byTown = new Map<string, { lat: number; lng: number }>();
  private readonly byCityWard = new Map<string, { lat: number; lng: number }>();
  private readonly townNamesByCityWard = new Map<string, string[]>();

  constructor(points: TownPoint[]) {
    const groups = new Map<string, TownPoint[]>();

    for (const point of points) {
      this.byTown.set(townKey(point.city, point.ward, point.town), {
        lat: point.lat,
        lng: point.lng,
      });
      const key = cityWardKey(point.city, point.ward);
      const group = groups.get(key) ?? [];
      group.push(point);
      groups.set(key, group);

      const names = this.townNamesByCityWard.get(key) ?? [];
      names.push(point.town);
      this.townNamesByCityWard.set(key, names);
    }

    for (const [key, group] of groups) {
      const lat = group.reduce((sum, p) => sum + p.lat, 0) / group.length;
      const lng = group.reduce((sum, p) => sum + p.lng, 0) / group.length;
      this.byCityWard.set(key, { lat, lng });
    }
  }

  lookup(city: string, ward: string, town: string): GeocodeResult | null {
    if (town) {
      const exact = this.byTown.get(townKey(city, ward, town));
      if (exact) return { ...exact, precision: 'town', town, chome: null };
    }

    const fallback = this.byCityWard.get(cityWardKey(city, ward));
    if (fallback) return { ...fallback, precision: ward ? 'ward' : 'city', town: null, chome: null };

    return null;
  }

  // remainder（住所のうち「市＋区」より後ろの部分）の先頭に一致する、この市・区の既知の町名を探す。
  // 住所だけからは町名をきれいに切り出せない場合（lib/collector/row.ts の extractTown() が空を返す場合など）に使う。
  findTownPrefix(city: string, ward: string, remainder: string): GeocodeResult | null {
    const names = this.townNamesByCityWard.get(cityWardKey(city, ward));
    if (!names) return null;

    const match = longestPrefixMatch(remainder, names);
    if (!match) return null;

    const point = this.byTown.get(townKey(city, ward, match));
    return point ? { ...point, precision: 'town', town: match, chome: null } : null;
  }
}

interface ChomeMatch {
  lat: number;
  lng: number;
  town: string;
  label: string;
}

// 丁目・番町単位の代表点（丁目・番町ごとに1点、平均はとらない）の索引。
// 位置参照情報は漢数字（東大通一丁目）だが、物件の住所は算用数字（全角を含む）で書かれるため、
// 算用数字のラベル（例: "東大通1丁目", "古町通13番町"）をキーにして住所と直接突き合わせる。
export class ChomePointIndex {
  private readonly labelsByCityWard = new Map<string, string[]>();
  private readonly byLabel = new Map<string, ChomeMatch>();

  constructor(points: ChomePoint[]) {
    for (const point of points) {
      const key = cityWardKey(point.city, point.ward);
      const labels = this.labelsByCityWard.get(key) ?? [];
      labels.push(point.label);
      this.labelsByCityWard.set(key, labels);
      this.byLabel.set(`${key}\u0000${point.label}`, {
        lat: point.lat,
        lng: point.lng,
        town: point.town,
        label: point.label,
      });
    }
  }

  findPrefix(city: string, ward: string, remainder: string): ChomeMatch | null {
    const key = cityWardKey(city, ward);
    const labels = this.labelsByCityWard.get(key);
    if (!labels) return null;

    const match = longestPrefixMatch(remainder, labels);
    if (!match) return null;

    return this.byLabel.get(`${key}\u0000${match}`) ?? null;
  }

  get(city: string, ward: string, label: string): ChomeMatch | null {
    return this.byLabel.get(`${cityWardKey(city, ward)}\u0000${label}`) ?? null;
  }
}

const DEFAULT_TOWN_DATA_PATH = join(__dirname, 'data', 'niigata-town-points.csv');
const DEFAULT_CHOME_DATA_PATH = join(__dirname, 'data', 'niigata-chome-points.csv');

let cachedDefaultTownIndex: TownPointIndex | null = null;
let cachedDefaultChomeIndex: ChomePointIndex | null = null;

export function loadTownPointIndex(csvPath: string): TownPointIndex {
  const csv = readFileSync(csvPath, 'utf8');
  return new TownPointIndex(parseTownPointsCsv(csv));
}

export function loadChomePointIndex(csvPath: string): ChomePointIndex {
  const csv = readFileSync(csvPath, 'utf8');
  return new ChomePointIndex(parseChomePointsCsv(csv));
}

export function getDefaultTownPointIndex(): TownPointIndex {
  if (!cachedDefaultTownIndex) {
    cachedDefaultTownIndex = loadTownPointIndex(DEFAULT_TOWN_DATA_PATH);
  }
  return cachedDefaultTownIndex;
}

export function getDefaultChomePointIndex(): ChomePointIndex {
  if (!cachedDefaultChomeIndex) {
    try {
      cachedDefaultChomeIndex = loadChomePointIndex(DEFAULT_CHOME_DATA_PATH);
    } catch {
      // scripts/build-town-points.ts がまだ実行されていない場合などは空扱いにする。
      cachedDefaultChomeIndex = new ChomePointIndex([]);
    }
  }
  return cachedDefaultChomeIndex;
}

export function lookupTownPoint(city: string, ward: string, town: string): GeocodeResult | null {
  return getDefaultTownPointIndex().lookup(city, ward, town);
}

// 住所から直接ジオコーディングする。extractTown()が町名を取り出せなかった
// 住所（丁目ではなく番町表記、丁目も番町もなく番地だけ、など）でも、位置参照情報の
// 町名・丁目/番町ラベルの一覧と前方一致させることで、town列が空でも精度よく
// 座標・町名を求められる場合がある。
export function geocodeAddress(
  addressRaw: string | null,
  city: string,
  ward: string,
  townIndex: TownPointIndex = getDefaultTownPointIndex(),
  chomeIndex: ChomePointIndex = getDefaultChomePointIndex()
): GeocodeResult | null {
  if (!addressRaw) return townIndex.lookup(city, ward, '');

  const cityWardPrefix = `${city}${ward}`;
  const prefixIndex = addressRaw.indexOf(cityWardPrefix);
  if (prefixIndex === -1) return townIndex.lookup(city, ward, '');

  const remainder = toHalfWidthDigits(addressRaw.slice(prefixIndex + cityWardPrefix.length));

  const chomePoint = chomeIndex.findPrefix(city, ward, remainder);
  if (chomePoint) return toChomeResult(chomePoint);

  const townMatch = townIndex.findTownPrefix(city, ward, remainder);
  if (townMatch) {
    if (townMatch.town) {
      const elided = findElidedChome(chomeIndex, city, ward, townMatch.town, remainder);
      if (elided) return toChomeResult(elided);
    }
    return townMatch;
  }

  return townIndex.lookup(city, ward, '');
}

function toChomeResult(match: ChomeMatch): GeocodeResult {
  return { lat: match.lat, lng: match.lng, precision: 'chome', town: match.town, chome: match.label };
}

// 「姥ケ山５」「水道町２-5932番地60」のように、丁目・番町の文字そのものを省略して
// 番号だけ続けて書く住所がSUUMOには多い。町名の直後の数字の並びを候補の丁目・番町
// 番号とみなし、その町に実在する丁目・番町かどうかを位置参照情報と照合する。
// 実在しない番号なら地番の一部とみなし、何もしない（town精度のまま）。
function findElidedChome(
  chomeIndex: ChomePointIndex,
  city: string,
  ward: string,
  town: string,
  remainder: string
): ChomeMatch | null {
  if (!remainder.startsWith(town)) return null;
  const afterTown = remainder.slice(town.length);
  const digitMatch = afterTown.match(/^([0-9]+)/);
  if (!digitMatch) return null;

  const number = digitMatch[1];
  return chomeIndex.get(city, ward, `${town}${number}丁目`) ?? chomeIndex.get(city, ward, `${town}${number}番町`);
}

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import iconv from 'iconv-lite';

const TOWN_OUTPUT_PATH = join(__dirname, '..', 'lib', 'geocode', 'data', 'niigata-town-points.csv');
const CHOME_OUTPUT_PATH = join(__dirname, '..', 'lib', 'geocode', 'data', 'niigata-chome-points.csv');
const TARGET_PREF = '新潟県';

export interface IsjRow {
  prefName: string;
  cityName: string;
  townName: string;
  lat: number;
  lng: number;
}

// 国交省「位置参照情報（大字・町丁目レベル）」のCSVをパースする。
// 列順はファイルによって変わり得るため、ヘッダー名で列位置を特定する。
export function parseIsjCsv(text: string): IsjRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const [header, ...rows] = lines;
  const columns = header.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
  // 大字・町丁目レベルと街区レベルとで表記ゆれがあるため、両方の見出しを許容する。
  const findColumn = (...names: string[]) => names.map((n) => columns.indexOf(n)).find((i) => i !== -1) ?? -1;

  const prefIdx = findColumn('都道府県名');
  const cityIdx = findColumn('市区町村名');
  const townIdx = findColumn('大字町丁目名', '大字・丁目名', '大字・町丁目名');
  const latIdx = findColumn('緯度');
  const lngIdx = findColumn('経度');

  if ([prefIdx, cityIdx, townIdx, latIdx, lngIdx].includes(-1)) {
    throw new Error(
      '想定している列（都道府県名・市区町村名・大字町丁目名・緯度・経度）が見つかりません。' +
        `このCSVの見出し行: ${columns.join(', ')}`
    );
  }

  return rows.map((line) => {
    const cells = line.split(',').map((c) => c.replace(/^"|"$/g, ''));
    return {
      prefName: cells[prefIdx],
      cityName: cells[cityIdx],
      townName: cells[townIdx],
      lat: parseFloat(cells[latIdx]),
      lng: parseFloat(cells[lngIdx]),
    };
  });
}

// 「新潟市中央区」のような市区町村名を city/ward に分割する。
// 新潟市以外（区のない市町村）は city のみ、ward は空文字になる。
export function splitCityWard(cityName: string): { city: string; ward: string } {
  const match = cityName.match(/^(新潟市)(.+区)$/);
  if (match) {
    return { city: match[1], ward: match[2] };
  }
  return { city: cityName, ward: '' };
}

// 位置参照情報（大字・町丁目レベル）は「東大通一丁目」のように丁目・番町ごとに
// 別の行として収録されている。SUUMOの住所表記（算用数字）と突き合わせられるよう、
// 末尾の丁目・番町を切り出し、漢数字を算用数字に変換する。
const SUBDIVISION_PATTERN = /^(.+?)([一二三四五六七八九十]+)(丁目|番町)$/;

const KANJI_DIGITS: Record<string, number> = {
  〇: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

// 丁目・番町の番号（概ね1〜99程度）を変換できれば十分な範囲のみ対応する。
export function kanjiNumeralToArabic(kanji: string): number | null {
  if (kanji.length === 0) return null;

  const tenIndex = kanji.indexOf('十');
  if (tenIndex === -1) {
    return kanji.length === 1 && kanji in KANJI_DIGITS ? KANJI_DIGITS[kanji] : null;
  }

  const tensPart = kanji.slice(0, tenIndex);
  const onesPart = kanji.slice(tenIndex + 1);
  const tensDigit = tensPart === '' ? 1 : KANJI_DIGITS[tensPart];
  const onesDigit = onesPart === '' ? 0 : KANJI_DIGITS[onesPart];
  if (tensDigit === undefined || onesDigit === undefined) return null;

  return tensDigit * 10 + onesDigit;
}

// 町名単位（丁目・番町ごとの代表点の平均）に使う、丁目・番町を取り除いた町名。
export function stripSubdivision(townName: string): string {
  const match = townName.match(SUBDIVISION_PATTERN);
  return match ? match[1] : townName;
}

// SUUMOの住所表記と同じ形式（算用数字＋丁目/番町）のラベル。一致すれば
// 丁目・番町単位の正確な代表点として使う。丁目・番町のない町名は対象外。
export function toChomeLabel(townName: string): string | null {
  const match = townName.match(SUBDIVISION_PATTERN);
  if (!match) return null;
  const [, base, kanjiNum, suffix] = match;
  const number = kanjiNumeralToArabic(kanjiNum);
  if (number === null) return null;
  return `${base}${number}${suffix}`;
}

function average(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function buildTownPointsCsv(rows: IsjRow[]): string {
  interface Group {
    city: string;
    ward: string;
    town: string;
    lats: number[];
    lngs: number[];
  }

  const groups = new Map<string, Group>();

  for (const row of rows) {
    const { city, ward } = splitCityWard(row.cityName);
    const town = stripSubdivision(row.townName);
    const key = `${city}\u0000${ward}\u0000${town}`;

    const group = groups.get(key) ?? { city, ward, town, lats: [], lngs: [] };
    group.lats.push(row.lat);
    group.lngs.push(row.lng);
    groups.set(key, group);
  }

  const lines = ['city,ward,town,lat,lng'];
  for (const group of groups.values()) {
    lines.push([group.city, group.ward, group.town, average(group.lats), average(group.lngs)].join(','));
  }
  return lines.join('\n') + '\n';
}

// 丁目・番町ごとの正確な代表点。extractTown()では捨てている丁目・番町の番号まで
// 使って、address_rawと直接突き合わせるために使う（lib/geocode/townPoints.ts）。
export function buildChomePointsCsv(rows: IsjRow[]): string {
  const lines = ['city,ward,label,town,lat,lng'];
  for (const row of rows) {
    const label = toChomeLabel(row.townName);
    if (!label) continue;
    const { city, ward } = splitCityWard(row.cityName);
    const town = stripSubdivision(row.townName);
    lines.push([city, ward, label, town, row.lat, row.lng].join(','));
  }
  return lines.join('\n') + '\n';
}

function main(): number {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.log('使い方: npx tsx scripts/build-town-points.ts <国交省位置参照情報CSVのパス>');
    console.log('ダウンロード手順はREADMEの「位置参照情報の取得方法」を参照してください。');
    return 1;
  }

  const raw = readFileSync(inputPath);
  const text = iconv.decode(raw, 'Shift_JIS');
  const allRows = parseIsjCsv(text);
  const rows = allRows.filter((row) => row.prefName === TARGET_PREF);

  if (rows.length === 0) {
    console.log(`${TARGET_PREF}のデータが見つかりませんでした。ファイルを確認してください。`);
    return 1;
  }

  const townCsv = buildTownPointsCsv(rows);
  const townCount = townCsv.trim().split('\n').length - 1;
  const chomeCsv = buildChomePointsCsv(rows);
  const chomeCount = chomeCsv.trim().split('\n').length - 1;

  mkdirSync(dirname(TOWN_OUTPUT_PATH), { recursive: true });
  writeFileSync(TOWN_OUTPUT_PATH, townCsv, 'utf8');
  writeFileSync(CHOME_OUTPUT_PATH, chomeCsv, 'utf8');

  console.log(`入力: ${rows.length}件（丁目・番町ごと）`);
  console.log(`→ 町名単位: ${townCount}件: ${TOWN_OUTPUT_PATH}`);
  console.log(`→ 丁目・番町単位: ${chomeCount}件: ${CHOME_OUTPUT_PATH}`);
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

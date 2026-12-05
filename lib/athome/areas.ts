import type { AreaConfig } from '../collector/types';

export const ATHOME_BASE_URL = 'https://www.athome.co.jp';

// 一覧ページは canonical の形（/kodate/chuko/niigata/<slug>-city/list/）を使う。
// 検索画面が作る ?basic=... 付きの URL は、robots.txt で主要な検索エンジン向けに禁止されているため使わない。
// <slug> は検索 URL の cities= の値と同じ（例: cities=niigata_chuo → niigata_chuo-city）。
function area(slug: string, city: string, ward: string): AreaConfig {
  return {
    key: slug,
    listPath: `/kodate/chuko/niigata/${slug}-city/list/`,
    targets: [{ city, ward }],
  };
}

// 市区町村の一覧は、一覧ページに埋め込まれた市区郡の一覧（syzRoman / shikugunNm）から作った（2026-12-05）。
// 新潟市8区の URL は一覧ページ内のリンクで確認済み。市・町村も同じ規則（<syzRoman>-city）で作っている。
// 町村の city は郡名を含めない（住所が「北蒲原郡聖籠町…」でも「聖籠町…」でも一致させるため。SUUMO と同じ）。
const NIIGATA_CITY_WARDS: AreaConfig[] = [
  area('niigata_kita', '新潟市', '北区'),
  area('niigata_higashi', '新潟市', '東区'),
  area('niigata_chuo', '新潟市', '中央区'),
  area('niigata_konan', '新潟市', '江南区'),
  area('niigata_akiha', '新潟市', '秋葉区'),
  area('niigata_minami', '新潟市', '南区'),
  area('niigata_nishi', '新潟市', '西区'),
  area('niigata_nishikan', '新潟市', '西蒲区'),
];

const OTHER_CITIES: AreaConfig[] = [
  area('nagaoka', '長岡市', ''),
  area('sanjo', '三条市', ''),
  area('kashiwazaki', '柏崎市', ''),
  area('shibata', '新発田市', ''),
  area('ojiya', '小千谷市', ''),
  area('kamo', '加茂市', ''),
  area('tokamachi', '十日町市', ''),
  area('mitsuke', '見附市', ''),
  area('murakami', '村上市', ''),
  area('tsubame', '燕市', ''),
  area('itoigawa', '糸魚川市', ''),
  area('myoko', '妙高市', ''),
  area('gosen', '五泉市', ''),
  area('joetsu', '上越市', ''),
  area('agano', '阿賀野市', ''),
  area('sado', '佐渡市', ''),
  area('uonuma', '魚沼市', ''),
  area('minamiuonuma', '南魚沼市', ''),
  area('tainai', '胎内市', ''),
];

const TOWNS_AND_VILLAGES: AreaConfig[] = [
  area('kitakambara_seiro', '聖籠町', ''),
  area('nishikambara_yahiko', '弥彦村', ''),
  area('minamikambara_tagami', '田上町', ''),
  area('higashikambara_aga', '阿賀町', ''),
  area('santo_izumozaki', '出雲崎町', ''),
  area('minamiuonuma_yuzawa', '湯沢町', ''),
  area('nakauonuma_tsunan', '津南町', ''),
  area('kariwa_kariwa', '刈羽村', ''),
  area('iwafune_sekikawa', '関川村', ''),
  area('iwafune_awashimaura', '粟島浦村', ''),
];

export const ATHOME_AREAS: AreaConfig[] = [...NIIGATA_CITY_WARDS, ...OTHER_CITIES, ...TOWNS_AND_VILLAGES];

export function findAthomeAreaByKey(key: string): AreaConfig | undefined {
  return ATHOME_AREAS.find((a) => a.key === key);
}

// 1ページ目は listPath そのもの、2ページ目以降は末尾に pageN/ を付ける（一覧ページのページ送りのリンクと同じ形）。
export function athomePageUrl(listPath: string, page: number): string {
  const path = page <= 1 ? listPath : `${listPath}page${page}/`;
  return new URL(path, ATHOME_BASE_URL).toString();
}

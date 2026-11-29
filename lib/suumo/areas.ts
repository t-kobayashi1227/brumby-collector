export const BASE_URL = 'https://suumo.jp';

export interface AreaTarget {
  city: string;
  ward: string;
}

export interface AreaConfig {
  key: string;
  listPath: string;
  targets: AreaTarget[];
}

function singleCityArea(key: string, city: string): AreaConfig {
  return {
    key,
    listPath: `/chukoikkodate/niigata/sc_${key}/`,
    targets: [{ city, ward: '' }],
  };
}

function wardArea(key: string, ward: string): AreaConfig {
  return {
    key,
    listPath: `/chukoikkodate/niigata/sc_${key}/`,
    targets: [{ city: '新潟市', ward }],
  };
}

function gunArea(key: string, targets: AreaTarget[]): AreaConfig {
  return {
    key,
    listPath: `/chukoikkodate/niigata/sc_${key}/`,
    targets,
  };
}

// 新潟市8区。中央区(niigatashichuo)は元々の実装と同じキー・パス。
const NIIGATA_CITY_WARDS: AreaConfig[] = [
  wardArea('niigatashikita', '北区'),
  wardArea('niigatashihigashi', '東区'),
  wardArea('niigatashichuo', '中央区'),
  wardArea('niigatashikonan', '江南区'),
  wardArea('niigatashiakiha', '秋葉区'),
  wardArea('niigatashiminami', '南区'),
  wardArea('niigatashinishi', '西区'),
  wardArea('niigatashinishikan', '西蒲区'),
];

// 区のない19市。
const OTHER_CITIES: AreaConfig[] = [
  singleCityArea('nagaoka', '長岡市'),
  singleCityArea('sanjo', '三条市'),
  singleCityArea('kashiwazaki', '柏崎市'),
  singleCityArea('shibata', '新発田市'),
  singleCityArea('ojiya', '小千谷市'),
  singleCityArea('kamo', '加茂市'),
  singleCityArea('tokamachi', '十日町市'),
  singleCityArea('mitsuke', '見附市'),
  singleCityArea('murakami', '村上市'),
  singleCityArea('tsubame', '燕市'),
  singleCityArea('itoigawa', '糸魚川市'),
  singleCityArea('myoko', '妙高市'),
  singleCityArea('gosen', '五泉市'),
  singleCityArea('joetsu', '上越市'),
  singleCityArea('agano', '阿賀野市'),
  singleCityArea('sado', '佐渡市'),
  singleCityArea('uonuma', '魚沼市'),
  singleCityArea('minamiuonuma', '南魚沼市'),
  singleCityArea('tainai', '胎内市'),
];

// 区のない町村（郡部）。1ページに複数町村が載るケースがあるため targets は配列。
// SUUMOの一覧ページ構成に基づく（2026-11実装時点でsuumo.jp上の該当sc_コードを確認済み）。
const GUN_AREAS: AreaConfig[] = [
  gunArea('kitakambaragun', [{ city: '聖籠町', ward: '' }]),
  gunArea('nishikambaragun', [{ city: '弥彦村', ward: '' }]),
  gunArea('minamikambaragun', [{ city: '田上町', ward: '' }]),
  gunArea('higashikambaragun', [{ city: '阿賀町', ward: '' }]),
  gunArea('santogun', [{ city: '出雲崎町', ward: '' }]),
  gunArea('kariwagun', [{ city: '刈羽村', ward: '' }]),
  gunArea('iwafunegun', [
    { city: '関川村', ward: '' },
    { city: '粟島浦村', ward: '' },
  ]),
  gunArea('minamiuonumagun', [{ city: '湯沢町', ward: '' }]),
  gunArea('nakauonumagun', [{ city: '津南町', ward: '' }]),
];

export const ALL_AREAS: AreaConfig[] = [
  ...NIIGATA_CITY_WARDS,
  ...OTHER_CITIES,
  ...GUN_AREAS,
];

export function findAreaByKey(key: string): AreaConfig | undefined {
  return ALL_AREAS.find((area) => area.key === key);
}

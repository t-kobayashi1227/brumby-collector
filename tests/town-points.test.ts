import { describe, expect, it } from 'vitest';
import {
  ChomePointIndex,
  geocodeAddress,
  parseChomePointsCsv,
  parseTownPointsCsv,
  stripGunPrefix,
  TownPointIndex,
} from '../lib/geocode/townPoints';

const SAMPLE_CSV = [
  'city,ward,town,lat,lng',
  '新潟市,中央区,東大通,37.9161,139.0364',
  '新潟市,中央区,営所通二番町,37.9155,139.0372',
  '長岡市,,台町,37.4469,138.8512',
].join('\n');

describe('parseTownPointsCsv', () => {
  it('CSVを行ごとにパースする', () => {
    const points = parseTownPointsCsv(SAMPLE_CSV);
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual({
      city: '新潟市',
      ward: '中央区',
      town: '東大通',
      lat: 37.9161,
      lng: 139.0364,
    });
  });

  it('ヘッダーのみ・空文字列は空配列を返す', () => {
    expect(parseTownPointsCsv('city,ward,town,lat,lng\n')).toEqual([]);
    expect(parseTownPointsCsv('')).toEqual([]);
  });
});

describe('TownPointIndex', () => {
  const index = new TownPointIndex(parseTownPointsCsv(SAMPLE_CSV));

  it('町名が完全一致すればtown精度で返す', () => {
    expect(index.lookup('新潟市', '中央区', '東大通')).toEqual({
      lat: 37.9161,
      lng: 139.0364,
      precision: 'town',
      town: '東大通',
      chome: null,
    });
  });

  it('町名が一致しない場合は同一市区の代表点平均にフォールバックする（ward精度）', () => {
    const result = index.lookup('新潟市', '中央区', '不明町');
    expect(result?.precision).toBe('ward');
    expect(result?.town).toBeNull();
    expect(result?.lat).toBeCloseTo((37.9161 + 37.9155) / 2);
    expect(result?.lng).toBeCloseTo((139.0364 + 139.0372) / 2);
  });

  it('区がない市では city 精度のフォールバックになる', () => {
    const result = index.lookup('長岡市', '', '不明町');
    expect(result).toEqual({ lat: 37.4469, lng: 138.8512, precision: 'city', town: null, chome: null });
  });

  it('市区自体が存在しない場合は null を返す', () => {
    expect(index.lookup('存在しない市', '', '不明町')).toBeNull();
  });

  it('findTownPrefix: 住所の残り部分から既知の町名を前方一致で見つける', () => {
    const result = index.findTownPrefix('新潟市', '中央区', '東大通1丁目1-1');
    expect(result).toEqual({ lat: 37.9161, lng: 139.0364, precision: 'town', town: '東大通', chome: null });
  });

  it('findTownPrefix: 最長一致の町名を選ぶ', () => {
    const withOverlap = new TownPointIndex(
      parseTownPointsCsv(
        ['city,ward,town,lat,lng', '新潟市,中央区,古町通,37.92,139.04', '新潟市,中央区,古町通十三番町,37.93,139.045'].join(
          '\n'
        )
      )
    );
    const result = withOverlap.findTownPrefix('新潟市', '中央区', '古町通十三番町2926');
    expect(result).toEqual({ lat: 37.93, lng: 139.045, precision: 'town', town: '古町通十三番町', chome: null });
  });

  it('findTownPrefix: 一致する町名がなければ null を返す', () => {
    expect(index.findTownPrefix('新潟市', '中央区', '不明町1-1')).toBeNull();
    expect(index.findTownPrefix('存在しない市', '', '東大通1-1')).toBeNull();
  });
});

const SAMPLE_CHOME_CSV = [
  'city,ward,label,town,lat,lng',
  '新潟市,中央区,東大通1丁目,東大通,37.914694,139.062022',
  '新潟市,中央区,東大通2丁目,東大通,37.916041,139.060306',
  '新潟市,中央区,古町通13番町,古町通,37.931121,139.044534',
].join('\n');

describe('parseChomePointsCsv', () => {
  it('CSVを行ごとにパースする', () => {
    const points = parseChomePointsCsv(SAMPLE_CHOME_CSV);
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual({
      city: '新潟市',
      ward: '中央区',
      label: '東大通1丁目',
      town: '東大通',
      lat: 37.914694,
      lng: 139.062022,
    });
  });

  it('空文字列は空配列を返す', () => {
    expect(parseChomePointsCsv('')).toEqual([]);
  });
});

describe('ChomePointIndex', () => {
  const index = new ChomePointIndex(parseChomePointsCsv(SAMPLE_CHOME_CSV));

  it('算用数字ラベルで前方一致させ、町名・ラベルも返す', () => {
    expect(index.findPrefix('新潟市', '中央区', '東大通1丁目1-1')).toEqual({
      lat: 37.914694,
      lng: 139.062022,
      town: '東大通',
      label: '東大通1丁目',
    });
    expect(index.findPrefix('新潟市', '中央区', '古町通13番町2926')).toEqual({
      lat: 37.931121,
      lng: 139.044534,
      town: '古町通',
      label: '古町通13番町',
    });
  });

  it('一致しない場合は null を返す', () => {
    expect(index.findPrefix('新潟市', '中央区', '大島192-8')).toBeNull();
    expect(index.findPrefix('長岡市', '', '東大通1丁目')).toBeNull();
  });
});

describe('geocodeAddress', () => {
  const townIndex = new TownPointIndex(
    parseTownPointsCsv(
      [
        'city,ward,town,lat,lng',
        '新潟市,中央区,東大通,37.9153,139.0612',
        '新潟市,中央区,大島,37.92,139.05',
        '新潟市,中央区,姥ケ山,37.89,139.078',
        '新潟市,中央区,古町通,37.92,139.04',
      ].join('\n')
    )
  );
  const chomeIndex = new ChomePointIndex(
    parseChomePointsCsv(
      [
        'city,ward,label,town,lat,lng',
        '新潟市,中央区,東大通1丁目,東大通,37.914694,139.062022',
        '新潟市,中央区,姥ケ山5丁目,姥ケ山,37.891,139.077407',
        '新潟市,中央区,古町通13番町,古町通,37.931121,139.044534',
      ].join('\n')
    )
  );

  it('丁目・番町ラベルに一致すれば chome 精度になり、町名・丁目ラベルも解決する', () => {
    const result = geocodeAddress('新潟県新潟市中央区東大通1丁目1-1', '新潟市', '中央区', townIndex, chomeIndex);
    expect(result).toEqual({
      lat: 37.914694,
      lng: 139.062022,
      precision: 'chome',
      town: '東大通',
      chome: '東大通1丁目',
    });
  });

  it('丁目・番町ラベルに一致しなくても町名に一致すれば town 精度になる', () => {
    const result = geocodeAddress('新潟県新潟市中央区大島192-8', '新潟市', '中央区', townIndex, chomeIndex);
    expect(result).toEqual({ lat: 37.92, lng: 139.05, precision: 'town', town: '大島', chome: null });
  });

  it('「丁目」の文字が省略され番号だけ続く住所でも、実在する丁目なら chome 精度になる', () => {
    const result = geocodeAddress('新潟県新潟市中央区姥ケ山５', '新潟市', '中央区', townIndex, chomeIndex);
    expect(result).toEqual({
      lat: 37.891,
      lng: 139.077407,
      precision: 'chome',
      town: '姥ケ山',
      chome: '姥ケ山5丁目',
    });
  });

  it('「番町」の文字が省略され番号だけ続く住所でも、実在する番町なら chome 精度になる', () => {
    const result = geocodeAddress('新潟県新潟市中央区古町通１３－１', '新潟市', '中央区', townIndex, chomeIndex);
    expect(result).toEqual({
      lat: 37.931121,
      lng: 139.044534,
      precision: 'chome',
      town: '古町通',
      chome: '古町通13番町',
    });
  });

  it('町名直後の番号が実在する丁目・番町でなければ town 精度のままになる', () => {
    const result = geocodeAddress('新潟県新潟市中央区姥ケ山９９', '新潟市', '中央区', townIndex, chomeIndex);
    expect(result).toEqual({ lat: 37.89, lng: 139.078, precision: 'town', town: '姥ケ山', chome: null });
  });

  it('どちらにも一致しなければ ward/city 精度にフォールバックし、町名は null になる', () => {
    const result = geocodeAddress('新潟県新潟市中央区不明町5', '新潟市', '中央区', townIndex, chomeIndex);
    expect(result?.precision).toBe('ward');
    expect(result?.town).toBeNull();
  });

  it('住所がない場合は ward/city 精度にフォールバックする', () => {
    const result = geocodeAddress(null, '新潟市', '中央区', townIndex, chomeIndex);
    expect(result?.precision).toBe('ward');
  });
});

describe('町村の郡名', () => {
  it('郡名を落として、エリア設定の町村名（聖籠町など）に揃える', () => {
    expect(stripGunPrefix('北蒲原郡聖籠町')).toBe('聖籠町');
    expect(stripGunPrefix('岩船郡粟島浦村')).toBe('粟島浦村');
    expect(stripGunPrefix('長岡市')).toBe('長岡市');
    expect(stripGunPrefix('新潟市')).toBe('新潟市');
  });

  it('郡名付きの位置参照情報でも、町村の住所から緯度経度を求められる', () => {
    const csv = ['city,ward,town,lat,lng', '北蒲原郡聖籠町,,大字網代浜,38.001786,139.261641'].join('\n');
    const index = new TownPointIndex(parseTownPointsCsv(csv));
    const empty = new ChomePointIndex([]);
    const result = geocodeAddress('北蒲原郡聖籠町大字網代浜1346-6', '聖籠町', '', index, empty);
    expect(result).toMatchObject({ precision: 'town', town: '大字網代浜' });
  });
});

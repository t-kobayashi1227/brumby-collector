import { describe, expect, it } from 'vitest';
import {
  buildChomePointsCsv,
  buildTownPointsCsv,
  kanjiNumeralToArabic,
  parseIsjCsv,
  splitCityWard,
  stripSubdivision,
  toChomeLabel,
  type IsjRow,
} from '../scripts/build-town-points';

describe('splitCityWard', () => {
  it('新潟市+区をcity/wardに分割する', () => {
    expect(splitCityWard('新潟市中央区')).toEqual({ city: '新潟市', ward: '中央区' });
    expect(splitCityWard('新潟市西蒲区')).toEqual({ city: '新潟市', ward: '西蒲区' });
  });

  it('区のない市町村はwardを空文字にする', () => {
    expect(splitCityWard('長岡市')).toEqual({ city: '長岡市', ward: '' });
    expect(splitCityWard('聖籠町')).toEqual({ city: '聖籠町', ward: '' });
  });
});

describe('parseIsjCsv', () => {
  const header = '都道府県コード,都道府県名,市区町村コード,市区町村名,大字町丁目コード,大字町丁目名,緯度,経度';

  it('ヘッダー名で必要な列を取り出す', () => {
    const csv = [
      header,
      '15,新潟県,15102,新潟市中央区,001,東大通,37.9161,139.0364',
      '15,新潟県,15202,長岡市,002,台町,37.4469,138.8512',
    ].join('\n');

    const rows = parseIsjCsv(csv);
    expect(rows).toEqual([
      { prefName: '新潟県', cityName: '新潟市中央区', townName: '東大通', lat: 37.9161, lng: 139.0364 },
      { prefName: '新潟県', cityName: '長岡市', townName: '台町', lat: 37.4469, lng: 138.8512 },
    ]);
  });

  it('必要な列が見つからない場合はエラーを投げる', () => {
    expect(() => parseIsjCsv('a,b,c\n1,2,3')).toThrow();
  });

  it('空文字列は空配列を返す', () => {
    expect(parseIsjCsv('')).toEqual([]);
  });
});

describe('kanjiNumeralToArabic', () => {
  it('一桁の漢数字を変換する', () => {
    expect(kanjiNumeralToArabic('一')).toBe(1);
    expect(kanjiNumeralToArabic('九')).toBe(9);
  });

  it('十を含む漢数字を変換する', () => {
    expect(kanjiNumeralToArabic('十')).toBe(10);
    expect(kanjiNumeralToArabic('十一')).toBe(11);
    expect(kanjiNumeralToArabic('十三')).toBe(13);
    expect(kanjiNumeralToArabic('二十')).toBe(20);
    expect(kanjiNumeralToArabic('二十九')).toBe(29);
  });

  it('解釈できない表記は null を返す', () => {
    expect(kanjiNumeralToArabic('')).toBeNull();
    expect(kanjiNumeralToArabic('あ')).toBeNull();
  });
});

describe('stripSubdivision', () => {
  it('漢数字の丁目表記を取り除く', () => {
    expect(stripSubdivision('東大通一丁目')).toBe('東大通');
    expect(stripSubdivision('緑町五丁目')).toBe('緑町');
  });

  it('漢数字の番町表記を取り除く', () => {
    expect(stripSubdivision('古町通十三番町')).toBe('古町通');
  });

  it('丁目・番町表記がない町名はそのまま返す', () => {
    expect(stripSubdivision('台町')).toBe('台町');
  });
});

describe('toChomeLabel', () => {
  it('丁目を算用数字のラベルに変換する', () => {
    expect(toChomeLabel('東大通一丁目')).toBe('東大通1丁目');
  });

  it('番町を算用数字のラベルに変換する', () => {
    expect(toChomeLabel('古町通十三番町')).toBe('古町通13番町');
  });

  it('丁目・番町表記がない町名は null を返す', () => {
    expect(toChomeLabel('台町')).toBeNull();
  });
});

describe('buildTownPointsCsv', () => {
  it('city/wardに分割してCSV文字列を生成する', () => {
    const rows: IsjRow[] = [
      { prefName: '新潟県', cityName: '新潟市中央区', townName: '東大通一丁目', lat: 37.914, lng: 139.062 },
      { prefName: '新潟県', cityName: '長岡市', townName: '台町', lat: 37.4469, lng: 138.8512 },
    ];

    expect(buildTownPointsCsv(rows)).toBe(
      ['city,ward,town,lat,lng', '新潟市,中央区,東大通,37.914,139.062', '長岡市,,台町,37.4469,138.8512', ''].join(
        '\n'
      )
    );
  });

  it('丁目ごとの行を町名単位で平均し1行にまとめる', () => {
    const rows: IsjRow[] = [
      { prefName: '新潟県', cityName: '新潟市中央区', townName: '東大通一丁目', lat: 37.914694, lng: 139.062022 },
      { prefName: '新潟県', cityName: '新潟市中央区', townName: '東大通二丁目', lat: 37.916041, lng: 139.060306 },
    ];

    const result = buildTownPointsCsv(rows);
    const lines = result.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(
      `新潟市,中央区,東大通,${(37.914694 + 37.916041) / 2},${(139.062022 + 139.060306) / 2}`
    );
  });
});

describe('buildChomePointsCsv', () => {
  it('丁目・番町ごとに算用数字ラベルの行を作る（集約しない）', () => {
    const rows: IsjRow[] = [
      { prefName: '新潟県', cityName: '新潟市中央区', townName: '東大通一丁目', lat: 37.914694, lng: 139.062022 },
      { prefName: '新潟県', cityName: '新潟市中央区', townName: '古町通十三番町', lat: 37.931121, lng: 139.044534 },
      { prefName: '新潟県', cityName: '長岡市', townName: '台町', lat: 37.4469, lng: 138.8512 },
    ];

    expect(buildChomePointsCsv(rows)).toBe(
      [
        'city,ward,label,town,lat,lng',
        '新潟市,中央区,東大通1丁目,東大通,37.914694,139.062022',
        '新潟市,中央区,古町通13番町,古町通,37.931121,139.044534',
        '',
      ].join('\n')
    );
  });
});

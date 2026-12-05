import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ATHOME_AREAS, ATHOME_BASE_URL, athomePageUrl, findAthomeAreaByKey } from '../lib/athome/areas';
import { parseAthomeListingPage } from '../lib/athome/parse';
import { getAthomeFetchGate } from '../lib/athome/enabled';
import { collectAthomeArea } from '../lib/athome/collect';
import { buildRow } from '../lib/collector/row';
import type { FetchResult } from '../lib/collector/fetch';

const FIXTURES_DIR = join(__dirname, 'fixtures', 'athome');

function loadFixture(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), 'utf8');
}

function withoutState(html: string): string {
  return html.replace(/<script id="serverApp-state"[\s\S]*?<\/script>/, '');
}

describe('parseAthomeListingPage', () => {
  it('通常の一覧ページから物件カードを読み取る', () => {
    const result = parseAthomeListingPage(loadFixture('listing-normal.html'), ATHOME_BASE_URL);
    expect(result.recognized).toBe(true);
    expect(result.noResults).toBe(false);
    expect(result.hasNextPage).toBe(true);
    expect(result.items.map((i) => i.listingId)).toEqual(['6992689488', '6992968021', '6992541494']);
    expect(result.items[0]).toEqual({
      listingId: '6992689488',
      listingUrl: 'https://www.athome.co.jp/kodate/6992689488/',
      addressRaw: '新潟市西蒲区今井',
      priceText: '1万円',
      landAreaText: '847.49m²',
      buildingAreaText: '169.30m²',
      layoutText: '４ＤＫ',
      builtText: '1972年12月（築54年1ヶ月）',
      stationText: 'ＪＲ越後線 「巻」駅 徒歩75分',
      imageUrl: null,
    });
  });

  it('メイン画像の URL を、埋め込みデータ（serverApp-state）の images の1件目から取る', () => {
    const result = parseAthomeListingPage(loadFixture('listing-normal.html'), ATHOME_BASE_URL);
    // カードの img はどれも読み込み中の画像（loading_g.gif）だが、埋め込みデータには本来の URL がある。
    expect(result.items.map((i) => i.imageUrl)).toEqual([
      null,
      'https://www.athome.co.jp/image_files/path/TslmYxrKiJADicpWY7fDDA==',
      'https://www.athome.co.jp/image_files/path/m5eFNoys7ffol2YNRQgy6A==',
    ]);
  });

  it('埋め込みデータが無くても、カードの img が本来の URL になっていればそれを使う', () => {
    const html = withoutState(loadFixture('listing-last-page.html'));
    const result = parseAthomeListingPage(html, ATHOME_BASE_URL);
    expect(result.items.map((i) => i.imageUrl)).toEqual([
      'https://www.athome.co.jp/image_files/path/HnuZ31FmgS3YciZ_dAQz_w==',
      null,
    ]);
  });

  it('読み込み中の画像（loading_g.gif）はメイン画像として扱わない', () => {
    const html = withoutState(loadFixture('listing-normal.html'));
    const result = parseAthomeListingPage(html, ATHOME_BASE_URL);
    expect(result.items.every((i) => i.imageUrl === null)).toBe(true);
  });

  it('最終ページでは次のページが無いと判定する', () => {
    const result = parseAthomeListingPage(loadFixture('listing-last-page.html'), ATHOME_BASE_URL);
    expect(result.recognized).toBe(true);
    expect(result.hasNextPage).toBe(false);
    expect(result.items).toHaveLength(2);
    expect(result.items.map((i) => i.priceText)).toEqual(['7,800万円', '8,000万円']);
  });

  it('0件のページを「該当なし」と判定する', () => {
    const result = parseAthomeListingPage(loadFixture('listing-no-results.html'), ATHOME_BASE_URL);
    expect(result).toEqual({ recognized: true, noResults: true, items: [], hasNextPage: false });
  });

  it('物件カードも0件の表示も無いページは、構造を認識できないと判定する', () => {
    const result = parseAthomeListingPage('<html><body><p>メンテナンス中です</p></body></html>', ATHOME_BASE_URL);
    expect(result.recognized).toBe(false);
  });
});

describe('アットホームの解析結果から行を組み立てる', () => {
  it('SUUMO と同じ buildRow で数値に変換できる', () => {
    const [item] = parseAthomeListingPage(loadFixture('listing-last-page.html'), ATHOME_BASE_URL).items;
    const area = findAthomeAreaByKey('niigata_chuo')!;
    const built = buildRow(item, { fetchedOn: '2026-12-05', targets: area.targets });
    expect(built.status).toBe('ok');
    if (built.status !== 'ok') return;
    expect(built.row).toMatchObject({
      listing_id: '6983268316',
      city: '新潟市',
      ward: '中央区',
      town: '水道町',
      price_man: '7800',
      layout_rooms: '5',
      layout_type: 'LDK',
      image_url: 'https://www.athome.co.jp/image_files/path/HnuZ31FmgS3YciZ_dAQz_w==',
    });
  });

  it('対象エリア外の物件は除外する', () => {
    const [item] = parseAthomeListingPage(loadFixture('listing-normal.html'), ATHOME_BASE_URL).items;
    const area = findAthomeAreaByKey('niigata_chuo')!;
    expect(buildRow(item, { fetchedOn: '2026-12-05', targets: area.targets }).status).toBe('exclude_area');
  });
});

describe('athomePageUrl', () => {
  it('1ページ目は一覧のパスそのもの、2ページ目以降は pageN/ を付ける', () => {
    const path = '/kodate/chuko/niigata/niigata_chuo-city/list/';
    expect(athomePageUrl(path, 1)).toBe('https://www.athome.co.jp/kodate/chuko/niigata/niigata_chuo-city/list/');
    expect(athomePageUrl(path, 3)).toBe('https://www.athome.co.jp/kodate/chuko/niigata/niigata_chuo-city/list/page3/');
  });

  it('エリアの URL に ?basic= のようなクエリを含めない', () => {
    for (const area of ATHOME_AREAS) {
      expect(area.listPath).toMatch(/^\/kodate\/chuko\/niigata\/[a-z_]+-city\/list\/$/);
    }
  });
});

describe('getAthomeFetchGate', () => {
  it('ATHOME_FETCH_ENABLED が無ければ無効', () => {
    const gate = getAthomeFetchGate({ ATHOME_FETCH_UA: 'Mozilla/5.0' });
    expect(gate.enabled).toBe(false);
  });

  it('ATHOME_FETCH_ENABLED が 1 以外なら無効', () => {
    expect(getAthomeFetchGate({ ATHOME_FETCH_ENABLED: 'true', ATHOME_FETCH_UA: 'Mozilla/5.0' }).enabled).toBe(false);
  });

  it('有効でも User-Agent が無ければ無効', () => {
    expect(getAthomeFetchGate({ ATHOME_FETCH_ENABLED: '1', ATHOME_FETCH_UA: '  ' }).enabled).toBe(false);
  });

  it('両方そろえば有効', () => {
    expect(getAthomeFetchGate({ ATHOME_FETCH_ENABLED: '1', ATHOME_FETCH_UA: ' Mozilla/5.0 ' })).toEqual({
      enabled: true,
      userAgent: 'Mozilla/5.0',
    });
  });
});

describe('collectAthomeArea', () => {
  const area = findAthomeAreaByKey('niigata_chuo')!;

  it('次のページが無くなるまでたどる', async () => {
    const requested: string[] = [];
    const pages = [loadFixture('listing-normal.html'), loadFixture('listing-last-page.html')];
    const fetch = async (url: string): Promise<FetchResult> => {
      requested.push(url);
      return { status: 'ok', html: pages[requested.length - 1] };
    };
    const summary = await collectAthomeArea(area, 'ua', 10, () => false, fetch);
    expect(requested).toEqual([
      'https://www.athome.co.jp/kodate/chuko/niigata/niigata_chuo-city/list/',
      'https://www.athome.co.jp/kodate/chuko/niigata/niigata_chuo-city/list/page2/',
    ]);
    expect(summary.stopReason).toBe('last_page_reached');
    expect(summary.rawItems).toHaveLength(5);
  });

  it('画像認証などでブロックされたら、そこで止まる', async () => {
    let calls = 0;
    const fetch = async (): Promise<FetchResult> => {
      calls += 1;
      return { status: 'blocked', httpStatus: 405, reason: 'CAPTCHA/確認画面を検知' };
    };
    const summary = await collectAthomeArea(area, 'ua', 10, () => false, fetch);
    expect(calls).toBe(1);
    expect(summary.stopReason).toBe('blocked');
    expect(summary.pagesFetched).toBe(0);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPage } from '../lib/collector/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchPage の画像認証の検知', () => {
  it('200 以外で返った画像認証の画面も、通信エラーではなくブロックとして扱う', async () => {
    // アットホームで 2026-12-05 に返ってきた画面と同じ要素（HTTP 405・GeeTest の初期化・文言）を持つ応答。
    const body = '<html><body><p>認証にご協力ください。</p><script>initGeetest({gt: "x"})</script></body></html>';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 405 })));

    const result = await fetchPage('https://www.athome.co.jp/kodate/chuko/niigata/niigata_chuo-city/list/', 'ua');

    expect(result).toEqual({ status: 'blocked', httpStatus: 405, reason: 'CAPTCHA/確認画面を検知' });
  });
});

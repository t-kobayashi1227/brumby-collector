import { afterEach, describe, expect, it, vi } from 'vitest';
import { SITE_CONFIGS, parseSiteParam } from '../lib/sites';
import { getFetchAvailability, startFetch } from '../lib/runs/startFetch';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('parseSiteParam', () => {
  it('省略時は null（サイトを暗黙に決めない）', () => {
    expect(parseSiteParam(null)).toBeNull();
    expect(parseSiteParam('')).toBeNull();
  });

  it('対応しているサイトはそのまま、それ以外は null', () => {
    expect(parseSiteParam('suumo')).toBe('suumo');
    expect(parseSiteParam('athome')).toBe('athome');
    expect(parseSiteParam('homes')).toBeNull();
  });
});

describe('SITE_CONFIGS', () => {
  it('取り込み先のテーブルと関数がサイトごとに分かれている', () => {
    expect(SITE_CONFIGS.athome.listingsTable).toBe('athome_listings');
    expect(SITE_CONFIGS.athome.importFunction).toBe('apply_athome_import');
    expect(SITE_CONFIGS.athome.dataDir).not.toBe(SITE_CONFIGS.suumo.dataDir);
  });
});

describe('getFetchAvailability / startFetch', () => {
  it('SUUMO は常に取得できる', () => {
    expect(getFetchAvailability('suumo')).toEqual({ enabled: true });
  });

  it('アットホームは有効にしていなければ、取得プロセスを起動せずに断る', () => {
    vi.stubEnv('ATHOME_FETCH_ENABLED', '');
    expect(getFetchAvailability('athome').enabled).toBe(false);
    const result = startFetch('athome');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('ATHOME_FETCH_ENABLED');
  });

  it('アットホームは ATHOME_FETCH_ENABLED と ATHOME_FETCH_UA がそろえば取得できる', () => {
    vi.stubEnv('ATHOME_FETCH_ENABLED', '1');
    vi.stubEnv('ATHOME_FETCH_UA', 'Mozilla/5.0');
    expect(getFetchAvailability('athome')).toEqual({ enabled: true });
  });
});

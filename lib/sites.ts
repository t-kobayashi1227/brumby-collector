import { join } from 'node:path';
import type { Site } from './runs/manifest';
import { ATHOME_DATA_DIR, SUUMO_DATA_DIR } from './runs/paths';

// サイトごとに違うのは「保存先」「取得コマンド」「取り込み先のテーブルと関数」だけ。
// 取得結果の CSV・manifest の形式と、取り込みの判定（新規・更新・掲載終了）は共通。
export interface SiteConfig {
  site: Site;
  label: string;
  dataDir: string;
  fetchScript: string;
  // 画面の「取得」ボタンから起動するときにスクリプトへ渡す引数
  fetchArgs: string[];
  listingsTable: string;
  importFunction: string;
}

export const SITE_CONFIGS: Record<Site, SiteConfig> = {
  suumo: {
    site: 'suumo',
    label: 'SUUMO',
    dataDir: SUUMO_DATA_DIR,
    fetchScript: join(process.cwd(), 'scripts', 'fetch-niigata.ts'),
    fetchArgs: ['all'],
    listingsTable: 'suumo_listings',
    importFunction: 'apply_suumo_import',
  },
  athome: {
    site: 'athome',
    label: 'アットホーム',
    dataDir: ATHOME_DATA_DIR,
    fetchScript: join(process.cwd(), 'scripts', 'fetch-athome.ts'),
    fetchArgs: ['all'],
    listingsTable: 'athome_listings',
    importFunction: 'apply_athome_import',
  },
};

export function isSite(value: unknown): value is Site {
  return value === 'suumo' || value === 'athome';
}

// API の ?site= を読む。省略時は SUUMO（従来の呼び出しをそのまま動かすため）。
export function parseSiteParam(value: string | null): Site | null {
  if (value === null || value === '') return 'suumo';
  return isSite(value) ? value : null;
}

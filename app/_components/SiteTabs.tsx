'use client';

import { useState } from 'react';
import type { Site } from '@/lib/runs/manifest';
import { Dashboard } from './Dashboard';

const TABS: { site: Site; label: string; description: string }[] = [
  { site: 'suumo', label: 'SUUMO', description: 'SUUMO（新潟県・中古一戸建て）' },
  { site: 'athome', label: 'アットホーム', description: 'アットホーム（新潟県・中古一戸建て）' },
];

export function SiteTabs() {
  const [site, setSite] = useState<Site>('suumo');
  const current = TABS.find((t) => t.site === site)!;

  return (
    <div className="flex flex-col gap-6">
      <div role="tablist" className="flex gap-1 border-b border-zinc-200">
        {TABS.map((tab) => (
          <button
            key={tab.site}
            type="button"
            role="tab"
            aria-selected={tab.site === site}
            onClick={() => setSite(tab.site)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              tab.site === site ? 'border-zinc-900 text-zinc-900' : 'border-transparent text-zinc-500 hover:text-zinc-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <p className="text-sm text-zinc-600">{current.description}の取得と、Supabaseへの取り込みを行います。</p>
      {/* サイトを切り替えたら状態（メッセージ・開いている回など）を持ち越さないよう、作り直す。 */}
      <Dashboard key={site} site={site} />
    </div>
  );
}

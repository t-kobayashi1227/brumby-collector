'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FetchStatusResponse, RunSummary, RunsResponse } from '@/lib/runs/apiTypes';
import { DROP_WARN_RATIO } from '@/lib/runs/dropCheck';
import type { Manifest, Site } from '@/lib/runs/manifest';
import { formatStopReason } from '@/lib/collector/stopReason';

const STATUS_LABEL: Record<Manifest['status'], string> = {
  running: '取得中',
  completed: '完了',
  partial: '一部失敗',
  aborted: '中断',
};

const STATUS_CLASS: Record<Manifest['status'], string> = {
  running: 'bg-blue-100 text-blue-800',
  completed: 'bg-green-100 text-green-800',
  partial: 'bg-amber-100 text-amber-800',
  aborted: 'bg-red-100 text-red-800',
};

// 画面の文言だけはサイトごとに変える（取得の仕組み・取り込みの判定は共通）。
const SITE_TEXT: Record<Site, { fetchButton: string; startedNote: string }> = {
  suumo: { fetchButton: '新潟県全域を取得', startedNote: '新潟県全域（36エリア）で数十分かかります。' },
  athome: { fetchButton: '新潟県全域を取得', startedNote: '新潟県全域（37エリア）で数十分かかります。' },
};

type Message = { kind: 'info' | 'error'; text: string } | null;

async function postJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

// 描画中に Date.now() を呼ぶと描画が純粋でなくなる（react-hooks の lint 対象）ため、現在時刻は state で渡す（初期値は 0。事前レンダリング時に Date.now() を呼ばないため、実際の値は取得状況の読み込み時に入る）。
function elapsed(startedAt: string, now: number): string {
  const sec = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  return `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, '0')}秒`;
}

function StatusBadge({ status }: { status: Manifest['status'] }) {
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function Dashboard({ site }: { site: Site }) {
  const q = `site=${site}`;
  const text = SITE_TEXT[site];
  const [fetchStatus, setFetchStatus] = useState<FetchStatusResponse | null>(null);
  const [runs, setRuns] = useState<RunsResponse | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [now, setNow] = useState<number>(0);
  const wasActive = useRef(false);

  const loadFetchStatus = useCallback(async () => {
    const res = await fetch(`/api/fetch?${q}`, { cache: 'no-store' });
    if (res.ok) setFetchStatus((await res.json()) as FetchStatusResponse);
    setNow(Date.now());
  }, [q]);

  const loadRuns = useCallback(async () => {
    const res = await fetch(`/api/runs?${q}`, { cache: 'no-store' });
    if (res.ok) setRuns((await res.json()) as RunsResponse);
  }, [q]);

  useEffect(() => {
    const tickStatus = () => void loadFetchStatus();
    const tickRuns = () => void loadRuns();
    tickStatus();
    tickRuns();
    const statusTimer = setInterval(tickStatus, 3000);
    const runsTimer = setInterval(tickRuns, 15000);
    return () => {
      clearInterval(statusTimer);
      clearInterval(runsTimer);
    };
  }, [loadFetchStatus, loadRuns]);

  // 取得が終わったら一覧を読み直す。
  useEffect(() => {
    const isActive = Boolean(fetchStatus?.active);
    if (wasActive.current && !isActive) void loadRuns();
    wasActive.current = isActive;
  }, [fetchStatus?.active, loadRuns]);

  const startFetch = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { run_id } = await postJson<{ run_id: string }>(`/api/fetch?${q}`);
      setMessage({ kind: 'info', text: `取得を開始しました（${run_id}）。${text.startedNote}` });
      await loadFetchStatus();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const cancelFetch = async () => {
    if (!window.confirm('取得を中止しますか？ 取れた分までは保存されます。')) return;
    try {
      await postJson(`/api/fetch/cancel?${q}`);
      setMessage({ kind: 'info', text: '中止を要求しました。現在のページの処理が終わり次第止まります。' });
      await loadFetchStatus();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    }
  };

  const importRun = async (run: RunSummary) => {
    const lines = [`${run.run_id}（${site}）を Supabase に取り込みますか？`, ...run.warnings.map((w) => `・${w}`)];
    if (!window.confirm(lines.join('\n'))) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await postJson<{ counts: { new: number; updated: number; reappeared: number; ended: number } }>(
        `/api/runs/${run.run_id}/import?${q}`
      );
      const c = result.counts;
      setMessage({
        kind: 'info',
        text: `取り込みました: 新規 ${c.new} / 更新 ${c.updated} / 再掲載 ${c.reappeared} / 掲載終了 ${c.ended}`,
      });
      await loadRuns();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const active = fetchStatus?.active ?? null;
  const progressManifest = active ? fetchStatus?.manifest ?? null : null;

  return (
    <div className="flex flex-col gap-8">
      {message && (
        <div
          className={`rounded border px-4 py-3 text-sm ${
            message.kind === 'error' ? 'border-red-300 bg-red-50 text-red-800' : 'border-blue-300 bg-blue-50 text-blue-800'
          }`}
        >
          {message.text}
        </div>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">1. 取得</h2>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={startFetch}
            disabled={busy || active !== null || fetchStatus?.fetch_enabled === false}
            className="rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            {text.fetchButton}
          </button>
          {active && (
            <button
              type="button"
              onClick={cancelFetch}
              disabled={fetchStatus?.cancel_requested}
              className="rounded border border-red-400 px-4 py-2 text-sm text-red-700 disabled:opacity-40"
            >
              {fetchStatus?.cancel_requested ? '中止を要求済み' : '中止'}
            </button>
          )}
        </div>
        {fetchStatus?.fetch_disabled_reason && (
          <p className="text-sm text-amber-700">{fetchStatus.fetch_disabled_reason}</p>
        )}
        {active && (
          <div className="text-sm text-zinc-700">
            取得中: {active.run_id}（経過 {elapsed(active.started_at, now)}）
            {progressManifest && (
              <>
                {' '}
                / エリア {progressManifest.areas.length}/{progressManifest.total_areas} 完了 / {progressManifest.csv_rows}件
              </>
            )}
          </div>
        )}
        {fetchStatus && fetchStatus.log_tail.length > 0 && (
          <pre className="max-h-64 overflow-auto rounded bg-zinc-900 p-3 text-xs leading-5 text-zinc-100">
            {fetchStatus.log_tail.join('\n')}
          </pre>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">2. 取得結果の一覧</h2>
          <button type="button" onClick={() => void loadRuns()} className="text-sm text-zinc-500 underline">
            再読み込み
          </button>
        </div>
        {runs && !runs.db_configured && (
          <p className="text-sm text-amber-700">Supabaseの接続情報（.env.local）が未設定のため、取り込みはできません。</p>
        )}
        {runs?.db_error && <p className="text-sm text-red-700">DBエラー: {runs.db_error}</p>}
        {runs && runs.runs.length === 0 && <p className="text-sm text-zinc-500">まだ取得結果がありません。</p>}
        <ul className="flex flex-col gap-2">
          {runs?.runs.map((run) => (
            <li key={run.run_id} className="rounded border border-zinc-200 p-3">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <button
                  type="button"
                  onClick={() => setOpenRunId(openRunId === run.run_id ? null : run.run_id)}
                  className="font-mono underline"
                >
                  {run.run_id}
                </button>
                {run.stale ? (
                  <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">中断（manifest 不完全）</span>
                ) : (
                  run.manifest && <StatusBadge status={run.manifest.status} />
                )}
                {run.manifest && <span>{run.manifest.csv_rows}件</span>}
                {run.imported ? (
                  <span className="text-green-700">取り込み済み</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void importRun(run)}
                    disabled={busy || !run.importable}
                    title={run.import_error ?? ''}
                    className="rounded bg-emerald-700 px-3 py-1 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Supabaseに取り込む
                  </button>
                )}
                {!run.imported && run.import_error && <span className="text-xs text-zinc-500">{run.import_error}</span>}
              </div>
              {run.warnings.length > 0 && !run.imported && (
                <ul className="mt-2 list-disc pl-5 text-xs text-amber-700">
                  {run.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {run.manifest?.status_detail && (
                <p className="mt-1 text-xs text-zinc-600">{run.manifest.status_detail}</p>
              )}
              {openRunId === run.run_id && run.manifest && (
                <AreaTable manifest={run.manifest} previous={runs?.last_imported_area_rows ?? {}} />
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">3. 取り込み履歴</h2>
        {runs && runs.imports.length === 0 && <p className="text-sm text-zinc-500">まだ取り込みはありません。</p>}
        {runs && runs.imports.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="border-b text-xs text-zinc-500">
              <tr>
                <th className="py-1">run_id</th>
                <th>取得日</th>
                <th>状態</th>
                <th className="text-right">件数</th>
                <th className="text-right">新規</th>
                <th className="text-right">更新</th>
                <th className="text-right">再掲載</th>
                <th className="text-right">掲載終了</th>
                <th>取り込み日時</th>
              </tr>
            </thead>
            <tbody>
              {runs.imports.map((i) => (
                <tr key={i.run_id} className="border-b border-zinc-100">
                  <td className="py-1 font-mono">{i.run_id}</td>
                  <td>{i.fetched_on}</td>
                  <td>{STATUS_LABEL[i.status as Manifest['status']] ?? i.status}</td>
                  <td className="text-right">{i.csv_rows}</td>
                  <td className="text-right">{i.new_count}</td>
                  <td className="text-right">{i.updated_count}</td>
                  <td className="text-right">{i.reappeared_count}</td>
                  <td className="text-right">{i.ended_count}</td>
                  <td>{new Date(i.imported_at).toLocaleString('ja-JP')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function AreaTable({ manifest, previous }: { manifest: Manifest; previous: Record<string, number> }) {
  return (
    <table className="mt-3 w-full text-left text-xs">
      <thead className="border-b text-zinc-500">
        <tr>
          <th className="py-1">エリア</th>
          <th className="text-right">ページ</th>
          <th className="text-right">件数</th>
          <th className="text-right">前回</th>
          <th>取り切り</th>
          <th>終了理由</th>
        </tr>
      </thead>
      <tbody>
        {manifest.areas.map((a) => {
          const prev = previous[a.area_key];
          const dropped = prev !== undefined && prev > 0 && a.row_count < prev * DROP_WARN_RATIO;
          return (
            <tr key={a.area_key} className={`border-b border-zinc-100 ${dropped ? 'bg-amber-50' : ''}`}>
              <td className="py-1">
                {a.area_key}（{a.targets.map((t) => `${t.city}${t.ward}`).join('・')}）
              </td>
              <td className="text-right">{a.pages_fetched}</td>
              <td className={`text-right ${dropped ? 'font-semibold text-amber-800' : ''}`}>{a.row_count}</td>
              <td className="text-right text-zinc-500">{prev ?? '—'}</td>
              <td>{a.fully_covered ? '○' : <span className="text-amber-700">×</span>}</td>
              <td className={a.succeeded ? '' : 'text-red-700'}>{formatStopReason(a.stop_reason, a.stop_detail)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

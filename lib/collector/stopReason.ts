export type StopReason =
  | 'max_pages_reached'
  | 'last_page_reached'
  | 'no_results'
  | 'blocked'
  | 'fetch_error'
  | 'parse_unrecognized'
  | 'cancelled';

export const NORMAL_STOP_REASONS: StopReason[] = [
  'max_pages_reached',
  'last_page_reached',
  'no_results',
];

// 'max_pages_reached' はまだ次ページが残っている状態での打ち切りなので、エリアを
// 完全に取り切れたとは言えない（CSV出力としては正常扱いでよいが、掲載終了の
// 判定にはこれだけでは不十分 — 取れなかった後半ページの物件を誤って掲載終了
// 扱いにしてしまう）。
export const FULLY_COVERED_STOP_REASONS: StopReason[] = ['last_page_reached', 'no_results'];

export function formatStopReason(reason: StopReason, detail?: string | null): string {
  const suffix = detail ? `（${detail}）` : '';
  switch (reason) {
    case 'max_pages_reached':
      return 'MAX_PAGESの上限に到達しました（最後まで取り切れていません）';
    case 'last_page_reached':
      return '最終ページに到達しました';
    case 'no_results':
      return '該当物件なし';
    case 'blocked':
      return `403/429/CAPTCHA等を検知したため中止しました${suffix}`;
    case 'fetch_error':
      return `通信エラーのため中止しました${suffix}`;
    case 'parse_unrecognized':
      return `一覧構造を認識できなかったため中止しました${suffix}`;
    case 'cancelled':
      return '中止が要求されたため停止しました';
    default:
      return reason;
  }
}

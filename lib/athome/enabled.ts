// アットホームの取得は、利用の可否を担当者に確認中のため、既定では動かさない。
// 確認がとれたら .env.local に ATHOME_FETCH_ENABLED=1 と ATHOME_FETCH_UA を書いて有効にする。
// （アットホームは User-Agent でボットを判定しており、既定の brumby-collector/0.1 では画像認証の画面になる）
export type AthomeFetchGate = { enabled: true; userAgent: string } | { enabled: false; reason: string };

export function getAthomeFetchGate(env: Record<string, string | undefined> = process.env): AthomeFetchGate {
  if (env.ATHOME_FETCH_ENABLED !== '1') {
    return {
      enabled: false,
      reason:
        'アットホームの取得は無効です。利用の可否を確認したうえで、.env.local に ATHOME_FETCH_ENABLED=1 を設定してください。',
    };
  }
  const ua = env.ATHOME_FETCH_UA?.trim();
  if (!ua) {
    return {
      enabled: false,
      reason: 'ATHOME_FETCH_UA が未設定です。アットホームへのアクセス時に送る User-Agent を .env.local に設定してください。',
    };
  }
  return { enabled: true, userAgent: ua };
}

export const DEFAULT_USER_AGENT = 'brumby-collector/0.1';

// SUUMO へのアクセス時に送る User-Agent。FETCH_UA は任意で、未設定なら既定値を使う
// （連絡先などを設定しなくても取得できるようにするため）。
export function getUserAgent(): string {
  const ua = process.env.FETCH_UA;
  if (!ua || ua.trim().length === 0) return DEFAULT_USER_AGENT;
  return ua.trim();
}

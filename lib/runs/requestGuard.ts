// ローカル専用UIのPOSTを、他サイトのページからの送信（CSRF）から守る。
export function isAllowedLocalRequest(headers: Headers): boolean {
  const site = headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin' || site === 'none';
  const origin = headers.get('origin');
  if (origin !== null) {
    try {
      const host = new URL(origin).hostname;
      return host === '127.0.0.1' || host === 'localhost';
    } catch {
      return false;
    }
  }
  // origin が無いのは curl など、ブラウザ以外からの呼び出し。
  return true;
}

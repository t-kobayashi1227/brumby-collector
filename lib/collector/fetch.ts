// 取得の通信処理（SUUMO・アットホーム共通）。
// 1リクエストごとに3秒以上あけ、403/429 や画像認証の画面を検知したらブロックとして止める（回避はしない）。
const MIN_INTERVAL_MS = 3000;
const MAX_RETRIES = 2;
const BLOCK_STATUS_CODES = new Set([403, 429]);
const CAPTCHA_MARKERS = [
  'captcha',
  'px-captcha',
  'are you a human',
  'アクセスが集中',
  '自動的なアクセス',
  '不正なアクセス',
  // アットホームの画像認証画面（GeeTest）。2026-12-05 の確認で返ってきた画面の文言と初期化処理。
  'initgeetest',
  '認証にご協力ください',
];
// サイト固有の画像認証の目印。5xx の本文はこちらだけで判定する
// （「アクセスが集中」などの一般的な文言は、一時的な過負荷の画面にも出るため）。
const SITE_CAPTCHA_MARKERS = ['px-captcha', 'initgeetest', '認証にご協力ください'];

let lastRequestAt = 0;

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function throttle(): Promise<void> {
  const elapsed = Date.now() - lastRequestAt;
  if (elapsed < MIN_INTERVAL_MS) {
    await sleep(MIN_INTERVAL_MS - elapsed);
  }
}

function looksLikeCaptcha(html: string, markers: readonly string[] = CAPTCHA_MARKERS): boolean {
  const lower = html.toLowerCase();
  return markers.some((marker) => lower.includes(marker.toLowerCase()));
}

interface RawFetchResult {
  status: number;
  body: string;
}

async function rawGet(url: string, userAgent: string): Promise<RawFetchResult> {
  await throttle();
  lastRequestAt = Date.now();
  const res = await fetch(url, {
    headers: {
      'User-Agent': userAgent,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'ja,en;q=0.5',
    },
  });
  const body = await res.text();
  return { status: res.status, body };
}

async function getWithRetry(url: string, userAgent: string): Promise<FetchResult> {
  let attempt = 0;
  let lastError: string | null = null;

  while (attempt <= MAX_RETRIES) {
    try {
      const { status, body } = await rawGet(url, userAgent);

      if (BLOCK_STATUS_CODES.has(status)) {
        return { status: 'blocked', httpStatus: status, reason: `HTTP ${status}` };
      }
      // 画像認証の画面は 200 以外（アットホームでは 405）で返ることがあるため、ステータスより先に本文で判定する。
      // ここで通信エラー扱いにすると、ブロックされたまま次のエリアの取得へ進んでしまう。
      // ただし 5xx はサイト固有の目印だけで判定し、それ以外は一時的な障害としてリトライする。
      const isServerError = status >= 500 && status < 600;
      if (looksLikeCaptcha(body, isServerError ? SITE_CAPTCHA_MARKERS : CAPTCHA_MARKERS)) {
        return { status: 'blocked', httpStatus: status, reason: 'CAPTCHA/確認画面を検知' };
      }
      if (isServerError) {
        lastError = `HTTP ${status}`;
        attempt += 1;
        if (attempt <= MAX_RETRIES) continue;
        return { status: 'error', reason: `${lastError}（リトライ上限に到達）` };
      }
      if (status < 200 || status >= 300) {
        return { status: 'error', reason: `HTTP ${status}` };
      }
      return { status: 'ok', html: body };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      attempt += 1;
      if (attempt > MAX_RETRIES) {
        return { status: 'error', reason: `通信エラー（リトライ上限に到達）: ${lastError}` };
      }
    }
  }

  return { status: 'error', reason: lastError ?? '不明な通信エラー' };
}

export type FetchResult =
  | { status: 'ok'; html: string }
  | { status: 'blocked'; httpStatus?: number; reason: string }
  | { status: 'error'; reason: string };

export async function fetchPage(url: string, userAgent: string): Promise<FetchResult> {
  return getWithRetry(url, userAgent);
}

interface RobotsRule {
  pattern: string;
  regex: RegExp;
}

interface RobotsRuleSet {
  disallow: RobotsRule[];
  allow: RobotsRule[];
}

// robots.txt のパス指定を正規表現にする（* は任意の文字列、末尾の $ は終端）。
function patternToRegex(pattern: string): RegExp {
  const endsWithDollar = pattern.endsWith('$');
  const body = endsWithDollar ? pattern.slice(0, -1) : pattern;
  const escaped = body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}${endsWithDollar ? '$' : ''}`);
}

interface RobotsGroup {
  agents: string[];
  disallow: string[];
  allow: string[];
}

// User-agent: * のグループの Allow / Disallow だけを読む（このツールは特定のボット名を名乗らないため）。
function parseRobotsTxt(text: string): RobotsRuleSet {
  const lines = text.split(/\r?\n/);
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let seenDirectiveInCurrentGroup = false;

  for (const rawLine of lines) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;
    const key = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();

    if (key === 'user-agent') {
      if (!current || seenDirectiveInCurrentGroup) {
        current = { agents: [], disallow: [], allow: [] };
        groups.push(current);
        seenDirectiveInCurrentGroup = false;
      }
      current.agents.push(value);
    } else if (key === 'disallow' && current) {
      seenDirectiveInCurrentGroup = true;
      if (value) current.disallow.push(value);
    } else if (key === 'allow' && current) {
      seenDirectiveInCurrentGroup = true;
      if (value) current.allow.push(value);
    }
  }

  const disallow: RobotsRule[] = [];
  const allow: RobotsRule[] = [];
  for (const group of groups) {
    if (!group.agents.includes('*')) continue;
    for (const pattern of group.disallow) {
      disallow.push({ pattern, regex: patternToRegex(pattern) });
    }
    for (const pattern of group.allow) {
      allow.push({ pattern, regex: patternToRegex(pattern) });
    }
  }

  return { disallow, allow };
}

// 一致した規則のうち最も長いものを優先する（同じ長さなら Allow を優先）。Google などと同じ解釈。
function isPathAllowed(path: string, rules: RobotsRuleSet): boolean {
  let bestDisallow = -1;
  for (const rule of rules.disallow) {
    if (rule.regex.test(path) && rule.pattern.length > bestDisallow) {
      bestDisallow = rule.pattern.length;
    }
  }
  if (bestDisallow === -1) return true;

  let bestAllow = -1;
  for (const rule of rules.allow) {
    if (rule.regex.test(path) && rule.pattern.length > bestAllow) {
      bestAllow = rule.pattern.length;
    }
  }
  return bestAllow >= bestDisallow;
}

export type RobotsCheckResult =
  | { allowed: true }
  | { allowed: false; reason: 'unreachable' | 'disallowed'; detail: string };

// 取得を始める前に、対象のすべての一覧パスが robots.txt で禁止されていないかを確かめる。
// robots.txt を読めない場合も、ルールを確認できないため取得しない側に倒す。
export async function checkRobotsAllowed(
  baseUrl: string,
  paths: string[],
  userAgent: string
): Promise<RobotsCheckResult> {
  const robotsUrl = new URL('/robots.txt', baseUrl).toString();
  // getWithRetry は例外を投げず、失敗は status で返す。
  const result = await getWithRetry(robotsUrl, userAgent);
  if (result.status !== 'ok') {
    return { allowed: false, reason: 'unreachable', detail: result.reason };
  }

  const rules = parseRobotsTxt(result.html);
  for (const path of paths) {
    if (!isPathAllowed(path, rules)) {
      return { allowed: false, reason: 'disallowed', detail: path };
    }
  }
  return { allowed: true };
}

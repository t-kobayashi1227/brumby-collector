# SUUMO CSV出力・Supabase取り込み分離・実行UI 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SUUMO の取得結果を「回ごとの CSV と実行結果ファイル」に出力し、別の処理で Supabase の snapshots / listings に取り込めるようにする。あわせて、それらをローカルのブラウザ UI から操作できるようにする。

**Architecture:**
- 取得スクリプトは DB に書かず、`data/suumo/<run_id>/` に次を出力する
  - `listings.csv`：物件の行
  - `manifest.json`：実行結果（エリアごとの終了理由など）
  - `fetch.log`：ログ
- 取り込みは次の2段に分ける
  - TypeScript の純粋関数で取り込み計画（新規・更新・再掲載・掲載終了）を作る
  - DB 関数 `apply_suumo_import` が、1トランザクションでまとめて反映する
- Next.js の UI（127.0.0.1 のみで待ち受け）は Route Handlers を経由して次を行う
  - 取得スクリプトを別プロセスとして起動する
  - 回の一覧・取り込み・取り込み履歴を扱う

**Tech Stack:** Next.js 16.4（App Router, cacheComponents 有効）, React 19.3, TypeScript, Tailwind CSS 4, vitest 3, tsx, cheerio, @supabase/supabase-js 2

**Spec:** `docs/superpowers/specs/2026-12-05-suumo-csv-import-ui-design.md`

## Global Constraints

- 対象サイトは SUUMO のみ。対象は `lib/suumo/areas.ts` の `ALL_AREAS`（新潟県全域・36エリア）。UI でのエリア選択はしない
- アクセスのルールは現状のまま維持する。1リクエスト3秒間隔、robots.txt の確認、403/429/画像認証を検知したら停止
- 取得スクリプトは DB に書き込まない。DB への書き込みは取り込み処理だけが行う
- `run_id` の形式は `YYYYMMDD-HHmmss`（日本時間）。正規表現は `/^\d{8}-\d{6}$/`
- 出力先は `data/suumo/<run_id>/`（`listings.csv`, `manifest.json`, `fetch.log`）。`data/` は Git 管理外
- CSV は UTF-8 BOM 付き・CRLF
- `MAX_PAGES` の既定値は 100
- 掲載終了の判定は、`fully_covered` のエリアだけで、「今回の CSV に含まれない」ことを基準に行う
- 取り込みは古い順にしか行わない。同じ回は2度取り込まない
- DB の変更は `supabase/migrations/0003_rebuild_listings_with_snapshots.sql` に書く。**適用はユーザーが自分で SQL を実行する**（実装者は Supabase に直接実行しない）
- 共用プロジェクトのため、このツールのテーブル（`suumo_listings`, `suumo_snapshots`, `scrape_runs`, `scrape_run_areas`）と関数 `apply_suumo_import` 以外には触れない
- 開発サーバーは `127.0.0.1` だけで待ち受ける（`next dev -H 127.0.0.1`）
- Next.js 16 の作法は `node_modules/next/dist/docs/` に従う。cacheComponents が有効なので、ファイルや DB を読む GET の Route Handler は先頭で `await connection()`（`next/server`）を呼び、リクエスト時に実行されるようにする
- Next.js のサーバーから読み込まれるモジュール（`lib/runs/*`, `lib/import/*`, `lib/suumo/csv.ts`, `lib/suumo/snapshotCsv.ts`, `lib/suumo/stopReason.ts`）は、`lib/geocode/*` と cheerio（`lib/suumo/parse.ts`, `collect.ts`, `fetch.ts`）を実行時に import しない（型だけの `import type` は可）。geocode は `__dirname` に依存しており、Next のバンドルでは壊れるため
- コメントとユーザー向けの文言は日本語。既存コードの書き方に合わせる

### 設計書からの細かな変更点（実装で確定させたもの）

- manifest のエリアごとの件数は `rows` ではなく `row_count`、DB の `scrape_run_areas` の列も `row_count` とする（`rows` は SQL のキーワードと紛らわしいため）
- manifest の `status` に、取得中を表す `running` を追加する（取り込みの対象外）。あわせて `status_detail`（停止理由の文言）、`total_areas`（進捗表示用）、エリアごとの `succeeded` を追加する
- UI からの中止は、プロセスへのシグナルではなく `data/suumo/<run_id>/cancel` ファイルの有無で伝える。Windows では SIGTERM でハンドラーが動かないため
- `StopReason` に `cancelled` を追加する
- 同じ物件が複数エリアの一覧に出た場合は、最初に見つけたエリアの行だけを残す（snapshots の主キーが (`run_id`, `listing_id`) のため）

---

## ファイル構成

| ファイル | 種別 | 役割 |
|---|---|---|
| `lib/suumo/csv.ts` | 変更 | CSV の書き出し（列を引数で受ける汎用版）と読み込み（`parseCsv`） |
| `lib/suumo/snapshotCsv.ts` | 新規 | 取り込み用 CSV の行型 `CsvRow`、列順、CSV から行への変換 |
| `lib/suumo/toCsvRow.ts` | 新規 | `Row` にジオコーディング結果と `run_id` / `area_key` を付けて `CsvRow` にする |
| `lib/suumo/stopReason.ts` | 新規 | `StopReason` 型、正常終了・取り切りの判定用の定数、表示文言（依存なし） |
| `lib/suumo/collect.ts` | 変更 | 中止の確認（`shouldCancel`）に対応。`stopReason.ts` を再エクスポート |
| `lib/suumo/runCollection.ts` | 新規 | 全エリアを順に取得し、CSV と manifest を随時書き出す（依存は注入） |
| `lib/runs/time.ts` | 新規 | `run_id` の生成、日本時間の日付・日時の文字列 |
| `lib/runs/manifest.ts` | 新規 | manifest の型、読み書き、回全体の状態の判定、ファイル名の定数 |
| `lib/runs/paths.ts` | 新規 | `data/suumo` のパス、`run_id` からフォルダのパスを求める |
| `lib/runs/lock.ts` | 新規 | 同時実行を防ぐロックファイル |
| `lib/runs/listRuns.ts` | 新規 | 回の一覧、ログ末尾の読み込み |
| `lib/runs/startFetch.ts` | 新規 | UI から取得プロセスを起動・中止する |
| `lib/runs/apiTypes.ts` | 新規 | UI と API で共有するレスポンスの型（型のみ） |
| `lib/import/records.ts` | 新規 | `CsvRow` を DB 用の型付きレコードに変換する |
| `lib/import/validate.ts` | 新規 | 回の読み込みと検証、取り込み可否の判定 |
| `lib/import/plan.ts` | 新規 | 取り込み計画の作成（純粋関数） |
| `lib/import/apply.ts` | 新規 | DB の状態の取得、送信データの組み立て、DB 関数の呼び出し |
| `lib/db/listings.ts` | 削除 | 旧方式の upsert（取り込み処理に置き換え） |
| `scripts/fetch-niigata.ts` | 変更 | DB への書き込みをやめ、`runCollection` を呼ぶだけにする |
| `scripts/import-run.ts` | 新規 | `npm run import -- <run_id>` |
| `supabase/migrations/0003_rebuild_listings_with_snapshots.sql` | 新規 | テーブルの作り直しと DB 関数 |
| `app/api/fetch/route.ts` | 新規 | GET：取得の状態、POST：取得の開始 |
| `app/api/fetch/cancel/route.ts` | 新規 | POST：中止の要求 |
| `app/api/runs/route.ts` | 新規 | GET：回の一覧、取り込み可否、取り込み履歴 |
| `app/api/runs/[runId]/import/route.ts` | 新規 | POST：取り込み |
| `app/_components/Dashboard.tsx` | 新規 | UI 本体（クライアントコンポーネント） |
| `app/page.tsx` / `app/layout.tsx` | 変更 | UI の配置、`lang="ja"`、タイトル |
| `package.json` | 変更 | `dev` / `start` の待ち受け先、`fetch` / `import` スクリプト |
| `README.md` | 変更 | 使い方の更新 |
| `tests/*.test.ts` | 新規・変更 | 各タスクで記載 |

---

## Task 0: 作業ブランチの作成

- [ ] **Step 1: ブランチを作る**

```bash
git switch -c feature/csv-import-ui
```

- [ ] **Step 2: 既存のテストが通ることを確認する**

Run: `npm test`
Expected: すべて PASS

---

## Task 1: CSV の汎用化と取り込み用 CSV の形式

**Files:**
- Modify: `lib/suumo/csv.ts`
- Create: `lib/suumo/snapshotCsv.ts`
- Modify: `tests/csv.test.ts`
- Create: `tests/snapshot-csv.test.ts`

**Interfaces:**
- Produces:
  - `escapeCsvField(value: string): string`
  - `rowsToCsv<T>(rows: T[], columns: readonly (keyof T)[]): string`
  - `writeCsvFile<T>(filePath: string, rows: T[], columns: readonly (keyof T)[]): void`
  - `parseCsv(text: string): string[][]`
  - `interface CsvRow extends Row { run_id; area_key; chome; lat; lng; geo_precision }`（値はすべて string）
  - `SNAPSHOT_CSV_COLUMNS: readonly (keyof CsvRow)[]`
  - `csvToRows(text: string): { ok: true; rows: CsvRow[] } | { ok: false; error: string }`

- [ ] **Step 1: 既存の CSV テストを新しいシグネチャに合わせ、`parseCsv` のテストを追加する**

`tests/csv.test.ts` の import 行を次に置き換える。

```ts
import { escapeCsvField, parseCsv, rowsToCsv, writeCsvFile } from '../lib/suumo/csv';
import { CSV_COLUMNS, type Row } from '../lib/suumo/parse';
```

ファイル内の `rowsToCsv([` をすべて `rowsToCsv(` に変え、第2引数に `CSV_COLUMNS` を渡す。

- `rowsToCsv([makeRow()])` → `rowsToCsv([makeRow()], CSV_COLUMNS)`
- `rowsToCsv([])` → `rowsToCsv([], CSV_COLUMNS)`
- `writeCsvFile(filePath, [makeRow()])` → `writeCsvFile(filePath, [makeRow()], CSV_COLUMNS)`
- 他の `rowsToCsv([...])` も同様

ファイル末尾に次を追加する。

```ts
describe('parseCsv', () => {
  it('BOMとCRLFを扱い、行と列に分ける', () => {
    expect(parseCsv('﻿a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('引用符で囲まれたカンマ・改行・二重引用符を復元する', () => {
    expect(parseCsv('a,b\r\n"x,y","1\n2""3"\r\n')).toEqual([
      ['a', 'b'],
      ['x,y', '1\n2"3'],
    ]);
  });

  it('空の項目を空文字として保持する', () => {
    expect(parseCsv('a,b,c\r\n,,\r\n')).toEqual([
      ['a', 'b', 'c'],
      ['', '', ''],
    ]);
  });

  it('末尾に改行がなくても最後の行を読む', () => {
    expect(parseCsv('a\r\n1')).toEqual([['a'], ['1']]);
  });

  it('rowsToCsvの出力を読み戻すと元の値になる', () => {
    const row = makeRow({ address_raw: '新潟市中央区東大通1丁目1-1、2号棟\n（角地）' });
    const parsed = parseCsv(rowsToCsv([row], CSV_COLUMNS));
    expect(parsed[0]).toEqual([...CSV_COLUMNS]);
    expect(parsed[1][CSV_COLUMNS.indexOf('address_raw')]).toBe(row.address_raw);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run tests/csv.test.ts`
Expected: FAIL（`parseCsv` が無い／`rowsToCsv` の引数の数が違う）

- [ ] **Step 3: `lib/suumo/csv.ts` を置き換える**

```ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const BOM = '﻿';
const LINE_ENDING = '\r\n';

export function escapeCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

// 行の型ごとに列順が違う（解析結果の Row と取り込み用の CsvRow）ため、列は呼び出し側が渡す。
export function rowsToCsv<T>(rows: T[], columns: readonly (keyof T)[]): string {
  const header = columns.map(String).join(',');
  const lines = rows.map((row) =>
    columns
      .map((col) => {
        const value = row[col];
        return escapeCsvField(typeof value === 'string' ? value : '');
      })
      .join(',')
  );
  return [header, ...lines].join(LINE_ENDING) + LINE_ENDING;
}

export function writeCsvFile<T>(filePath: string, rows: T[], columns: readonly (keyof T)[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, BOM + rowsToCsv(rows, columns), 'utf8');
}

// RFC 4180 形式（引用符で囲まれたカンマ・改行・"" を含む）を読む。BOM は読み飛ばす。
export function parseCsv(text: string): string[][] {
  const src = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const endRow = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = '';
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && src[i + 1] === '\n') {
      endRow();
      i += 1;
    } else if (ch === '\n') {
      endRow();
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}
```

- [ ] **Step 4: CSV テストの成功を確認する**

Run: `npx vitest run tests/csv.test.ts`
Expected: PASS

- [ ] **Step 5: `tests/snapshot-csv.test.ts` を書く**

```ts
import { describe, expect, it } from 'vitest';
import { rowsToCsv } from '../lib/suumo/csv';
import { csvToRows, SNAPSHOT_CSV_COLUMNS, type CsvRow } from '../lib/suumo/snapshotCsv';

function makeCsvRow(overrides: Partial<CsvRow> = {}): CsvRow {
  return {
    run_id: '20261205-143012',
    area_key: 'niigatashichuo',
    fetched_on: '2026-12-05',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/chukoikkodate/niigata/sc_niigatashichuo/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '東大通',
    chome: '東大通1丁目',
    address_raw: '新潟市中央区東大通1丁目1-1',
    price_man: '2480',
    land_area_m2: '150.5',
    building_area_m2: '98.2',
    layout: '4LDK',
    layout_rooms: '4',
    layout_type: 'LDK',
    layout_storage: '0',
    built_ym: '1998-05',
    station_raw: 'JR信越本線「新潟」徒歩15分',
    walk_minutes: '15',
    lat: '37.9',
    lng: '139.06',
    geo_precision: 'chome',
    ...overrides,
  };
}

describe('SNAPSHOT_CSV_COLUMNS', () => {
  it('run_idとarea_keyを先頭に持つ', () => {
    expect(SNAPSHOT_CSV_COLUMNS.slice(0, 2)).toEqual(['run_id', 'area_key']);
  });

  it('列名に重複がない', () => {
    expect(new Set(SNAPSHOT_CSV_COLUMNS).size).toBe(SNAPSHOT_CSV_COLUMNS.length);
  });
});

describe('csvToRows', () => {
  it('書き出したCSVを読み戻せる', () => {
    const rows = [makeCsvRow(), makeCsvRow({ listing_id: '1002', price_man: '' })];
    const result = csvToRows(rowsToCsv(rows, SNAPSHOT_CSV_COLUMNS));
    expect(result).toEqual({ ok: true, rows });
  });

  it('ヘッダーが想定と違えばエラーにする', () => {
    const result = csvToRows('listing_id,price_man\r\n1001,2480\r\n');
    expect(result.ok).toBe(false);
  });

  it('列数が足りない行があればエラーにする', () => {
    const header = SNAPSHOT_CSV_COLUMNS.join(',');
    const result = csvToRows(`${header}\r\n20261205-143012,niigatashichuo\r\n`);
    expect(result).toEqual({ ok: false, error: '2行目の列数が想定と違います' });
  });

  it('空のテキストはエラーにする', () => {
    expect(csvToRows('').ok).toBe(false);
  });
});
```

- [ ] **Step 6: 失敗を確認する**

Run: `npx vitest run tests/snapshot-csv.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 7: `lib/suumo/snapshotCsv.ts` を作る**

```ts
import { parseCsv } from './csv';
import type { Row } from './parse';

// 取り込み用 CSV の1行。解析結果の Row に、どの回・どのエリアで見つかったかと、
// 取得時に計算したジオコーディング結果を加えたもの。値はすべて CSV 上の文字列（欠損は空文字）。
export interface CsvRow extends Row {
  run_id: string;
  area_key: string;
  chome: string;
  lat: string;
  lng: string;
  geo_precision: string;
}

export const SNAPSHOT_CSV_COLUMNS: readonly (keyof CsvRow)[] = [
  'run_id',
  'area_key',
  'fetched_on',
  'listing_id',
  'listing_url',
  'city',
  'ward',
  'town',
  'chome',
  'address_raw',
  'price_man',
  'land_area_m2',
  'building_area_m2',
  'layout',
  'layout_rooms',
  'layout_type',
  'layout_storage',
  'built_ym',
  'station_raw',
  'walk_minutes',
  'lat',
  'lng',
  'geo_precision',
];

export type CsvToRowsResult = { ok: true; rows: CsvRow[] } | { ok: false; error: string };

export function csvToRows(text: string): CsvToRowsResult {
  const table = parseCsv(text);
  if (table.length === 0) return { ok: false, error: 'CSVが空です' };

  const [header, ...body] = table;
  if (header.join(',') !== SNAPSHOT_CSV_COLUMNS.join(',')) {
    return { ok: false, error: `CSVの列が想定と違います: ${header.join(',')}` };
  }

  const rows: CsvRow[] = [];
  for (const [index, fields] of body.entries()) {
    if (fields.length !== header.length) {
      return { ok: false, error: `${index + 2}行目の列数が想定と違います` };
    }
    const row: Record<string, string> = {};
    header.forEach((col, j) => {
      row[col] = fields[j];
    });
    rows.push(row as unknown as CsvRow);
  }
  return { ok: true, rows };
}
```

- [ ] **Step 8: 成功を確認する**

Run: `npx vitest run tests/csv.test.ts tests/snapshot-csv.test.ts`
Expected: PASS

注意：この時点では `scripts/fetch-niigata.ts` が旧シグネチャの `writeCsvFile` を呼んでいるため、型チェックは通らない。Task 4 で置き換える。

- [ ] **Step 9: コミット**

```bash
git add lib/suumo/csv.ts lib/suumo/snapshotCsv.ts tests/csv.test.ts tests/snapshot-csv.test.ts
git commit -m "feat: 取り込み用CSV形式と汎用CSV読み書きを追加"
```

---

## Task 2: run_id・日本時間の文字列と、CSV 行への変換

**Files:**
- Create: `lib/runs/time.ts`
- Create: `lib/suumo/toCsvRow.ts`
- Create: `tests/run-time.test.ts`
- Create: `tests/to-csv-row.test.ts`

**Interfaces:**
- Consumes: `CsvRow`（Task 1）、`geocodeAddress`, `GeocodeResult`（`lib/geocode/townPoints.ts` 既存）、`Row`（`lib/suumo/parse.ts` 既存）
- Produces:
  - `RUN_ID_PATTERN: RegExp`
  - `makeRunId(date: Date): string`
  - `jstDateString(date: Date): string`（`YYYY-MM-DD`）
  - `jstIsoString(date: Date): string`（`YYYY-MM-DDTHH:mm:ss+09:00`）
  - `toCsvRow(row: Row, runId: string, areaKey: string, geocode?: GeocodeFn): CsvRow`

- [ ] **Step 1: `tests/run-time.test.ts` を書く**

```ts
import { describe, expect, it } from 'vitest';
import { jstDateString, jstIsoString, makeRunId, RUN_ID_PATTERN } from '../lib/runs/time';

describe('makeRunId', () => {
  it('日本時間のYYYYMMDD-HHmmssを返す', () => {
    expect(makeRunId(new Date('2026-12-05T05:30:12Z'))).toBe('20261205-143012');
  });

  it('UTCの日付をまたぐ時刻でも日本時間の日付になる', () => {
    expect(makeRunId(new Date('2026-12-05T15:00:00Z'))).toBe('20261206-000000');
  });

  it('RUN_ID_PATTERNに一致する', () => {
    expect(RUN_ID_PATTERN.test(makeRunId(new Date()))).toBe(true);
    expect(RUN_ID_PATTERN.test('../etc')).toBe(false);
  });
});

describe('jstDateString / jstIsoString', () => {
  it('日本時間の日付と日時を返す', () => {
    const d = new Date('2026-12-05T15:04:05Z');
    expect(jstDateString(d)).toBe('2026-12-06');
    expect(jstIsoString(d)).toBe('2026-12-06T00:04:05+09:00');
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run tests/run-time.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: `lib/runs/time.ts` を作る**

```ts
export const RUN_ID_PATTERN = /^\d{8}-\d{6}$/;

interface JstParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
}

function jstParts(date: Date): JstParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

export function makeRunId(date: Date): string {
  const p = jstParts(date);
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`;
}

export function jstDateString(date: Date): string {
  const p = jstParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

export function jstIsoString(date: Date): string {
  const p = jstParts(date);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+09:00`;
}
```

- [ ] **Step 4: 成功を確認する**

Run: `npx vitest run tests/run-time.test.ts`
Expected: PASS

- [ ] **Step 5: `tests/to-csv-row.test.ts` を書く**

```ts
import { describe, expect, it } from 'vitest';
import type { Row } from '../lib/suumo/parse';
import { toCsvRow } from '../lib/suumo/toCsvRow';

function baseRow(overrides: Partial<Row> = {}): Row {
  return {
    fetched_on: '2026-12-05',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/chukoikkodate/niigata/sc_niigatashichuo/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '',
    address_raw: '新潟市中央区東大通１丁目1-1',
    price_man: '2480',
    land_area_m2: '150.5',
    building_area_m2: '98.2',
    layout: '4LDK',
    built_ym: '1998-05',
    station_raw: 'JR信越本線「新潟」徒歩15分',
    layout_rooms: '4',
    layout_type: 'LDK',
    layout_storage: '0',
    walk_minutes: '15',
    ...overrides,
  };
}

describe('toCsvRow', () => {
  it('ジオコーディング結果とrun_id・area_keyを付ける', () => {
    const row = toCsvRow(baseRow(), '20261205-143012', 'niigatashichuo', () => ({
      lat: 37.91,
      lng: 139.06,
      precision: 'chome',
      town: '東大通',
      chome: '東大通1丁目',
    }));
    expect(row.run_id).toBe('20261205-143012');
    expect(row.area_key).toBe('niigatashichuo');
    expect(row.town).toBe('東大通');
    expect(row.chome).toBe('東大通1丁目');
    expect(row.lat).toBe('37.91');
    expect(row.lng).toBe('139.06');
    expect(row.geo_precision).toBe('chome');
    expect(row.price_man).toBe('2480');
  });

  it('町名を解決できなければ解析時のtownを残す', () => {
    const row = toCsvRow(baseRow({ town: '東大通' }), '20261205-143012', 'niigatashichuo', () => ({
      lat: 37.9,
      lng: 139.0,
      precision: 'ward',
      town: null,
      chome: null,
    }));
    expect(row.town).toBe('東大通');
    expect(row.chome).toBe('');
    expect(row.geo_precision).toBe('ward');
  });

  it('座標が求まらなければ位置の列は空文字', () => {
    const row = toCsvRow(baseRow(), '20261205-143012', 'niigatashichuo', () => null);
    expect(row.lat).toBe('');
    expect(row.lng).toBe('');
    expect(row.geo_precision).toBe('');
  });

  it('ジオコーダーには住所・市・区を渡す', () => {
    const calls: unknown[][] = [];
    toCsvRow(baseRow({ address_raw: '' }), '20261205-143012', 'niigatashichuo', (...args) => {
      calls.push(args);
      return null;
    });
    expect(calls[0]).toEqual([null, '新潟市', '中央区']);
  });
});
```

- [ ] **Step 6: 失敗を確認する**

Run: `npx vitest run tests/to-csv-row.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 7: `lib/suumo/toCsvRow.ts` を作る**

```ts
import { geocodeAddress, type GeocodeResult } from '../geocode/townPoints';
import type { Row } from './parse';
import type { CsvRow } from './snapshotCsv';

export type GeocodeFn = (addressRaw: string | null, city: string, ward: string) => GeocodeResult | null;

// 取得時点でジオコーディングまで済ませ、CSV だけで中身が完結するようにする。
// town は、住所と位置参照情報の突き合わせで解決できればそれを優先する（ver1.0.0 の取り込み時と同じ方針）。
export function toCsvRow(
  row: Row,
  runId: string,
  areaKey: string,
  geocode: GeocodeFn = (a, c, w) => geocodeAddress(a, c, w)
): CsvRow {
  const geo = geocode(row.address_raw || null, row.city, row.ward);
  return {
    ...row,
    run_id: runId,
    area_key: areaKey,
    town: geo?.town ?? row.town,
    chome: geo?.chome ?? '',
    lat: geo ? String(geo.lat) : '',
    lng: geo ? String(geo.lng) : '',
    geo_precision: geo?.precision ?? '',
  };
}
```

- [ ] **Step 8: 成功を確認する**

Run: `npx vitest run tests/run-time.test.ts tests/to-csv-row.test.ts`
Expected: PASS

- [ ] **Step 9: コミット**

```bash
git add lib/runs/time.ts lib/suumo/toCsvRow.ts tests/run-time.test.ts tests/to-csv-row.test.ts
git commit -m "feat: run_idの生成とCSV行へのジオコーディング付与を追加"
```

---

## Task 3: 終了理由の切り出しと manifest

**Files:**
- Create: `lib/suumo/stopReason.ts`
- Modify: `lib/suumo/collect.ts`
- Create: `lib/runs/manifest.ts`
- Create: `tests/manifest.test.ts`

**Interfaces:**
- Consumes: `RUN_ID_PATTERN`（Task 2）
- Produces:
  - `lib/suumo/stopReason.ts`:
    - `type StopReason = 'max_pages_reached' | 'last_page_reached' | 'no_results' | 'blocked' | 'fetch_error' | 'parse_unrecognized' | 'cancelled'`
    - `NORMAL_STOP_REASONS`, `FULLY_COVERED_STOP_REASONS`
    - `formatStopReason(reason: StopReason, detail?: string | null): string`
  - `collectArea(area, userAgent, maxPages, shouldCancel?: () => boolean): Promise<AreaRunSummary>`
  - `lib/runs/manifest.ts`:
    - 型 `RunStatus`, `AreaResult`, `Manifest`
    - 定数 `MANIFEST_FILE`, `CSV_FILE`, `LOG_FILE`, `CANCEL_FILE`
    - `writeManifest(runDir: string, manifest: Manifest): void`
    - `readManifest(runDir: string): { ok: true; manifest: Manifest } | { ok: false; error: string }`
    - `decideRunStatus(areas: AreaResult[], aborted: boolean): Exclude<RunStatus, 'running'>`

- [ ] **Step 1: `lib/suumo/stopReason.ts` を作る**

`collect.ts` にあった定義を移し、`cancelled` と表示文言を加える。cheerio などに依存しないため、UI からも import できる。

```ts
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
```

- [ ] **Step 2: `lib/suumo/collect.ts` を変更する**

ファイル先頭から `FULLY_COVERED_STOP_REASONS` の定義の終わりまで（import 3行と、`StopReason` / `NORMAL_STOP_REASONS` / `FULLY_COVERED_STOP_REASONS` の定義）を、次に置き換える。

```ts
import { fetchPage } from './fetch';
import { parseListingPage, type RawListingItem } from './parse';
import { BASE_URL, type AreaConfig } from './areas';
import type { StopReason } from './stopReason';

export {
  FULLY_COVERED_STOP_REASONS,
  NORMAL_STOP_REASONS,
  formatStopReason,
  type StopReason,
} from './stopReason';
```

`collectArea` のシグネチャと、ループの先頭を次のように変える。

```ts
export async function collectArea(
  area: AreaConfig,
  userAgent: string,
  maxPages: number,
  shouldCancel: () => boolean = () => false
): Promise<AreaRunSummary> {
```

```ts
  for (let page = 1; page <= maxPages; page += 1) {
    // UI からの中止はページ単位で確認する（1エリアが数分かかるため、エリア単位では遅い）。
    if (shouldCancel()) {
      stopReason = 'cancelled';
      break;
    }
    const url = pageUrl(area.listPath, page);
```

- [ ] **Step 3: 既存テストが通ることを確認する**

Run: `npx vitest run tests/parse.test.ts`
Expected: PASS

- [ ] **Step 4: `tests/manifest.test.ts` を書く**

```ts
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decideRunStatus,
  MANIFEST_FILE,
  readManifest,
  writeManifest,
  type AreaResult,
  type Manifest,
} from '../lib/runs/manifest';

export function makeArea(overrides: Partial<AreaResult> = {}): AreaResult {
  return {
    area_key: 'niigatashichuo',
    targets: [{ city: '新潟市', ward: '中央区' }],
    pages_fetched: 3,
    stop_reason: 'last_page_reached',
    stop_detail: null,
    succeeded: true,
    fully_covered: true,
    row_count: 50,
    duplicates: 0,
    skipped_no_id: 0,
    skipped_no_data: 0,
    excluded_area: 0,
    ...overrides,
  };
}

export function makeManifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: '20261205-143012',
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: '2026-12-05T15:02:40+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 50,
    total_areas: 1,
    areas: [makeArea()],
    ...overrides,
  };
}

let tmpDir: string | null = null;
afterEach(() => {
  if (tmpDir && existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = null;
});

describe('writeManifest / readManifest', () => {
  it('書いた内容を読み戻せる', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    const manifest = makeManifest();
    writeManifest(tmpDir, manifest);
    expect(readManifest(tmpDir)).toEqual({ ok: true, manifest });
  });

  it('ファイルが無ければエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    expect(readManifest(tmpDir).ok).toBe(false);
  });

  it('JSONとして壊れていればエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    writeFileSync(join(tmpDir, MANIFEST_FILE), '{', 'utf8');
    expect(readManifest(tmpDir).ok).toBe(false);
  });

  it('schema_versionが対応外ならエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    writeFileSync(join(tmpDir, MANIFEST_FILE), JSON.stringify({ ...makeManifest(), schema_version: 2 }), 'utf8');
    const result = readManifest(tmpDir);
    expect(result).toEqual({ ok: false, error: '対応していないmanifestの形式です（schema_version: 2）' });
  });

  it('run_idの形式が不正ならエラー', () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'manifest-test-'));
    writeFileSync(join(tmpDir, MANIFEST_FILE), JSON.stringify(makeManifest({ run_id: 'x' })), 'utf8');
    expect(readManifest(tmpDir).ok).toBe(false);
  });
});

describe('decideRunStatus', () => {
  it('中断されていればaborted', () => {
    expect(decideRunStatus([makeArea()], true)).toBe('aborted');
  });

  it('失敗したエリアがあればpartial', () => {
    expect(decideRunStatus([makeArea(), makeArea({ succeeded: false })], false)).toBe('partial');
  });

  it('すべて成功ならcompleted（上限到達で取り切れていなくても）', () => {
    expect(decideRunStatus([makeArea({ stop_reason: 'max_pages_reached', fully_covered: false })], false)).toBe(
      'completed'
    );
  });
});
```

- [ ] **Step 5: 失敗を確認する**

Run: `npx vitest run tests/manifest.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 6: `lib/runs/manifest.ts` を作る**

```ts
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StopReason } from '../suumo/stopReason';
import { RUN_ID_PATTERN } from './time';

export const MANIFEST_FILE = 'manifest.json';
export const CSV_FILE = 'listings.csv';
export const LOG_FILE = 'fetch.log';
export const CANCEL_FILE = 'cancel';

export type RunStatus = 'running' | 'completed' | 'partial' | 'aborted';

export interface AreaResult {
  area_key: string;
  targets: { city: string; ward: string }[];
  pages_fetched: number;
  stop_reason: StopReason;
  stop_detail: string | null;
  // 正常に終了したか（上限到達を含む）。回全体の completed / partial の判定に使う。
  succeeded: boolean;
  // 最後のページまで取り切れたか。掲載終了の判定はこれが真のエリアだけで行う。
  fully_covered: boolean;
  row_count: number;
  duplicates: number;
  skipped_no_id: number;
  skipped_no_data: number;
  excluded_area: number;
}

export interface Manifest {
  schema_version: 1;
  site: 'suumo';
  run_id: string;
  fetched_on: string;
  started_at: string;
  finished_at: string | null;
  status: RunStatus;
  status_detail: string | null;
  max_pages: number;
  csv_rows: number;
  total_areas: number;
  areas: AreaResult[];
}

// UI が取得中に読みに来るため、一時ファイルに書いてから置き換え、書きかけを読まれないようにする。
export function writeManifest(runDir: string, manifest: Manifest): void {
  const target = join(runDir, MANIFEST_FILE);
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8');
  renameSync(tmp, target);
}

export type ReadManifestResult = { ok: true; manifest: Manifest } | { ok: false; error: string };

export function readManifest(runDir: string): ReadManifestResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(runDir, MANIFEST_FILE), 'utf8'));
  } catch (err) {
    return { ok: false, error: `manifestを読めません: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return { ok: false, error: 'manifestの形式が不正です' };
  }
  const m = parsed as Partial<Manifest>;
  if (m.schema_version !== 1) {
    return { ok: false, error: `対応していないmanifestの形式です（schema_version: ${String(m.schema_version)}）` };
  }
  if (m.site !== 'suumo' || typeof m.run_id !== 'string' || !RUN_ID_PATTERN.test(m.run_id)) {
    return { ok: false, error: 'manifestのsiteまたはrun_idが不正です' };
  }
  if (!Array.isArray(m.areas) || typeof m.csv_rows !== 'number' || typeof m.started_at !== 'string') {
    return { ok: false, error: 'manifestの項目が不足しています' };
  }
  return { ok: true, manifest: m as Manifest };
}

export function decideRunStatus(areas: AreaResult[], aborted: boolean): Exclude<RunStatus, 'running'> {
  if (aborted) return 'aborted';
  if (areas.some((a) => !a.succeeded)) return 'partial';
  return 'completed';
}
```

- [ ] **Step 7: 成功を確認する**

Run: `npx vitest run tests/manifest.test.ts tests/parse.test.ts`
Expected: PASS

- [ ] **Step 8: コミット**

```bash
git add lib/suumo/stopReason.ts lib/suumo/collect.ts lib/runs/manifest.ts tests/manifest.test.ts
git commit -m "feat: manifestの読み書きと中止対応のcollectAreaを追加"
```

---

## Task 4: 全エリアの取得処理（runCollection）と取得スクリプトの置き換え

**Files:**
- Create: `lib/suumo/runCollection.ts`
- Create: `lib/runs/paths.ts`
- Create: `lib/runs/lock.ts`
- Modify: `scripts/fetch-niigata.ts`（全面置き換え）
- Modify: `package.json`
- Create: `tests/run-collection.test.ts`
- Create: `tests/lock.test.ts`

**Interfaces:**
- Consumes:
  - `buildRow`, `dedupeByListingId`, `Row`, `RawListingItem`（parse.ts 既存）
  - `AreaConfig`（areas.ts 既存）、`AreaRunSummary`（collect.ts 既存）、`RobotsCheckResult`（fetch.ts 既存）
  - `writeCsvFile`、`SNAPSHOT_CSV_COLUMNS`、`CsvRow`（Task 1）
  - `jstDateString`, `jstIsoString`, `makeRunId`, `RUN_ID_PATTERN`（Task 2）
  - manifest 関連（Task 3）
- Produces:
  - `runCollection(opts: RunCollectionOptions, deps: RunCollectionDeps): Promise<Manifest>`
  - `SUUMO_DATA_DIR: string`, `runDirOf(runId: string): string`
  - `interface LockInfo { pid: number; run_id: string; started_at: string }`
  - `readLock(dataDir)`, `writeLock(dataDir, info)`, `clearLock(dataDir, runId)`, `isProcessAlive(pid)`, `getActiveLock(dataDir, isAlive?)`

- [ ] **Step 1: `tests/run-collection.test.ts` を書く**

```ts
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AreaConfig } from '../lib/suumo/areas';
import type { AreaRunSummary } from '../lib/suumo/collect';
import type { RawListingItem } from '../lib/suumo/parse';
import { runCollection, type RunCollectionDeps } from '../lib/suumo/runCollection';
import { toCsvRow } from '../lib/suumo/toCsvRow';
import { csvToRows } from '../lib/suumo/snapshotCsv';
import { CANCEL_FILE, CSV_FILE, readManifest } from '../lib/runs/manifest';

const CHUO: AreaConfig = {
  key: 'niigatashichuo',
  listPath: '/chukoikkodate/niigata/sc_niigatashichuo/',
  targets: [{ city: '新潟市', ward: '中央区' }],
};
const KITA: AreaConfig = {
  key: 'niigatashikita',
  listPath: '/chukoikkodate/niigata/sc_niigatashikita/',
  targets: [{ city: '新潟市', ward: '北区' }],
};

function item(id: string, address: string): RawListingItem {
  return {
    listingId: id,
    listingUrl: `https://suumo.jp/x/nc_${id}/`,
    addressRaw: address,
    priceText: '2480万円',
    landAreaText: '150.5m2',
    buildingAreaText: '98.2m2',
    layoutText: '4LDK',
    builtText: '1998年5月',
    stationText: 'JR信越本線「新潟」徒歩15分',
  };
}

function summary(area: AreaConfig, overrides: Partial<AreaRunSummary> = {}): AreaRunSummary {
  return {
    area,
    pagesFetched: 1,
    stopReason: 'last_page_reached',
    rawItems: [],
    sawNoResults: false,
    ...overrides,
  };
}

let runDir: string;
afterEach(() => {
  if (runDir && existsSync(runDir)) rmSync(runDir, { recursive: true, force: true });
});

function setup(collect: RunCollectionDeps['collectArea'], robotsAllowed = true) {
  runDir = mkdtempSync(join(tmpdir(), 'run-collection-test-'));
  const deps: RunCollectionDeps = {
    checkRobots: vi.fn(async () =>
      robotsAllowed ? { allowed: true as const } : { allowed: false as const, reason: 'disallowed' as const, detail: '/x' }
    ),
    collectArea: vi.fn(collect),
    toCsvRow: (row, runId, areaKey) => toCsvRow(row, runId, areaKey, () => null),
    now: () => new Date('2026-12-05T06:00:00Z'),
    log: () => {},
  };
  const opts = {
    runId: '20261205-143012',
    runDir,
    areas: [CHUO, KITA],
    maxPages: 100,
    startedAt: new Date('2026-12-05T05:30:12Z'),
  };
  return { deps, opts };
}

function readCsv() {
  const result = csvToRows(readFileSync(join(runDir, CSV_FILE), 'utf8'));
  if (!result.ok) throw new Error(result.error);
  return result.rows;
}

describe('runCollection', () => {
  it('全エリアを取得してCSVとmanifestを書き出す', async () => {
    const { deps, opts } = setup(async (area) =>
      area.key === CHUO.key
        ? summary(area, { rawItems: [item('1', '新潟市中央区東大通1丁目'), item('2', '新潟市中央区古町通')] })
        : summary(area, { rawItems: [item('3', '新潟市北区松浜')] })
    );
    const manifest = await runCollection(opts, deps);

    expect(manifest.status).toBe('completed');
    expect(manifest.fetched_on).toBe('2026-12-05');
    expect(manifest.started_at).toBe('2026-12-05T14:30:12+09:00');
    expect(manifest.finished_at).toBe('2026-12-05T15:00:00+09:00');
    expect(manifest.csv_rows).toBe(3);
    expect(manifest.areas.map((a) => [a.area_key, a.row_count, a.fully_covered])).toEqual([
      ['niigatashichuo', 2, true],
      ['niigatashikita', 1, true],
    ]);
    expect(readManifest(runDir)).toEqual({ ok: true, manifest });

    const rows = readCsv();
    expect(rows.map((r) => [r.listing_id, r.area_key, r.run_id])).toEqual([
      ['1', 'niigatashichuo', '20261205-143012'],
      ['2', 'niigatashichuo', '20261205-143012'],
      ['3', 'niigatashikita', '20261205-143012'],
    ]);
  });

  it('robots.txtで禁止されていれば取得せずabortedにする', async () => {
    const { deps, opts } = setup(async (area) => summary(area), false);
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(manifest.status_detail).toContain('robots.txt');
    expect(deps.collectArea).not.toHaveBeenCalled();
    expect(readCsv()).toEqual([]);
  });

  it('ブロックを検知したら残りのエリアを取得せずabortedにする（取れた分は残す）', async () => {
    const { deps, opts } = setup(async (area) =>
      summary(area, { stopReason: 'blocked', stopDetail: 'HTTP 403', rawItems: [item('1', '新潟市中央区東大通1丁目')] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(deps.collectArea).toHaveBeenCalledTimes(1);
    expect(manifest.areas[0]).toMatchObject({ succeeded: false, fully_covered: false, row_count: 1 });
    expect(readCsv()).toHaveLength(1);
  });

  it('通信エラーのエリアがあっても次へ進みpartialにする', async () => {
    const { deps, opts } = setup(async (area) =>
      area.key === CHUO.key
        ? summary(area, { stopReason: 'fetch_error', stopDetail: 'HTTP 500' })
        : summary(area, { rawItems: [item('3', '新潟市北区松浜')] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('partial');
    expect(manifest.areas).toHaveLength(2);
    expect(manifest.areas[0].fully_covered).toBe(false);
  });

  it('上限到達のエリアはcompletedだがfully_coveredにしない', async () => {
    const { deps, opts } = setup(async (area) =>
      summary(area, { stopReason: 'max_pages_reached', rawItems: [item(area.key, `新潟市${area.targets[0].ward}x`)] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('completed');
    expect(manifest.areas.every((a) => a.succeeded && !a.fully_covered)).toBe(true);
  });

  it('物件はあるのに有効な行が0件のエリアは失敗扱い', async () => {
    const { deps, opts } = setup(async (area) =>
      area.key === CHUO.key
        ? summary(area, { rawItems: [item('9', '長岡市どこか')] })
        : summary(area, { rawItems: [item('3', '新潟市北区松浜')] })
    );
    const manifest = await runCollection(opts, deps);
    expect(manifest.areas[0]).toMatchObject({ succeeded: false, fully_covered: false, excluded_area: 1 });
    expect(manifest.status).toBe('partial');
  });

  it('cancelファイルがあれば次のエリアに進まずabortedにする', async () => {
    const { deps, opts } = setup(async (area) => {
      writeFileSync(join(runDir, CANCEL_FILE), '');
      return summary(area, { rawItems: [item('1', '新潟市中央区東大通1丁目')] });
    });
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(deps.collectArea).toHaveBeenCalledTimes(1);
    expect(manifest.csv_rows).toBe(1);
  });

  it('collectAreaにcancelファイルを確認する関数を渡す', async () => {
    const { deps, opts } = setup(async (area, shouldCancel) => {
      expect(shouldCancel()).toBe(false);
      writeFileSync(join(runDir, CANCEL_FILE), '');
      expect(shouldCancel()).toBe(true);
      return summary(area, { stopReason: 'cancelled' });
    });
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
  });

  it('複数エリアに同じ物件が出たら最初のエリアの行だけ残す', async () => {
    const { deps, opts } = setup(async (area) =>
      summary(area, {
        rawItems: [item('1', `新潟市${area.targets[0].ward}x`)],
      })
    );
    const manifest = await runCollection(opts, deps);
    expect(readCsv().map((r) => r.area_key)).toEqual(['niigatashichuo']);
    expect(manifest.areas[1]).toMatchObject({ row_count: 0, duplicates: 1, succeeded: true });
  });

  it('予期しない例外でもabortedとしてmanifestを書き出す', async () => {
    const { deps, opts } = setup(async () => {
      throw new Error('boom');
    });
    const manifest = await runCollection(opts, deps);
    expect(manifest.status).toBe('aborted');
    expect(manifest.status_detail).toContain('boom');
    expect(readManifest(runDir).ok).toBe(true);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run tests/run-collection.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: `lib/suumo/runCollection.ts` を作る**

```ts
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AreaConfig } from './areas';
import type { AreaRunSummary } from './collect';
import type { RobotsCheckResult } from './fetch';
import { buildRow, dedupeByListingId, type Row } from './parse';
import { writeCsvFile } from './csv';
import { SNAPSHOT_CSV_COLUMNS, type CsvRow } from './snapshotCsv';
import { FULLY_COVERED_STOP_REASONS, NORMAL_STOP_REASONS, formatStopReason } from './stopReason';
import {
  CANCEL_FILE,
  CSV_FILE,
  decideRunStatus,
  writeManifest,
  type AreaResult,
  type Manifest,
} from '../runs/manifest';
import { jstDateString, jstIsoString } from '../runs/time';

export interface RunCollectionOptions {
  runId: string;
  runDir: string;
  areas: AreaConfig[];
  maxPages: number;
  startedAt: Date;
}

// 通信・ジオコーディング・時刻は注入し、テストでは偽物に差し替える。
export interface RunCollectionDeps {
  checkRobots: (paths: string[]) => Promise<RobotsCheckResult>;
  collectArea: (area: AreaConfig, shouldCancel: () => boolean) => Promise<AreaRunSummary>;
  toCsvRow: (row: Row, runId: string, areaKey: string) => CsvRow;
  now: () => Date;
  log: (line: string) => void;
}

const CANCELLED_DETAIL = '中止が要求されたため停止しました';

function summarizeArea(
  summary: AreaRunSummary,
  runId: string,
  fetchedOn: string,
  seenIds: Set<string>,
  toRow: RunCollectionDeps['toCsvRow']
): { result: AreaResult; rows: CsvRow[] } {
  const dedup = dedupeByListingId(summary.rawItems);
  let duplicates = dedup.duplicateCount;
  let skippedNoId = 0;
  let skippedNoData = 0;
  let excludedArea = 0;
  let validCount = 0;
  const rows: CsvRow[] = [];

  for (const item of dedup.items) {
    const built = buildRow(item, { fetchedOn, targets: summary.area.targets });
    if (built.status === 'ok') {
      validCount += 1;
      // snapshots の主キーが (run_id, listing_id) なので、別エリアで既に出た物件は残さない。
      if (seenIds.has(built.row.listing_id)) {
        duplicates += 1;
        continue;
      }
      seenIds.add(built.row.listing_id);
      rows.push(toRow(built.row, runId, summary.area.key));
    } else if (built.status === 'skip_no_id') {
      skippedNoId += 1;
    } else if (built.status === 'skip_no_data') {
      skippedNoData += 1;
    } else if (built.status === 'exclude_area') {
      excludedArea += 1;
    }
  }

  // 他エリアとの重複で行が0件になった場合は、構造の変化ではないので失敗扱いにしない。
  const zeroValidDespiteListings = summary.rawItems.length > 0 && validCount === 0 && !summary.sawNoResults;

  return {
    result: {
      area_key: summary.area.key,
      targets: summary.area.targets,
      pages_fetched: summary.pagesFetched,
      stop_reason: summary.stopReason,
      stop_detail: summary.stopDetail ?? null,
      succeeded: NORMAL_STOP_REASONS.includes(summary.stopReason) && !zeroValidDespiteListings,
      fully_covered: FULLY_COVERED_STOP_REASONS.includes(summary.stopReason) && !zeroValidDespiteListings,
      row_count: rows.length,
      duplicates,
      skipped_no_id: skippedNoId,
      skipped_no_data: skippedNoData,
      excluded_area: excludedArea,
    },
    rows,
  };
}

export async function runCollection(opts: RunCollectionOptions, deps: RunCollectionDeps): Promise<Manifest> {
  mkdirSync(opts.runDir, { recursive: true });
  const manifest: Manifest = {
    schema_version: 1,
    site: 'suumo',
    run_id: opts.runId,
    fetched_on: jstDateString(opts.startedAt),
    started_at: jstIsoString(opts.startedAt),
    finished_at: null,
    status: 'running',
    status_detail: null,
    max_pages: opts.maxPages,
    csv_rows: 0,
    total_areas: opts.areas.length,
    areas: [],
  };
  const csvPath = join(opts.runDir, CSV_FILE);
  const allRows: CsvRow[] = [];
  writeCsvFile(csvPath, allRows, SNAPSHOT_CSV_COLUMNS);
  writeManifest(opts.runDir, manifest);

  const shouldCancel = () => existsSync(join(opts.runDir, CANCEL_FILE));
  let aborted = false;

  try {
    const robots = await deps.checkRobots(opts.areas.map((a) => a.listPath));
    if (!robots.allowed) {
      aborted = true;
      manifest.status_detail =
        robots.reason === 'disallowed'
          ? `robots.txtにより対象パスが禁止されています（${robots.detail}）`
          : `robots.txtを取得できずルールを確認できませんでした（${robots.detail}）`;
    } else {
      const seenIds = new Set<string>();
      for (const [index, area] of opts.areas.entries()) {
        if (shouldCancel()) {
          aborted = true;
          manifest.status_detail = CANCELLED_DETAIL;
          break;
        }
        deps.log(`--- [${index + 1}/${opts.areas.length}] ${area.key} ---`);
        const summary = await deps.collectArea(area, shouldCancel);
        const { result, rows } = summarizeArea(summary, opts.runId, manifest.fetched_on, seenIds, deps.toCsvRow);

        manifest.areas.push(result);
        allRows.push(...rows);
        manifest.csv_rows = allRows.length;
        // エリアごとに書き出し、途中で止まってもそこまでの結果が残るようにする。
        writeCsvFile(csvPath, allRows, SNAPSHOT_CSV_COLUMNS);
        writeManifest(opts.runDir, manifest);
        deps.log(
          `取得ページ数: ${result.pages_fetched} / 出力件数: ${result.row_count} / 重複: ${result.duplicates} / ` +
            `除外: ${result.excluded_area} / 終了理由: ${formatStopReason(result.stop_reason, result.stop_detail)}`
        );

        if (summary.stopReason === 'blocked') {
          aborted = true;
          manifest.status_detail = `ブロックを検知したため全体を停止しました（${summary.stopDetail ?? ''}）`;
          break;
        }
        if (summary.stopReason === 'cancelled') {
          aborted = true;
          manifest.status_detail = CANCELLED_DETAIL;
          break;
        }
      }
    }
  } catch (err) {
    aborted = true;
    manifest.status_detail = `予期しないエラー: ${err instanceof Error ? err.message : String(err)}`;
  }

  manifest.status = decideRunStatus(manifest.areas, aborted);
  manifest.finished_at = jstIsoString(deps.now());
  writeManifest(opts.runDir, manifest);
  deps.log(
    `終了: ${manifest.status}${manifest.status_detail ? `（${manifest.status_detail}）` : ''} / CSV ${manifest.csv_rows}件`
  );
  return manifest;
}
```

- [ ] **Step 4: 成功を確認する**

Run: `npx vitest run tests/run-collection.test.ts`
Expected: PASS

- [ ] **Step 5: `tests/lock.test.ts` を書く**

```ts
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearLock, getActiveLock, isProcessAlive, readLock, writeLock } from '../lib/runs/lock';

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

const INFO = { pid: 12345, run_id: '20261205-143012', started_at: '2026-12-05T05:30:12.000Z' };

describe('lock', () => {
  it('書いたロックを読める', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    expect(readLock(dir)).toEqual(INFO);
  });

  it('ロックが無ければnull', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    expect(readLock(dir)).toBeNull();
    expect(getActiveLock(dir)).toBeNull();
  });

  it('プロセスが生きていれば有効なロックとして返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    expect(getActiveLock(dir, () => true)).toEqual(INFO);
  });

  it('プロセスが無ければ古いロックとして片付ける', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    expect(getActiveLock(dir, () => false)).toBeNull();
    expect(readLock(dir)).toBeNull();
  });

  it('clearLockはrun_idが一致するときだけ消す', () => {
    dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
    writeLock(dir, INFO);
    clearLock(dir, '20261205-000000');
    expect(readLock(dir)).toEqual(INFO);
    clearLock(dir, INFO.run_id);
    expect(readLock(dir)).toBeNull();
  });

  it('isProcessAliveは自分自身のプロセスを生きていると判定する', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
  });
});
```

- [ ] **Step 6: 失敗を確認する**

Run: `npx vitest run tests/lock.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 7: `lib/runs/paths.ts` と `lib/runs/lock.ts` を作る**

`lib/runs/paths.ts`:

```ts
import { join } from 'node:path';
import { RUN_ID_PATTERN } from './time';

// npm scripts も next dev もリポジトリ直下で動くため、cwd を基準にする
// （__dirname は Next のバンドル後に変わるので使わない）。
export const SUUMO_DATA_DIR = join(process.cwd(), 'data', 'suumo');

// run_id はURLからも渡されるため、形式を確かめてからパスに使う（../ などによるフォルダ外へのアクセスを防ぐ）。
export function runDirOf(runId: string): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error(`run_idの形式が不正です: ${runId}`);
  }
  return join(SUUMO_DATA_DIR, runId);
}
```

`lib/runs/lock.ts`:

```ts
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface LockInfo {
  pid: number;
  run_id: string;
  started_at: string;
}

const LOCK_FILE = '.lock';

function lockPath(dataDir: string): string {
  return join(dataDir, LOCK_FILE);
}

export function readLock(dataDir: string): LockInfo | null {
  const path = lockPath(dataDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockInfo>;
    if (typeof parsed.pid !== 'number' || typeof parsed.run_id !== 'string') return null;
    return { pid: parsed.pid, run_id: parsed.run_id, started_at: String(parsed.started_at ?? '') };
  } catch {
    return null;
  }
}

export function writeLock(dataDir: string, info: LockInfo): void {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(lockPath(dataDir), JSON.stringify(info), 'utf8');
}

export function clearLock(dataDir: string, runId: string): void {
  const current = readLock(dataDir);
  if (current && current.run_id !== runId) return;
  rmSync(lockPath(dataDir), { force: true });
}

// シグナル0は存在確認だけを行う。EPERM は「存在するが権限がない」なので生存とみなす。
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// PCの再起動や異常終了で残ったロックは、プロセスが無ければ片付けて null を返す。
export function getActiveLock(
  dataDir: string,
  isAlive: (pid: number) => boolean = isProcessAlive
): LockInfo | null {
  const lock = readLock(dataDir);
  if (!lock) return null;
  if (isAlive(lock.pid)) return lock;
  rmSync(lockPath(dataDir), { force: true });
  return null;
}
```

- [ ] **Step 8: 成功を確認する**

Run: `npx vitest run tests/lock.test.ts`
Expected: PASS

- [ ] **Step 9: `scripts/fetch-niigata.ts` を全面的に置き換える**

```ts
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkRobotsAllowed, getUserAgent } from '../lib/suumo/fetch';
import { ALL_AREAS, BASE_URL, findAreaByKey, type AreaConfig } from '../lib/suumo/areas';
import { collectArea } from '../lib/suumo/collect';
import { toCsvRow } from '../lib/suumo/toCsvRow';
import { runCollection } from '../lib/suumo/runCollection';
import { LOG_FILE } from '../lib/runs/manifest';
import { SUUMO_DATA_DIR, runDirOf } from '../lib/runs/paths';
import { makeRunId, RUN_ID_PATTERN } from '../lib/runs/time';
import { clearLock, getActiveLock, writeLock } from '../lib/runs/lock';

// tsx で直接実行するため、Node 組み込みのローダーで .env.local を読む（設定済みの環境変数は上書きしない）。
try {
  process.loadEnvFile(join(process.cwd(), '.env.local'));
} catch {
  // .env.local が無い場合はそのまま
}

const MAX_PAGES_DEFAULT = 100;

function getMaxPages(): number {
  const raw = process.env.MAX_PAGES;
  if (!raw) return MAX_PAGES_DEFAULT;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return MAX_PAGES_DEFAULT;
  return parsed;
}

function parseArgs(argv: string[]): { areaArgs: string[]; runId: string | null } {
  const areaArgs: string[] = [];
  let runId: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--run-id') {
      runId = argv[i + 1] ?? null;
      i += 1;
    } else {
      areaArgs.push(argv[i]);
    }
  }
  return { areaArgs, runId };
}

function resolveAreas(args: string[]): AreaConfig[] | { error: string } {
  if (args.length === 0 || (args.length === 1 && args[0] === 'all')) return ALL_AREAS;
  const areas: AreaConfig[] = [];
  for (const key of args) {
    const area = findAreaByKey(key);
    if (!area) return { error: `不明なエリアキーです: ${key}` };
    areas.push(area);
  }
  return areas;
}

async function main(): Promise<number> {
  const { areaArgs, runId: givenRunId } = parseArgs(process.argv.slice(2));
  const areasOrError = resolveAreas(areaArgs);
  if ('error' in areasOrError) {
    console.log(areasOrError.error);
    console.log('使い方: npx tsx scripts/fetch-niigata.ts [all|<area-key...>] [--run-id YYYYMMDD-HHmmss]');
    return 1;
  }
  if (givenRunId !== null && !RUN_ID_PATTERN.test(givenRunId)) {
    console.log(`run_idの形式が不正です: ${givenRunId}`);
    return 1;
  }

  const startedAt = new Date();
  const runId = givenRunId ?? makeRunId(startedAt);

  // UI から起動された場合、UI が先に同じ pid でロックを書いている。自分以外が動いていれば止める。
  const active = getActiveLock(SUUMO_DATA_DIR);
  if (active && active.pid !== process.pid) {
    console.log(`別の取得が実行中です（run_id: ${active.run_id}, pid: ${active.pid}）`);
    return 1;
  }
  writeLock(SUUMO_DATA_DIR, { pid: process.pid, run_id: runId, started_at: startedAt.toISOString() });

  const runDir = runDirOf(runId);
  mkdirSync(runDir, { recursive: true });
  const log = (line: string) => {
    console.log(line);
    appendFileSync(join(runDir, LOG_FILE), `${line}\n`, 'utf8');
  };

  try {
    const userAgent = getUserAgent();
    const maxPages = getMaxPages();
    log(`run_id: ${runId}`);
    log(`User-Agent: ${userAgent}`);
    log(`対象エリア数: ${areasOrError.length} / MAX_PAGES: ${maxPages}`);

    const manifest = await runCollection(
      { runId, runDir, areas: areasOrError, maxPages, startedAt },
      {
        checkRobots: (paths) => checkRobotsAllowed(BASE_URL, paths, userAgent),
        collectArea: (area, shouldCancel) => collectArea(area, userAgent, maxPages, shouldCancel),
        toCsvRow: (row, rid, areaKey) => toCsvRow(row, rid, areaKey),
        now: () => new Date(),
        log,
      }
    );
    log(`出力先: ${runDir}`);
    return manifest.status === 'completed' ? 0 : 1;
  } finally {
    clearLock(SUUMO_DATA_DIR, runId);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('予期しないエラーが発生しました:', err);
    process.exitCode = 1;
  });
```

- [ ] **Step 10: `package.json` の scripts を変更する**

`"scripts"` を次に置き換える。

```json
  "scripts": {
    "dev": "next dev -H 127.0.0.1",
    "build": "next build",
    "start": "next start -H 127.0.0.1",
    "lint": "eslint",
    "fetch": "tsx scripts/fetch-niigata.ts all",
    "fetch:chuo": "tsx scripts/fetch-niigata.ts niigatashichuo",
    "import": "tsx scripts/import-run.ts",
    "build:town-points": "tsx scripts/build-town-points.ts",
    "test": "vitest run"
  },
```

（`fetch:all` は `fetch` に置き換えて削除する。`import` スクリプトは Task 7 で作る）

- [ ] **Step 11: 全テストを実行する**

Run: `npm test`
Expected: `tests/listings.test.ts` 以外は PASS。`listings.test.ts` は Task 7 で削除するため、この時点では PASS のままでよい（`lib/db/listings.ts` はまだ残っている）

- [ ] **Step 12: 実際に1エリアだけ取得して確認する**

Run: `npm run fetch:chuo`
Expected:
- `data/suumo/<run_id>/` に `listings.csv`、`manifest.json`、`fetch.log` ができる
- manifest は `status: "completed"` で、`areas[0].fully_covered` が `true`
- CSV の先頭列が `run_id,area_key,...` で、`lat` / `lng` に値が入っている行がある
- 終了後に `data/suumo/.lock` が残っていない

- [ ] **Step 13: コミット**

```bash
git add lib/suumo/runCollection.ts lib/runs/paths.ts lib/runs/lock.ts scripts/fetch-niigata.ts package.json tests/run-collection.test.ts tests/lock.test.ts
git commit -m "feat: 取得をCSVとmanifestの出力に切り替え、DBへの直接書き込みをやめる"
```

---

## Task 5: データベースのマイグレーション（適用はユーザー）

**Files:**
- Create: `supabase/migrations/0003_rebuild_listings_with_snapshots.sql`

**Interfaces:**
- Produces:
  - テーブル `scrape_runs`, `scrape_run_areas`, `suumo_snapshots`, `suumo_listings`
  - 関数 `public.apply_suumo_import(payload jsonb) returns jsonb`。payload の形は Task 7 の `ApplyPayload` と一致させる：

```
{
  expected_latest_run_id: string | null,
  run: { run_id, fetched_on, started_at, finished_at, status, csv_rows,
         new_count, updated_count, ended_count, reappeared_count },
  manifest: Manifest,
  areas: [{ area_key, pages_fetched, stop_reason, stop_detail, fully_covered, row_count }],
  snapshots: SnapshotRecord[],
  listings: ListingUpsert[],
  ended_listing_ids: string[]
}
```

- [ ] **Step 1: マイグレーションの SQL を書く**

```sql
-- brumby-collector: 「取得のたびの記録（snapshots）」と「現在の状態（listings）」の2本立てに作り直す。
-- このプロジェクト(brumby-poc)は別プロジェクトと共用のため、このツールのテーブルと関数だけを扱う。
-- 既存の suumo_listings のデータは引き継がない（設計書 2章）。PostGIS 拡張はインストール済み。

drop table if exists public.suumo_listings;

-- 取り込んだ回の記録（サイト共通）
create table public.scrape_runs (
  run_id text not null,
  site text not null check (site in ('suumo')),
  fetched_on date not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  status text not null check (status in ('completed', 'partial', 'aborted')),
  csv_rows integer not null,
  new_count integer not null,
  updated_count integer not null,
  ended_count integer not null,
  reappeared_count integer not null,
  imported_at timestamptz not null default now(),
  manifest jsonb not null,
  primary key (run_id, site)
);

create index scrape_runs_site_started_idx on public.scrape_runs (site, started_at desc);

-- 回ごと・エリアごとの結果（掲載終了の判定に使ったかどうかの根拠）
create table public.scrape_run_areas (
  run_id text not null,
  site text not null,
  area_key text not null,
  pages_fetched integer not null,
  stop_reason text not null,
  stop_detail text,
  fully_covered boolean not null,
  row_count integer not null,
  primary key (run_id, site, area_key),
  foreign key (run_id, site) references public.scrape_runs (run_id, site) on delete cascade
);

-- 取得のたびの全件記録（分析の元データ。追記のみ）
create table public.suumo_snapshots (
  run_id text not null,
  site text not null default 'suumo' check (site = 'suumo'),
  listing_id text not null,
  observed_on date not null,
  area_key text not null,
  listing_url text not null,
  city text not null,
  ward text not null default '',
  town text,
  chome text,
  address_raw text,
  price_man integer,
  land_area_m2 numeric,
  building_area_m2 numeric,
  layout text,
  layout_rooms integer,
  layout_type text,
  layout_storage integer,
  built_ym text,
  station_raw text,
  walk_minutes integer,
  lat double precision,
  lng double precision,
  geo_precision text,
  primary key (run_id, listing_id),
  foreign key (run_id, site) references public.scrape_runs (run_id, site) on delete cascade
);

create index suumo_snapshots_listing_observed_idx on public.suumo_snapshots (listing_id, observed_on);

-- 物件1件1行の現在の状態（別プロジェクトが主に読む）
create table public.suumo_listings (
  listing_id text primary key,
  listing_url text not null,
  area_key text not null,
  city text not null,
  ward text not null default '',
  town text,
  chome text,
  address_raw text,
  price_man integer,
  land_area_m2 numeric,
  building_area_m2 numeric,
  layout text,
  layout_rooms integer,
  layout_type text,
  layout_storage integer,
  built_ym text,
  station_raw text,
  walk_minutes integer,
  lat double precision,
  lng double precision,
  location geography(point, 4326) generated always as (
    case when lat is not null and lng is not null
      then st_setsrid(st_makepoint(lng, lat), 4326)::geography
    end
  ) stored,
  geo_precision text,
  first_seen_on date not null,
  last_seen_on date not null,
  last_run_id text not null,
  ended_on date,
  is_active boolean not null default true
);

create index suumo_listings_location_gix on public.suumo_listings using gist (location);
create index suumo_listings_active_idx on public.suumo_listings (is_active);
create index suumo_listings_city_ward_idx on public.suumo_listings (city, ward);
create index suumo_listings_area_key_idx on public.suumo_listings (area_key);

-- RLS: 読み取りは誰でも可、書き込みは service_role（RLS を通らない）のみ。ver1.0.0 と同じ方針。
alter table public.scrape_runs enable row level security;
alter table public.scrape_run_areas enable row level security;
alter table public.suumo_snapshots enable row level security;
alter table public.suumo_listings enable row level security;

create policy "scrape_runs_read" on public.scrape_runs for select using (true);
create policy "scrape_run_areas_read" on public.scrape_run_areas for select using (true);
create policy "suumo_snapshots_read" on public.suumo_snapshots for select using (true);
create policy "suumo_listings_read" on public.suumo_listings for select using (true);

-- 取り込み計画を1トランザクションで反映する。
-- 計画（新規・更新・掲載終了の対象）は TypeScript 側で作り、ここでは前提の再確認と書き込みだけを行う。
create or replace function public.apply_suumo_import(payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_run jsonb := payload -> 'run';
  v_run_id text := v_run ->> 'run_id';
  v_started_at timestamptz := (v_run ->> 'started_at')::timestamptz;
  v_fetched_on date := (v_run ->> 'fetched_on')::date;
  v_expected text := payload ->> 'expected_latest_run_id';
  v_latest_run_id text;
  v_latest_started_at timestamptz;
  v_ended_expected integer := coalesce(jsonb_array_length(payload -> 'ended_listing_ids'), 0);
  v_ended integer;
begin
  -- 取り込みどうしを直列にする（UI の二度押しや、コマンドとの同時実行に備える）。
  perform pg_advisory_xact_lock(hashtext('apply_suumo_import'));

  if exists (select 1 from scrape_runs where site = 'suumo' and run_id = v_run_id) then
    raise exception 'この回はすでに取り込まれています（run_id: %）', v_run_id;
  end if;

  select run_id, started_at into v_latest_run_id, v_latest_started_at
  from scrape_runs
  where site = 'suumo'
  order by started_at desc
  limit 1;

  -- 計画を作った時点から、DB の状態（最新の回）が変わっていないことを確かめる。
  if coalesce(v_latest_run_id, '') <> coalesce(v_expected, '') then
    raise exception '計画の作成後に別の回が取り込まれました（想定: %, 実際: %）', v_expected, v_latest_run_id;
  end if;

  if v_latest_started_at is not null and v_latest_started_at >= v_started_at then
    raise exception '取り込み済みの最新の回（%）より古い回は取り込めません（run_id: %）', v_latest_run_id, v_run_id;
  end if;

  insert into scrape_runs (
    run_id, site, fetched_on, started_at, finished_at, status, csv_rows,
    new_count, updated_count, ended_count, reappeared_count, manifest
  )
  select
    r.run_id, 'suumo', r.fetched_on, r.started_at, r.finished_at, r.status, r.csv_rows,
    r.new_count, r.updated_count, r.ended_count, r.reappeared_count, payload -> 'manifest'
  from jsonb_populate_record(null::scrape_runs, v_run) as r;

  insert into scrape_run_areas (
    run_id, site, area_key, pages_fetched, stop_reason, stop_detail, fully_covered, row_count
  )
  select v_run_id, 'suumo', a.area_key, a.pages_fetched, a.stop_reason, a.stop_detail, a.fully_covered, a.row_count
  from jsonb_populate_recordset(null::scrape_run_areas, payload -> 'areas') as a;

  insert into suumo_snapshots (
    run_id, site, listing_id, observed_on, area_key, listing_url, city, ward, town, chome,
    address_raw, price_man, land_area_m2, building_area_m2, layout, layout_rooms, layout_type,
    layout_storage, built_ym, station_raw, walk_minutes, lat, lng, geo_precision
  )
  select
    v_run_id, 'suumo', s.listing_id, s.observed_on, s.area_key, s.listing_url, s.city, s.ward, s.town, s.chome,
    s.address_raw, s.price_man, s.land_area_m2, s.building_area_m2, s.layout, s.layout_rooms, s.layout_type,
    s.layout_storage, s.built_ym, s.station_raw, s.walk_minutes, s.lat, s.lng, s.geo_precision
  from jsonb_populate_recordset(null::suumo_snapshots, payload -> 'snapshots') as s;

  -- 既存の物件は first_seen_on を変えずに最新の値で上書きし、掲載中に戻す（再掲載を含む）。
  insert into suumo_listings (
    listing_id, listing_url, area_key, city, ward, town, chome, address_raw, price_man,
    land_area_m2, building_area_m2, layout, layout_rooms, layout_type, layout_storage,
    built_ym, station_raw, walk_minutes, lat, lng, geo_precision,
    first_seen_on, last_seen_on, last_run_id, ended_on, is_active
  )
  select
    l.listing_id, l.listing_url, l.area_key, l.city, l.ward, l.town, l.chome, l.address_raw, l.price_man,
    l.land_area_m2, l.building_area_m2, l.layout, l.layout_rooms, l.layout_type, l.layout_storage,
    l.built_ym, l.station_raw, l.walk_minutes, l.lat, l.lng, l.geo_precision,
    l.first_seen_on, l.last_seen_on, l.last_run_id, null, true
  from jsonb_populate_recordset(null::suumo_listings, payload -> 'listings') as l
  on conflict (listing_id) do update set
    listing_url = excluded.listing_url,
    area_key = excluded.area_key,
    city = excluded.city,
    ward = excluded.ward,
    town = excluded.town,
    chome = excluded.chome,
    address_raw = excluded.address_raw,
    price_man = excluded.price_man,
    land_area_m2 = excluded.land_area_m2,
    building_area_m2 = excluded.building_area_m2,
    layout = excluded.layout,
    layout_rooms = excluded.layout_rooms,
    layout_type = excluded.layout_type,
    layout_storage = excluded.layout_storage,
    built_ym = excluded.built_ym,
    station_raw = excluded.station_raw,
    walk_minutes = excluded.walk_minutes,
    lat = excluded.lat,
    lng = excluded.lng,
    geo_precision = excluded.geo_precision,
    last_seen_on = excluded.last_seen_on,
    last_run_id = excluded.last_run_id,
    ended_on = null,
    is_active = true;

  update suumo_listings
  set is_active = false, ended_on = v_fetched_on
  where is_active
    and listing_id in (select jsonb_array_elements_text(payload -> 'ended_listing_ids'));
  get diagnostics v_ended = row_count;

  if v_ended <> v_ended_expected then
    raise exception '掲載終了にする件数が計画と一致しません（計画: %, 実際: %）', v_ended_expected, v_ended;
  end if;

  return jsonb_build_object('run_id', v_run_id, 'ended', v_ended);
end;
$$;

revoke all on function public.apply_suumo_import(jsonb) from public, anon, authenticated;
grant execute on function public.apply_suumo_import(jsonb) to service_role;
```

- [ ] **Step 2: コミット**

```bash
git add supabase/migrations/0003_rebuild_listings_with_snapshots.sql
git commit -m "feat: snapshots/listings/実行記録のテーブルと取り込み関数のマイグレーションを追加"
```

- [ ] **Step 3: ユーザーに適用を依頼して待つ（実装者は実行しない）**

ユーザーに次を伝え、適用が終わったという返事を待つ。

> `supabase/migrations/0003_rebuild_listings_with_snapshots.sql` を、Supabase ダッシュボードの SQL Editor（brumby-poc プロジェクト）で実行してください。
> - 既存の `suumo_listings` は、データごと削除されます
> - 他のテーブルには触れません

適用を待つ間も、Task 6 は進めてよい（DB を使わないため）。Task 7 の Step 9（実際の取り込みの確認）は、適用後に行う。

---

## Task 6: 取り込みの検証と計画（純粋関数）

**Files:**
- Create: `lib/import/records.ts`
- Create: `lib/import/validate.ts`
- Create: `lib/import/plan.ts`
- Create: `tests/import-validate.test.ts`
- Create: `tests/import-plan.test.ts`

**Interfaces:**
- Consumes:
  - `CsvRow`, `csvToRows`（Task 1）
  - `Manifest`, `readManifest`, `CSV_FILE`（Task 3）
- Produces:
  - `lib/import/records.ts`:
    - `interface SnapshotRecord { listing_id: string; observed_on: string; area_key: string; listing_url: string; city: string; ward: string; town: string | null; chome: string | null; address_raw: string | null; price_man: number | null; land_area_m2: number | null; building_area_m2: number | null; layout: string | null; layout_rooms: number | null; layout_type: string | null; layout_storage: number | null; built_ym: string | null; station_raw: string | null; walk_minutes: number | null; lat: number | null; lng: number | null; geo_precision: string | null }`
    - `type ListingUpsert = Omit<SnapshotRecord, 'observed_on'> & { first_seen_on: string; last_seen_on: string; last_run_id: string }`
    - `toSnapshotRecord(row: CsvRow): SnapshotRecord`
    - `toListingUpsert(snapshot: SnapshotRecord, runId: string): ListingUpsert`
  - `lib/import/validate.ts`:
    - `interface LoadedRun { manifest: Manifest; rows: CsvRow[] }`
    - `interface ImportedRunRef { run_id: string; started_at: string }`
    - `loadRun(runDir: string): { ok: true; run: LoadedRun } | { ok: false; error: string }`
    - `checkImportable(manifest: Manifest, state: { latest: ImportedRunRef | null; alreadyImported: boolean }): { ok: true; warnings: string[] } | { ok: false; error: string }`
  - `lib/import/plan.ts`:
    - `interface ExistingListing { listing_id: string; is_active: boolean; area_key: string }`
    - `interface ImportCounts { new: number; updated: number; reappeared: number; ended: number }`
    - `interface ImportPlan { snapshots: SnapshotRecord[]; listings: ListingUpsert[]; endedListingIds: string[]; counts: ImportCounts }`
    - `planImport(run: LoadedRun, existing: ExistingListing[]): ImportPlan`

- [ ] **Step 1: `tests/import-validate.test.ts` を書く**

```ts
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCsvFile } from '../lib/suumo/csv';
import { SNAPSHOT_CSV_COLUMNS, type CsvRow } from '../lib/suumo/snapshotCsv';
import { CSV_FILE, writeManifest, type AreaResult, type Manifest } from '../lib/runs/manifest';
import { checkImportable, loadRun } from '../lib/import/validate';

function area(overrides: Partial<AreaResult> = {}): AreaResult {
  return {
    area_key: 'niigatashichuo',
    targets: [{ city: '新潟市', ward: '中央区' }],
    pages_fetched: 1,
    stop_reason: 'last_page_reached',
    stop_detail: null,
    succeeded: true,
    fully_covered: true,
    row_count: 1,
    duplicates: 0,
    skipped_no_id: 0,
    skipped_no_data: 0,
    excluded_area: 0,
    ...overrides,
  };
}

function manifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: '20261205-143012',
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: '2026-12-05T15:00:00+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 1,
    total_areas: 1,
    areas: [area()],
    ...overrides,
  };
}

function csvRow(overrides: Partial<CsvRow> = {}): CsvRow {
  return {
    run_id: '20261205-143012',
    area_key: 'niigatashichuo',
    fetched_on: '2026-12-05',
    listing_id: '1001',
    listing_url: 'https://suumo.jp/x/nc_1001/',
    city: '新潟市',
    ward: '中央区',
    town: '東大通',
    chome: '',
    address_raw: '新潟市中央区東大通1丁目',
    price_man: '2480',
    land_area_m2: '',
    building_area_m2: '',
    layout: '',
    layout_rooms: '',
    layout_type: '',
    layout_storage: '',
    built_ym: '',
    station_raw: '',
    walk_minutes: '',
    lat: '',
    lng: '',
    geo_precision: '',
    ...overrides,
  };
}

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

function writeRun(m: Manifest, rows: CsvRow[]) {
  dir = mkdtempSync(join(tmpdir(), 'import-validate-test-'));
  writeManifest(dir, m);
  writeCsvFile(join(dir, CSV_FILE), rows, SNAPSHOT_CSV_COLUMNS);
}

describe('loadRun', () => {
  it('manifestとCSVを読み込む', () => {
    writeRun(manifest(), [csvRow()]);
    const result = loadRun(dir);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.run.rows[0].listing_id).toBe('1001');
  });

  it('取得中の回は読み込まない', () => {
    writeRun(manifest({ status: 'running' }), [csvRow()]);
    expect(loadRun(dir)).toEqual({ ok: false, error: '取得中、または途中で異常終了した回です' });
  });

  it('行数がmanifestと合わなければエラー', () => {
    writeRun(manifest({ csv_rows: 2 }), [csvRow()]);
    expect(loadRun(dir)).toEqual({ ok: false, error: 'CSVの行数（1）がmanifestの件数（2）と一致しません' });
  });

  it('CSVのrun_idがmanifestと違えばエラー', () => {
    writeRun(manifest(), [csvRow({ run_id: '20261205-000000' })]);
    expect(loadRun(dir).ok).toBe(false);
  });

  it('同じlisting_idが2行あればエラー', () => {
    writeRun(manifest({ csv_rows: 2 }), [csvRow(), csvRow()]);
    expect(loadRun(dir)).toEqual({ ok: false, error: '同じ物件IDが複数行あります: 1001' });
  });

  it('0件の回はエラー', () => {
    writeRun(manifest({ csv_rows: 0 }), []);
    expect(loadRun(dir)).toEqual({ ok: false, error: '取り込む行がありません' });
  });

  it('CSVが無ければエラー', () => {
    dir = mkdtempSync(join(tmpdir(), 'import-validate-test-'));
    writeManifest(dir, manifest());
    expect(loadRun(dir).ok).toBe(false);
  });

  it('CSVの数値項目が数値として読めなければエラー', () => {
    writeRun(manifest(), [csvRow({ price_man: 'abc' })]);
    expect(loadRun(dir)).toEqual({ ok: false, error: '数値として読めない値があります（物件ID 1001, price_man: abc）' });
  });
});

describe('checkImportable', () => {
  it('初回は取り込める', () => {
    expect(checkImportable(manifest(), { latest: null, alreadyImported: false })).toEqual({ ok: true, warnings: [] });
  });

  it('取り込み済みなら取り込めない', () => {
    expect(checkImportable(manifest(), { latest: null, alreadyImported: true })).toEqual({
      ok: false,
      error: 'この回はすでに取り込まれています',
    });
  });

  it('最新の取り込み済みの回より古ければ取り込めない', () => {
    const result = checkImportable(manifest(), {
      latest: { run_id: '20261206-090000', started_at: '2026-12-06T00:00:00+00:00' },
      alreadyImported: false,
    });
    expect(result.ok).toBe(false);
  });

  it('最新の取り込み済みの回より新しければ取り込める', () => {
    const result = checkImportable(manifest(), {
      latest: { run_id: '20261204-090000', started_at: '2026-12-04T00:00:00+00:00' },
      alreadyImported: false,
    });
    expect(result.ok).toBe(true);
  });

  it('一部失敗・中断・上限到達は警告を付けて取り込める', () => {
    const result = checkImportable(
      manifest({
        status: 'partial',
        areas: [area({ stop_reason: 'max_pages_reached', fully_covered: false }), area({ area_key: 'x', succeeded: false })],
      }),
      { latest: null, alreadyImported: false }
    );
    expect(result).toEqual({
      ok: true,
      warnings: [
        '一部のエリアが失敗した回です。失敗したエリアでは掲載終了の判定をしません',
        'MAX_PAGESの上限に達したエリアがあります（niigatashichuo）。このエリアでは掲載終了の判定をしません',
      ],
    });
  });

  it('取得中の回は取り込めない', () => {
    expect(checkImportable(manifest({ status: 'running' }), { latest: null, alreadyImported: false }).ok).toBe(false);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run tests/import-validate.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: `lib/import/records.ts` を作る**

```ts
import type { CsvRow } from '../suumo/snapshotCsv';

export interface SnapshotRecord {
  listing_id: string;
  observed_on: string;
  area_key: string;
  listing_url: string;
  city: string;
  ward: string;
  town: string | null;
  chome: string | null;
  address_raw: string | null;
  price_man: number | null;
  land_area_m2: number | null;
  building_area_m2: number | null;
  layout: string | null;
  layout_rooms: number | null;
  layout_type: string | null;
  layout_storage: number | null;
  built_ym: string | null;
  station_raw: string | null;
  walk_minutes: number | null;
  lat: number | null;
  lng: number | null;
  geo_precision: string | null;
}

export type ListingUpsert = Omit<SnapshotRecord, 'observed_on'> & {
  first_seen_on: string;
  last_seen_on: string;
  last_run_id: string;
};

export const INT_COLUMNS = ['price_man', 'layout_rooms', 'layout_storage', 'walk_minutes'] as const;
export const FLOAT_COLUMNS = ['land_area_m2', 'building_area_m2', 'lat', 'lng'] as const;

export function toNullableInt(value: string): number | null {
  if (value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

export function toNullableFloat(value: string): number | null {
  if (value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toNullableText(value: string): string | null {
  return value === '' ? null : value;
}

export function toSnapshotRecord(row: CsvRow): SnapshotRecord {
  return {
    listing_id: row.listing_id,
    observed_on: row.fetched_on,
    area_key: row.area_key,
    listing_url: row.listing_url,
    city: row.city,
    ward: row.ward,
    town: toNullableText(row.town),
    chome: toNullableText(row.chome),
    address_raw: toNullableText(row.address_raw),
    price_man: toNullableInt(row.price_man),
    land_area_m2: toNullableFloat(row.land_area_m2),
    building_area_m2: toNullableFloat(row.building_area_m2),
    layout: toNullableText(row.layout),
    layout_rooms: toNullableInt(row.layout_rooms),
    layout_type: toNullableText(row.layout_type),
    layout_storage: toNullableInt(row.layout_storage),
    built_ym: toNullableText(row.built_ym),
    station_raw: toNullableText(row.station_raw),
    walk_minutes: toNullableInt(row.walk_minutes),
    lat: toNullableFloat(row.lat),
    lng: toNullableFloat(row.lng),
    geo_precision: toNullableText(row.geo_precision),
  };
}

// first_seen_on は新規のときだけ使われる（既存の物件では DB 関数が元の値を残す）。
export function toListingUpsert(snapshot: SnapshotRecord, runId: string): ListingUpsert {
  const { observed_on, ...rest } = snapshot;
  return { ...rest, first_seen_on: observed_on, last_seen_on: observed_on, last_run_id: runId };
}
```

- [ ] **Step 4: `lib/import/validate.ts` を作る**

```ts
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { csvToRows, type CsvRow } from '../suumo/snapshotCsv';
import { CSV_FILE, readManifest, type Manifest } from '../runs/manifest';
import { FLOAT_COLUMNS, INT_COLUMNS, toNullableFloat, toNullableInt } from './records';

export interface LoadedRun {
  manifest: Manifest;
  rows: CsvRow[];
}

export interface ImportedRunRef {
  run_id: string;
  started_at: string;
}

export type LoadRunResult = { ok: true; run: LoadedRun } | { ok: false; error: string };

export function loadRun(runDir: string): LoadRunResult {
  const m = readManifest(runDir);
  if (!m.ok) return m;
  const manifest = m.manifest;
  if (manifest.status === 'running') {
    return { ok: false, error: '取得中、または途中で異常終了した回です' };
  }

  const csvPath = join(runDir, CSV_FILE);
  if (!existsSync(csvPath)) return { ok: false, error: 'CSVファイルがありません' };
  const parsed = csvToRows(readFileSync(csvPath, 'utf8'));
  if (!parsed.ok) return parsed;
  const rows = parsed.rows;

  if (rows.length === 0) return { ok: false, error: '取り込む行がありません' };
  if (rows.length !== manifest.csv_rows) {
    return { ok: false, error: `CSVの行数（${rows.length}）がmanifestの件数（${manifest.csv_rows}）と一致しません` };
  }

  const seen = new Set<string>();
  for (const row of rows) {
    if (row.run_id !== manifest.run_id) {
      return { ok: false, error: `CSVのrun_id（${row.run_id}）がmanifest（${manifest.run_id}）と違います` };
    }
    if (!row.listing_id) return { ok: false, error: '物件IDが空の行があります' };
    if (seen.has(row.listing_id)) return { ok: false, error: `同じ物件IDが複数行あります: ${row.listing_id}` };
    seen.add(row.listing_id);

    // 空でないのに数値にならない値は、DB では null になって気づけないため、ここで止める。
    for (const col of INT_COLUMNS) {
      if (row[col] !== '' && toNullableInt(row[col]) === null) {
        return { ok: false, error: `数値として読めない値があります（物件ID ${row.listing_id}, ${col}: ${row[col]}）` };
      }
    }
    for (const col of FLOAT_COLUMNS) {
      if (row[col] !== '' && toNullableFloat(row[col]) === null) {
        return { ok: false, error: `数値として読めない値があります（物件ID ${row.listing_id}, ${col}: ${row[col]}）` };
      }
    }
  }

  return { ok: true, run: { manifest, rows } };
}

export type CheckImportableResult = { ok: true; warnings: string[] } | { ok: false; error: string };

export function checkImportable(
  manifest: Manifest,
  state: { latest: ImportedRunRef | null; alreadyImported: boolean }
): CheckImportableResult {
  if (manifest.status === 'running') {
    return { ok: false, error: '取得中、または途中で異常終了した回です' };
  }
  if (state.alreadyImported) {
    return { ok: false, error: 'この回はすでに取り込まれています' };
  }
  // 古い回を後から取り込むと、最終確認日や掲載終了の判定が崩れるため、古い順にしか取り込まない。
  if (state.latest && Date.parse(state.latest.started_at) >= Date.parse(manifest.started_at)) {
    return {
      ok: false,
      error: `取り込み済みの最新の回（${state.latest.run_id}）より古い回は取り込めません`,
    };
  }

  const warnings: string[] = [];
  if (manifest.status === 'partial') {
    warnings.push('一部のエリアが失敗した回です。失敗したエリアでは掲載終了の判定をしません');
  }
  if (manifest.status === 'aborted') {
    warnings.push(
      `途中で中断した回です（${manifest.status_detail ?? '理由不明'}）。取得できなかったエリアでは掲載終了の判定をしません`
    );
  }
  const capped = manifest.areas.filter((a) => a.stop_reason === 'max_pages_reached').map((a) => a.area_key);
  if (capped.length > 0) {
    warnings.push(
      `MAX_PAGESの上限に達したエリアがあります（${capped.join(', ')}）。このエリアでは掲載終了の判定をしません`
    );
  }
  return { ok: true, warnings };
}
```

- [ ] **Step 5: 成功を確認する**

Run: `npx vitest run tests/import-validate.test.ts`
Expected: PASS

- [ ] **Step 6: `tests/import-plan.test.ts` を書く**

```ts
import { describe, expect, it } from 'vitest';
import type { CsvRow } from '../lib/suumo/snapshotCsv';
import type { AreaResult, Manifest } from '../lib/runs/manifest';
import { planImport, type ExistingListing } from '../lib/import/plan';

function area(key: string, fullyCovered: boolean): AreaResult {
  return {
    area_key: key,
    targets: [],
    pages_fetched: 1,
    stop_reason: fullyCovered ? 'last_page_reached' : 'fetch_error',
    stop_detail: null,
    succeeded: fullyCovered,
    fully_covered: fullyCovered,
    row_count: 0,
    duplicates: 0,
    skipped_no_id: 0,
    skipped_no_data: 0,
    excluded_area: 0,
  };
}

function manifest(areas: AreaResult[]): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: '20261215-100000',
    fetched_on: '2026-12-15',
    started_at: '2026-12-15T10:00:00+09:00',
    finished_at: '2026-12-15T10:30:00+09:00',
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 0,
    total_areas: areas.length,
    areas,
  };
}

function row(id: string, areaKey: string, price = '1900'): CsvRow {
  return {
    run_id: '20261215-100000',
    area_key: areaKey,
    fetched_on: '2026-12-15',
    listing_id: id,
    listing_url: `https://suumo.jp/x/nc_${id}/`,
    city: '新潟市',
    ward: '中央区',
    town: '',
    chome: '',
    address_raw: '',
    price_man: price,
    land_area_m2: '',
    building_area_m2: '',
    layout: '',
    layout_rooms: '',
    layout_type: '',
    layout_storage: '',
    built_ym: '',
    station_raw: '',
    walk_minutes: '',
    lat: '',
    lng: '',
    geo_precision: '',
  };
}

const existing = (id: string, areaKey: string, isActive = true): ExistingListing => ({
  listing_id: id,
  area_key: areaKey,
  is_active: isActive,
});

describe('planImport', () => {
  it('設計書5.3の例: A更新・B掲載終了・C継続', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('A', 'chuo'), row('C', 'chuo', '980')] },
      [existing('A', 'chuo'), existing('B', 'chuo'), existing('C', 'chuo')]
    );
    expect(plan.counts).toEqual({ new: 0, updated: 2, reappeared: 0, ended: 1 });
    expect(plan.endedListingIds).toEqual(['B']);
    expect(plan.snapshots.map((s) => [s.listing_id, s.price_man, s.observed_on])).toEqual([
      ['A', 1900, '2026-12-15'],
      ['C', 980, '2026-12-15'],
    ]);
    expect(plan.listings.map((l) => [l.listing_id, l.last_seen_on, l.last_run_id])).toEqual([
      ['A', '2026-12-15', '20261215-100000'],
      ['C', '2026-12-15', '20261215-100000'],
    ]);
  });

  it('DBに無い物件は新規', () => {
    const plan = planImport({ manifest: manifest([area('chuo', true)]), rows: [row('N', 'chuo')] }, []);
    expect(plan.counts).toEqual({ new: 1, updated: 0, reappeared: 0, ended: 0 });
    expect(plan.listings[0].first_seen_on).toBe('2026-12-15');
  });

  it('掲載終了だった物件がまた見えたら再掲載', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('B', 'chuo')] },
      [existing('B', 'chuo', false)]
    );
    expect(plan.counts).toEqual({ new: 0, updated: 0, reappeared: 1, ended: 0 });
  });

  it('取り切れていないエリアでは掲載終了にしない', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', false), area('kita', true)]), rows: [row('K1', 'kita')] },
      [existing('C1', 'chuo'), existing('K1', 'kita'), existing('K2', 'kita')]
    );
    expect(plan.endedListingIds).toEqual(['K2']);
  });

  it('今回の回で取得しなかったエリアの物件は掲載終了にしない', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('C1', 'chuo')] },
      [existing('C1', 'chuo'), existing('N1', 'nagaoka')]
    );
    expect(plan.endedListingIds).toEqual([]);
  });

  it('すでに掲載終了の物件は再度終了にしない', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('C1', 'chuo')] },
      [existing('C1', 'chuo'), existing('OLD', 'chuo', false)]
    );
    expect(plan.endedListingIds).toEqual([]);
  });

  it('別エリアに移って見えた物件は終了にせず更新する', () => {
    const plan = planImport(
      { manifest: manifest([area('chuo', true), area('kita', true)]), rows: [row('X', 'kita')] },
      [existing('X', 'chuo')]
    );
    expect(plan.endedListingIds).toEqual([]);
    expect(plan.counts.updated).toBe(1);
    expect(plan.listings[0].area_key).toBe('kita');
  });

  it('日付ではなく今回含まれたかで判定する（同じ日の2回目でも誤判定しない）', () => {
    // 既存側に日付の情報が無くても、今回のCSVに含まれる物件は終了にならない
    const plan = planImport(
      { manifest: manifest([area('chuo', true)]), rows: [row('A', 'chuo')] },
      [existing('A', 'chuo')]
    );
    expect(plan.endedListingIds).toEqual([]);
  });
});
```

- [ ] **Step 7: 失敗を確認する**

Run: `npx vitest run tests/import-plan.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 8: `lib/import/plan.ts` を作る**

```ts
import { toListingUpsert, toSnapshotRecord, type ListingUpsert, type SnapshotRecord } from './records';
import type { LoadedRun } from './validate';

export interface ExistingListing {
  listing_id: string;
  is_active: boolean;
  area_key: string;
}

export interface ImportCounts {
  new: number;
  updated: number;
  reappeared: number;
  ended: number;
}

export interface ImportPlan {
  snapshots: SnapshotRecord[];
  listings: ListingUpsert[];
  endedListingIds: string[];
  counts: ImportCounts;
}

// 既存の suumo_listings の状態と今回の回の内容から、反映する内容を計算する（DB には触れない）。
export function planImport(run: LoadedRun, existing: ExistingListing[]): ImportPlan {
  const { manifest, rows } = run;
  const existingById = new Map(existing.map((e) => [e.listing_id, e]));
  const seenIds = new Set(rows.map((r) => r.listing_id));

  const snapshots = rows.map(toSnapshotRecord);
  const listings = snapshots.map((s) => toListingUpsert(s, manifest.run_id));

  const counts: ImportCounts = { new: 0, updated: 0, reappeared: 0, ended: 0 };
  for (const id of seenIds) {
    const prev = existingById.get(id);
    if (!prev) counts.new += 1;
    else if (prev.is_active) counts.updated += 1;
    else counts.reappeared += 1;
  }

  // 掲載終了は「最後まで取り切れたエリアで掲載中なのに、今回の回に含まれない物件」だけ。
  // 日付ではなく今回の回に含まれるかで判定するので、1日に複数回取得しても誤判定しない。
  const coveredAreas = new Set(manifest.areas.filter((a) => a.fully_covered).map((a) => a.area_key));
  const endedListingIds = existing
    .filter((e) => e.is_active && coveredAreas.has(e.area_key) && !seenIds.has(e.listing_id))
    .map((e) => e.listing_id);
  counts.ended = endedListingIds.length;

  return { snapshots, listings, endedListingIds, counts };
}
```

- [ ] **Step 9: 成功を確認する**

Run: `npx vitest run tests/import-validate.test.ts tests/import-plan.test.ts`
Expected: PASS

- [ ] **Step 10: コミット**

```bash
git add lib/import/records.ts lib/import/validate.ts lib/import/plan.ts tests/import-validate.test.ts tests/import-plan.test.ts
git commit -m "feat: 取り込みの検証と取り込み計画の作成を追加"
```

---

## Task 7: DB への反映と取り込みコマンド

**Files:**
- Create: `lib/import/apply.ts`
- Create: `scripts/import-run.ts`
- Delete: `lib/db/listings.ts`
- Delete: `tests/listings.test.ts`
- Create: `tests/import-apply.test.ts`

**Interfaces:**
- Consumes: `loadRun`, `checkImportable`, `LoadedRun`, `ImportedRunRef`（Task 6）、`planImport`, `ImportPlan`, `ExistingListing`, `ImportCounts`（Task 6）、`createServiceClient`（`lib/db/supabaseClient.ts` 既存）
- Produces:
  - `interface ApplyPayload`（Task 5 の payload の形）
  - `buildPayload(run: LoadedRun, plan: ImportPlan, expectedLatestRunId: string | null): ApplyPayload`
  - `fetchExistingListings(client: SupabaseClient, pageSize?: number): Promise<ExistingListing[]>`
  - `fetchImportState(client: SupabaseClient, runId: string): Promise<{ latest: ImportedRunRef | null; alreadyImported: boolean }>`
  - `interface ImportResult { run_id: string; counts: ImportCounts; warnings: string[] }`
  - `importRun(client: SupabaseClient, runDir: string): Promise<{ ok: true; result: ImportResult } | { ok: false; error: string }>`

- [ ] **Step 1: `tests/import-apply.test.ts` を書く**

```ts
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Manifest } from '../lib/runs/manifest';
import type { ImportPlan } from '../lib/import/plan';
import { buildPayload, fetchExistingListings } from '../lib/import/apply';

const manifest: Manifest = {
  schema_version: 1,
  site: 'suumo',
  run_id: '20261215-100000',
  fetched_on: '2026-12-15',
  started_at: '2026-12-15T10:00:00+09:00',
  finished_at: '2026-12-15T10:30:00+09:00',
  status: 'completed',
  status_detail: null,
  max_pages: 100,
  csv_rows: 1,
  total_areas: 1,
  areas: [
    {
      area_key: 'chuo',
      targets: [{ city: '新潟市', ward: '中央区' }],
      pages_fetched: 2,
      stop_reason: 'last_page_reached',
      stop_detail: null,
      succeeded: true,
      fully_covered: true,
      row_count: 1,
      duplicates: 0,
      skipped_no_id: 0,
      skipped_no_data: 0,
      excluded_area: 0,
    },
  ],
};

const plan: ImportPlan = {
  snapshots: [],
  listings: [],
  endedListingIds: ['B'],
  counts: { new: 1, updated: 2, reappeared: 3, ended: 1 },
};

describe('buildPayload', () => {
  it('DB関数が受け取る形に組み立てる', () => {
    const payload = buildPayload({ manifest, rows: [] }, plan, '20261208-100000');
    expect(payload.expected_latest_run_id).toBe('20261208-100000');
    expect(payload.run).toEqual({
      run_id: '20261215-100000',
      fetched_on: '2026-12-15',
      started_at: '2026-12-15T10:00:00+09:00',
      finished_at: '2026-12-15T10:30:00+09:00',
      status: 'completed',
      csv_rows: 1,
      new_count: 1,
      updated_count: 2,
      ended_count: 1,
      reappeared_count: 3,
    });
    expect(payload.areas).toEqual([
      {
        area_key: 'chuo',
        pages_fetched: 2,
        stop_reason: 'last_page_reached',
        stop_detail: null,
        fully_covered: true,
        row_count: 1,
      },
    ]);
    expect(payload.ended_listing_ids).toEqual(['B']);
    expect(payload.manifest).toBe(manifest);
  });
});

describe('fetchExistingListings', () => {
  it('件数の上限を超えてもページを分けて全件取得する', async () => {
    const all = Array.from({ length: 5 }, (_, i) => ({ listing_id: `L${i}`, is_active: true, area_key: 'chuo' }));
    const range = vi.fn((from: number, to: number) => Promise.resolve({ data: all.slice(from, to + 1), error: null }));
    const client = {
      from: vi.fn(() => ({ select: vi.fn(() => ({ order: vi.fn(() => ({ range })) })) })),
    } as unknown as SupabaseClient;

    const result = await fetchExistingListings(client, 2);
    expect(result).toEqual(all);
    expect(range.mock.calls).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
    ]);
  });

  it('エラーなら例外にする', async () => {
    const range = vi.fn(() => Promise.resolve({ data: null, error: { message: 'denied' } }));
    const client = {
      from: vi.fn(() => ({ select: vi.fn(() => ({ order: vi.fn(() => ({ range })) })) })),
    } as unknown as SupabaseClient;
    await expect(fetchExistingListings(client, 2)).rejects.toThrow('denied');
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run tests/import-apply.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: `lib/import/apply.ts` を作る**

```ts
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Manifest } from '../runs/manifest';
import { checkImportable, loadRun, type ImportedRunRef, type LoadedRun } from './validate';
import { planImport, type ExistingListing, type ImportCounts, type ImportPlan } from './plan';
import type { ListingUpsert, SnapshotRecord } from './records';

export interface ApplyPayload {
  expected_latest_run_id: string | null;
  run: {
    run_id: string;
    fetched_on: string;
    started_at: string;
    finished_at: string | null;
    status: Manifest['status'];
    csv_rows: number;
    new_count: number;
    updated_count: number;
    ended_count: number;
    reappeared_count: number;
  };
  manifest: Manifest;
  areas: {
    area_key: string;
    pages_fetched: number;
    stop_reason: string;
    stop_detail: string | null;
    fully_covered: boolean;
    row_count: number;
  }[];
  snapshots: SnapshotRecord[];
  listings: ListingUpsert[];
  ended_listing_ids: string[];
}

export function buildPayload(run: LoadedRun, plan: ImportPlan, expectedLatestRunId: string | null): ApplyPayload {
  const m = run.manifest;
  return {
    expected_latest_run_id: expectedLatestRunId,
    run: {
      run_id: m.run_id,
      fetched_on: m.fetched_on,
      started_at: m.started_at,
      finished_at: m.finished_at,
      status: m.status,
      csv_rows: m.csv_rows,
      new_count: plan.counts.new,
      updated_count: plan.counts.updated,
      ended_count: plan.counts.ended,
      reappeared_count: plan.counts.reappeared,
    },
    manifest: m,
    areas: m.areas.map((a) => ({
      area_key: a.area_key,
      pages_fetched: a.pages_fetched,
      stop_reason: a.stop_reason,
      stop_detail: a.stop_detail,
      fully_covered: a.fully_covered,
      row_count: a.row_count,
    })),
    snapshots: plan.snapshots,
    listings: plan.listings,
    ended_listing_ids: plan.endedListingIds,
  };
}

// Supabase（PostgREST）は1回の取得件数に上限（既定1000件）があるため、ページを分けて全件読む。
export async function fetchExistingListings(client: SupabaseClient, pageSize = 1000): Promise<ExistingListing[]> {
  const result: ExistingListing[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client
      .from('suumo_listings')
      .select('listing_id, is_active, area_key')
      .order('listing_id')
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`既存の物件の取得に失敗しました: ${error.message}`);
    const page = (data ?? []) as ExistingListing[];
    result.push(...page);
    if (page.length < pageSize) break;
  }
  return result;
}

export async function fetchImportState(
  client: SupabaseClient,
  runId: string
): Promise<{ latest: ImportedRunRef | null; alreadyImported: boolean }> {
  const latestRes = await client
    .from('scrape_runs')
    .select('run_id, started_at')
    .eq('site', 'suumo')
    .order('started_at', { ascending: false })
    .limit(1);
  if (latestRes.error) throw new Error(`取り込み履歴の取得に失敗しました: ${latestRes.error.message}`);

  const existsRes = await client
    .from('scrape_runs')
    .select('run_id')
    .eq('site', 'suumo')
    .eq('run_id', runId)
    .limit(1);
  if (existsRes.error) throw new Error(`取り込み履歴の取得に失敗しました: ${existsRes.error.message}`);

  const latest = ((latestRes.data ?? []) as ImportedRunRef[])[0] ?? null;
  return { latest, alreadyImported: (existsRes.data ?? []).length > 0 };
}

export interface ImportResult {
  run_id: string;
  counts: ImportCounts;
  warnings: string[];
}

export type ImportRunResult = { ok: true; result: ImportResult } | { ok: false; error: string };

export async function importRun(client: SupabaseClient, runDir: string): Promise<ImportRunResult> {
  const loaded = loadRun(runDir);
  if (!loaded.ok) return loaded;
  const run = loaded.run;

  try {
    const state = await fetchImportState(client, run.manifest.run_id);
    const check = checkImportable(run.manifest, state);
    if (!check.ok) return check;

    const existing = await fetchExistingListings(client);
    const plan = planImport(run, existing);
    const payload = buildPayload(run, plan, state.latest?.run_id ?? null);

    // 書き込みは DB 関数の中で1トランザクションにまとめる（途中で失敗すれば何も反映されない）。
    const { error } = await client.rpc('apply_suumo_import', { payload });
    if (error) return { ok: false, error: `取り込みに失敗しました（何も反映されていません）: ${error.message}` };

    return { ok: true, result: { run_id: run.manifest.run_id, counts: plan.counts, warnings: check.warnings } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
```

- [ ] **Step 4: 成功を確認する**

Run: `npx vitest run tests/import-apply.test.ts`
Expected: PASS

- [ ] **Step 5: `scripts/import-run.ts` を作る**

```ts
import { join } from 'node:path';
import { createServiceClient } from '../lib/db/supabaseClient';
import { importRun } from '../lib/import/apply';
import { runDirOf } from '../lib/runs/paths';
import { RUN_ID_PATTERN } from '../lib/runs/time';

try {
  process.loadEnvFile(join(process.cwd(), '.env.local'));
} catch {
  // .env.local が無い場合はそのまま
}

async function main(): Promise<number> {
  const runId = process.argv[2];
  if (!runId || !RUN_ID_PATTERN.test(runId)) {
    console.log('使い方: npm run import -- <run_id>（例: 20261205-143012）');
    return 1;
  }
  const client = createServiceClient();
  if (!client) {
    console.log('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定のため、取り込めません。');
    return 1;
  }

  const result = await importRun(client, runDirOf(runId));
  if (!result.ok) {
    console.log(`取り込みませんでした: ${result.error}`);
    return 1;
  }
  for (const w of result.result.warnings) console.log(`警告: ${w}`);
  const c = result.result.counts;
  console.log(`取り込み完了: ${runId}`);
  console.log(`新規 ${c.new} / 更新 ${c.updated} / 再掲載 ${c.reappeared} / 掲載終了 ${c.ended}`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error('予期しないエラーが発生しました:', err);
    process.exitCode = 1;
  });
```

- [ ] **Step 6: 旧方式のファイルを削除する**

```bash
git rm lib/db/listings.ts tests/listings.test.ts
```

- [ ] **Step 7: 全テストと型チェックを実行する**

Run: `npm test && npx tsc --noEmit`
Expected: すべて PASS、型エラーなし

- [ ] **Step 8: コミット**

```bash
git add lib/import/apply.ts scripts/import-run.ts tests/import-apply.test.ts
git commit -m "feat: 取り込みコマンドを追加し、旧方式のupsertを削除"
```

- [ ] **Step 9: 実際に取り込んで確認する（Task 5 の SQL がユーザーによって適用された後）**

1. Run: `npm run import -- <Task 4 Step 12 の run_id>`
   Expected: `取り込み完了`、`新規 N / 更新 0 / 再掲載 0 / 掲載終了 0`（N は CSV の行数）
2. もう一度同じコマンドを実行する
   Expected: `取り込みませんでした: この回はすでに取り込まれています`
3. Run: `npm run fetch:chuo` を実行し、新しい run_id で `npm run import -- <新しい run_id>`
   Expected: 新規はほぼ0、更新は前回とほぼ同数。掲載終了は0〜数件
4. 古い方の run_id を再度取り込もうとする
   Expected: `取り込み済み` で拒否される
5. ユーザーに、Supabase のダッシュボードで次を確認してもらう
   - `suumo_snapshots` の件数が2回分ある
   - `suumo_listings` の `first_seen_on` が1回目の日付のまま
   - `scrape_runs` に2行ある

---

## Task 8: UI 用の API（取得の起動・回の一覧・取り込み）

**Files:**
- Create: `lib/runs/listRuns.ts`
- Create: `lib/runs/startFetch.ts`
- Create: `lib/runs/apiTypes.ts`
- Create: `app/api/fetch/route.ts`
- Create: `app/api/fetch/cancel/route.ts`
- Create: `app/api/runs/route.ts`
- Create: `app/api/runs/[runId]/import/route.ts`
- Create: `tests/list-runs.test.ts`

**Interfaces:**
- Consumes: `SUUMO_DATA_DIR`, `runDirOf`（Task 4）、lock 関連（Task 4）、`readManifest`, `LOG_FILE`, `CANCEL_FILE`, `Manifest`（Task 3）、`makeRunId`, `RUN_ID_PATTERN`（Task 2）、`checkImportable`, `ImportedRunRef`（Task 6）、`importRun`, `ImportResult`（Task 7）、`createServiceClient`
- Produces:
  - `listRuns(dataDir: string): RunEntry[]`、`readLogTail(runDir: string, maxLines?: number): string[]`
  - `startFetch(): { ok: true; runId: string } | { ok: false; error: string }`、`requestCancel(): { ok: true } | { ok: false; error: string }`
  - API（すべて JSON。エラー時は `{ error: string }` と 4xx/5xx）:
    - `GET /api/fetch` → `FetchStatusResponse`
    - `POST /api/fetch` → `{ run_id: string }`
    - `POST /api/fetch/cancel` → `{ ok: true }`
    - `GET /api/runs` → `RunsResponse`
    - `POST /api/runs/[runId]/import` → `ImportResult`

- [ ] **Step 1: `tests/list-runs.test.ts` を書く**

```ts
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listRuns, readLogTail } from '../lib/runs/listRuns';
import { LOG_FILE, writeManifest, type Manifest } from '../lib/runs/manifest';

let dir: string;
afterEach(() => {
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
});

function manifest(runId: string): Manifest {
  return {
    schema_version: 1,
    site: 'suumo',
    run_id: runId,
    fetched_on: '2026-12-05',
    started_at: '2026-12-05T14:30:12+09:00',
    finished_at: null,
    status: 'completed',
    status_detail: null,
    max_pages: 100,
    csv_rows: 0,
    total_areas: 0,
    areas: [],
  };
}

describe('listRuns', () => {
  it('run_id形式のフォルダだけを新しい順に返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    for (const id of ['20261204-100000', '20261205-100000']) {
      mkdirSync(join(dir, id));
      writeManifest(join(dir, id), manifest(id));
    }
    mkdirSync(join(dir, 'not-a-run'));
    writeFileSync(join(dir, '.lock'), '{}');

    const runs = listRuns(dir);
    expect(runs.map((r) => r.run_id)).toEqual(['20261205-100000', '20261204-100000']);
    expect(runs[0].manifest?.run_id).toBe('20261205-100000');
    expect(runs[0].error).toBeNull();
  });

  it('manifestが読めない回はエラーとして返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    mkdirSync(join(dir, '20261205-100000'));
    const runs = listRuns(dir);
    expect(runs[0].manifest).toBeNull();
    expect(runs[0].error).not.toBeNull();
  });

  it('フォルダが無ければ空', () => {
    expect(listRuns(join(tmpdir(), 'does-not-exist-xyz'))).toEqual([]);
  });
});

describe('readLogTail', () => {
  it('ログの末尾を指定行数だけ返す', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    writeFileSync(join(dir, LOG_FILE), 'a\nb\nc\n', 'utf8');
    expect(readLogTail(dir, 2)).toEqual(['b', 'c']);
  });

  it('ログが無ければ空', () => {
    dir = mkdtempSync(join(tmpdir(), 'list-runs-test-'));
    expect(readLogTail(dir)).toEqual([]);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run tests/list-runs.test.ts`
Expected: FAIL（モジュールが無い）

- [ ] **Step 3: `lib/runs/listRuns.ts` を作る**

```ts
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOG_FILE, readManifest, type Manifest } from './manifest';
import { RUN_ID_PATTERN } from './time';

export interface RunEntry {
  run_id: string;
  manifest: Manifest | null;
  error: string | null;
}

export function listRuns(dataDir: string): RunEntry[] {
  if (!existsSync(dataDir)) return [];
  return readdirSync(dataDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && RUN_ID_PATTERN.test(d.name))
    .map((d) => d.name)
    .sort()
    .reverse()
    .map((runId) => {
      const result = readManifest(join(dataDir, runId));
      return result.ok
        ? { run_id: runId, manifest: result.manifest, error: null }
        : { run_id: runId, manifest: null, error: result.error };
    });
}

export function readLogTail(runDir: string, maxLines = 40): string[] {
  const path = join(runDir, LOG_FILE);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter((l) => l.length > 0);
  return lines.slice(-maxLines);
}
```

- [ ] **Step 4: 成功を確認する**

Run: `npx vitest run tests/list-runs.test.ts`
Expected: PASS

- [ ] **Step 5: `lib/runs/startFetch.ts` を作る**

```ts
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CANCEL_FILE } from './manifest';
import { getActiveLock, writeLock } from './lock';
import { SUUMO_DATA_DIR, runDirOf } from './paths';
import { makeRunId } from './time';

const TSX_CLI = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
const FETCH_SCRIPT = join(process.cwd(), 'scripts', 'fetch-niigata.ts');

export type StartFetchResult = { ok: true; runId: string } | { ok: false; error: string };

// 取得は数十分かかるため、UI のサーバーから切り離した別プロセスで動かす
// （ブラウザを閉じたり再読み込みしたりしても止まらない）。
export function startFetch(): StartFetchResult {
  const active = getActiveLock(SUUMO_DATA_DIR);
  if (active) return { ok: false, error: `別の取得が実行中です（run_id: ${active.run_id}）` };

  const startedAt = new Date();
  const runId = makeRunId(startedAt);
  const runDir = runDirOf(runId);
  mkdirSync(runDir, { recursive: true });

  // 通常のログはスクリプト自身が fetch.log に書く。ここでは異常終了時のエラー出力だけを残す。
  const stderrFd = openSync(join(runDir, 'fetch.stderr.log'), 'a');
  try {
    const child = spawn(process.execPath, [TSX_CLI, FETCH_SCRIPT, 'all', '--run-id', runId], {
      cwd: process.cwd(),
      detached: true,
      stdio: ['ignore', 'ignore', stderrFd],
      windowsHide: true,
      env: process.env,
    });
    child.unref();
    if (!child.pid) return { ok: false, error: '取得プロセスを起動できませんでした' };
    // スクリプトが自分でロックを書く前に二度押しされても弾けるよう、起動直後に同じ pid で書いておく。
    writeLock(SUUMO_DATA_DIR, { pid: child.pid, run_id: runId, started_at: startedAt.toISOString() });
    return { ok: true, runId };
  } finally {
    closeSync(stderrFd);
  }
}

export type RequestCancelResult = { ok: true } | { ok: false; error: string };

// Windows ではシグナルでの安全な停止ができないため、cancel ファイルで伝える。
// 取得側はページごとに確認し、取れた分を書き出してから止まる。
export function requestCancel(): RequestCancelResult {
  const active = getActiveLock(SUUMO_DATA_DIR);
  if (!active) return { ok: false, error: '実行中の取得はありません' };
  writeFileSync(join(runDirOf(active.run_id), CANCEL_FILE), new Date().toISOString(), 'utf8');
  return { ok: true };
}
```

- [ ] **Step 6: `lib/runs/apiTypes.ts` を作る**

```ts
import type { Manifest } from './manifest';
import type { LockInfo } from './lock';

export interface FetchStatusResponse {
  active: LockInfo | null;
  // 実行中の回、無ければ最新の回
  run_id: string | null;
  manifest: Manifest | null;
  log_tail: string[];
  cancel_requested: boolean;
}

export interface RunSummary {
  run_id: string;
  manifest: Manifest | null;
  error: string | null;
  imported: boolean;
  importable: boolean;
  import_error: string | null;
  warnings: string[];
}

export interface ImportHistoryRow {
  run_id: string;
  fetched_on: string;
  status: string;
  csv_rows: number;
  new_count: number;
  updated_count: number;
  ended_count: number;
  reappeared_count: number;
  imported_at: string;
}

export interface RunsResponse {
  db_configured: boolean;
  db_error: string | null;
  runs: RunSummary[];
  imports: ImportHistoryRow[];
  // 最後に取り込んだ回のエリアごとの件数（件数が大きく減ったエリアを強調するため）
  last_imported_area_rows: Record<string, number>;
}
```

- [ ] **Step 7: `app/api/fetch/route.ts` を作る**

cacheComponents が有効なため、GET は先頭で `await connection()` を呼び、ビルド時に事前レンダリングされないようにする（`node_modules/next/dist/docs/01-app/03-api-reference/04-functions/connection.md`）。

```ts
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { connection } from 'next/server';
import { getActiveLock } from '@/lib/runs/lock';
import { listRuns, readLogTail } from '@/lib/runs/listRuns';
import { CANCEL_FILE } from '@/lib/runs/manifest';
import { SUUMO_DATA_DIR, runDirOf } from '@/lib/runs/paths';
import { startFetch } from '@/lib/runs/startFetch';
import type { FetchStatusResponse } from '@/lib/runs/apiTypes';

export async function GET() {
  await connection();
  const active = getActiveLock(SUUMO_DATA_DIR);
  const runs = listRuns(SUUMO_DATA_DIR);
  const target = active ? runs.find((r) => r.run_id === active.run_id) : runs[0];
  const runId = active?.run_id ?? target?.run_id ?? null;

  const body: FetchStatusResponse = {
    active,
    run_id: runId,
    manifest: target?.manifest ?? null,
    log_tail: runId ? readLogTail(runDirOf(runId)) : [],
    cancel_requested: runId ? existsSync(join(runDirOf(runId), CANCEL_FILE)) : false,
  };
  return Response.json(body);
}

export async function POST() {
  const result = startFetch();
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ run_id: result.runId });
}
```

- [ ] **Step 8: `app/api/fetch/cancel/route.ts` を作る**

```ts
import { requestCancel } from '@/lib/runs/startFetch';

export async function POST() {
  const result = requestCancel();
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ ok: true });
}
```

- [ ] **Step 9: `app/api/runs/route.ts` を作る**

```ts
import { connection } from 'next/server';
import { createServiceClient } from '@/lib/db/supabaseClient';
import { checkImportable, type ImportedRunRef } from '@/lib/import/validate';
import { listRuns } from '@/lib/runs/listRuns';
import { SUUMO_DATA_DIR } from '@/lib/runs/paths';
import type { ImportHistoryRow, RunSummary, RunsResponse } from '@/lib/runs/apiTypes';

export async function GET() {
  await connection();
  const client = createServiceClient();
  let imports: (ImportHistoryRow & { started_at: string })[] = [];
  let lastImportedAreaRows: Record<string, number> = {};
  let dbError: string | null = null;

  if (client) {
    const res = await client
      .from('scrape_runs')
      .select(
        'run_id, started_at, fetched_on, status, csv_rows, new_count, updated_count, ended_count, reappeared_count, imported_at'
      )
      .eq('site', 'suumo')
      .order('started_at', { ascending: false });
    if (res.error) {
      dbError = res.error.message;
    } else {
      imports = (res.data ?? []) as (ImportHistoryRow & { started_at: string })[];
      if (imports.length > 0) {
        const areaRes = await client
          .from('scrape_run_areas')
          .select('area_key, row_count')
          .eq('site', 'suumo')
          .eq('run_id', imports[0].run_id);
        if (areaRes.error) dbError = areaRes.error.message;
        else {
          lastImportedAreaRows = Object.fromEntries(
            ((areaRes.data ?? []) as { area_key: string; row_count: number }[]).map((a) => [a.area_key, a.row_count])
          );
        }
      }
    }
  }

  const importedIds = new Set(imports.map((i) => i.run_id));
  const latest: ImportedRunRef | null = imports[0] ? { run_id: imports[0].run_id, started_at: imports[0].started_at } : null;
  const canCheck = client !== null && dbError === null;

  const runs: RunSummary[] = listRuns(SUUMO_DATA_DIR).map((entry) => {
    const imported = importedIds.has(entry.run_id);
    if (!entry.manifest) {
      return { ...entry, imported, importable: false, import_error: entry.error, warnings: [] };
    }
    if (!canCheck) {
      return {
        ...entry,
        imported,
        importable: false,
        import_error: client ? `DBに接続できません: ${dbError}` : 'Supabaseの接続情報が未設定です',
        warnings: [],
      };
    }
    const check = checkImportable(entry.manifest, { latest, alreadyImported: imported });
    return check.ok
      ? { ...entry, imported, importable: true, import_error: null, warnings: check.warnings }
      : { ...entry, imported, importable: false, import_error: check.error, warnings: [] };
  });

  const body: RunsResponse = {
    db_configured: client !== null,
    db_error: dbError,
    runs,
    imports: imports.slice(0, 30).map((i) => ({
      run_id: i.run_id,
      fetched_on: i.fetched_on,
      status: i.status,
      csv_rows: i.csv_rows,
      new_count: i.new_count,
      updated_count: i.updated_count,
      ended_count: i.ended_count,
      reappeared_count: i.reappeared_count,
      imported_at: i.imported_at,
    })),
    last_imported_area_rows: lastImportedAreaRows,
  };
  return Response.json(body);
}
```

- [ ] **Step 10: `app/api/runs/[runId]/import/route.ts` を作る**

```ts
import type { NextRequest } from 'next/server';
import { createServiceClient } from '@/lib/db/supabaseClient';
import { importRun } from '@/lib/import/apply';
import { runDirOf } from '@/lib/runs/paths';
import { RUN_ID_PATTERN } from '@/lib/runs/time';

export async function POST(_req: NextRequest, ctx: RouteContext<'/api/runs/[runId]/import'>) {
  const { runId } = await ctx.params;
  if (!RUN_ID_PATTERN.test(runId)) {
    return Response.json({ error: `run_idの形式が不正です: ${runId}` }, { status: 400 });
  }
  const client = createServiceClient();
  if (!client) {
    return Response.json({ error: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY が未設定です' }, { status: 500 });
  }
  const result = await importRun(client, runDirOf(runId));
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json(result.result);
}
```

- [ ] **Step 11: 型チェックと lint**

Run: `npx tsc --noEmit && npm run lint`
Expected: エラーなし（`RouteContext` は Next が生成する型。`npm run dev` を一度起動して型を生成してから再実行する必要がある場合がある）

- [ ] **Step 12: API を手で確認する**

1. `npm run dev` を起動する（`http://127.0.0.1:3000`）
2. Run: `curl -s http://127.0.0.1:3000/api/runs`
   Expected: `runs` に Task 4・7 で作った回が並び、取り込み済みの回は `imported: true`
3. Run: `curl -s http://127.0.0.1:3000/api/fetch`
   Expected: `active: null`、`run_id` が最新の回
4. Run: `curl -s -X POST http://127.0.0.1:3000/api/runs/../import`
   Expected: 404 または 400（フォルダ外にアクセスできない）

（取得の開始は、全域の取得が数十分かかるため Task 9 の UI 確認で行う）

- [ ] **Step 13: コミット**

```bash
git add lib/runs/listRuns.ts lib/runs/startFetch.ts lib/runs/apiTypes.ts app/api tests/list-runs.test.ts
git commit -m "feat: 取得の起動・回の一覧・取り込みのAPIを追加"
```

---

## Task 9: 実行用 UI

**Files:**
- Create: `app/_components/Dashboard.tsx`
- Modify: `app/page.tsx`（全面置き換え）
- Modify: `app/layout.tsx`

**Interfaces:**
- Consumes: `FetchStatusResponse`, `RunsResponse`, `RunSummary`（Task 8）、`formatStopReason`（Task 3）、API（Task 8）

- [ ] **Step 1: `app/_components/Dashboard.tsx` を作る**

```tsx
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FetchStatusResponse, RunSummary, RunsResponse } from '@/lib/runs/apiTypes';
import type { Manifest } from '@/lib/runs/manifest';
import { formatStopReason } from '@/lib/suumo/stopReason';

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

// 前回取り込んだ回と比べて、この割合を下回ったエリアを強調する。
const DROP_WARN_RATIO = 0.7;

type Message = { kind: 'info' | 'error'; text: string } | null;

async function postJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

// 描画中に Date.now() を呼ぶと描画が純粋でなくなる（react-hooks の lint 対象）ため、現在時刻は state で渡す。
function elapsed(startedAt: string, now: number): string {
  const sec = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000));
  return `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, '0')}秒`;
}

function StatusBadge({ status }: { status: Manifest['status'] }) {
  return <span className={`rounded px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function Dashboard() {
  const [fetchStatus, setFetchStatus] = useState<FetchStatusResponse | null>(null);
  const [runs, setRuns] = useState<RunsResponse | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState(false);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());
  const wasActive = useRef(false);

  const loadFetchStatus = useCallback(async () => {
    const res = await fetch('/api/fetch', { cache: 'no-store' });
    if (res.ok) setFetchStatus((await res.json()) as FetchStatusResponse);
    setNow(Date.now());
  }, []);

  const loadRuns = useCallback(async () => {
    const res = await fetch('/api/runs', { cache: 'no-store' });
    if (res.ok) setRuns((await res.json()) as RunsResponse);
  }, []);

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
      const { run_id } = await postJson<{ run_id: string }>('/api/fetch');
      setMessage({ kind: 'info', text: `取得を開始しました（${run_id}）。新潟県全域で数十分かかります。` });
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
      await postJson('/api/fetch/cancel');
      setMessage({ kind: 'info', text: '中止を要求しました。現在のページの処理が終わり次第止まります。' });
      await loadFetchStatus();
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    }
  };

  const importRun = async (run: RunSummary) => {
    const lines = [`${run.run_id} を Supabase に取り込みますか？`, ...run.warnings.map((w) => `・${w}`)];
    if (!window.confirm(lines.join('\n'))) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await postJson<{ counts: { new: number; updated: number; reappeared: number; ended: number } }>(
        `/api/runs/${run.run_id}/import`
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
            disabled={busy || active !== null}
            className="rounded bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            新潟県全域を取得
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
                {run.manifest && <StatusBadge status={run.manifest.status} />}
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
```

- [ ] **Step 2: `app/page.tsx` を全面的に置き換える**

```tsx
import { Dashboard } from './_components/Dashboard';

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-6 py-10">
      <header>
        <h1 className="text-2xl font-semibold">brumby-collector</h1>
        <p className="text-sm text-zinc-600">
          SUUMO（新潟県・中古一戸建て）の取得と、Supabaseへの取り込みを行います。取得結果を確認してから取り込んでください。
        </p>
      </header>
      <Dashboard />
    </main>
  );
}
```

- [ ] **Step 3: `app/layout.tsx` を変更する**

- `metadata` を `{ title: 'brumby-collector', description: 'SUUMOの取得とSupabaseへの取り込み' }` に変える
- `<html lang="en"` を `<html lang="ja"` に変える

- [ ] **Step 4: 型チェック・lint・テスト**

Run: `npx tsc --noEmit && npm run lint && npm test`
Expected: エラーなし、すべて PASS

- [ ] **Step 5: UI を実際に操作して確認する**

`npm run dev` で `http://127.0.0.1:3000` を開き、次を確認する。

1. 「取得結果の一覧」に既存の回が並び、取り込み済みの回は「取り込み済み」と表示される
2. 回の `run_id` を押すと、エリアごとの表が開く
3. 「新潟県全域を取得」を押す
   - ボタンが押せなくなる
   - 経過時間、エリアの進捗、ログが3秒ごとに更新される
4. ブラウザを再読み込みしても、取得中の表示が続く（プロセスが止まっていない）
5. 「中止」を押す
   - 数秒〜十数秒で止まる
   - その回が「中断」になり、取得できたエリアの分の件数が出る
6. 中断した回の「Supabaseに取り込む」を押す
   - 警告付きの確認ダイアログが出る
   - 取り込むと、新規・更新・掲載終了の件数が表示され、取り込み履歴に1行増える
7. 同じ回、またはそれより古い回の取り込みボタンは押せず、理由が表示される
8. 別の端末から `http://<このPCのIPアドレス>:3000` に接続できない（127.0.0.1 のみで待ち受けている）

全域の取得を最後まで通す確認（数十分）は、時間が取れるときにユーザーと一緒に行う。

- [ ] **Step 6: コミット**

```bash
git add app/_components/Dashboard.tsx app/page.tsx app/layout.tsx
git commit -m "feat: 取得・取り込み用のUIを追加"
```

---

## Task 10: README の更新と最終確認

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README の「取得の実行」節を置き換える**

`## 取得の実行` から `CSVは \`data/\` 配下に出力されます（確認用・バックアップ用。Gitでは管理しません）。` までを、次に置き換える。また、冒頭の説明文「CSV出力とSupabaseへの保存を行うバッチツールです。」を「CSVに出力し、内容を確認してからSupabaseへ取り込むツールです。」に変える。`SUPABASE_URL` の説明にある `0001_create_suumo_listings.sql` は `0001`〜`0003` のマイグレーションに書き換える。

````markdown
## 使い方（UI）

```bash
npm run dev
```

ブラウザで http://127.0.0.1:3000 を開きます（このPCからのみ接続できます）。

1. 「新潟県全域を取得」を押す（36エリア、1リクエスト3秒間隔のため数十分かかります）
2. 「取得結果の一覧」で、エリアごとの件数・終了理由・前回との差を確認する
3. 問題がなければ「Supabaseに取り込む」を押す

## 使い方（コマンド）

```bash
# 新潟県全域を取得（data/suumo/<run_id>/ に listings.csv・manifest.json・fetch.log を出力）
npm run fetch

# 動作確認用に1エリアだけ取得
npm run fetch:chuo

# 取得した回をSupabaseに取り込む
npm run import -- <run_id>
```

`MAX_PAGES` 環境変数で1エリアあたりの最大取得ページ数を変更できます（既定100）。上限に達したエリアは「最後まで取り切れていない」扱いになり、掲載終了の判定をしません。

## データの保存方法

- `suumo_snapshots`：取得のたびに、見えた物件を全件記録します（追記のみ）。分析の元データです
- `suumo_listings`：物件1件1行の現在の状態です。初回掲載日（`first_seen_on`）、最終確認日（`last_seen_on`）、掲載終了日（`ended_on`）、掲載中か（`is_active`）を持ちます。掲載が終わった物件も削除しません
- `scrape_runs` / `scrape_run_areas`：取り込んだ回と、エリアごとの結果の記録です

取り込みのルール：

- 同じ回は2度取り込めません。古い回を後から取り込むこともできません
- 掲載終了は、最後のページまで取り切れたエリアで、今回の取得に含まれなかった物件だけに付けます
- 1回の取り込みは、全部成功するか全部取り消されるかのどちらかです

詳しくは `docs/superpowers/specs/2026-12-05-suumo-csv-import-ui-design.md` を参照してください。
````

- [ ] **Step 2: 最終確認**

Run: `npm test && npx tsc --noEmit && npm run lint && npm run build`
Expected: すべて成功

- [ ] **Step 3: コミット**

```bash
git add README.md
git commit -m "docs: READMEを新しい取得・取り込みの流れに更新"
```

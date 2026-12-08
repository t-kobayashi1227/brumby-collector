# brumby-collector

不動産ポータルサイト（SUUMO・アットホーム）から **新潟県の中古一戸建て** の掲載情報を取得し、CSVに出力し、内容を確認してから Supabase に取り込むツールです。

- 取得（CSV出力）と取り込み（Supabaseへの保存）を **2段階に分けて** います。取得結果を確認してから取り込めます
- ブラウザの画面（ローカル専用UI）からも、コマンドからも実行できます
- 取得のたびの記録（snapshots）と、物件ごとの現在の状態（listings）を両方残し、初回掲載日・掲載終了日などを追えます
- アットホームの取得は **既定では無効** です（[アットホームの取得](#アットホームの取得既定では無効)を参照）

実装の経緯・方針は社内メモ「brumby-collector 経緯と実装方針」、詳しい設計は [`docs/design.md`](docs/design.md) を参照してください。

---

## 目次

1. [全体の流れ](#全体の流れ)
2. [必要な環境](#必要な環境)
3. [セットアップ](#セットアップ)
4. [使い方（画面）](#使い方画面)
5. [使い方（コマンド）](#使い方コマンド)
6. [アットホームの取得（既定では無効）](#アットホームの取得既定では無効)
7. [出力されるファイル](#出力されるファイル)
8. [データの保存方法と取り込みのルール](#データの保存方法と取り込みのルール)
9. [位置参照情報（町丁目の緯度経度）の更新](#位置参照情報町丁目の緯度経度の更新)
10. [ソースの構成](#ソースの構成)
11. [テスト・開発](#テスト開発)
12. [アクセスのマナーと注意事項](#アクセスのマナーと注意事項)

---

## 全体の流れ

```
[① 取得]  画面の「取得」ボタン or npm run fetch
            │  各エリアの一覧ページを3秒間隔で取得（robots.txt確認、ブロック検知で停止）
            ▼
          data/<site>/<run_id>/
            ├ listings.csv   … 物件の行（緯度経度まで付与済み）
            ├ manifest.json  … 実行結果（エリアごとの件数・終了理由など）
            └ fetch.log      … ログ（画面の進捗表示に使う）
            │
[② 確認]  画面の「取得結果の一覧」で件数・終了理由・前回との差を確認
            │
[③ 取り込み] 画面の「Supabaseに取り込む」 or npm run import -- <run_id>
            ▼
          Supabase（snapshots / listings / 実行記録）
```

- **取得の段階ではDBに書き込みません。** DBへの反映は取り込みの段階だけで行います
- `run_id` は取得を始めた日時（日本時間、`YYYYMMDD-HHmmss`、例 `20261205-143012`）です
- `data/` はGitの管理対象外です。CSVは消さずに残るため、取り込みのやり直しや確認に使えます

## 必要な環境

- Node.js 20.9 以上（Next.js 16 の要件）
- Supabase プロジェクト（取り込みを行う場合のみ）

## セットアップ

```bash
npm install
cp .env.example .env.local
```

`.env.local` に以下を設定します。

| 変数 | 必須 | 内容 |
|---|---|---|
| `SUPABASE_URL` | 取り込む場合 | Supabase プロジェクトのURL |
| `SUPABASE_SERVICE_ROLE_KEY` | 取り込む場合 | service_role 鍵（サーバー側でのみ使用） |
| `FETCH_UA` | 任意 | SUUMOへのアクセス時のUser-Agent。未設定なら `brumby-collector/0.1`。連絡先を含めておくと、サイト運営側が異常に気づいた際にブロック前に連絡をもらえる可能性がある、というマナー的な項目 |
| `ATHOME_FETCH_ENABLED` | 任意 | `1` でアットホームの取得を有効にする（後述） |
| `ATHOME_FETCH_UA` | アットホーム利用時 | アットホームへのアクセス時のUser-Agent（後述） |
| `MAX_PAGES` | 任意 | 1エリアあたりの最大取得ページ数（SUUMO既定100、アットホーム既定50）。コマンド実行時に環境変数で指定 |

Supabase の接続情報が未設定でも、取得（CSV出力）はできます。取り込みだけができません。

### Supabase の準備

`supabase/migrations/` のマイグレーションを、**番号順に `0000` から `0007` まで全部** 適用してください。

クラウドの Supabase に新しいプロジェクトを作る場合の手順：

1. Supabase のダッシュボードでプロジェクトを作る
2. SQL Editor を開き、`0000_enable_postgis.sql` から `0007_add_athome_image_url.sql` までを、1ファイルずつ番号順に貼り付けて実行する
   - `0003` の先頭で `0001`・`0002` で作ったテーブルを消して作り直します。新しいプロジェクトでもエラーにはなりません
3. Project Settings → API（Data API）で Project URL と `service_role` 鍵を確認し、`.env.local` の `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` に設定する
4. 画面を開き、取得結果の一覧にDBエラーが出ていないことを確認する

| ファイル | 内容 |
|---|---|
| `0000` | PostGIS 拡張の有効化（物件の位置を表す `location` 列で使う） |
| `0001`〜`0003` | SUUMO用テーブル（`suumo_snapshots` / `suumo_listings`）、実行記録（`scrape_runs` / `scrape_run_areas`）、取り込み関数 |
| `0004` | 新テーブルへの権限付与 |
| `0005` | アットホーム用テーブル（`athome_snapshots` / `athome_listings`）と取り込み関数 |
| `0006`・`0007` | 画像URL列の追加（SUUMO・アットホーム） |

## 使い方（画面）

```bash
npm run dev
```

ブラウザで http://127.0.0.1:3000 を開きます。開発サーバーは `127.0.0.1` だけで待ち受けるため、**このPCからのみ操作できます**（他サイトからの送信はCSRF対策で拒否します）。

1. 上部のタブで対象サイト（SUUMO / アットホーム）を選ぶ
2. 「新潟県全域を取得」を押す
   - SUUMOは36エリア、1リクエスト3秒間隔のため数十分かかります
   - 実行中は進捗（ログ）が表示されます。「中止」を押すと、現在のページの処理が終わり次第止まり、取れた分までは保存されます
   - 同じサイトの取得を同時に2つ動かすことはできません
3. 「取得結果の一覧」で、エリアごとの件数・終了理由・最後まで取り切れたか・前回との差を確認する
   - 前回取り込んだ回より件数が大きく減った（7割未満）エリアがあると警告が出ます
   - 途中で止まった回（`partial` / `aborted`）も取り込めますが、警告が出ます
4. 問題がなければ「Supabaseに取り込む」を押す

## 使い方（コマンド）

```bash
# SUUMO：新潟県全域を取得（data/suumo/<run_id>/ に出力）
npm run fetch

# SUUMO：動作確認用に1エリア（新潟市中央区）だけ取得
npm run fetch:chuo

# SUUMO：任意のエリアを指定して取得（エリアキーは lib/suumo/areas.ts を参照）
npx tsx scripts/fetch-niigata.ts <エリアキー>

# 最大ページ数を変えて取得
MAX_PAGES=5 npm run fetch

# 取得した回をSupabaseに取り込む（SUUMO）
npm run import -- <run_id>

# アットホームの回を取り込む
npm run import -- <run_id> --site athome
```

> Windows の PowerShell で環境変数を指定する場合は `$env:MAX_PAGES=5; npm run fetch` のようにします。

`MAX_PAGES` の上限に達したエリアは「最後まで取り切れていない」扱いになり、そのエリアでは掲載終了の判定を行いません。

## アットホームの取得（既定では無効）

利用の可否を担当者に確認中のため、既定では動きません。確認がとれた場合だけ、`.env.local` に次の2つを設定します。

- `ATHOME_FETCH_ENABLED=1`
- `ATHOME_FETCH_UA`：アクセス時に送るUser-Agent。アットホームはUser-Agentでボットを判定しており、既定の `brumby-collector/0.1` では画像認証の画面になります

```bash
# 対象エリアを取得（data/athome/<run_id>/ に出力）
npm run fetch:athome

# 1エリアだけ取得
npx tsx scripts/fetch-athome.ts niigata_chuo
```

- 対象は新潟県全域の37エリア（新潟市8区・19市・10町村、`lib/athome/areas.ts`）。CSVの列はSUUMOと同じです
- SUUMOと同じく、robots.txtの確認・3秒間隔・403/429/画像認証の検知で全体を停止します。画像認証を解く・Cookieを使い回す・IPを変えるといった回避はしません
- 画面では上部の「アットホーム」タブから、取得・取り込みができます
- 取り込み先は `athome_snapshots` / `athome_listings` です。取り込みのルールはSUUMOと同じです

## 出力されるファイル

### `listings.csv`

UTF-8（BOM付き）・CRLF のため、Excelでそのまま開けます。列は次のとおりです（SUUMO・アットホーム共通）。

| 列 | 内容 |
|---|---|
| `run_id` / `area_key` | どの回・どのエリアの取得で見つかったか |
| `fetched_on` | 取得日 |
| `listing_id` / `listing_url` | 物件ID・物件ページのURL |
| `city` / `ward` / `town` / `chome` / `address_raw` | 市・区・町名・丁目・掲載住所 |
| `price_man` | 価格（万円） |
| `land_area_m2` / `building_area_m2` | 土地面積・建物面積（㎡） |
| `layout` / `layout_rooms` / `layout_type` / `layout_storage` | 間取り（元の表記・部屋数・種類・納戸等） |
| `built_ym` | 築年月 |
| `station_raw` / `walk_minutes` | 交通（元の表記）・徒歩分数 |
| `lat` / `lng` / `geo_precision` | 緯度経度と、その精度（`chome` / `town` / `ward` / `city`） |
| `image_url` | 物件画像のURL |

### `manifest.json`

回全体の状態（`running` / `completed` / `partial` / `aborted`）、エリアごとの件数、終了理由、最後まで取り切れたか（`fully_covered`）などを記録します。

エリアごとの終了理由：

| 終了理由 | 意味 | 掲載終了の判定 |
|---|---|---|
| `last_page_reached` | 最終ページまで取得した | する |
| `no_results` | 該当物件なし | する |
| `max_pages_reached` | `MAX_PAGES` の上限で打ち切った | しない |
| `blocked` | 403/429/画像認証などを検知して停止した（全体を停止） | しない |
| `fetch_error` | 通信エラーで停止した | しない |
| `parse_unrecognized` | ページの構造を認識できず停止した | しない |
| `cancelled` | 画面から中止された | しない |

## データの保存方法と取り込みのルール

### テーブル

| テーブル | 内容 |
|---|---|
| `suumo_snapshots` | 取得のたびに、見えた物件を全件記録（追記のみ）。分析の元データ |
| `suumo_listings` | 物件1件1行の現在の状態。初回掲載日（`first_seen_on`）、最終確認日（`last_seen_on`）、掲載終了日（`ended_on`）、掲載中か（`is_active`）を持つ。掲載が終わった物件も削除しない |
| `scrape_runs` / `scrape_run_areas` | 取り込んだ回と、エリアごとの結果の記録（両サイト共通） |
| `athome_snapshots` / `athome_listings` | アットホーム用（構成はSUUMOと同じ） |

テーブルと列の解説、読み方の例は [`docs/database.md`](docs/database.md) にまとめています。

### 取り込みのルール

- 同じ回は2度取り込めません。すでに取り込んだ最新の回より古い回も取り込めません（古い順にしか取り込めない）
- CSVの列・行数・`run_id` が manifest と合わない回、0件の回は取り込めません
- 新しく見えた物件は追加し、既存の物件は最新の値で更新します。掲載終了だった物件がまた見えた場合は掲載中に戻します
- 掲載終了は、**最後のページまで取り切れたエリア** で、**今回の取得に含まれなかった物件** だけに付けます
- 1回の取り込みはDB側の関数で1つのトランザクションとして反映するため、全部成功するか全部取り消されるかのどちらかです。失敗した場合は原因を直して同じ回をもう一度取り込めます

## 位置参照情報（町丁目の緯度経度）の更新

物件の住所から緯度経度を求めるため、国交省の「位置参照情報」を変換したファイルを `lib/geocode/data/` に同梱しています（Git管理）。通常は更新不要です。

更新する場合、ダウンロードには利用規約への同意操作が必要なため、自動取得はできません。以下の手順で手動取得してください。

1. https://nlftp.mlit.go.jp/isj/ を開き、「大字・町丁目レベル位置参照情報」のダウンロードサービスへ進む
2. 利用規約に同意し、新潟県・最新年度を選択してzipをダウンロード
3. zipを解凍し、CSV（Shift_JIS）を適当な場所に置く
4. 変換スクリプトを実行する

```bash
npm run build:town-points -- <解凍したCSVのパス>
```

次の2つのファイルが生成されます。

- `lib/geocode/data/niigata-town-points.csv`（city,ward,town,lat,lng）：町名単位の代表点（丁目・番町ごとの平均）
- `lib/geocode/data/niigata-chome-points.csv`（city,ward,label,town,lat,lng）：丁目・番町ごとの代表点（例: `東大通1丁目`, `古町通13番町`）

住所（`address_raw`）は、まず丁目・番町単位（`chome`）、次に町名単位（`town`）で突き合わせ、どちらにも一致しなければ区・市単位（`ward` / `city`）の代表点にフォールバックします。どの精度で求めたかは `geo_precision` 列で分かります。

## ソースの構成

```
app/                 画面（Dashboard・サイト切替タブ）と、画面から呼ぶAPI
  api/fetch/           取得の開始・中止
  api/runs/            取得結果の一覧・取り込み
lib/
  collector/           両サイト共通の取得処理（通信・robots.txt確認、ページ送り、行の組み立て、CSV、ジオコーディング付与、manifest作成）
  suumo/ athome/       サイトごとの部分（エリア一覧、一覧ページのURL、一覧ページの解析）
  import/              取り込みの検証・計画（純粋関数）・DBへの反映
  runs/                取得結果（data/<site>/<run_id>/）の管理、ロック、画面からの取得の起動、件数減少の検知、CSRF対策
  geocode/             住所から緯度経度を求める（位置参照情報）
  db/                  Supabaseクライアント
  sites.ts             サイトごとの保存先・スクリプト・取り込み先テーブルの定義
scripts/
  fetch-niigata.ts     SUUMOの取得
  fetch-athome.ts      アットホームの取得
  import-run.ts        取り込み
  build-town-points.ts 位置参照情報の変換
supabase/migrations/ DBのマイグレーション
tests/               テスト（Vitest）と、解析用のHTMLフィクスチャ
docs/                設計書（design.md）・データベース解説書（database.md）
```

## テスト・開発

```bash
npm test        # テスト（Vitest）
npm run lint    # ESLint
npm run build   # 本番ビルド
```

## アクセスのマナーと注意事項

- 1リクエストごとに3秒以上の間隔を空け、robots.txt で禁止されたページは取得しません
- 403 / 429 / 画像認証などのブロックを検知したら、その時点で全体を停止します。回避の操作は行いません
- ページの構造が変わって解析できなくなった場合も停止します（`parse_unrecognized`）。サイト側の変更に合わせて `lib/<site>/parse.ts` の修正が必要です
- `SUPABASE_SERVICE_ROLE_KEY` は強い権限を持つ鍵です。`.env.local` はGitに含めず、外部に公開しないでください

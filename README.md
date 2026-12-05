# brumby-collector

不動産ポータルサイト（SUUMO・アットホーム）から新潟県の中古一戸建て掲載情報を取得し、CSVに出力し、内容を確認してからSupabaseへ取り込むツールです。
アットホームの取得は既定では無効です（後述の「アットホームの取得」を参照）。
（実装の経緯・方針は社内メモ「brumby-collector 経緯と実装方針」を参照）

## セットアップ

```bash
npm install
cp .env.example .env.local
```

`.env.local` に以下を設定してください。

- `FETCH_UA`（任意）：SUUMOへのアクセス時に送るUser-Agent。未設定なら既定値（`brumby-collector/0.1`）を使う。
  連絡先を含めると、サイト運営側が異常なアクセスに気づいた際にブロックの前に連絡してもらえる可能性がある、という程度のマナー的な項目であり必須ではない。
- `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`（任意）：Supabaseプロジェクトの接続情報
  （`supabase/migrations/0001`〜`0007` のマイグレーションを適用済みのプロジェクト。0005・0007 はアットホーム用）。
  未設定の場合も取得（CSV出力）はできますが、Supabaseへの取り込みはできません。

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

## アットホームの取得（既定では無効）

利用の可否を担当者に確認中のため、既定では動きません。確認がとれた場合だけ、`.env.local` に次の2つを設定します。

- `ATHOME_FETCH_ENABLED=1`
- `ATHOME_FETCH_UA`：アクセス時に送るUser-Agent。アットホームはUser-Agentでボットを判定しており、既定の `brumby-collector/0.1` では画像認証の画面になる

```bash
# 対象エリアを取得（data/athome/<run_id>/ に listings.csv・manifest.json・fetch.log を出力）
npm run fetch:athome

# 1エリアだけ取得
npx tsx scripts/fetch-athome.ts niigata_chuo
```

- 対象は新潟県全域の37エリア（新潟市8区・19市・10町村、`lib/athome/areas.ts`）。CSVの列はSUUMOと同じ
- SUUMOと同じく、robots.txtの確認・3秒間隔・403/429/画像認証の検知で全体を停止する。画像認証を解く・Cookieを使い回す・IPを変えるといった回避はしない
- `MAX_PAGES` の既定は50
- 画面では上部の「アットホーム」タブから、取得・取り込みができる。コマンドで取り込む場合は `npm run import -- <run_id> --site athome`
- 取り込み先は `athome_snapshots` / `athome_listings`（`supabase/migrations/0005_add_athome_tables.sql`）。取り込みのルールはSUUMOと同じ

## データの保存方法

- `suumo_snapshots`：取得のたびに、見えた物件を全件記録します（追記のみ）。分析の元データです
- `suumo_listings`：物件1件1行の現在の状態です。初回掲載日（`first_seen_on`）、最終確認日（`last_seen_on`）、掲載終了日（`ended_on`）、掲載中か（`is_active`）を持ちます。掲載が終わった物件も削除しません
- `scrape_runs` / `scrape_run_areas`：取り込んだ回と、エリアごとの結果の記録です

取り込みのルール：

- 同じ回は2度取り込めません。古い回を後から取り込むこともできません
- 掲載終了は、最後のページまで取り切れたエリアで、今回の取得に含まれなかった物件だけに付けます
- 1回の取り込みは、全部成功するか全部取り消されるかのどちらかです

詳しくは設計書 `docs/design.md` を参照してください。
テーブルと列の解説、読み方の例は `docs/database.md` にまとめています。

## 位置参照情報（町丁目の緯度経度）の取得方法

国交省の「位置参照情報ダウンロードサービス」は利用規約への同意操作が必要なため、自動ダウンロードはできません。以下の手順で手動取得してください。

1. https://nlftp.mlit.go.jp/isj/ を開き、「大字・町丁目レベル位置参照情報」のダウンロードサービスへ進む
2. 利用規約に同意し、新潟県・最新年度を選択してzipをダウンロード
3. zipを解凍し、CSV（Shift_JIS）を適当な場所に置く
4. 変換スクリプトを実行する

```bash
npx tsx scripts/build-town-points.ts <解凍したCSVのパス>
```

成功すると以下の2つのファイルが生成され、Gitで管理されます。

- `lib/geocode/data/niigata-town-points.csv`（city,ward,town,lat,lng）：町名単位の代表点（丁目・番町ごとの平均）
- `lib/geocode/data/niigata-chome-points.csv`（city,ward,label,town,lat,lng）：丁目・番町ごとの正確な代表点（例: `東大通1丁目`, `古町通13番町`）

取得した物件の住所（`address_raw`）を、まず丁目・番町単位（`chome`）、次に町名単位（`town`）で突き合わせ、どちらにも一致しなければ区・市単位（`ward`/`city`）の代表点にフォールバックします。`geo_precision` 列でどの精度で求めたかが分かります。

## ソースの構成

- `lib/collector/`：両サイト共通の取得処理（通信・robots.txtの確認、ページ送り、行の組み立て、CSV、ジオコーディング結果の付与、manifestの作成）
- `lib/suumo/`・`lib/athome/`：サイトごとの部分（エリアの一覧、一覧ページのURL、一覧ページの解析）
- `lib/import/`：取り込みの検証・計画・反映
- `lib/runs/`：取得結果（`data/<site>/<run_id>/`）の管理、ロック、画面からの取得の起動
- `lib/geocode/`：住所から緯度経度を求める（位置参照情報）
- `scripts/`：取得（`fetch-niigata.ts`・`fetch-athome.ts`）、取り込み（`import-run.ts`）、位置参照情報の変換（`build-town-points.ts`）

## テスト

```bash
npm test
```

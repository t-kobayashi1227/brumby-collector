# brumby-collector

SUUMOから新潟県の中古一戸建て掲載情報を取得し、CSV出力とSupabaseへの保存を行うバッチツールです。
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
  （`supabase/migrations/0001_create_suumo_listings.sql` を適用済みのプロジェクト）。
  未設定の場合はSupabaseへの書き込みをスキップし、CSV出力のみ行う。

## 取得の実行

```bash
# 新潟市中央区のみ
npm run fetch:chuo

# 任意のエリアを複数指定（キーは lib/suumo/areas.ts 参照）
npx tsx scripts/fetch-niigata.ts nagaoka sanjo

# 新潟県全域（市区町村30件以上 × 最大10ページ、1リクエスト3秒間隔のため数十分かかる）
npm run fetch:all
```

`MAX_PAGES` 環境変数で1エリアあたりの最大取得ページ数を変更できます（既定10）。

CSVは `data/` 配下に出力されます（確認用・バックアップ用。Gitでは管理しません）。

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
- `lib/geocode/data/niigata-chome-points.csv`（city,ward,label,lat,lng）：丁目・番町ごとの正確な代表点（例: `東大通1丁目`, `古町通13番町`）

取得した物件の住所（`address_raw`）を、まず丁目・番町単位（`chome`）、次に町名単位（`town`）で突き合わせ、どちらにも一致しなければ区・市単位（`ward`/`city`）の代表点にフォールバックします。`geo_precision` 列でどの精度で求めたかが分かります。

## テスト

```bash
npm test
```

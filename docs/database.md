# データベース解説書（brumby-collector）

SUUMOから取得した新潟県の中古一戸建ての掲載情報を、Supabase（プロジェクト brumby-poc）にどう保存しているかの解説です。別プロジェクトや分析でデータを使う人向けに書いています。

- テーブルの定義：`supabase/migrations/0003_rebuild_listings_with_snapshots.sql`、権限は `0004_grant_table_privileges.sql`、メイン画像のURLは `0006_add_suumo_image_url.sql`。アットホーム用は `0005_add_athome_tables.sql` と `0007_add_athome_image_url.sql`
- 設計の経緯：`docs/superpowers/specs/2026-12-05-suumo-csv-import-ui-design.md`

---

## 1. テーブルの一覧と、それぞれが必要かどうか

Supabaseのダッシュボード（Table Editor の `public` スキーマ）に見えるものは次のとおりです。**すべて必要なので、削除しないでください。**

| 名前 | 種類 | 作ったもの | 必要か | 役割 |
|---|---|---|---|---|
| `suumo_listings` | テーブル | このツール | 必要 | 物件ごとの最新の状態（1物件1行）。別プロジェクトが主に読む |
| `suumo_snapshots` | テーブル | このツール | 必要 | 取得のたびの全件記録。分析の元データ |
| `athome_listings` | テーブル | このツール | 必要 | アットホームの物件ごとの最新の状態。列は `suumo_listings` と同じ |
| `athome_snapshots` | テーブル | このツール | 必要 | アットホームの取得のたびの全件記録。列は `suumo_snapshots` と同じ |
| `scrape_runs` | テーブル | このツール | 必要 | 取り込んだ回の記録（`site` 列で SUUMO とアットホームを区別） |
| `scrape_run_areas` | テーブル | このツール | 必要 | 回ごと・エリアごとの取得結果。掲載終了を判定した根拠 |
| `spatial_ref_sys` | テーブル | PostGIS（拡張機能） | 必要 | 座標系の定義表。緯度経度の計算に使う |
| `geometry_columns` | ビュー | PostGIS（拡張機能） | 必要 | 位置情報の列の一覧（自動で作られる） |
| `geography_columns` | ビュー | PostGIS（拡張機能） | 必要 | 同上 |

### PostGISのテーブルについて

- `spatial_ref_sys`、`geometry_columns`、`geography_columns` は、位置情報を扱う拡張機能 **PostGIS** を入れると自動で作られます。このツールが作ったものではありません
- `suumo_listings.location`（地図上の点）と、「ある地点から半径○km以内」のような検索は、PostGISを使っています。**削除すると位置情報の列が動かなくなります**
- Supabaseのセキュリティの警告（Security Advisor）に「`spatial_ref_sys` でRLSが無効」と出ることがあります。これは拡張機能が持つ表で、中身は公開情報（座標系の定義）なので、そのままで問題ありません

### 関数

テーブルとは別に、取り込み用の関数 `apply_suumo_import` と `apply_athome_import`（アットホーム用、中身は同じ）があります。取り込みを「全部成功するか、全部取り消されるか」のどちらかにするための関数です。サーバー側の鍵（service_role）からしか呼べません。

---

## 2. 全体の関係

```
scrape_runs（回）  1 ─┬─ 多  scrape_run_areas（回 × エリア）
                      └─ 多  suumo_snapshots（回 × 物件）
                                      │ listing_id で対応
                              suumo_listings（物件、1物件1行）
```

- 1回の取得・取り込みを **回**（`run_id`）と呼びます。`run_id` は取得を始めた日時（日本時間）で、例は `20261205-111842` です
- `suumo_snapshots` と `suumo_listings` は `listing_id`（SUUMOの物件番号）で対応します
- 回を削除すると、その回の `scrape_run_areas` と `suumo_snapshots` も一緒に消えます（`suumo_listings` は消えません）

### 例：3回取得したとき

| 回 | 物件A | 物件B | 物件C |
|---|---|---|---|
| 12/1 | 2,000万 | 1,500万 | なし |
| 12/8 | 1,900万（値下げ） | 1,500万 | 980万（新着） |
| 12/15 | 1,900万 | なし（消えた） | 980万 |

- `suumo_snapshots`：7行。全回・全物件の記録が残る（削除も上書きもしない）
- `suumo_listings`：3行。値は最新に更新される
  - A：価格 1,900万、掲載中
  - B：掲載終了日 12/15、掲載中ではない（行は削除しない）
  - C：初回掲載日 12/8、掲載中

---

## 3. 各テーブルの列

### 3.1 `suumo_listings`：物件ごとの最新の状態

**別プロジェクトから使うときは、基本的にこのテーブルを読みます。** 掲載中の物件だけ欲しいときは `is_active = true` で絞り込みます。

| 列 | 型 | 内容 | 例 |
|---|---|---|---|
| `listing_id` | text（主キー） | SUUMOの物件番号 | `21934325` |
| `listing_url` | text | 物件ページのURL | `https://suumo.jp/chukoikkodate/...` |
| `area_key` | text | どのエリアの取得で見つかったか（SUUMOのエリア名） | `niigatashikita` |
| `city` | text | 市（郡部は郡名） | `新潟市` |
| `ward` | text | 区。区がない市は空文字 | `北区` |
| `town` | text | 町名 | `新崎` |
| `chome` | text | 町名＋丁目 | `新崎1丁目` |
| `address_raw` | text | SUUMOに載っている住所そのまま | `新潟県新潟市北区新崎１` |
| `price_man` | integer | 価格（万円） | `898` |
| `land_area_m2` | numeric | 土地面積（㎡） | `143.8` |
| `building_area_m2` | numeric | 建物面積（㎡） | `115.84` |
| `layout` | text | 間取り（表記そのまま） | `4LDK`、`3LDK+S` |
| `layout_rooms` | integer | 部屋数 | `4` |
| `layout_type` | text | 部屋数以外の部分 | `LDK` |
| `layout_storage` | integer | 納戸（S）の数 | `0` |
| `built_ym` | text | 築年月（年-月） | `1991-05` |
| `station_raw` | text | 交通（表記そのまま） | `ＪＲ白新線「新崎」徒歩12分` |
| `walk_minutes` | integer | 駅から徒歩の分数。バス利用などで徒歩だけで表せないときは空 | `12` |
| `lat` / `lng` | double precision | 緯度・経度 | `37.922435` / `139.152211` |
| `location` | geography | 地図上の点。`lat` と `lng` から自動計算される。距離の検索に使う | — |
| `geo_precision` | text | 位置の精度（下の表を参照） | `chome` |
| `image_url` | text | メイン画像のURL。一覧ページに載っている物件写真の1枚目の縮小版（192×144）。写真のない掲載では空 | `https://img01.suumo.com/jj/resizeImage?src=...&w=192&h=144` |
| `first_seen_on` | date | 初回掲載日（初めて見つけた取得日） | `2026-12-05` |
| `last_seen_on` | date | 最終確認日（最後に見えた取得日） | `2026-12-05` |
| `last_run_id` | text | 最後に見えた回の `run_id` | `20261205-111842` |
| `ended_on` | date | 掲載終了日（見えなくなった最初の取得日）。掲載中は空 | — |
| `is_active` | boolean | 掲載中か | `true` |

**位置の精度（`geo_precision`）**

緯度経度は、物件の正確な位置ではありません。住所から求めた「その地域の代表点」です。

| 値 | 意味 |
|---|---|
| `chome` | 丁目の代表点 |
| `town` | 町の代表点 |
| `ward` | 区の代表点 |
| `city` | 市の代表点 |
| 空 | 住所から位置を特定できなかった（緯度経度も空） |

**メイン画像（`image_url`）について**

- SUUMOの画像サーバー上のURLを保存しているだけで、画像そのものは保存していません。SUUMO側で掲載が終わると表示できなくなることがあります
- アットホームの `image_url` は、一覧ページに埋め込まれたデータの写真1枚目（`https://www.athome.co.jp/image_files/path/...`）です。こちらも画像そのものは保存していません
- 物件写真の著作権は掲載元（不動産会社など）にあります。社内の分析や確認に使う分には問題になりにくいですが、別プロジェクトで一般に公開する画面に表示する場合は、利用条件を確認してください

### 3.2 `suumo_snapshots`：取得のたびの全件記録

**分析の元データです。** 取り込みのたびに、その回に見えた物件を全件、全項目そのまま追記します。削除も上書きもしません。

- 主キー：`run_id` と `listing_id` の組み合わせ（同じ回に同じ物件は1行だけ）
- 物件の項目（`listing_url`〜`geo_precision`、`image_url`）は `suumo_listings` と同じです。ただし `location` はありません
- 固有の列は次のとおりです

| 列 | 内容 |
|---|---|
| `run_id` | どの回の記録か |
| `site` | サイト名。今は常に `suumo` |
| `observed_on` | その回の取得日 |
| `area_key` | その回にどのエリアで見つかったか |

### 3.3 `scrape_runs`：取り込んだ回の記録

1回の取り込みで1行増えます。

| 列 | 内容 |
|---|---|
| `run_id`、`site` | 回の識別子（主キー） |
| `fetched_on` | 取得日 |
| `started_at` / `finished_at` | 取得の開始・終了日時 |
| `status` | 取得の結果。`completed`（完了）、`partial`（一部のエリアで失敗）、`aborted`（中断） |
| `csv_rows` | 取得した件数 |
| `new_count` | 新規の物件数 |
| `updated_count` | 前回から引き続き掲載されていた物件数 |
| `ended_count` | 今回、掲載終了と判定した物件数 |
| `reappeared_count` | 一度掲載終了になってから、また出てきた物件数 |
| `imported_at` | 取り込んだ日時 |
| `manifest` | 取得時の実行結果ファイル（manifest.json）の中身そのまま |

### 3.4 `scrape_run_areas`：回ごと・エリアごとの取得結果

1回の取り込みで、エリアの数（今は36）だけ行が増えます。

| 列 | 内容 |
|---|---|
| `run_id`、`site`、`area_key` | 主キー |
| `pages_fetched` | 取得した一覧のページ数 |
| `stop_reason` | 取得を終えた理由（下の表を参照） |
| `stop_detail` | エラーの詳細など |
| `fully_covered` | そのエリアを最後まで取り切れたか |
| `row_count` | そのエリアで取得した件数 |

**取得を終えた理由（`stop_reason`）**

| 値 | 意味 | 最後まで取り切れたか |
|---|---|---|
| `last_page_reached` | 最後のページまで取得した | ○ |
| `no_results` | 該当する物件がなかった | ○ |
| `max_pages_reached` | ページ数の上限（100）で打ち切った | × |
| `blocked` | アクセスを拒否された（403、429、画像認証など） | × |
| `fetch_error` | 通信エラー | × |
| `parse_unrecognized` | ページの構造が想定と違った | × |
| `cancelled` | 画面から中止した | × |

---

## 4. 取り込みのときに何が起きるか

取り込みは、画面の「取り込む」ボタンか `npm run import -- <run_id>` で行います。

1. その回の全件を `suumo_snapshots` に追記する
2. `suumo_listings` を次のように更新する

| 物件の状況 | `suumo_listings` での扱い |
|---|---|
| 初めて見つけた | 行を追加。初回掲載日・最終確認日は今回の取得日 |
| 前回も掲載されていた | 項目を最新の値に更新。最終確認日を今回の取得日に |
| 一度消えた後、また出てきた | 掲載中に戻し、掲載終了日を空に。**初回掲載日は最初の日のまま** |
| 掲載中だったのに、今回見えなかった | **最後まで取り切れたエリアの物件だけ**、掲載終了（`is_active = false`、`ended_on` = 今回の取得日）にする |

3. `scrape_runs` と `scrape_run_areas` に、この回の記録を追加する

**安全のための決まり**

- 途中で失敗したエリアでは、掲載終了の判定をしません。取れなかった物件を「売れた」と誤って判定しないためです
- 取り込みは古い回から順にしかできません。同じ回は2回取り込めません
- 1回の取り込みは、全部成功するか全部取り消されるかのどちらかです。途中まで反映された状態にはなりません

**掲載終了日の精度について**

ポータルサイトからは、成約したかどうかまでは分かりません。「一覧から消えた＝売れた、または取り下げられた」とみなしています。また、実際に消えたのは前回と今回の取得の間のどこかなので、取得の間隔が短いほど掲載終了日は正確になります。

---

## 5. 権限

| ロール | できること | 使う場面 |
|---|---|---|
| `service_role`（サーバー側の鍵） | 4テーブルの読み書き、取り込み関数の実行 | このツールの取り込み |
| `anon` / `authenticated`（公開用の鍵） | 4テーブルの読み取りのみ | 別プロジェクトや分析から読む |

- 書き込みは service_role だけができます。公開用の鍵からは書き込めません
- service_role の鍵は `.env.local` にだけ置き、ブラウザ側のコードやGitには入れないでください

---

## 6. よく使う読み方の例（SQL）

**掲載中の物件**

```sql
select listing_id, city, ward, price_man, layout, built_ym, first_seen_on
from suumo_listings
where is_active
order by first_seen_on desc;
```

**ある物件の価格の推移**

```sql
select observed_on, price_man
from suumo_snapshots
where listing_id = '21934325'
order by observed_on;
```

**値下げされた物件（初回の価格と最新の価格の比較）**

```sql
select l.listing_id, l.city, l.ward, f.price_man as first_price, l.price_man as latest_price
from suumo_listings l
join lateral (
  select price_man from suumo_snapshots s
  where s.listing_id = l.listing_id
  order by observed_on limit 1
) f on true
where l.price_man < f.price_man;
```

**掲載終了した物件と掲載日数**

```sql
select listing_id, city, ward, price_man, first_seen_on, ended_on,
       ended_on - first_seen_on as days_listed
from suumo_listings
where not is_active
order by ended_on desc;
```

**ある地点から半径2km以内の掲載中の物件**（新潟駅付近の例）

```sql
select listing_id, address_raw, price_man, geo_precision
from suumo_listings
where is_active
  and st_dwithin(location, st_makepoint(139.0611, 37.9116)::geography, 2000);
```

**ある日に掲載されていた物件の一覧**（その日の取得回で絞る）

```sql
select * from suumo_snapshots where observed_on = '2026-12-05';
```

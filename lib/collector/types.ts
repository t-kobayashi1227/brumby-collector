// 取得処理で SUUMO・アットホームに共通する型。

// エリアに含まれる市区町村。区のない市町村では ward は空文字。
export interface AreaTarget {
  city: string;
  ward: string;
}

// 取得の単位（1つの一覧ページの系列）。
export interface AreaConfig {
  key: string;
  // 一覧の1ページ目のパス。2ページ目以降の URL はサイトごとの規則で作る。
  listPath: string;
  // このエリアの一覧に載る市区町村。住所がどれにも一致しない物件は対象外として除く。
  targets: AreaTarget[];
}

// 一覧ページから読み取った1件分の生の値（各サイトの解析結果をこの形にそろえる）。
export interface RawListingItem {
  listingId: string | null;
  listingUrl: string | null;
  addressRaw: string | null;
  priceText: string | null;
  landAreaText: string | null;
  buildingAreaText: string | null;
  layoutText: string | null;
  builtText: string | null;
  stationText: string | null;
  // 一覧に載っている物件写真の1枚目（メイン画像）の URL。取れないサイトや写真のない掲載では null／省略。
  imageUrl?: string | null;
}

// 一覧ページ1枚の解析結果。
export interface ParsedPage {
  // 一覧として認識できたか（物件が1件以上ある、または「該当なし」の表示がある）。
  recognized: boolean;
  noResults: boolean;
  items: RawListingItem[];
  hasNextPage: boolean;
}

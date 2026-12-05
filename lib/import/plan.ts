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

// 既存の {site}_listings の状態と今回の回の内容から、反映する内容を計算する（DB には触れない）。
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

import type { Manifest } from './manifest';

// 前回取り込んだ回と比べて、この割合を下回ったエリアを警告する。
export const DROP_WARN_RATIO = 0.7;

export function findDroppedAreas(
  manifest: Manifest,
  previous: Record<string, number>,
  ratio = DROP_WARN_RATIO
): string[] {
  return manifest.areas
    .filter((a) => {
      const prev = previous[a.area_key];
      return prev !== undefined && prev > 0 && a.row_count < prev * ratio;
    })
    .map((a) => a.area_key);
}

import { describe, expect, it } from 'vitest';
import type { Manifest } from '../lib/runs/manifest';
import { findDroppedAreas } from '../lib/runs/dropCheck';

function m(rows: Record<string, number>): Manifest {
  return {
    areas: Object.entries(rows).map(([area_key, row_count]) => ({ area_key, row_count })),
  } as unknown as Manifest;
}

describe('findDroppedAreas', () => {
  it('70%未満に減ったエリアを返す', () => {
    expect(findDroppedAreas(m({ a: 69 }), { a: 100 })).toEqual(['a']);
  });
  it('ちょうど70%は対象外', () => {
    expect(findDroppedAreas(m({ a: 70 }), { a: 100 })).toEqual([]);
  });
  it('前回が0または無いエリアは対象外', () => {
    expect(findDroppedAreas(m({ a: 0, b: 0 }), { a: 0 })).toEqual([]);
  });
  it('manifestの順序を保つ', () => {
    expect(findDroppedAreas(m({ c: 1, a: 1, b: 1 }), { a: 10, b: 10, c: 10 })).toEqual(['c', 'a', 'b']);
  });
});

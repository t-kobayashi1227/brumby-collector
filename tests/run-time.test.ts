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

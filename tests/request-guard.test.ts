import { describe, expect, it } from 'vitest';
import { isAllowedLocalRequest } from '../lib/runs/requestGuard';

const h = (init: Record<string, string>) => new Headers(init);

describe('isAllowedLocalRequest', () => {
  it('same-origin は許可', () => expect(isAllowedLocalRequest(h({ 'sec-fetch-site': 'same-origin' }))).toBe(true));
  it('cross-site は拒否', () => expect(isAllowedLocalRequest(h({ 'sec-fetch-site': 'cross-site' }))).toBe(false));
  it('none は許可', () => expect(isAllowedLocalRequest(h({ 'sec-fetch-site': 'none' }))).toBe(true));
  it('外部の origin は拒否', () => expect(isAllowedLocalRequest(h({ origin: 'http://evil.example' }))).toBe(false));
  it('127.0.0.1 の origin は許可', () => expect(isAllowedLocalRequest(h({ origin: 'http://127.0.0.1:3000' }))).toBe(true));
  it('localhost の origin は許可', () => expect(isAllowedLocalRequest(h({ origin: 'http://localhost:3000' }))).toBe(true));
  it('ヘッダー無し（curl など）は許可', () => expect(isAllowedLocalRequest(h({}))).toBe(true));
  it('不正な origin は拒否', () => expect(isAllowedLocalRequest(h({ origin: 'not a url' }))).toBe(false));
});

import { describe, expect, it } from 'vitest';
import { checkedCallback } from './console';

describe('OAuth confirmation redirect', () => {
  it('preserves the reviewed origin, port, path and registered query, including the consent refusal', () => {
    for (const base of [
      'https://chatgpt.com/auth',
      'http://localhost:9234/auth',
      'http://127.0.0.1:1289/auth',
    ]) {
      const configured = base + '?action=login';
      const redirect = configured + '&error=access_denied&state=state';
      expect(checkedCallback(configured, redirect)).toBe(redirect);
    }
  });
  it.each([
    'https://chatgpt.com.evil.test/callback',
    'javascript:alert(1)',
    'blob:https://chatgpt.com/callback',
    '//chatgpt.com/auth',
    'https://user@chatgpt.com/auth',
    'http://localhost.evil.test:3200/auth',
    'https://chatgpt.com:8080/auth',
  ])('refuses an untrusted registered destination %s', (target) => {
    expect(checkedCallback(target, target)).toBeNull();
  });
  it('refuses substitutions, fragments and duplicate response parameters', () => {
    const configured = 'http://localhost:3412/auth';
    for (const url of [
      'http://localhost:1234/auth',
      configured + '/other',
      configured + '?code=x&code=y',
      configured + '#code=y',
      configured + '?next=https://example.com',
    ]) {
      expect(checkedCallback(configured, url)).toBeNull();
    }
  });
});

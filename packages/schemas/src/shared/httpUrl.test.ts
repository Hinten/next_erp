import { describe, expect, it } from 'vitest';

import { isHttpUrl } from './httpUrl';

describe('isHttpUrl', () => {
  it.each(['https://loja.invalid/produto', 'http://loja.invalid', 'HTTPS://LOJA.INVALID/a?b=1#c'])(
    'an absolute web address passes: %s',
    (u) => {
      expect(isHttpUrl(u)).toBe(true);
    },
  );

  it.each([
    ['a script', 'javascript:alert(1)'],
    ['another scheme', 'ftp://loja.invalid/produto'],
    ['a path', '/produto'],
    ['a host with no scheme', 'loja.invalid/produto'],
    ['no scheme before the host', '//loja.invalid/produto'],
    ['an empty text', ''],
    ['nothing', null],
    ['nothing at all', undefined],
  ])('refused: %s', (_caso, u) => {
    expect(isHttpUrl(u)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import {
  ARQUIVO_ID_DE_MENSAGEM_PADROES,
  ARQUIVO_PASTA_DE_MENSAGEM_PADRAO,
  ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO,
} from '@delfrance/schemas';
import { MAX_REPEAT, rulesMatches, rulesPatternFromJs } from './rulesRegex';

/**
 * `rulesPatternFromJs` is the one door a TypeScript regex source goes through
 * on its way into a ruleset. These tests pin both sides of it: the sources the
 * generator prints today pass unchanged, and each construct RE2 and JavaScript
 * read differently is refused. What the accepted sources then DO in a rule is
 * the emulator suite's job (`test/arquivos.rules.test.ts`).
 */
describe('rulesPatternFromJs', () => {
  const CLASSIFIER_SOURCES = [
    ...ARQUIVO_ID_DE_MENSAGEM_PADROES,
    ARQUIVO_PASTA_DE_MENSAGEM_PADRAO,
    ARQUIVO_PASTA_QUE_CONFIRMA_ID_PADRAO,
  ];

  it('prints every classifier source exactly as written', () => {
    expect(CLASSIFIER_SOURCES).toHaveLength(4);
    for (const source of CLASSIFIER_SOURCES) {
      expect(rulesPatternFromJs(source), source).toBe(source);
    }
  });

  it('accepts the portable subset', () => {
    for (const source of [
      '^a$',
      '^[0-9a-f]{128}$',
      '^[^/]+$',
      '^(um|dois)(/.*)?$',
      '^a{2,}b{1,3}c?d+e*$',
      `^a{${String(MAX_REPEAT)}}$`,
      '^wa_.*$',
    ]) {
      expect(rulesPatternFromJs(source), source).toBe(source);
    }
  });

  // Each row is a near-miss of an accepted source above.
  it.each([
    ['no anchors', 'wa_.*'],
    ['no leading anchor', 'wa_.*$'],
    ['no trailing anchor', '^wa_.*'],
    ['an anchor in the middle', '^a$|^b$'],
    ['a second leading anchor', '^a|^b$'],
    ['an escape class', '^chat_\\d+$'],
    ['an escaped dot', '^a\\.b$'],
    ['a word boundary', '^a\\b$'],
    ['a quote, which would end the rules string', "^it's$"],
    ['a space', '^a b$'],
    ['a non-capturing group', '^(?:a|b)$'],
    ['a lookahead', '^a(?=b)$'],
    ['an inline flag', '^(?i)a$'],
    ['an empty class', '^a[]$'],
    ['an empty negated class', '^a[^]$'],
    ['a named class', '^[[:alpha:]]$'],
    ['a class inside a class', '^[a[b]$'],
    ['a brace that is not a repetition', '^a{b}$'],
    ['a repetition count past the RE2 limit', `^a{${String(MAX_REPEAT + 1)}}$`],
    ['an upper bound past the RE2 limit', `^a{1,${String(MAX_REPEAT + 1)}}$`],
    ['a source JavaScript itself refuses', '^a**$'],
    ['an unbalanced group', '^(a$'],
    ['the empty string', ''],
    ['an anchor alone', '^'],
  ])('refuses %s', (_label, source) => {
    expect(() => rulesPatternFromJs(source)).toThrow(/cannot be printed in a rule/);
  });
});

describe('rulesMatches', () => {
  it('prints a matches() call on the given expression', () => {
    expect(rulesMatches('id', '^wa_.*$')).toBe("id.matches('^wa_.*$')");
    expect(rulesMatches('fp', ARQUIVO_PASTA_DE_MENSAGEM_PADRAO)).toBe(
      "fp.matches('^(whatsapp|mercado-livre)(/.*)?$')",
    );
  });

  it('refuses the same sources rulesPatternFromJs does', () => {
    expect(() => rulesMatches('id', 'wa_.*')).toThrow(/cannot be printed in a rule/);
  });
});

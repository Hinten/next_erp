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
 * read differently is refused. What a source then DOES in a rule is the emulator
 * suite's job: `test/rules-regex.rules.test.ts` runs the engine differences
 * this gate is built on, and `test/arquivos.rules.test.ts` the classifier
 * sources.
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
      // An alternation INSIDE a group, at any depth, and a `|` that is a literal
      // member of a class: the near-misses of the top-level rows refused below.
      '^(a|b)$',
      '^(a|(b|c))d$',
      '^((a)|b)$',
      '^[a|b]+$',
      '^[(|)]$',
      // `.` and a negated class under an unbounded repetition.
      '^a.+$',
      '^[^/]*$',
      '^(/.*)?$',
      '^[a-f]{3}$',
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
    ['an alternation outside every group', '^a|b$'],
    ['an alternation after a closed group', '^(a)|b$'],
    ['an alternation between two groups', '^(a|b)|(c|d)$'],
    ['three alternatives outside every group', '^a|b|c$'],
    ['an empty alternative outside every group', '^a|$'],
    ['a single dot, which counts code units in one engine', '^wa_.$'],
    ['an optional dot', '^wa_.?$'],
    ['a counted dot', '^.{3}$'],
    ['a single negated class', '^[^/]$'],
    ['a counted negated class', '^[^/]{3}$'],
    ['a dot closing a group that is then counted', '^(a.){2}$'],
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

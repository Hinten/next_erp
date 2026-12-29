import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc } from 'firebase/firestore';
import { rulesPatternFromJs } from '../src/rulesRegex';
import { EMULATED } from './helpers';

/**
 * What a rules `matches()` does with a regex source, next to what JavaScript
 * does with the same source — the facts `src/rulesRegex.ts` is built on.
 *
 * `rulesPatternFromJs` lets a TypeScript regex source into a ruleset only when
 * both engines read it alike. That claim is about the RULES engine, so only an
 * emulator can check it. Each row runs one source on one value in a rule and
 * in JavaScript, with both verdicts written BY HAND, and then ties the row to
 * the gate:
 *
 * - a source the gate ACCEPTS gives the same verdict in both engines (the one
 *   documented exception is a line terminator under `.`, marked on its row);
 * - a row where the two engines DISAGREE uses a source the gate refuses.
 *
 * The ruleset is this file's own: one `get` rule whose condition picks the
 * source by the first path segment and tests the last segment against it.
 */
interface Caso {
  fonte: string;
  valor: string;
  /** Written by hand: does the rule's `matches()` accept the value? */
  regra: boolean;
  /** Written by hand: does `new RegExp(fonte).test(valor)`? */
  js: boolean;
  /** The line-terminator difference `rulesRegex.ts` documents and accepts. */
  diferencaDocumentada?: true;
}

// One character outside the Basic Multilingual Plane: two UTF-16 code units,
// one code point.
const FORA_DO_BMP = '\u{1F600}';

const CASOS: Caso[] = [
  // A rules matches() tests the whole string; JavaScript searches.
  { fonte: 'b', valor: 'b', regra: true, js: true },
  { fonte: 'b', valor: 'xxb', regra: false, js: true },
  // A `|` outside every group: each anchor binds one alternative in JavaScript.
  { fonte: '^a|b$', valor: 'a', regra: true, js: true },
  { fonte: '^a|b$', valor: 'b', regra: true, js: true },
  { fonte: '^a|b$', valor: 'xxb', regra: false, js: true },
  { fonte: '^a|b$', valor: 'axx', regra: false, js: true },
  { fonte: '^(a)|b$', valor: 'xxb', regra: false, js: true },
  // Near-miss: the same alternation inside a group reads alike.
  { fonte: '^(a|b)$', valor: 'a', regra: true, js: true },
  { fonte: '^(a|b)$', valor: 'b', regra: true, js: true },
  { fonte: '^(a|b)$', valor: 'xxb', regra: false, js: false },
  { fonte: '^(a|b)$', valor: 'axx', regra: false, js: false },
  // "Any character", counted: code points in a rule, UTF-16 code units in
  // JavaScript. The two disagree in either direction.
  { fonte: '^x.$', valor: `x${FORA_DO_BMP}`, regra: true, js: false },
  { fonte: '^[^-]{2}$', valor: FORA_DO_BMP, regra: false, js: true },
  { fonte: '^x.$', valor: 'xy', regra: true, js: true },
  // Near-miss: any NUMBER of them is the same set of strings in both.
  { fonte: '^x.*$', valor: `x${FORA_DO_BMP}`, regra: true, js: true },
  { fonte: '^[^-]+$', valor: FORA_DO_BMP, regra: true, js: true },
  { fonte: '^[^-]+$', valor: `${FORA_DO_BMP}-`, regra: false, js: false },
  // Line terminators under `.`: both stop at a line feed; only JavaScript
  // stops at a carriage return.
  { fonte: '^x.*$', valor: 'x\ny', regra: false, js: false },
  { fonte: '^x.*$', valor: 'x\ry', regra: true, js: false, diferencaDocumentada: true },
];

const FONTES = [...new Set(CASOS.map((caso) => caso.fonte))];
const chave = (fonte: string): string => `f${String(FONTES.indexOf(fonte))}`;

const REGRAS = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /regexLab/{fonte}/valores/{valor} {
      allow get: if ${FONTES.map((fonte) => `(fonte == '${chave(fonte)}' && valor.matches('${fonte}'))`).join('\n        || ')};
    }
  }
}
`;

/** Written by hand: the sources `rulesPatternFromJs` refuses. */
const RECUSADAS = new Set(['b', '^a|b$', '^(a)|b$', '^x.$', '^[^-]{2}$']);
const aceita = (fonte: string): boolean => !RECUSADAS.has(fonte);
const titulo = (caso: Caso): string => `${caso.fonte} on ${JSON.stringify(caso.valor)}`;

describe.skipIf(!EMULATED)('a regex source in a rules matches(), next to JavaScript', () => {
  let env: RulesTestEnvironment;

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: 'demo-erp', firestore: { rules: REGRAS } });
  });

  afterAll(async () => {
    await env.cleanup();
  });

  it.each(CASOS.map((caso) => ({ ...caso, titulo: titulo(caso) })))(
    '$titulo',
    async ({ fonte, valor, regra, js, diferencaDocumentada }) => {
      // The JavaScript column is what JavaScript does.
      expect(new RegExp(fonte).test(valor)).toBe(js);
      // The rule column is what the rules engine does. A missing document is
      // enough: the condition reads the path only.
      const leitura = getDoc(
        doc(env.authenticatedContext('u').firestore(), 'regexLab', chave(fonte), 'valores', valor),
      );
      if (regra) await assertSucceeds(leitura);
      else await assertFails(leitura);
      // The gate: an accepted source reads alike, a row that differs is refused.
      if (regra !== js && !diferencaDocumentada) expect(aceita(fonte)).toBe(false);
      if (aceita(fonte) && !diferencaDocumentada) expect(regra).toBe(js);
    },
  );

  it('agrees with the gate on every source, and has both sides of it', () => {
    for (const fonte of FONTES) {
      if (aceita(fonte)) expect(rulesPatternFromJs(fonte), fonte).toBe(fonte);
      else expect(() => rulesPatternFromJs(fonte), fonte).toThrow(/cannot be printed in a rule/);
    }
    expect(FONTES.filter(aceita).sort()).toEqual(['^(a|b)$', '^[^-]+$', '^x.*$'].sort());
    expect([...RECUSADAS].every((fonte) => FONTES.includes(fonte))).toBe(true);
    // No refusal is vacuous here: every refused source has a row on which the
    // two engines give different verdicts.
    for (const fonte of RECUSADAS) {
      expect(
        CASOS.some((caso) => caso.fonte === fonte && caso.regra !== caso.js),
        fonte,
      ).toBe(true);
    }
  });
});

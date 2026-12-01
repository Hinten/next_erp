import { describe, expect, it } from 'vitest';
import { planHistoricoV2 } from '../2026-08-historico-estoque-v2/transform';
import {
  CAMPOS_LIDOS,
  FAIXA_BARE,
  PREFIXO_BARE,
  limiteSuperiorDoPrefixo,
  planDepositoOuterRef,
} from './transform';

/**
 * The two narrowings of the deposito-outer-ref pass, pinned against the pure
 * decision they must agree with:
 *  - the dry-run / `--apply` pass reads only `FAIXA_BARE` — which must be
 *    EXACTLY the bare prefix, and must contain every value that writes;
 *  - `historicoEstoque` is not walked at all — which holds only while nothing
 *    in this repo can author a non-canonical ref there.
 */

/** `[FAIXA_BARE.de, FAIXA_BARE.ate)` — the range the dry-run / `--apply` pass reads. */
const naFaixa = (s: string): boolean => s >= FAIXA_BARE.de && s < FAIXA_BARE.ate;

describe('FAIXA_BARE — the range is exactly the bare prefix', () => {
  it('is derived from the bare prefix, not typed in', () => {
    expect(FAIXA_BARE).toEqual({ de: 'depositos/', ate: 'depositos0' });
    expect(FAIXA_BARE.de).toBe(PREFIXO_BARE);
    expect(limiteSuperiorDoPrefixo('abc/')).toBe('abc0');
    expect(limiteSuperiorDoPrefixo('a')).toBe('b');
  });

  it.each(['depositos/', 'depositos/x', 'depositos/a/b', 'depositos/dep-2026.01_A', 'depositos/é'])(
    'in range: %s',
    (s) => {
      expect(s.startsWith(PREFIXO_BARE)).toBe(true);
      expect(naFaixa(s)).toBe(true);
    },
  );

  // The near-misses that must stay OUT: one char short, the bound itself, a
  // neighbour sharing the first nine chars, the canonical form, another case.
  it.each([
    'depositos',
    'depositos0',
    'depositos0/x',
    'depositosX',
    'depositos.x',
    'documents/depositos/x',
    'Depositos/x',
    'deposito/x',
    '',
  ])('out of range: %s', (s) => {
    expect(s.startsWith(PREFIXO_BARE)).toBe(false);
    expect(naFaixa(s)).toBe(false);
  });

  it('agrees with startsWith over a generated corpus, including non-ASCII tails', () => {
    // Deterministic LCG, so a failure reproduces.
    let semente = 12345;
    const proximo = (n: number): number => {
      semente = (semente * 1103515245 + 12345) % 2 ** 31;
      return semente % n;
    };
    const raizes = ['depositos/', 'depositos', 'depositos0', 'documents/depositos/', ''];
    const alfabeto = ['d', 'e', 'p', 'o', 's', 'i', 't', '/', '0', '.', '-', 'é', '￿', 'D'];
    let dentro = 0;
    for (let i = 0; i < 20_000; i += 1) {
      let s = raizes[proximo(raizes.length)]!;
      for (let k = proximo(6); k > 0; k -= 1) s += alfabeto[proximo(alfabeto.length)]!;
      expect(naFaixa(s), s).toBe(s.startsWith(PREFIXO_BARE));
      if (naFaixa(s)) dentro += 1;
    }
    // ÂNCORA: both sides of the equivalence were actually exercised.
    expect(dentro).toBeGreaterThan(1000);
    expect(dentro).toBeLessThan(19_000);
  });

  it('every value that WRITES is in range, and what it writes sorts after it', () => {
    const ids = ['dep1', 'dep-2026.01_A', 'Ω', '0', 'z~'];
    for (const id of ids) {
      const v = planDepositoOuterRef(`depositos/${id}`);
      if (v.kind !== 'normalizado') throw new Error(`esperava normalizado para ${id}`);
      expect(naFaixa(v.de), v.de).toBe(true);
      // After the range, so the cursor never meets a rewritten row again.
      expect(naFaixa(v.para), v.para).toBe(false);
      expect(v.para >= FAIXA_BARE.ate, v.para).toBe(true);
    }
  });

  it('holds every normalizado but not every desconhecido — those only --report-only sees', () => {
    // Inside the range but malformed: the apply pass still finds and reports it.
    expect(planDepositoOuterRef('depositos/a/b').kind).toBe('desconhecido');
    expect(naFaixa('depositos/a/b')).toBe(true);
    // Outside the range: invisible to the apply pass by construction.
    for (const valor of ['documents/depositos/a/b', 'filiais/f1', 'documents/filiais/f1']) {
      expect(planDepositoOuterRef(valor).kind).toBe('desconhecido');
      expect(naFaixa(valor)).toBe(false);
    }
  });

  it('refuses a prefix with no ASCII-safe upper bound', () => {
    expect(() => limiteSuperiorDoPrefixo('')).toThrow(RangeError);
    expect(() => limiteSuperiorDoPrefixo('a~')).toThrow(RangeError);
    expect(() => limiteSuperiorDoPrefixo('aé')).toThrow(RangeError);
  });
});

describe('CAMPOS_LIDOS — the walk projection', () => {
  it('is exactly the field the decision reads', () => {
    // `planDepositoOuterRef` takes ONLY the raw `depositoOuterRef`; nothing else
    // of the document reaches a verdict, so nothing else is fetched.
    // `migrate.test.ts` applies the projection and would see a dropped field.
    expect(CAMPOS_LIDOS).toEqual(['depositoOuterRef']);
  });
});

/**
 * Why `historicoEstoque` is not walked, made executable for the half that lives
 * in this repo: the v2 reshape (#933) derives `depositoOuterRef` from the PATH
 * (or, under a legacy auto-id estoque, from the parent estoque's validated ref),
 * and whatever it writes is `ja-canonico` here — never `normalizado`, never
 * `desconhecido`; a row it cannot key gets no patch at all. (The legacy half — the Flutter `HistoricoEstoque` model never
 * stored the field, so imported rows are `ausente` — lives outside this repo;
 * see `transform.ts`'s header.)
 */
describe('historicoEstoque — the v2 reshape only ever writes ja-canonico', () => {
  const caminhos = [
    'produtos/P1/estoques/est-P1-D1/historicoEstoque/r1',
    // Hyphens on both sides of the estoque id.
    'produtos/a-b-c/estoques/est-a-b-c-d-e/historicoEstoque/x',
    // Dots and underscores in the depósito id.
    'produtos/PROD-1/estoques/est-PROD-1-dep-2026.01_A/historicoEstoque/row-1',
    'produtos/P/estoques/est-P-Ω/historicoEstoque/r',
    // A depósito id that is itself the collection's name.
    'produtos/P/estoques/est-P-depositos/historicoEstoque/r',
  ];
  const linhas: Array<[string, Record<string, unknown>]> = [
    ['movimento', { quantidade: -2, quantidadeReservada: 1, quantidadeDepois: 5 }],
    ['movimento sem quantidade', { quantidadeReservada: 1 }],
    ['balanço com antes', { ehBalanco: true, quantidade: 7, quantidadeAntes: 3 }],
    ['balanço sem antes', { ehBalanco: true, quantidade: 7 }],
    ['balanço por tipo', { tipo: 'balanco', quantidade: 1, quantidadeAntes: 1 }],
  ];

  it.each(caminhos)('%s', (caminho) => {
    let comPatch = 0;
    for (const [rotulo, linha] of linhas) {
      const v = planHistoricoV2(linha, caminho);
      if (v.kind !== 'migrado' && v.kind !== 'movimento-desconhecido') {
        throw new Error(`${rotulo}: esperava um patch, veio ${v.kind}`);
      }
      expect(planDepositoOuterRef(v.patch.depositoOuterRef), rotulo).toEqual({
        kind: 'ja-canonico',
      });
      comPatch += 1;
    }
    // ÂNCORA: every row shape produced a patch that was checked.
    expect(comPatch).toBe(linhas.length);
  });

  // Under a legacy AUTO-id estoque the v2 pass reads the keys from the parent
  // estoque document instead of the path — a stored ref, in either accepted form.
  const AUTO_ID = 'produtos/P-1/estoques/Xa9fK2/historicoEstoque/r';
  it.each(['depositos/D-1', 'documents/depositos/D-1', 'depositos/d.2_x'])(
    'auto-id estoque whose parent ref is %s',
    (ref) => {
      for (const [rotulo, linha] of linhas) {
        const v = planHistoricoV2(linha, AUTO_ID, {
          existe: true,
          data: { parentId: 'P-1', depositoOuterRef: ref },
        });
        if (v.kind !== 'migrado' && v.kind !== 'movimento-desconhecido') {
          throw new Error(`${rotulo}: esperava um patch, veio ${v.kind}`);
        }
        expect(planDepositoOuterRef(v.patch.depositoOuterRef), rotulo).toEqual({
          kind: 'ja-canonico',
        });
      }
    },
  );

  it('a row whose keys it cannot resolve yields NO patch at all, never a malformed ref', () => {
    // Near-misses: an empty depósito id in a canonical estoque id, and auto-id
    // estoques whose parent is missing or holds a ref this pass would call
    // desconhecido. The v2 pass refuses them and writes nothing, so it cannot
    // author a `desconhecido` either.
    const semPatch: Array<[string, Parameters<typeof planHistoricoV2>[2]]> = [
      ['produtos/P/estoques/est-P-/historicoEstoque/r', undefined],
      [AUTO_ID, undefined],
      [AUTO_ID, { existe: false }],
      [AUTO_ID, { existe: true, data: { depositoOuterRef: 'documents/depositos/a/b' } }],
      [AUTO_ID, { existe: true, data: { depositoOuterRef: 'filiais/f1' } }],
      [AUTO_ID, { existe: true, data: { depositoOuterRef: 42 } }],
      [AUTO_ID, { existe: true, data: { depositoOuterRef: '' } }],
      // Shapes the shared outerRef reader would fold into one depósito, but which
      // planDepositoOuterRef calls desconhecido: the v2 pass must refuse them too.
      [AUTO_ID, { existe: true, data: { depositoOuterRef: 'depositos//D-1' } }],
      [AUTO_ID, { existe: true, data: { depositoOuterRef: '/depositos/d.2_x' } }],
    ];
    for (const [caminho, pai] of semPatch) {
      const v = planHistoricoV2({ quantidade: 1 }, caminho, pai);
      expect('patch' in v, `${caminho} ${JSON.stringify(pai)} → ${v.kind}`).toBe(false);
    }
  });
});

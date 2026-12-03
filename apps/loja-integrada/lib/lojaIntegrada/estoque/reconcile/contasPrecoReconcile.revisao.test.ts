/**
 * `contasPrecoReconcile.ts`, `tabelaQuePedeRevisaoLi` (master plan step 13, PR 13-f3): the µs a
 * conta's tabela re-point asks a new run by, `depositoQuePedeRevisaoLi`'s twin. Pure; each verdict
 * with its near-miss. Invented ids and stamps only.
 */
import { describe, expect, it } from 'vitest';

import { type ContaPrecoRevistaLi, tabelaQuePedeRevisaoLi } from './contasPrecoReconcile';

const INICIO_US = 1_800_000_000_000_000;
const FIXADAS = { normal: 'tab-n', promocional: 'tab-p' };

const revista = (over: Partial<ContaPrecoRevistaLi> = {}): ContaPrecoRevistaLi => ({
  contaId: 'C1',
  existe: true,
  ativo: true,
  tabelas: FIXADAS,
  nome: '',
  versaoUs: INICIO_US + 5_000,
  criadaUs: INICIO_US - 1_000_000,
  ...over,
});

describe('tabelaQuePedeRevisaoLi', () => {
  it('another normal tabela, or another promotional one ⇒ the conta’s update time', () => {
    expect(
      tabelaQuePedeRevisaoLi(
        revista({ tabelas: { normal: 'tab-m', promocional: 'tab-p' } }),
        FIXADAS,
        INICIO_US,
      ),
    ).toBe(INICIO_US + 5_000);
    expect(
      tabelaQuePedeRevisaoLi(
        revista({ tabelas: { normal: 'tab-n', promocional: null } }),
        FIXADAS,
        INICIO_US,
      ),
    ).toBe(INICIO_US + 5_000);
  });

  it('⚠️ NEAR-MISS: the SAME folded pair ⇒ 0', () => {
    expect(tabelaQuePedeRevisaoLi(revista(), FIXADAS, INICIO_US)).toBe(0);
  });

  it.each([
    ['gone', undefined],
    ['not a conta of the channel', revista({ existe: false })],
    ['inactive', revista({ ativo: false, tabelas: { normal: 'tab-m', promocional: null } })],
    ['no normal tabela any more', revista({ tabelas: null })],
    ['no stamp read', revista({ tabelas: { normal: 'tab-m', promocional: null }, versaoUs: null })],
  ] as const)('%s ⇒ 0', (_n, r) => {
    expect(tabelaQuePedeRevisaoLi(r, FIXADAS, INICIO_US)).toBe(0);
  });

  it('a conta the run did not price: created during the run and never written ⇒ 0; ⚠️ NEAR-MISS written since, or created before the run ⇒ its stamp', () => {
    const criada = revista({ criadaUs: INICIO_US + 10, versaoUs: INICIO_US + 10 });
    expect(tabelaQuePedeRevisaoLi(criada, undefined, INICIO_US)).toBe(0);
    const escrita = revista({ criadaUs: INICIO_US + 10, versaoUs: INICIO_US + 20 });
    expect(tabelaQuePedeRevisaoLi(escrita, undefined, INICIO_US)).toBe(INICIO_US + 20);
    const antiga = revista({ criadaUs: INICIO_US - 1, versaoUs: INICIO_US - 1 });
    expect(tabelaQuePedeRevisaoLi(antiga, undefined, INICIO_US)).toBe(INICIO_US - 1);
  });
});

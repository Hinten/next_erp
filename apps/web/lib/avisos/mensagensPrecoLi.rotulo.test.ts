import { describe, expect, it, vi } from 'vitest';
import { MOTIVO_PRECO_PARADO_LI, TIPO_AVISO } from '@delfrance/schemas';

import { MENSAGENS_POR_TIPO } from './mensagens';

/**
 * The two price avisos that send the operator to the conta page's action quote its
 * REAL label (master plan step 13, PR 13-g). `mensagens.ts` does not import it (the
 * avisos load with every screen, the action's module brings the channel's client), so
 * this is what keeps the two together.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { ROTULO_ATUALIZAR_PRECOS_LI, ROTULO_PERMITIR_BAIXAR_LI } =
  await import('@/lib/loja-integrada/atualizacaoPreco');

const massa = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPrecoParado].corpo({
  loja: 'Conta A',
  produtos: 2,
  motivo: MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa,
});
const naoBaixado = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPrecoNaoBaixado].corpo({
  loja: 'Conta A',
  produtos: 2,
});

describe('the avisos that name "Atualizar preços na loja"', () => {
  it.each([
    ['the mass divergence', massa],
    ['the lowering not sent', naoBaixado],
  ])('%s quotes the button as the page shows it', (_aviso, texto) => {
    expect(texto).toContain(`"${ROTULO_ATUALIZAR_PRECOS_LI}" na tela da conta`);
  });

  it('only the lowering one asks for the opt-in, by the checkbox’s name', () => {
    const opcao = `"${ROTULO_PERMITIR_BAIXAR_LI.toLowerCase()}"`;
    expect(naoBaixado).toContain(opcao);
    expect(massa).not.toContain(opcao);
  });

  it('neither promises the prices at once: the sends leave one at a time', () => {
    expect(massa).toContain('para enviar os preços desta loja');
    expect(`${massa} ${naoBaixado}`).not.toContain('de uma vez');
  });

  it('NEAR MISS — the non-converging aviso sends nobody to the action: it would not help', () => {
    const naoConverge = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPrecoParado].corpo({
      loja: 'Conta A',
      produtos: 2,
      motivo: MOTIVO_PRECO_PARADO_LI.naoConverge,
    });
    expect(naoConverge).not.toContain('Atualizar preços');
  });
});

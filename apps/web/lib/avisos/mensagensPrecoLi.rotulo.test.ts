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

  it('only the lowering one asks for the opt-in, quoting the checkbox as the page shows it', () => {
    // BOTH ways to send ask for it: the /produtos dialog opens with the option off too.
    expect(naoBaixado).toContain(
      `"${ROTULO_ATUALIZAR_PRECOS_LI}" na tela da conta, ou "Enviar preços" na tela de produtos, ` +
        `com a opção "${ROTULO_PERMITIR_BAIXAR_LI}" marcada`,
    );
    // The other one must not name it in ANY case, so only this side folds.
    expect(massa.toLowerCase()).not.toContain(ROTULO_PERMITIR_BAIXAR_LI.toLowerCase());
  });

  it('neither promises the prices at once: the sends leave one at a time', () => {
    expect(massa).toContain('para enviar os preços desta loja');
    expect(`${massa} ${naoBaixado}`).not.toContain('de uma vez');
  });

  it('both say the requested run closes them, once the prices are on the queue', () => {
    expect(massa).toContain(
      '(a conferência iniciada ali também encerra este aviso, ao colocar os preços na fila de envios)',
    );
    expect(naoBaixado).toContain(
      'quando a conferência pedida na tela da conta colocar esses preços na fila de envios, ou ' +
        'quando a conferência diária não encontrar mais nenhum',
    );
  });

  it('the lowering one says the daily run leaves it alone while a long queue drains', () => {
    expect(naoBaixado).toContain(
      '(enquanto houver uma fila grande de envios de preço, ela não reavalia este aviso)',
    );
  });

  it('NEAR MISS — the non-converging aviso sends nobody to the action: it would not help, nor close it', () => {
    const naoConverge = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPrecoParado].corpo({
      loja: 'Conta A',
      produtos: 2,
      motivo: MOTIVO_PRECO_PARADO_LI.naoConverge,
    });
    expect(naoConverge).not.toContain('Atualizar preços');
    expect(naoConverge).not.toContain('fila de envios');
  });
});

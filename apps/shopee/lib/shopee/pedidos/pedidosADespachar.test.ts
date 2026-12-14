import { describe, expect, it } from 'vitest';
import { DIAS_MAXIMO_DESPACHO } from '@delfrance/data/admin/cli';
import { SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS } from '@delfrance/integrations-shopee';

import {
  DEFINICAO_DESPACHO_SHOPEE,
  MOTIVO_STATUS_DESCONHECIDO_SHOPEE,
  STATUS_A_DESPACHAR_SHOPEE,
  USO_PEDIDOS_A_DESPACHAR_SHOPEE,
  classificarPedidoShopee,
  desfechoDaImportacaoShopee,
  janelasDeCriacaoShopee,
} from './pedidosADespachar';
import { SHOPEE_ORDER_STATUS } from './orderStatusMaps';

/** Synthetic clock: 2030-01-01T12:00:00.250Z — a non-whole second on purpose. */
const AGORA_MS = Date.UTC(2030, 0, 1, 12, 0, 0, 250);
const AGORA_S = Math.floor(AGORA_MS / 1000);
const DIA_S = 24 * 60 * 60;

describe('classificarPedidoShopee — a despachar', () => {
  it.each(['READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP'])('%s está a despachar', (status) => {
    expect(classificarPedidoShopee(status)).toEqual({ despachar: true });
  });

  it('o conjunto é exatamente os três, nomeados pelas constantes do canal', () => {
    expect([...STATUS_A_DESPACHAR_SHOPEE].sort()).toEqual(
      [
        SHOPEE_ORDER_STATUS.processed,
        SHOPEE_ORDER_STATUS.readyToShip,
        SHOPEE_ORDER_STATUS.retryShip,
      ].sort(),
    );
  });

  it.each([
    ['UNPAID', 'status-unpaid'],
    ['PENDING', 'status-pending'],
    ['SHIPPED', 'status-shipped'],
    ['TO_CONFIRM_RECEIVE', 'status-to_confirm_receive'],
    ['COMPLETED', 'status-completed'],
    ['IN_CANCEL', 'status-in_cancel'],
    ['CANCELLED', 'status-cancelled'],
    ['TO_RETURN', 'status-to_return'],
  ])('%s fica de fora, contado como %s', (status, motivo) => {
    expect(classificarPedidoShopee(status)).toEqual({ despachar: false, motivo });
  });

  it('⚠️ QUASE-PAR: só o valor EXATO conta — minúsculas, espaço e sufixo ficam de fora', () => {
    for (const quase of [
      'ready_to_ship',
      'Ready_To_Ship',
      ' READY_TO_SHIP',
      'READY_TO_SHIP ',
      'PROCESSED_X',
    ]) {
      expect(classificarPedidoShopee(quase).despachar).toBe(false);
    }
  });

  it('status ausente ou vazio é desconhecido — nunca adivinhado para dentro do plano', () => {
    expect(classificarPedidoShopee(null)).toEqual({
      despachar: false,
      motivo: MOTIVO_STATUS_DESCONHECIDO_SHOPEE,
    });
    expect(classificarPedidoShopee('')).toEqual({
      despachar: false,
      motivo: MOTIVO_STATUS_DESCONHECIDO_SHOPEE,
    });
  });
});

describe('janelasDeCriacaoShopee — o limite de 15 dias do get_order_list', () => {
  it('15 dias cabem numa janela só, exatamente no limite', () => {
    const janelas = janelasDeCriacaoShopee(AGORA_MS, 15);
    expect(janelas).toEqual([{ timeFromS: AGORA_S - 15 * DIA_S, timeToS: AGORA_S }]);
    expect(janelas[0]!.timeToS - janelas[0]!.timeFromS).toBe(SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS);
  });

  it('16 dias viram DUAS janelas, a mais nova primeiro, encostadas no mesmo segundo', () => {
    const janelas = janelasDeCriacaoShopee(AGORA_MS, 16);
    expect(janelas).toEqual([
      { timeFromS: AGORA_S - 15 * DIA_S, timeToS: AGORA_S },
      { timeFromS: AGORA_S - 16 * DIA_S, timeToS: AGORA_S - 15 * DIA_S },
    ]);
  });

  it('1 dia é uma janela de um dia; o agora é arredondado PARA BAIXO uma vez', () => {
    expect(janelasDeCriacaoShopee(AGORA_MS, 1)).toEqual([
      { timeFromS: AGORA_S - DIA_S, timeToS: AGORA_S },
    ]);
  });

  it('o alcance máximo cobre todo o intervalo, sem buraco, sem sobreposição e sem janela larga demais', () => {
    const janelas = janelasDeCriacaoShopee(AGORA_MS, DIAS_MAXIMO_DESPACHO);
    expect(janelas.length).toBe(
      Math.ceil((DIAS_MAXIMO_DESPACHO * DIA_S) / SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS),
    );
    expect(janelas[0]!.timeToS).toBe(AGORA_S);
    expect(janelas.at(-1)!.timeFromS).toBe(AGORA_S - DIAS_MAXIMO_DESPACHO * DIA_S);
    for (const [i, j] of janelas.entries()) {
      expect(j.timeToS - j.timeFromS).toBeGreaterThan(0);
      expect(j.timeToS - j.timeFromS).toBeLessThanOrEqual(SHOPEE_ORDER_LIST_MAX_WINDOW_SECONDS);
      if (i > 0) expect(j.timeToS).toBe(janelas[i - 1]!.timeFromS);
      expect(Number.isInteger(j.timeFromS) && Number.isInteger(j.timeToS)).toBe(true);
    }
  });

  it('recusa um alcance fora de 1–60 dias (o parser já recusa; esta é a segunda trava)', () => {
    expect(() => janelasDeCriacaoShopee(AGORA_MS, 0)).toThrow(RangeError);
    expect(() => janelasDeCriacaoShopee(AGORA_MS, DIAS_MAXIMO_DESPACHO + 1)).toThrow(RangeError);
    expect(() => janelasDeCriacaoShopee(AGORA_MS, 1.5)).toThrow(RangeError);
  });
});

describe('desfechoDaImportacaoShopee — a mesma dobra da rota importar-pedido', () => {
  const base = { pagamentosGravados: 0, acaoFrete: null } as const;

  it('criado e atualizado passam direto', () => {
    expect(desfechoDaImportacaoShopee({ ...base, acao: 'criado' })).toBe('criado');
    expect(desfechoDaImportacaoShopee({ ...base, acao: 'atualizado' })).toBe('atualizado');
  });

  it('um pedido sem mudança que gravou pagamento ou frete conta como atualizado', () => {
    expect(
      desfechoDaImportacaoShopee({ ...base, acao: 'ignorado-sem-mudanca', pagamentosGravados: 1 }),
    ).toBe('atualizado');
    expect(
      desfechoDaImportacaoShopee({
        ...base,
        acao: 'ignorado-sem-mudanca',
        acaoFrete: 'atualizado',
      }),
    ).toBe('atualizado');
  });

  it('QUASE-PAR: sem pagamento e sem frete gravados, continua sem-mudanca', () => {
    expect(desfechoDaImportacaoShopee({ ...base, acao: 'ignorado-sem-mudanca' })).toBe(
      'sem-mudanca',
    );
  });

  it('obsoleto e inexistente são ignorados', () => {
    expect(desfechoDaImportacaoShopee({ ...base, acao: 'ignorado-obsoleto' })).toBe('ignorado');
    expect(desfechoDaImportacaoShopee({ ...base, acao: 'ignorado-inexistente' })).toBe('ignorado');
  });
});

describe('o texto de ajuda', () => {
  it('nomeia os três status, o comando sem separador `--` e só marcadores no lugar de ids', () => {
    for (const s of STATUS_A_DESPACHAR_SHOPEE) expect(DEFINICAO_DESPACHO_SHOPEE).toContain(s);
    expect(USO_PEDIDOS_A_DESPACHAR_SHOPEE).toContain(DEFINICAO_DESPACHO_SHOPEE);
    expect(USO_PEDIDOS_A_DESPACHAR_SHOPEE).toContain('pedidos:a-despachar --project <project-id>');
    expect(USO_PEDIDOS_A_DESPACHAR_SHOPEE).toContain('--conta <integracao-id>');
    expect(USO_PEDIDOS_A_DESPACHAR_SHOPEE).not.toMatch(/pedidos:a-despachar -- /);
  });
});

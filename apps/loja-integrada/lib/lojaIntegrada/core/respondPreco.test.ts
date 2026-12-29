/**
 * The price routes' own answers in `respond.ts` (master plan step 13, PR 13-g): status, code and
 * sentence, whole; the drain's instant in Brasília time, rounded up to the minute; and the push
 * bound's sentence, which names what the push sends. The envelope is the shared one.
 */
import { describe, expect, it } from 'vitest';
import { CODIGO_ERRO_LI, erroContaLojaIntegradaSchema } from '@delfrance/schemas';

import {
  respostaContaSemTabelaNormal,
  respostaDaContaDoPrecoLi,
  respostaPrecoDesligado,
  respostaPrecoDrenando,
  respostaPrecoEmAndamento,
  respostaReconcileEmAndamento,
  respostaSelecaoExcedeLimite,
} from './respond';

async function lida(res: Response) {
  return {
    status: res.status,
    ...erroContaLojaIntegradaSchema.parse((await res.json()) as unknown),
  };
}

describe('the fixed price answers', () => {
  it('the price valve off: 503 LI_PRECO_DESLIGADO', async () => {
    expect(await lida(respostaPrecoDesligado())).toEqual({
      status: 503,
      code: CODIGO_ERRO_LI.precoDesligado,
      error:
        'O preço da Loja Integrada está desligado neste backend (até a migração, ou por configuração). Nada foi enfileirado.',
    });
  });

  it('a running reconcile: 409 LI_RECONCILE_EM_ANDAMENTO with its id, and NOT the stock sentence — the running chain may, or may not, be doing what was asked', async () => {
    const preco = await lida(respostaPrecoEmAndamento('estoque-reconcile-20270115'));
    expect(preco).toEqual({
      status: 409,
      code: CODIGO_ERRO_LI.reconcileEmAndamento,
      error:
        'Uma conferência da Loja Integrada já está em andamento; pode ser a de uma atualização de preços pedida antes para esta conta. Nada novo foi enfileirado: quando ela terminar, se os preços não mudarem na loja, peça de novo.',
      execucaoId: 'estoque-reconcile-20270115',
    });
    const estoque = await lida(respostaReconcileEmAndamento('estoque-reconcile-20270115'));
    expect(estoque.error).toContain('cobre todas as contas');
    expect(preco.error).not.toContain('cobre todas as contas');
  });

  it('each conta refusal: its status and code', async () => {
    const codigos = await Promise.all(
      (['nao-encontrada', 'inativa', 'sem-tabela-normal', 'sem-deposito'] as const).map(
        async (tipo) => {
          const r = await lida(respostaDaContaDoPrecoLi('C1', { tipo }));
          return [tipo, r.status, r.code];
        },
      ),
    );
    expect(codigos).toEqual([
      ['nao-encontrada', 404, CODIGO_ERRO_LI.contaNaoEncontrada],
      ['inativa', 409, CODIGO_ERRO_LI.contaInativa],
      ['sem-tabela-normal', 409, CODIGO_ERRO_LI.contaSemTabelaNormal],
      ['sem-deposito', 409, CODIGO_ERRO_LI.contaSemDeposito],
    ]);
    expect((await lida(respostaContaSemTabelaNormal())).error).toBe(
      'A conta da Loja Integrada não tem tabela de preço normal configurada. Nada foi enfileirado.',
    );
  });
});

describe('respostaPrecoDrenando: the instant it names', () => {
  it('Brasília time, never UTC: an instant whose DAY differs between the two', async () => {
    // 2027-02-01T01:20:00Z is 31/01 22:20 in Brasília.
    const r = await lida(respostaPrecoDrenando(Date.UTC(2027, 1, 1, 1, 20, 0)));
    expect(r).toEqual({
      status: 409,
      code: CODIGO_ERRO_LI.precoDrenando,
      error:
        'Ainda há envios de preço na fila, desta ou de outra conta da Loja Integrada, até por volta de 31/01 às 22:20 (horário de Brasília). Nada foi enfileirado: peça de novo depois disso, ou envie produtos específicos pela tela de produtos.',
    });
  });

  it('a whole minute is unchanged; ⚠️ NEAR-MISS: one ms past it names the NEXT minute (a truncated one would still refuse)', async () => {
    const minuto = Date.UTC(2027, 0, 15, 18, 0, 0, 0);
    expect((await lida(respostaPrecoDrenando(minuto))).error).toContain('15/01 às 15:00 ');
    expect((await lida(respostaPrecoDrenando(minuto + 1))).error).toContain('15/01 às 15:01 ');
    expect((await lida(respostaPrecoDrenando(minuto - 1))).error).toContain('15/01 às 15:00 ');
  });
});

describe('respostaSelecaoExcedeLimite: what the push sends', () => {
  it('the stock sentence as shipped by default; the price push names the price', async () => {
    expect((await lida(respostaSelecaoExcedeLimite(30, 31))).error).toBe(
      'Selecione no máximo 30 variações vinculadas desta conta para enviar o estoque (a seleção tem pelo menos 31). Nada foi enfileirado.',
    );
    expect(await lida(respostaSelecaoExcedeLimite(30, 31, 'preço'))).toEqual({
      status: 400,
      code: CODIGO_ERRO_LI.selecaoExcedeLimite,
      error:
        'Selecione no máximo 30 variações vinculadas desta conta para enviar o preço (a seleção tem pelo menos 31). Nada foi enfileirado.',
      limite: 30,
      encontrados: 31,
    });
  });
});

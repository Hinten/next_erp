/**
 * `despachoReconcile.ts`, an "Atualizar preços" run whose store read ENDS EARLY after it queued
 * sends (master plan step 13, PR 13-g), through every real phase in the GOLDEN world
 * (`testing/reconcilePrecoLi.ts`, imported, never edited): the by-id store keeps refusing two ids
 * of the conta, so its read is never finished, while what it answered before is sent. The request
 * resolves the open mass-divergence row — the row that let the operator past the drain check — and,
 * only when it may lower, the open refused-lowering one; the SAME chain with no request sends
 * nothing (only a request sends) and leaves both as they were. No call to the store: the global `fetch` throws. Invented ids and prices only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  type PrecoSolicitadoTarefaReconcileLi,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { CANARIO_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import { chavesDosAvisosDoPedidoLi } from '../../preco/avisosDoPedidoPrecoLi';
import { filaPrecoGravadora } from '../../testing/filaPrecoReconcileLi';
import { lojaPrecoReconcileLi } from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import { AGORA_RECONCILE_MS, RUN_A } from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { despacharReconcileEstoqueLi } from './despachoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.pedidoParcial.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const PRECO_ON = {
  ...AMBIENTE_ESTOQUE_LIGADO_LI,
  [VALVULA_ENV_LI.preco]: 'on',
  [CANARIO_ENV_LI.preco]: '*',
};
/** The catalogue's askable children, each shown UNDER its target in the store. */
const IDS = [1001, 1002, 1003, 1004, 1007, 2001];
/** The two ids the store keeps refusing: others of the conta are answered before the second. */
const RECUSADOS = [1004, 1007];

const [DIVERGENCIA, NAO_BAIXADO] = chavesDosAvisosDoPedidoLi({
  contaId: CONTA_PRECO_A,
  permitirBaixar: true,
}).map((chave) => `avisos/${chave}`) as [string, string];
const ABERTO = {
  conta: CONTA_PRECO_A,
  params: { produtos: 9 },
  relogioEvento: 1,
  resolvidoEm: null,
};

/** One whole run, its first slice carrying `pedido` (or nothing), both rows open before it. */
async function execucao(pedido: PrecoSolicitadoTarefaReconcileLi | null) {
  const m = mundoReconcilePrecoLi({
    ambiente: PRECO_ON,
    passos: { porLeituraMs: 0, porChamadaMs: 0, entreFatiasMs: 0 },
  });
  const loja = lojaPrecoReconcileLi({
    linhas: IDS.map((id) => [id, linhaPrecoLi(id, { cheio: '0.0100' })] as const),
  });
  for (const id of RECUSADOS) loja.falharCom.set(id, 404);
  const preco = filaPrecoGravadora();
  const daLoja: typeof fetch = (entrada, init) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    return new URL(texto).pathname.startsWith('/v1/produto_preco')
      ? loja.fetch(entrada, init)
      : m.plataforma.fetch(entrada, init);
  };
  m.fake.seed(DIVERGENCIA, ABERTO);
  m.fake.seed(NAO_BAIXADO, ABERTO);
  let seq = 0;
  for (let n = 0; ; n += 1) {
    if (n === 80) throw new Error('a cadeia não terminou');
    const r = await despacharReconcileEstoqueLi(
      m.db,
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId: RUN_A,
        seq,
        ...(n === 0 && pedido !== null ? { precoSolicitado: pedido } : {}),
      },
      m.deps({
        inicioMs: m.relogio.agora,
        lerPrecosPorIdLi,
        fetch: daLoja,
        agendadorPreco: () => preco.agendador,
      }),
    );
    if (r.kind !== 'continua') {
      expect(r).toEqual({ kind: 'encerrado' });
      break;
    }
    seq = r.seq;
  }
  const fim = m.fake.ler(`sincPrecoLojaIntegrada/${CONTA_PRECO_A}`)?.ultimoReconcilePreco as {
    readonly contadores: Readonly<Record<string, number>>;
  };
  return {
    enviadas: preco.enviadas.filter((e) => e.tarefa.contaId === CONTA_PRECO_A).length,
    contadores: fim.contadores,
    divergencia: m.fake.ler(DIVERGENCIA),
    naoBaixado: m.fake.ler(NAO_BAIXADO),
  };
}

describe('a requested conta whose store read ended early, after it queued sends', () => {
  it.each([false, true])(
    'the request (permitirBaixar %s) resolves the row(s) that asked for it',
    { timeout: 30_000 },
    async (permitirBaixar) => {
      const r = await execucao({ contaId: CONTA_PRECO_A, permitirBaixar });
      // The premise: an unfinished read, and sends of it queued.
      expect(r.contadores.leituraCompleta ?? 0).toBe(0);
      expect(r.contadores.enfileirados ?? 0).toBeGreaterThan(0);
      expect(r.enviadas).toBe(r.contadores.enfileirados);
      expect(r.divergencia?.resolvidoEm).toEqual(expect.any(Number));
      if (permitirBaixar) expect(r.naoBaixado?.resolvidoEm).toEqual(expect.any(Number));
      else expect(r.naoBaixado).toEqual(ABERTO);
    },
  );

  it(
    '⚠️ NEAR-MISS: the same chain with NO request sends nothing (only a request sends: its rows naoSolicitada) and leaves both rows byte for byte',
    { timeout: 30_000 },
    async () => {
      const r = await execucao(null);
      expect(r.contadores.leituraCompleta ?? 0).toBe(0);
      expect(r.enviadas).toBe(0);
      expect(r.contadores.naoSolicitada ?? 0).toBeGreaterThan(0);
      expect(r.divergencia).toEqual(ABERTO);
      expect(r.naoBaixado).toEqual(ABERTO);
    },
  );
});

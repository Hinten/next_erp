/**
 * The price queue phase's mirror (master plan step 13, PR 13-f3; the MIRROR suite's measure): a
 * fault in the price QUEUE phase never moves the stock flow. The GOLDEN world
 * (`testing/reconcilePrecoLi.ts`, imported, never edited) carrying both arms — stock `on`, price
 * `on` with canary `*`, the by-id reader bound and the invented store answering it, the run
 * started by the first conta's "Atualizar preços" request (only a request sends, so the first
 * conta is the one whose batches can fail) — runs once clean and once with ONE fault injected in
 * `fila-preco`, for the first conta only:
 *
 *  - a `TypeError`, then a `RangeError`, thrown by the price producer for that conta's sends: no
 *    rejection the producer names, so the batch rethrows it and the slice contains it
 *    (`armaFalhou`, ONE ERROR `arma-preco-falhou` with `fase: 'fila-preco'`);
 *  - a gRPC failure of the price slot's masked read on the queue's LAST attempt: the conta's rest
 *    counted `naoEnfileirados` (ONE ERROR `tentativas-esgotadas`);
 *  - the REAL producer over a queue that refuses that conta's sends the way only a broken deploy
 *    does (`functions/not-found`, 404), every slice on the queue's LAST attempt: the batch contains
 *    it — the conta's rest counted `naoEnfileirados`, ONE ERROR `fila-preco-recusada` — and the
 *    slice never sees it.
 *
 * The stock side — every `sincEstoqueLojaIntegrada/**` write, every stock enqueue, every aviso
 * that is not a price one, and the run counters but the price arm's — equals the clean run's; the
 * faulted conta's end still writes its `ultimoReconcilePreco`; the other conta (no request names
 * it) still runs its queue start after the fault — compared, its row counted `naoSolicitada`,
 * never sent; the lease is released only by the run's own end (`encerrado`). The faulted conta holds an OPEN
 * `lojaIntegradaPrecoParado` row (`divergencia-em-massa`) from an earlier run: a contained fault
 * (`armaFalhou`) decides no aviso, so that row stays byte for byte as it was; after the other two
 * faults the conta's queue start ran, but its request queued NOTHING of what it had to send
 * (`naoEnfileirados`), and such a request answers no row (`fimPrecoReconcile.ts`): the row stays
 * as it was too, where the clean run (its sends queued) resolves it. Invented ids and prices only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  FASE_RECONCILE_PRECO_LI,
  TIPO_AVISO,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  chaveDeAviso,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, CANARIO_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import type { AgendadorPrecoLi } from '../../preco/agendadorPreco';
import { falhaDoFunctions } from '../../testing/falhaDeEnfileiramento';
import { type EscritaFake, grpc } from '../../testing/fakeDb';
import { filaPrecoGravadora } from '../../testing/filaPrecoReconcileLi';
import { lojaPrecoReconcileLi } from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
} from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  CONTA_PRECO_B,
  type MundoReconcilePrecoLi,
  linhaEstavelLi,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { CONTADORES_DE_PRECO_DO_RUN_LI } from './armasReconcile';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error(
      'despachoReconcile.filaPreco.espelho.test: o fetch global não pode ser chamado',
    );
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const AMBIENTE: AmbienteLi = {
  ...AMBIENTE_ESTOQUE_LIGADO_LI,
  [VALVULA_ENV_LI.preco]: 'on',
  [CANARIO_ENV_LI.preco]: '*',
};
/** The MIRROR suite's clock model: reads cost no time, a store call 9 s. */
const PASSOS = { porLeituraMs: 0, porChamadaMs: 9_000 } as const;
const SLOT_PRECO = 'reconcileEstoqueLojaIntegrada/slot-preco';
const RAIZ_A = `sincPrecoLojaIntegrada/${CONTA_PRECO_A}`;
const RAIZ_B = `sincPrecoLojaIntegrada/${CONTA_PRECO_B}`;
/** CONTA_PRECO_A's askable children: the sends its request makes on a clean run. */
const ENVIOS_DE_A = 5;
const IDS = [1001, 1002, 1003, 1004, 1007, 2001];

/** Every price aviso key the run can write, for both contas: set aside from the stock side. */
const CHAVES_DE_PRECO = new Set(
  [CONTA_PRECO_A, CONTA_PRECO_B].flatMap((conta) => [
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoSemErp, conta }),
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado, conta }),
    chaveDeAviso({
      tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
      conta,
      entidade: 'divergencia-em-massa',
    }),
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta, entidade: 'nao-converge' }),
  ]),
);

type Falha = 'TypeError' | 'RangeError' | 'grpc-ultima' | 'recusa';

/** The faulted conta's OPEN Parado row of an earlier run (`divergencia-em-massa`). */
const PARADO_A = `avisos/${chaveDeAviso({
  tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
  conta: CONTA_PRECO_A,
  entidade: 'divergencia-em-massa',
})}`;
const PARADO_ABERTO = {
  tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
  conta: CONTA_PRECO_A,
  params: { loja: 'Loja A', motivo: 'divergencia-em-massa', produtos: 9 },
  relogioEvento: 1,
  resolvidoEm: null,
};

/** One run of the world to its end, with `falha` injected for the first conta (none: clean). */
async function rodar(falha: Falha | null) {
  __resetAllReadCaches();
  const m = mundoReconcilePrecoLi({ ambiente: AMBIENTE, passos: PASSOS });
  m.fake.seed(PARADO_A, PARADO_ABERTO);
  const loja = lojaPrecoReconcileLi({
    linhas: IDS.map((id) => [id, linhaPrecoLi(id, { cheio: '0.0100' })] as const),
  });
  const preco = filaPrecoGravadora(
    falha === 'recusa'
      ? {
          falhar: (t) => (t.contaId === CONTA_PRECO_A ? falhaDoFunctions('not-found', 404) : null),
        }
      : {},
  );
  const agendadorPreco = (): AgendadorPrecoLi => ({
    enfileirar: (tarefa, opcoes) => {
      if (tarefa.contaId === CONTA_PRECO_A && falha === 'TypeError') {
        throw new TypeError('falha injetada');
      }
      if (tarefa.contaId === CONTA_PRECO_A && falha === 'RangeError') {
        throw new RangeError('falha injetada');
      }
      return preco.agendador.enfileirar(tarefa, opcoes);
    },
  });
  const extra: Partial<DepsReconcileEstoqueLi> = {
    lerPrecosPorIdLi,
    agendadorPreco,
    fetch: (entrada, init) => {
      const texto =
        typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
      return new URL(texto).pathname.startsWith('/v1/produto_preco')
        ? loja.fetch(entrada, init)
        : m.plataforma.fetch(entrada, init);
    },
    // Every slice on the queue's LAST attempt, clean run included (it meets no failure).
    tentativa: TASK_MAX_ATTEMPTS - 1,
  };
  const resultados: ResultadoReconcileLi[] = [];
  let seq = 0;
  let injetada = false;
  for (let n = 0; n < 80; n += 1) {
    const r = await despacharReconcileEstoqueLi(
      m.db,
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId: RUN_A,
        seq,
        // The run's first task carries the first conta's "Atualizar preços" request.
        ...(n === 0 ? { precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar: false } } : {}),
      },
      m.deps({ inicioMs: m.relogio.agora, ...extra }),
    );
    resultados.push(r);
    if (r.kind !== 'continua') break;
    // Right after the run start's hand-off, the NEXT read of the price slot fails: the first
    // conta's reservation.
    if (falha === 'grpc-ultima' && !injetada && r.fasePreco === FASE_RECONCILE_PRECO_LI.filaPreco) {
      m.fake.falharProximaLeitura(SLOT_PRECO, grpc(14, 'UNAVAILABLE'));
      injetada = true;
    }
    seq = r.seq;
    m.relogio.agora += m.entreFatiasMs;
  }
  return { m, preco, resultados };
}

/** The stock side of a run (module header). */
function ladoEstoque(m: MundoReconcilePrecoLi, resultados: readonly ResultadoReconcileLi[]) {
  const run = m.fake.ler(CAMINHO_RUN_RECONCILE_LI);
  const contadores = { ...((run?.contadores ?? {}) as Record<string, number>) };
  for (const nome of CONTADORES_DE_PRECO_DO_RUN_LI) delete contadores[nome];
  const sem = (e: EscritaFake) =>
    linhaEstavelLi({ verbo: e.verbo, caminho: e.caminho, dados: e.dados });
  return {
    resultados,
    contadores,
    escritasEstoque: m.fake.escritas
      .filter((e) => e.caminho.startsWith('sincEstoqueLojaIntegrada/'))
      .map(sem),
    avisos: m.fake.escritas
      .filter((e) => e.caminho.startsWith('avisos/') && !CHAVES_DE_PRECO.has(e.caminho.slice(7)))
      .map(sem),
    enfileiradas: m.estoque.enviadas.map((t) => linhaEstavelLi(t)),
  };
}

const contadoresDe = (m: MundoReconcilePrecoLi, raiz: string): Record<string, number> =>
  ((m.fake.ler(raiz)?.ultimoReconcilePreco as { contadores?: Record<string, number> } | undefined)
    ?.contadores ?? {}) as Record<string, number>;

describe('a fault in the price queue phase never moves the stock flow', () => {
  it.each([
    ['TypeError', 'arma-preco-falhou'],
    ['RangeError', 'arma-preco-falhou'],
    ['grpc-ultima', 'tentativas-esgotadas'],
    ['recusa', 'fila-preco-recusada'],
  ] as const)(
    '%s for the first conta: the stock side EQUAL to the clean run’s; that conta ONE ERROR (%s), its end written; the other conta still compared; the lease released only at the run’s end',
    { timeout: 60_000 },
    async (falha, motivo) => {
      const limpo = await rodar(null);
      expect(limpo.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(limpo.preco.enviadas).toHaveLength(ENVIOS_DE_A);
      expect(limpo.preco.enviadas.every((e) => e.tarefa.contaId === CONTA_PRECO_A)).toBe(true);
      // The clean run decides the Parado rows: the open one is resolved.
      expect(limpo.m.fake.ler(PARADO_A)?.resolvidoEm).not.toBeNull();

      const { m, preco, resultados } = await rodar(falha);
      expect(resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(ladoEstoque(m, resultados)).toEqual(ladoEstoque(limpo.m, limpo.resultados));

      const erros = m.log.linhas.filter((l) => l.nivel === 'error');
      expect(erros.map((l) => [l.meta.motivo, l.meta.contaId])).toEqual([[motivo, CONTA_PRECO_A]]);
      if (motivo === 'arma-preco-falhou') {
        expect(erros[0]?.meta).toMatchObject({ fase: 'fila-preco', classe: falha });
        expect(contadoresDe(m, RAIZ_A)).toMatchObject({ armaFalhou: 1 });
        // A contained fault decides no aviso: the open row stays as it was.
        expect(m.fake.ler(PARADO_A)).toEqual(PARADO_ABERTO);
      } else {
        expect(contadoresDe(m, RAIZ_A)).toMatchObject({ filaIniciada: 1, naoEnfileirados: 5 });
        expect(contadoresDe(m, RAIZ_A).armaFalhou).toBeUndefined();
        if (motivo === 'tentativas-esgotadas') {
          expect(contadoresDe(m, RAIZ_A)).toMatchObject({ tentativasEsgotadas: 1 });
        } else {
          // Class and code only, never the SDK's message.
          expect(erros[0]?.meta).toMatchObject({
            classe: 'FirebaseFunctionsError',
            codigo: 'functions/not-found',
          });
          expect(contadoresDe(m, RAIZ_A).tentativasEsgotadas).toBeUndefined();
        }
        // The queue start ran, but the request queued nothing of what it had to send: it answers
        // no row, so the open one stays as it was (the clean run, its sends queued, resolved it).
        expect(m.fake.ler(PARADO_A)).toEqual(PARADO_ABERTO);
      }
      // Its end still written; never a nao-converge row (nothing held).
      expect(
        (m.fake.ler(RAIZ_A)?.ultimoReconcilePreco as { execucaoId?: string })?.execucaoId,
      ).toBe(RUN_A);
      const naoConverge = chaveDeAviso({
        tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
        conta: CONTA_PRECO_A,
        entidade: 'nao-converge',
      });
      expect(m.fake.ler(`avisos/${naoConverge}`)).toBeUndefined();
      // Nothing of the faulted conta went out; the other conta's queue start still ran after the
      // fault, as on the clean run: its row compared and counted naoSolicitada, never sent.
      expect(preco.enviadas).toEqual([]);
      expect(contadoresDe(m, RAIZ_B)).toMatchObject({ filaIniciada: 1, naoSolicitada: 1 });
      expect(contadoresDe(m, RAIZ_B)).toEqual(contadoresDe(limpo.m, RAIZ_B));
      // Released by the run's own end, never by a failure's release.
      expect(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ emExecucaoAteMs: 0 });
      expect(m.log.linhas.filter((l) => l.meta.motivo === 'falha-nao-retentavel')).toEqual([]);
    },
  );
});

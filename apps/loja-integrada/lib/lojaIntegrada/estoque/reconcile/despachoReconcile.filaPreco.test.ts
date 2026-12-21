/**
 * `despachoReconcile.ts`, the price queue phase's wiring (master plan step 13, PR 13-f3):
 * `fila-preco` between the store read and the end, driven slice by slice — in the GOLDEN world
 * (`testing/reconcilePrecoLi.ts`, imported, never edited) with the by-id reader bound, the store's
 * `set/` paths answered by the invented dynamic store and the price producer recording
 * (`testing/filaPrecoReconcileLi.ts`), and in a world seeded at the store read. The path; the
 * `'nenhum'` → `'todos'` upgrade inside a slice; the sends under `on` beside an unchanged stock
 * flow; the run start's hand-off against a lost checkpoint; the run's requested conta; and the
 * non-converging holds raising `lojaIntegradaPrecoParado` on a third night. Only a request sends
 * (`filaPrecoReconcile.ts`, "Only a request sends"): every run that enqueues here carries an
 * "Atualizar preços" request (`precoSolicitado`) for `CONTA_PRECO_A`, and `CONTA_PRECO_B`, named
 * by none, is compared and counted `naoSolicitada`, never sent. No call to the store:
 * the global `fetch` throws. Invented ids and prices only.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  FASE_RECONCILE_PRECO_LI,
  TIPO_AVISO,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  chaveDeAviso,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  CHAMADAS_ENV_LI,
  VALVULA_ENV_LI,
} from '../../core/valvulas';
import { janelaPrecoLi } from '../../preco/agendadorPreco';
import { type DocData, type EscritaFake, FakeDb, grpc, increment } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
  entradaValidaPrecoLi,
  filaPrecoGravadora,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import { seedCredencial } from '../../testing/fixtures';
import {
  type LojaPrecoReconcileLi,
  lojaPrecoReconcileLi,
} from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
  RUN_B,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  CONTA_PRECO_B,
  type MundoReconcilePrecoLi,
  dbRastreadoLi,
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
    throw new Error('despachoReconcile.filaPreco.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const P = VALVULA_ENV_LI.preco;
const PRECO_DRY: AmbienteLi = { ...AMBIENTE_ESTOQUE_LIGADO_LI, [P]: 'dry-run' };
const PRECO_ON: AmbienteLi = {
  ...AMBIENTE_ESTOQUE_LIGADO_LI,
  [P]: 'on',
  [CANARIO_ENV_LI.preco]: '*',
};
const SO_PRECO: AmbienteLi = { [CHAMADAS_ENV_LI]: 'on', [P]: 'dry-run' };
const RAIZ_A = `sincPrecoLojaIntegrada/${CONTA_PRECO_A}`;
const RAIZ_B = `sincPrecoLojaIntegrada/${CONTA_PRECO_B}`;
/** The first task of a run started by `CONTA_PRECO_A`'s "Atualizar preços" request. */
const PEDIDO_A = { precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar: false } } as const;
const SLOT_PRECO = 'reconcileEstoqueLojaIntegrada/slot-preco';
const RUN_C = 'estoque-reconcile-20270117';

/** The GOLDEN world's askable children, each shown UNDER its target in the store. */
const IDS = [1001, 1002, 1003, 1004, 1007, 2001];
const IDS_A = ['1001', '1002', '1003', '1004', '1007'];
/** The ids of CONTA_PRECO_A's askable children: the only ones a request for it sends. */
const IDS_DO_PEDIDO = IDS_A.length;

/** A clock that moves only when a test moves it: every stamp equal across worlds. */
const PARADO = { porLeituraMs: 0, porChamadaMs: 0, entreFatiasMs: 0 } as const;

function fetchComposto(m: MundoReconcilePrecoLi, loja: LojaPrecoReconcileLi): typeof fetch {
  return (entrada, init) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    return new URL(texto).pathname.startsWith('/v1/produto_preco')
      ? loja.fetch(entrada, init)
      : m.plataforma.fetch(entrada, init);
  };
}

/** The GOLDEN world, the reader bound, the price producer recording. */
function mundo(
  ambiente: AmbienteLi,
  o: { readonly passos?: Parameters<typeof mundoReconcilePrecoLi>[0]['passos'] } = {},
) {
  __resetAllReadCaches();
  const m = mundoReconcilePrecoLi({ ambiente, passos: o.passos ?? PARADO });
  const loja = lojaPrecoReconcileLi({
    linhas: IDS.map((id) => [id, linhaPrecoLi(id, { cheio: '0.0100' })] as const),
  });
  const preco = filaPrecoGravadora();
  const extra: Partial<DepsReconcileEstoqueLi> = {
    lerPrecosPorIdLi,
    fetch: fetchComposto(m, loja),
    agendadorPreco: () => preco.agendador,
  };
  return { m, loja, preco, extra };
}

interface Cadeia {
  readonly resultados: ResultadoReconcileLi[];
  readonly erro: unknown;
  readonly seq: number;
}

/** Slices of `execucaoId` from `seq` until one does not hand off, throws, or `ate` says so. */
async function cadeia(
  m: MundoReconcilePrecoLi,
  o: {
    readonly extra?: Partial<DepsReconcileEstoqueLi>;
    readonly execucaoId?: string;
    readonly seq?: number;
    readonly primeira?: Readonly<Record<string, unknown>>;
    readonly ate?: (r: ResultadoReconcileLi) => boolean;
  } = {},
): Promise<Cadeia> {
  const resultados: ResultadoReconcileLi[] = [];
  let seq = o.seq ?? 0;
  for (let n = 0; n < 80; n += 1) {
    const r = await despacharReconcileEstoqueLi(
      m.db,
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId: o.execucaoId ?? RUN_A,
        seq,
        ...(n === 0 ? (o.primeira ?? {}) : {}),
      },
      m.deps({ inicioMs: m.relogio.agora, ...o.extra }),
    ).then(
      (resultado) => ({ resultado, erro: null }),
      (err: unknown) => ({ resultado: null, erro: err }),
    );
    if (r.resultado === null) return { resultados, erro: r.erro, seq };
    resultados.push(r.resultado);
    if (r.resultado.kind !== 'continua' || o.ate?.(r.resultado) === true) {
      return { resultados, erro: null, seq };
    }
    seq = r.resultado.seq;
    m.relogio.agora += m.entreFatiasMs;
  }
  throw new Error('a cadeia não terminou');
}

const fases = (resultados: readonly ResultadoReconcileLi[]) =>
  resultados.map((r) =>
    r.kind === 'continua'
      ? `${r.fase}${r.fasePreco === undefined ? '' : `/${r.fasePreco}`}`
      : r.kind,
  );

const ultimo = (m: MundoReconcilePrecoLi, raiz: string) =>
  m.fake.ler(raiz)?.ultimoReconcilePreco as
    | { readonly contadores: Record<string, number> }
    | null
    | undefined;

/* -------------------------------------------------------------------------- */
/*                                   The path                                  */
/* -------------------------------------------------------------------------- */

describe('the path', () => {
  it(
    '… → fila/li-preco → fila/fila-preco → fim → encerrado — the run start hands off under `on`',
    { timeout: 30_000 },
    async () => {
      const { m, extra } = mundo(PRECO_ON, { passos: {} });
      const r = await cadeia(m, { extra });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      const colapsadas = fases(r.resultados).filter((f, n, todas) => n === 0 || todas[n - 1] !== f);
      const ORDEM = [
        'erp',
        'li',
        'fila',
        'fila/pais-preco',
        'fila/li-preco',
        'fila/fila-preco',
        'fim',
        'encerrado',
      ];
      expect(colapsadas).toEqual(ORDEM.filter((f) => colapsadas.includes(f)));
      expect(colapsadas).toContain('fila/fila-preco');
    },
  );

  it(
    '⚠️ NEAR-MISS: no reader bound ⇒ no fila-preco at all (the 13-f2 path, ONE WARNING), nothing enqueued',
    { timeout: 30_000 },
    async () => {
      const { m, preco } = mundo(PRECO_ON, { passos: {} });
      const r = await cadeia(m, { extra: { agendadorPreco: () => preco.agendador } });
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(fases(r.resultados).some((f) => f.endsWith('fila-preco'))).toBe(false);
      expect(m.log.linhas.filter((l) => l.meta.motivo === 'leitor-ausente')).toHaveLength(1);
      expect(preco.tentativas).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                         The upgrade inside one slice                        */
/* -------------------------------------------------------------------------- */

describe('the `nenhum` → `todos` upgrade inside a slice', () => {
  /** A price-only run seeded at the store read: C1's two children, one with a MOVED target. */
  function semeadoNaLeitura(cheio: string) {
    const fake = new FakeDb();
    const conta: ContaNaFilaPrecoSemeada = {
      contaId: 'C1',
      contadores: { paisConcluido: 1, leituraCompleta: 0, leituraEncerrada: 0 },
      entradas: {
        '1001': entradaValidaPrecoLi('p-1001', { ap: { c: 999, q: null } }),
        '1002': entradaValidaPrecoLi('p-1002'),
      },
      fimAnterior: {
        execucaoId: RUN_B,
        iniciadoEmMs: 1,
        concluidoEmMs: 2,
        tabelas: { normal: 'tab-C1', promocional: null },
        contadores: {},
      },
    };
    semearNaFilaPrecoLi(fake, { contas: [conta], run: { fasePreco: 'li-preco' } });
    seedCredencial(fake, 'C1');
    const loja = lojaPrecoReconcileLi({
      linhas: [1001, 1002].map((id) => [id, linhaPrecoLi(id, { cheio })] as const),
    });
    const { db, getAlls } = dbRastreadoLi(fake);
    return { fake, db, getAlls, loja };
  }

  async function umaFatia(w: ReturnType<typeof semeadoNaLeitura>, db: Firestore) {
    const inicio = w.fake.escritas.length;
    const resultado = await despacharReconcileEstoqueLi(
      db,
      { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq: 5 },
      {
        ambiente: SO_PRECO,
        agoraMs: () => AGORA_RECONCILE_MS,
        inicioMs: AGORA_RECONCILE_MS,
        tentativa: 0,
        idTarefa: null,
        esperar: () => Promise.resolve(),
        increment,
        agendador: () => agendadorGravador().agendador,
        agendadorEstoque: () => filaEstoqueGravadora().agendador,
        logger: loggerGravador().logger,
        escrever: () => undefined,
        fetch: w.loja.fetch,
        lerPrecosPorIdLi,
      },
    );
    return { resultado, escritas: w.fake.escritas.slice(inicio) };
  }

  it(
    'li-preco loads the conta WITHOUT buckets; its queue start in the same slice reads the 32 once and defers the moved target — its bucket written ONCE, with `t`',
    { timeout: 30_000 },
    async () => {
      const w = semeadoNaLeitura('0.0100');
      const f = await umaFatia(w, w.db);
      expect(f.resultado).toEqual({ kind: 'encerrado' });
      // The store read's read-only loads (windows of 4), then the queue start's ONE getAll of 32.
      const deTrintaEDois = w.getAlls.filter(
        (g) => g.caminhos.length === 32 && g.caminhos.every((c) => c.includes('/snapshot/')),
      );
      expect(deTrintaEDois).toHaveLength(1);
      const doBalde09 = f.escritas.filter(
        (e) => e.caminho === 'sincPrecoLojaIntegrada/C1/snapshot/09',
      );
      expect(doBalde09).toHaveLength(1);
      expect((doBalde09[0]?.dados?.e as Record<string, DocData>)['1001']).toMatchObject({
        t: true,
      });
      // The other bucket is not written: its row was not deferred.
      expect(f.escritas.filter((e) => e.caminho.endsWith('/snapshot/10'))).toEqual([]);
      const contadores = (w.fake.ler('sincPrecoLojaIntegrada/C1')?.ultimoReconcilePreco as DocData)
        .contadores as Record<string, number>;
      expect(contadores).toMatchObject({ emTransito: 1, filaIniciada: 1, leituraCompleta: 1 });
    },
  );

  it(
    '⚠️ NEAR-MISS: a conta whose read left no candidate reads no bucket for the queue start',
    { timeout: 30_000 },
    async () => {
      // The store shows the target itself (11.11): every id reflected.
      const w = semeadoNaLeitura('11.1100');
      const f = await umaFatia(w, w.db);
      expect(f.resultado).toEqual({ kind: 'encerrado' });
      expect(w.getAlls.filter((g) => g.caminhos.length === 32)).toEqual([]);
      expect(f.escritas.filter((e) => e.caminho.includes('/snapshot/'))).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                     The sends under `on`, the stock unchanged               */
/* -------------------------------------------------------------------------- */

/**
 * The stock side of a world as it ENDS: every stock document as stored, the stock enqueues, the
 * stock slot and the run counters but the price arm's (the `on` world hands off once more, so its
 * writes split across one more slice; what they leave is what must not move).
 */
function ladoEstoque(m: MundoReconcilePrecoLi) {
  const run = m.fake.ler(CAMINHO_RUN_RECONCILE_LI);
  const contadores = { ...((run?.contadores ?? {}) as Record<string, number>) };
  for (const nome of CONTADORES_DE_PRECO_DO_RUN_LI) delete contadores[nome];
  const caminhos = [
    ...new Set(
      m.fake.escritas
        .map((e: EscritaFake) => e.caminho)
        .filter((c) => c.startsWith('sincEstoqueLojaIntegrada/')),
    ),
  ].sort();
  return {
    contadores,
    documentosEstoque: caminhos.map((c) => [c, linhaEstavelLi(m.fake.ler(c) ?? null)]),
    enfileiradas: m.estoque.enviadas.map((t) => linhaEstavelLi(t)),
    slotEstoque: run?.proximoSlotMs ?? null,
  };
}

describe('the sends under `on` and canary `*`', () => {
  it(
    'a request for A: ids-only `preco` tasks of A only, named by the RUN’s window, at slot-preco instants, B counted naoSolicitada; the stock documents, stock enqueues and the stock slot EQUAL the same world with price `dry-run`',
    { timeout: 30_000 },
    async () => {
      const seco = mundo(PRECO_DRY);
      expect((await cadeia(seco.m, { extra: seco.extra, primeira: PEDIDO_A })).erro).toBeNull();
      expect(seco.preco.tentativas).toEqual([]);
      expect(seco.m.fake.ler(SLOT_PRECO)).toBeUndefined();

      const { m, preco, extra } = mundo(PRECO_ON);
      const r = await cadeia(m, { extra, primeira: PEDIDO_A });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(preco.enviadas.map((e) => `${e.tarefa.contaId}/${e.tarefa.produtoId}`).sort()).toEqual(
        [
          `${CONTA_PRECO_A}/fa-1`,
          `${CONTA_PRECO_A}/fa-2`,
          `${CONTA_PRECO_A}/fb-1`,
          `${CONTA_PRECO_A}/kit-1`,
          `${CONTA_PRECO_A}/raiz-1`,
        ].sort(),
      );
      // ⚠️ NEAR-MISS: B differs too (its c2-1), and is compared, never sent.
      expect(ultimo(m, RAIZ_B)?.contadores).toMatchObject({ naoSolicitada: 1 });
      expect(ultimo(m, RAIZ_B)?.contadores.enfileirados).toBeUndefined();
      for (const e of preco.enviadas) {
        // Ids only: never a price.
        expect(Object.keys(e.tarefa).sort()).toEqual([
          'baixar',
          'contaId',
          'geracao',
          'janela',
          'origem',
          'produtoId',
          'tabelaNormalId',
          'tabelaPromocionalId',
          'tipo',
        ]);
        expect(e.tarefa).toMatchObject({
          origem: 'atualizacao',
          baixar: false,
          geracao: 0,
          janela: janelaPrecoLi(m.fake.ler(CAMINHO_RUN_RECONCILE_LI)?.iniciadoEmMs as number),
        });
      }
      const slot = m.fake.ler(SLOT_PRECO);
      expect(slot).toEqual({ proximoSlotMs: expect.any(Number) as unknown });
      expect(preco.enviadas.map((e) => e.scheduleTime.getTime()).at(-1)).toBeLessThan(
        slot?.proximoSlotMs as number,
      );
      expect(ladoEstoque(m)).toEqual(ladoEstoque(seco.m));
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                   The run start's hand-off vs a lost checkpoint            */
/* -------------------------------------------------------------------------- */

describe('the run start’s hand-off', () => {
  it(
    'the drain decision is stored before any reservation: a checkpoint lost after the first reservation, retried, enqueues with NO drain — the memory counts every send once',
    { timeout: 30_000 },
    async () => {
      const { m, preco, extra } = mundo(PRECO_ON);
      // Up to the run start's hand-off.
      const ate = await cadeia(m, {
        extra,
        primeira: PEDIDO_A,
        ate: (x) => x.kind === 'continua' && x.fasePreco === FASE_RECONCILE_PRECO_LI.filaPreco,
      });
      const passagem = ate.resultados.at(-1);
      if (passagem?.kind !== 'continua') throw new Error('sem passagem');
      expect(passagem.fasePreco).toBe('fila-preco');
      const run = m.fake.ler(CAMINHO_RUN_RECONCILE_LI);
      expect((run?.contadores as Record<string, number>).filaPrecoIniciada).toBe(1);
      expect(m.fake.ler(SLOT_PRECO)).toBeUndefined();
      expect(preco.tentativas).toEqual([]);

      // The next slice reserves and enqueues, then its end checkpoint is lost (gRPC).
      m.fake.falharEscrita(CAMINHO_RUN_RECONCILE_LI, grpc(14, 'UNAVAILABLE'));
      const perdida = await cadeia(m, { extra, seq: passagem.seq });
      expect(perdida.erro).not.toBeNull();
      expect(m.fake.ler(SLOT_PRECO)).toBeDefined();
      const enviadasAntes = preco.enviadas.length;
      expect(enviadasAntes).toBe(IDS_DO_PEDIDO);

      // The retry at the same seq: no drain read from its own reservation.
      m.fake.falharEscrita(CAMINHO_RUN_RECONCILE_LI, null);
      const retomada = await cadeia(m, { extra, seq: passagem.seq });
      expect(retomada.erro).toBeNull();
      expect(retomada.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(
        (m.fake.ler(CAMINHO_RUN_RECONCILE_LI)?.contadores as Record<string, number>).drenagemPreco,
      ).toBeUndefined();
      // Every send met its own name again: none doubled.
      expect(preco.enviadas).toHaveLength(enviadasAntes);
      expect(preco.tentativas).toHaveLength(2 * IDS_DO_PEDIDO);
      expect(ultimo(m, RAIZ_A)?.contadores).toMatchObject({ enfileirados: 5, filaIniciada: 1 });
      expect(ultimo(m, RAIZ_A)?.contadores.drenagem).toBeUndefined();
      expect(
        (m.fake.ler(RAIZ_A)?.enviadosPreco as { i: string; n: number }[]).map((l) => [l.i, l.n]),
      ).toEqual(IDS_A.map((i) => [i, 1]));
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                         The run's requested conta                          */
/* -------------------------------------------------------------------------- */

describe('the run’s requested conta (precoSolicitado)', () => {
  it.each([true, false])(
    'its sends are `atualizacao` with its permitirBaixar (%s); the other conta sends nothing (naoSolicitada)',
    { timeout: 30_000 },
    async (permitirBaixar) => {
      const { m, preco, extra } = mundo(PRECO_ON);
      const r = await cadeia(m, {
        extra,
        primeira: { precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar } },
      });
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      const porConta = new Map(
        preco.enviadas.map((e) => [e.tarefa.contaId, [e.tarefa.origem, e.tarefa.baixar]]),
      );
      expect(porConta.get(CONTA_PRECO_A)).toEqual(['atualizacao', permitirBaixar]);
      expect(porConta.has(CONTA_PRECO_B)).toBe(false);
      expect(ultimo(m, RAIZ_B)?.contadores).toMatchObject({ naoSolicitada: 1 });
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                Non-convergence across nights, and its Parado               */
/* -------------------------------------------------------------------------- */

describe('three requests in a row', () => {
  /**
   * Three runs of the same world, a day apart, each started by A's "Atualizar preços" request
   * (only a request sends); the third under `ambiente3`.
   */
  async function tresNoites(ambiente3: AmbienteLi) {
    const w = mundo(PRECO_ON);
    const noites = [
      { execucaoId: RUN_A, ambiente: PRECO_ON },
      { execucaoId: RUN_B, ambiente: PRECO_ON },
      { execucaoId: RUN_C, ambiente: ambiente3 },
    ];
    const enviadasPorNoite: number[] = [];
    for (const [n, noite] of noites.entries()) {
      if (n > 0) w.m.relogio.agora += 86_400_000;
      __resetAllReadCaches();
      const antes = w.preco.enviadas.length;
      const r = await cadeia(w.m, {
        execucaoId: noite.execucaoId,
        extra: { ...w.extra, ambiente: noite.ambiente },
        primeira: PEDIDO_A,
      });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      enviadasPorNoite.push(w.preco.enviadas.length - antes);
    }
    return { ...w, enviadasPorNoite };
  }

  const chaveParado = (conta: string) =>
    `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta, entidade: 'nao-converge' })}`;

  it(
    'the same keys sent on runs 1 and 2 are HELD on run 3: nothing sent, `nao-converge` raised under `on` — ⚠️ NEAR-MISS: B, never requested, sent nothing and holds nothing',
    { timeout: 60_000 },
    async () => {
      const w = await tresNoites(PRECO_ON);
      expect(w.enviadasPorNoite).toEqual([IDS_DO_PEDIDO, IDS_DO_PEDIDO, 0]);
      expect(ultimo(w.m, RAIZ_A)?.contadores).toMatchObject({ naoConverge: 5 });
      expect(w.m.fake.ler(chaveParado(CONTA_PRECO_A))).toMatchObject({
        params: { motivo: 'nao-converge', produtos: 5 },
      });
      expect(w.m.fake.ler(chaveParado(CONTA_PRECO_B))).toBeUndefined();
      expect(ultimo(w.m, RAIZ_B)?.contadores).toMatchObject({ naoSolicitada: 1 });
      expect(ultimo(w.m, RAIZ_B)?.contadores.naoConverge).toBeUndefined();
      expect((w.m.fake.ler(RAIZ_A)?.enviadosPreco as { n: number }[]).every((l) => l.n === 2)).toBe(
        true,
      );
    },
  );

  it(
    '⚠️ NEAR-MISS: run 3 under `dry-run` holds the same rows but writes NO aviso — ONE INFO for the held conta with its motivo',
    { timeout: 60_000 },
    async () => {
      const w = await tresNoites(PRECO_DRY);
      expect(w.enviadasPorNoite).toEqual([IDS_DO_PEDIDO, IDS_DO_PEDIDO, 0]);
      expect(w.m.fake.ler(chaveParado(CONTA_PRECO_A))).toBeUndefined();
      expect(
        w.m.log.linhas
          .filter((l) => l.meta.tipo === TIPO_AVISO.lojaIntegradaPrecoParado)
          .map((l) => [l.meta.contaId, l.meta.motivo, l.meta.produtos]),
      ).toEqual([[CONTA_PRECO_A, 'nao-converge', 5]]);
    },
  );
});

/**
 * `despachoReconcile.ts`, the commit's price share over the ROOTS (master plan step 13, PR 13-f2;
 * `estadoPrecoReconcile.ts`, "The commit's bytes"): the store read's lists make a root grow with
 * the store and the conta's end rewrites it whole, while the checkpoint's bound can drop only
 * buckets — so `li-preco`, before a conta's first store-read unit in a slice, and `fim`, before a
 * conta's two ends, hand the slice off when that root, at the per-document bound, could take the
 * commit past its price share. Through the real dispatch against `testing/fakeDb.ts`:
 *
 *  - a price-only run of six priced contas seeded at `li-preco` (what the parents phase leaves),
 *    each with a list of invented candidates whose roots, in ONE commit, would pass the share:
 *    every commit's price documents within it, the run ended, every conta's read and end done,
 *    nothing abandoned, and every root as the same run leaves it in one slice at the default share;
 *  - the boundary of both checks with its near-miss — exactly the share fits, one byte under hands
 *    off: in `li-preco` before the second conta's context, and in `fim` in the two-conta GOLDEN
 *    world carrying both arms (`testing/reconcilePrecoLi.ts`, imported, never edited), where the
 *    conta handed off keeps its stock and price ends together in the next slice and every document
 *    and stock enqueue comes out as the one-slice run leaves it, but for the two end stamps;
 *  - a share no second root fits beside the first, and one no root fits at all: every slice still
 *    ends ONE unit (no livelock).
 *
 * The clock is frozen (reads and calls cost no time), so no slice ends on its time budget: every
 * hand-off here is the byte check's. No call to the store: the global `fetch` throws; the by-id
 * paths are answered by the invented dynamic store (`testing/lojaPrecoReconcileLi.ts`). Invented
 * ids and prices only.
 */
import type { DocumentReference } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import { type EnviadoPrecoLi, TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, CHAMADAS_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import { type DocData, type EscritaFake, FakeDb, asDb, increment } from '../../testing/fakeDb';
import { seedCredencial } from '../../testing/fixtures';
import {
  type LojaPrecoReconcileLi,
  lojaPrecoReconcileLi,
} from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  RUN_B,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
  refDeposito,
  seedContaComDeposito,
} from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  CONTA_PRECO_B,
  type FatiaRastreadaLi,
  type MundoReconcilePrecoLi,
  encadearReconcilePrecoLi,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { CONTADOR_ESTOQUE_FORA_DO_RUN_LI, CONTADOR_PRECO_NO_RUN_LI } from './armasReconcile';
import { CONTADOR_LEITURA_PRECO_LI } from './candidatosPrecoReconcile';
import {
  type DepsReconcileEstoqueLi,
  MOTIVO_LOTE_PRECO_EXCEDIDO_LI,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';
import {
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  MAX_BYTES_PRECO_LOTE_RECONCILE_LI,
  bytesDaEscritaPrecoLi,
} from './estadoPrecoReconcile';
import { IDS_BALDES_SNAPSHOT_LI } from './snapshotReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.raizesPreco.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const C = CONTADOR_LEITURA_PRECO_LI;
const SO_PRECO: AmbienteLi = { [CHAMADAS_ENV_LI]: 'on', [VALVULA_ENV_LI.preco]: 'dry-run' };
const PRECO_DRY: AmbienteLi = { ...AMBIENTE_ESTOQUE_LIGADO_LI, [VALVULA_ENV_LI.preco]: 'dry-run' };

const raizDe = (conta: string): string => `sincPrecoLojaIntegrada/${conta}`;
const ehRaizDePreco = (caminho: string): boolean => /^sincPrecoLojaIntegrada\/[^/]+$/.test(caminho);
const ehDePreco = (caminho: string): boolean => caminho.startsWith('sincPrecoLojaIntegrada/');

/** The bytes a landed write added to its commit, by the module's own measure. */
function bytesDe(e: EscritaFake): number {
  return bytesDaEscritaPrecoLi({
    tipo: 'gravar',
    ref: { path: e.caminho } as unknown as DocumentReference,
    dados: e.dados ?? {},
    versao: null,
  });
}

/** A slice's writes, by commit (batch number), in order. */
function porLote(escritas: readonly EscritaFake[]): EscritaFake[][] {
  const lotes = new Map<number, EscritaFake[]>();
  for (const e of escritas) {
    if (e.lote === undefined) continue;
    lotes.set(e.lote, [...(lotes.get(e.lote) ?? []), e]);
  }
  return [...lotes.entries()].sort(([a], [b]) => a - b).map(([, ws]) => ws);
}

/** The price bytes of one commit: every price document it wrote, by the module's own measure. */
const bytesDePreco = (lote: readonly EscritaFake[]): number =>
  lote.filter((e) => ehDePreco(e.caminho)).reduce((soma, e) => soma + bytesDe(e), 0);

/** The commit that carried the run document's patch (the end-of-slice checkpoint's LAST batch). */
function ultimoLote(escritas: readonly EscritaFake[]): EscritaFake[] {
  const doRun = escritas.filter((e) => e.caminho === CAMINHO_RUN_RECONCILE_LI).at(-1);
  if (doRun?.lote === undefined) throw new Error('a fatia não gravou o run');
  return escritas.filter((e) => e.lote === doRun.lote);
}

const fases = (resultados: readonly ResultadoReconcileLi[]): string[] =>
  resultados.map((r) =>
    r.kind === 'continua'
      ? `${r.fase}${r.fasePreco === undefined ? '' : `/${r.fasePreco}`}`
      : r.kind,
  );

/* -------------------------------------------------------------------------- */
/*                  A price-only run seeded at the store read                  */
/* -------------------------------------------------------------------------- */

/** Children per conta, each a candidate (the store under-priced). */
const FILHOS = 20;
/** A long invented produto id, so a candidate row weighs a few hundred bytes. */
const produtoDe = (conta: string, k: number): string =>
  `${conta}-${String(k).padStart(3, '0')}-${'x'.repeat(380)}`;
/** Conta `n`'s child `k`: four-digit store ids, spread over the buckets, distinct across contas. */
const idLiDe = (n: number, k: number): number => 32 * (100 * (n + 1) + k) + (k % 32);

interface MundoSemeado {
  readonly fake: FakeDb;
  readonly contas: readonly string[];
  readonly loja: LojaPrecoReconcileLi;
}

/**
 * `n` priced contas (`conta-1`, `conta-2`, …) of a price-only run at `li-preco`, the lease held at
 * `seq` 5: each with its depósito, normal tabela and credential, its root of this run with its
 * parents phase concluded and both lists empty, and its 32 buckets of this run holding
 * {@link FILHOS} valid entries with a target. The store answers every id `cheio` — by default 0.01, under the target,
 * so a candidate each; at the target (11.11) every id reads as reflected and the lists stay empty.
 */
function semearNaLeitura(n: number, cheio = '0.0100'): MundoSemeado {
  const fake = new FakeDb();
  const contas = Array.from({ length: n }, (_, i) => `conta-${String(i + 1)}`);
  const linhas: [number, ReturnType<typeof linhaPrecoLi>][] = [];
  fake.seed(CAMINHO_RUN_RECONCILE_LI, {
    execucaoId: RUN_A,
    iniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    emExecucaoAteMs: AGORA_RECONCILE_MS + 3_600_000,
    seq: 5,
    fase: 'fila',
    fasePreco: 'li-preco',
    contas,
    idxConta: 0,
    walk: { ultimoDocPath: 'produtos/x/produtolojaintegrada/l1', concluida: true },
    candidatos: [],
    contadores: { [CONTADOR_PRECO_NO_RUN_LI]: 1, [CONTADOR_ESTOQUE_FORA_DO_RUN_LI]: 1 },
  });
  contas.forEach((conta, i) => {
    const tabela = `tab-${conta}`;
    seedContaComDeposito(fake, conta, refDeposito(`dep-${conta}`), {
      tabelaNormalOuterRef: `documents/listaDePrecos/${tabela}`,
    });
    seedCredencial(fake, conta);
    fake.seed(raizDe(conta), {
      execucaoPreco: {
        execucaoId: RUN_A,
        tabelas: { normal: tabela, promocional: null },
        amostras: {},
        contadores: { paisConcluido: 1 },
        candidatos: [],
        mantidos: [],
      },
    });
    const porBalde = new Map<string, Record<string, unknown>>();
    for (let k = 0; k < FILHOS; k += 1) {
      const idLi = idLiDe(i, k);
      const balde = String(idLi % 32).padStart(2, '0');
      porBalde.set(balde, {
        ...(porBalde.get(balde) ?? {}),
        [String(idLi)]: { p: produtoDe(conta, k), f: 'v', a: { c: 1111, q: null } },
      });
      linhas.push([idLi, linhaPrecoLi(idLi, { cheio })]);
    }
    for (const id of IDS_BALDES_SNAPSHOT_LI) {
      fake.seed(`${raizDe(conta)}/snapshot/${id}`, {
        execucaoId: RUN_A,
        e: porBalde.get(id) ?? {},
        anteriores: {},
      });
    }
  });
  return { fake, contas, loja: lojaPrecoReconcileLi({ linhas }) };
}

/** What one slice of the seeded chain did. */
interface FatiaSemeada {
  readonly resultado: ResultadoReconcileLi;
  readonly escritas: readonly EscritaFake[];
  /** The ids the store was asked in this slice, in order. */
  readonly pedidos: readonly number[];
}

/**
 * The seeded chain from `seq` 5, the clock frozen, until a slice does not hand off (at most
 * `maxFatias`). Each slice's own writes and store requests.
 */
async function cadeia(
  w: MundoSemeado,
  extra: Partial<DepsReconcileEstoqueLi>,
  log = loggerGravador(),
  maxFatias = 40,
): Promise<FatiaSemeada[]> {
  const fatias: FatiaSemeada[] = [];
  let seq = 5;
  for (let n = 0; n < maxFatias; n += 1) {
    const inicio = w.fake.escritas.length;
    const pedidosAntes = w.loja.pedidos().length;
    const resultado = await despacharReconcileEstoqueLi(
      asDb(w.fake),
      { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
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
        logger: log.logger,
        escrever: () => undefined,
        fetch: w.loja.fetch,
        lerPrecosPorIdLi,
        ...extra,
      },
    );
    fatias.push({
      resultado,
      escritas: w.fake.escritas.slice(inicio),
      pedidos: w.loja.pedidos().slice(pedidosAntes).flat(),
    });
    if (resultado.kind !== 'continua') return fatias;
    seq = resultado.seq;
  }
  if (maxFatias < 40) return fatias;
  throw new Error('a cadeia não terminou');
}

/** A conta's root as stored, and its end's counters. */
function raizFinal(w: MundoSemeado, conta: string) {
  const raiz = w.fake.ler(raizDe(conta)) ?? {};
  const execucao = raiz.execucaoPreco as
    | { readonly candidatos: readonly unknown[]; readonly contadores: Record<string, number> }
    | undefined;
  const ultimo = raiz.ultimoReconcilePreco as
    | { readonly execucaoId: string; readonly contadores: Record<string, number> }
    | null
    | undefined;
  return { raiz, execucao, ultimo, contadores: ultimo?.contadores ?? {} };
}

/** Every conta of `w` read whole and ended: its read finished, its candidates kept, its end written. */
function cadaContaLidaEEncerrada(w: MundoSemeado): void {
  const visto = w.contas.map((conta) => {
    const { raiz, execucao, ultimo, contadores } = raizFinal(w, conta);
    return {
      conta,
      execucaoId: ultimo?.execucaoId,
      leituraCompleta: contadores[C.leituraCompleta],
      pedidos: contadores[C.pedidos],
      candidatos: execucao?.candidatos.length,
      filaIniciada: contadores.filaIniciada,
      cursor: raiz.reconcilePreco,
    };
  });
  // Every conta at once, so a diff shows which one was left behind.
  expect(visto).toEqual(
    w.contas.map((conta) => ({
      conta,
      execucaoId: RUN_A,
      leituraCompleta: 1,
      pedidos: FILHOS,
      // The dry-run queue start (PR 13-f3) empties the list: nothing to enqueue.
      candidatos: 0,
      filaIniciada: 1,
      cursor: null,
    })),
  );
}

/** The share and the per-document bound the six-conta run is held to (roots of about 10 KB). */
const ORCAMENTO_SEIS = 36_000;
const MAXIMO_DOCUMENTO_SEIS = 12_000;

describe('six priced contas whose roots, in ONE commit, would pass the share', () => {
  it(
    'every commit’s price documents within the share; the read and the queue starts span slices, the ends land together; every conta read whole and ended, nothing abandoned — and every root as the run leaves it in ONE slice at the default share',
    { timeout: 30_000 },
    async () => {
      const w = semearNaLeitura(6);
      const log = loggerGravador();
      const fatias = await cadeia(
        w,
        {
          orcamentoBytesPrecoLote: ORCAMENTO_SEIS,
          orcamentoBytesDocumentoPreco: MAXIMO_DOCUMENTO_SEIS,
        },
        log,
      );

      // The world under test: each root under the per-document bound, all of them past the share.
      // Its largest write is the one carrying the lists (PR 13-f3: the dry-run queue start then
      // empties them, so the end writes a small root).
      const ultimaDaRaiz = w.contas.map((conta) => {
        const ws = fatias.flatMap((f) => f.escritas).filter((e) => e.caminho === raizDe(conta));
        if (ws.length === 0) throw new Error(`${conta} sem escrita`);
        return Math.max(...ws.map(bytesDe));
      });
      expect(Math.max(...ultimaDaRaiz)).toBeLessThan(MAXIMO_DOCUMENTO_SEIS);
      expect(ultimaDaRaiz.reduce((a, b) => a + b, 0)).toBeGreaterThan(ORCAMENTO_SEIS);

      // Every commit's price documents, and the price roots of every slice's LAST batch, within the
      // share — first, so a run that let the roots pile up fails here, on the bytes.
      for (const f of fatias) {
        for (const lote of porLote(f.escritas)) {
          expect(bytesDePreco(lote)).toBeLessThanOrEqual(ORCAMENTO_SEIS);
        }
        const raizes = ultimoLote(f.escritas).filter((e) => ehRaizDePreco(e.caminho));
        expect(raizes.length).toBeGreaterThan(0);
        expect(raizes.reduce((soma, e) => soma + bytesDe(e), 0)).toBeLessThanOrEqual(
          ORCAMENTO_SEIS,
        );
      }
      // Nothing abandoned: no checkpoint bound fired.
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      for (const conta of w.contas) {
        expect(raizFinal(w, conta).contadores.armaFalhou).toBeUndefined();
      }
      // The read: three contas, then the last three and the queue starts (PR 13-f3) the share
      // admits beside them; then the other queue starts and every end at once — the dry-run queue
      // start emptied each list, so no end root carries one.
      expect(fases(fatias.map((f) => f.resultado))).toEqual([
        'fila/li-preco',
        'fila/fila-preco',
        'encerrado',
      ]);
      cadaContaLidaEEncerrada(w);
      // Each id asked once, across the slices.
      expect(fatias.flatMap((f) => f.pedidos).sort((a, b) => a - b)).toEqual(
        w.contas.flatMap((_, i) => Array.from({ length: FILHOS }, (__, k) => idLiDe(i, k))),
      );

      // The hand-off moves no outcome: the same world at the default share runs in ONE slice and
      // leaves every root exactly as the guarded run does.
      const base = semearNaLeitura(6);
      const fatiasBase = await cadeia(base, {});
      expect(fases(fatiasBase.map((f) => f.resultado))).toEqual(['encerrado']);
      for (const conta of w.contas) {
        expect(w.fake.ler(raizDe(conta))).toEqual(base.fake.ler(raizDe(conta)));
      }
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                          The boundary, with its near-miss                   */
/* -------------------------------------------------------------------------- */

describe('the boundary: exactly the share fits, one byte under hands off', () => {
  it(
    '`li-preco`: the first conta’s root plus the per-document bound lets the second conta’s read run in the same slice — ⚠️ NEAR-MISS one byte under hands off BEFORE it: nothing of it asked or written in that slice',
    { timeout: 30_000 },
    async () => {
      // The first conta's root as its read leaves it: a share that holds one root at its worst case
      // and nothing beside it stops the slice right after that read.
      const medida = semearNaLeitura(2);
      const [primeira] = await cadeia(
        medida,
        { orcamentoBytesPrecoLote: MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI },
        loggerGravador(),
        1,
      );
      if (primeira === undefined) throw new Error('sem fatia');
      expect(fases([primeira.resultado])).toEqual(['fila/li-preco']);
      const precos = primeira.escritas.filter((e) => ehDePreco(e.caminho));
      expect(precos.map((e) => e.caminho)).toEqual([raizDe('conta-1')]);
      const [daPrimeira] = precos;
      if (daPrimeira === undefined) throw new Error('sem raiz');
      const exato = bytesDe(daPrimeira) + MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI;

      const idsDaSegunda = Array.from({ length: FILHOS }, (_, k) => idLiDe(1, k));
      const noLimite = semearNaLeitura(2);
      const [fatiaNoLimite] = await cadeia(
        noLimite,
        { orcamentoBytesPrecoLote: exato },
        loggerGravador(),
        1,
      );
      expect(fatiaNoLimite?.pedidos.filter((id) => idsDaSegunda.includes(id))).toEqual(
        idsDaSegunda,
      );
      const daSegunda = fatiaNoLimite?.escritas
        .filter((e) => e.caminho === raizDe('conta-2'))
        .at(-1);
      expect(
        (daSegunda?.dados?.execucaoPreco as { contadores: Record<string, number> } | undefined)
          ?.contadores[C.leituraCompleta],
      ).toBe(1);

      const acima = semearNaLeitura(2);
      const [fatiaAcima] = await cadeia(
        acima,
        { orcamentoBytesPrecoLote: exato - 1 },
        loggerGravador(),
        1,
      );
      expect(fases(fatiaAcima === undefined ? [] : [fatiaAcima.resultado])).toEqual([
        'fila/li-preco',
      ]);
      expect(fatiaAcima?.pedidos.filter((id) => idsDaSegunda.includes(id))).toEqual([]);
      expect(fatiaAcima?.escritas.filter((e) => e.caminho === raizDe('conta-2'))).toEqual([]);
      // Weighed BEFORE its context (module header of `faseLiPreco.ts`, step 2 before step 3): of
      // the second conta, the slice read only its root — no conta, no credential, no bucket.
      expect(acima.fake.leituras.filter((p) => p.includes('conta-2'))).toEqual([raizDe('conta-2')]);
      expect(acima.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({
        fasePreco: 'li-preco',
        idxConta: 1,
      });
    },
  );

  /**
   * The two-conta GOLDEN world carrying both arms, its store under-priced for every child — and,
   * when given, each price root holding `memoria` before the run (the take keeps it).
   */
  function mundoDourado(memoria?: ReadonlyMap<string, readonly EnviadoPrecoLi[]>): {
    readonly m: MundoReconcilePrecoLi;
    readonly extra: object;
  } {
    __resetAllReadCaches();
    const m = mundoReconcilePrecoLi({
      ambiente: PRECO_DRY,
      passos: { porLeituraMs: 0, porChamadaMs: 0 },
    });
    for (const [conta, linhas] of memoria ?? []) {
      m.fake.seed(raizDe(conta), { enviadosPreco: [...linhas] });
    }
    const loja = lojaPrecoReconcileLi({
      linhas: [1001, 1002, 1003, 1004, 1007, 2001].map(
        (id) => [id, linhaPrecoLi(id, { cheio: '0.0100' })] as const,
      ),
    });
    const extra = {
      lerPrecosPorIdLi,
      fetch: ((entrada, init) => {
        const texto =
          typeof entrada === 'string'
            ? entrada
            : entrada instanceof URL
              ? entrada.href
              : entrada.url;
        return new URL(texto).pathname.startsWith('/v1/produto_preco')
          ? loja.fetch(entrada, init)
          : m.plataforma.fetch(entrada, init);
      }) satisfies typeof fetch,
    };
    return { m, extra };
  }

  const ESTOQUE_A = `sincEstoqueLojaIntegrada/${CONTA_PRECO_A}`;
  const ESTOQUE_B = `sincEstoqueLojaIntegrada/${CONTA_PRECO_B}`;
  const RAIZ_A = raizDe(CONTA_PRECO_A);
  const RAIZ_B = raizDe(CONTA_PRECO_B);

  /** The batch of `f` that wrote `campo` on `caminho`, or `undefined`. */
  const loteQueGravou = (f: FatiaRastreadaLi, caminho: string, campo: string): number | undefined =>
    f.escritas.find(
      (e) => e.caminho === caminho && e.dados != null && Object.hasOwn(e.dados, campo),
    )?.lote;

  it(
    '`fim`, both arms carried: the bytes pending at the second conta’s end plus the per-document bound end both contas in ONE slice — ⚠️ NEAR-MISS one byte under hands off BEFORE its stock end: its stock and price ends land together in the next slice',
    { timeout: 30_000 },
    async () => {
      // PR 13-f3: the dry-run queue start empties each list before the end, so what rides an end
      // commit is a REWRITTEN memory: each conta's stored memory holds one row its candidate's key
      // keeps (held, n 2) and one the rewrite drops — learnt from a first run of the same world.
      const sonda = mundoDourado();
      await encadearReconcilePrecoLi(sonda.m, { extra: sonda.extra });
      const memoria = new Map<string, EnviadoPrecoLi[]>();
      for (const conta of [CONTA_PRECO_A, CONTA_PRECO_B]) {
        const linha = sonda.m.log.linhas.find(
          (l) => l.msg.endsWith('diferença de preço na loja') && l.meta.contaId === conta,
        );
        if (linha === undefined) throw new Error(`${conta} sem candidato`);
        const h = String(linha.meta.h);
        memoria.set(conta, [
          { i: String(linha.meta.idLi), h, n: 2 },
          { i: '9999', h, n: 1 },
        ]);
      }
      const base = mundoDourado(memoria);
      const fatiasBase = await encadearReconcilePrecoLi(base.m, { extra: base.extra });
      expect(fatiasBase.map((f) => f.resultado)).toEqual([{ kind: 'encerrado' }]);
      const [unica] = fatiasBase;
      if (unica === undefined) throw new Error('sem fatia');
      // What was pending when the second conta's end was weighed: every price write of the
      // checkpoint but that conta's root (its end is the slice's last price change).
      const pendentes = bytesDePreco(
        ultimoLote(unica.escritas).filter((e) => e.caminho !== RAIZ_B),
      );
      const exato = pendentes + MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI;
      expect(exato).toBeLessThan(MAX_BYTES_PRECO_LOTE_RECONCILE_LI);

      const noLimite = mundoDourado(memoria);
      const fatiasNoLimite = await encadearReconcilePrecoLi(noLimite.m, {
        extra: { ...noLimite.extra, orcamentoBytesPrecoLote: exato },
      });
      expect(fatiasNoLimite.map((f) => f.resultado)).toEqual([{ kind: 'encerrado' }]);
      for (const caminho of [RAIZ_A, RAIZ_B, ESTOQUE_A, ESTOQUE_B]) {
        expect(noLimite.m.fake.ler(caminho), caminho).toEqual(base.m.fake.ler(caminho));
      }

      const acima = mundoDourado(memoria);
      const fatiasAcima = await encadearReconcilePrecoLi(acima.m, {
        extra: { ...acima.extra, orcamentoBytesPrecoLote: exato - 1 },
      });
      expect(fases(fatiasAcima.map((f) => f.resultado))).toEqual(['fim', 'encerrado']);
      const [antes, depois] = fatiasAcima;
      if (antes === undefined || depois === undefined) throw new Error('fatias a menos');
      // The first conta's two ends in the first slice, the second's in the next: never split.
      expect(loteQueGravou(antes, ESTOQUE_A, 'ultimoReconcile')).toBeDefined();
      expect(loteQueGravou(antes, RAIZ_A, 'ultimoReconcilePreco')).toBeDefined();
      expect(loteQueGravou(antes, ESTOQUE_B, 'ultimoReconcile')).toBeUndefined();
      expect(loteQueGravou(antes, RAIZ_B, 'ultimoReconcilePreco')).toBeUndefined();
      const estoqueB = loteQueGravou(depois, ESTOQUE_B, 'ultimoReconcile');
      expect(estoqueB).toBeDefined();
      expect(loteQueGravou(depois, RAIZ_B, 'ultimoReconcilePreco')).toBe(estoqueB);
      // The hand-off is the byte check's: the slice that ran it still had its time.
      expect(acima.m.log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      // The second conta's end was weighed against exactly what rode the first slice's commit:
      // its price writes but that conta's own root are the one-slice run's `pendentes`, and the
      // next slice writes that root alone.
      expect(bytesDePreco(ultimoLote(antes.escritas).filter((e) => e.caminho !== RAIZ_B))).toBe(
        pendentes,
      );
      expect(depois.escritas.filter((e) => ehDePreco(e.caminho)).map((e) => e.caminho)).toEqual([
        RAIZ_B,
      ]);
      const leituraB = acima.m.fake.ler(RAIZ_B)?.ultimoReconcilePreco as DocData | undefined;
      expect(
        (leituraB?.contadores as Record<string, number> | undefined)?.[C.leituraCompleta],
      ).toBe(1);
      // The hand-off moves no outcome: the first conta's documents as the one-slice run leaves
      // them, the second's too but for its two end stamps — the next slice's clock, one
      // continuation later — and the same stock enqueues across the slices.
      for (const caminho of [RAIZ_A, ESTOQUE_A]) {
        expect(acima.m.fake.ler(caminho), caminho).toEqual(base.m.fake.ler(caminho));
      }
      for (const [caminho, campo] of [
        [RAIZ_B, 'ultimoReconcilePreco'],
        [ESTOQUE_B, 'ultimoReconcile'],
      ] as const) {
        const doBase = base.m.fake.ler(caminho) ?? {};
        const fim = doBase[campo] as DocData | undefined;
        if (fim === undefined) throw new Error(`${caminho} sem ${campo}`);
        expect(acima.m.fake.ler(caminho), caminho).toEqual({
          ...doBase,
          [campo]: { ...fim, concluidoEmMs: Number(fim.concluidoEmMs) + acima.m.entreFatiasMs },
        });
      }
      expect(fatiasAcima.flatMap((f) => f.filaEstoque)).toEqual(
        fatiasBase.flatMap((f) => f.filaEstoque),
      );
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                       An end commit with no store-read list                 */
/* -------------------------------------------------------------------------- */

describe('an end commit in which no store-read list rides', () => {
  it(
    'is the one PR 13-f1 made: no conta’s end is weighed beside a pending root without a list, and a conta the run does not price writes nothing and is never weighed — every end in ONE slice under a share that holds one root',
    { timeout: 30_000 },
    async () => {
      // Every id reflected: the reads finish with both lists empty. The second conta's root is
      // another run's.
      const w = semearNaLeitura(3, '11.1100');
      w.fake.seed(raizDe('conta-2'), {
        execucaoPreco: {
          execucaoId: RUN_B,
          tabelas: { normal: 'tab-conta-2', promocional: null },
          amostras: {},
          contadores: {},
          candidatos: [],
          mantidos: [],
        },
      });
      const log = loggerGravador();
      const fatias = await cadeia(
        w,
        { orcamentoBytesPrecoLote: MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI },
        log,
      );
      // The store read always weighs (a call may add rows): the third conta's read waits for its
      // own slice. The queue phase (PR 13-f3) then loads every remaining root, list-less, so the
      // ends meet no unloaded conta: the queue starts and every end in that same slice.
      expect(fases(fatias.map((f) => f.resultado))).toEqual(['fila/li-preco', 'encerrado']);
      const ultima = fatias.at(-1);
      // Sorted: the batch holds the roots in the order the slice loaded them (the third conta's
      // read first, then the queue phase's load of the others).
      expect(
        ultima?.escritas
          .filter((e) => ehRaizDePreco(e.caminho))
          .map((e) => e.caminho)
          .sort(),
      ).toEqual([raizDe('conta-1'), raizDe('conta-3')]);
      for (const conta of ['conta-1', 'conta-3']) {
        const { execucao, ultimo, contadores } = raizFinal(w, conta);
        expect([ultimo?.execucaoId, contadores[C.leituraCompleta], execucao?.candidatos]).toEqual([
          RUN_A,
          1,
          [],
        ]);
      }
      expect(w.fake.escritasEm(raizDe('conta-2'))).toEqual([]);
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                  No livelock                                */
/* -------------------------------------------------------------------------- */

describe('no livelock: the first root of a slice always proceeds', () => {
  it.each([
    [
      'a share that holds ONE root at its worst case and nothing beside it',
      MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
      0,
    ],
    // A lone root then passes the share itself: the checkpoint's bound abandons that conta's price
    // arm (its ONE ERROR), as it did before the hand-off; the run still moves.
    ['a share smaller than any one root', 1, 1],
  ] as const)(
    '%s: one price root per commit while the read and the queue phase run — and the run ends, every conta read and ended',
    { timeout: 30_000 },
    async (_caso, orcamento, errosPorConta) => {
      const w = semearNaLeitura(4);
      const log = loggerGravador();
      const fatias = await cadeia(w, { orcamentoBytesPrecoLote: orcamento }, log);
      const raizesPorFatia = fatias.map((f) =>
        f.escritas.filter((e) => ehRaizDePreco(e.caminho)).map((e) => e.caminho),
      );
      if (errosPorConta === 0) {
        // PR 13-f3: each queue start (which may rewrite the memory) is weighed like a read, one
        // root a slice; the dry-run start empties the list, so the ends then fit together — but
        // the first end meets the other roots unloaded and hands off once.
        expect(fases(fatias.map((f) => f.resultado))).toEqual([
          'fila/li-preco',
          'fila/li-preco',
          'fila/li-preco',
          'fila/fila-preco',
          'fila/fila-preco',
          'fila/fila-preco',
          'fila/fila-preco',
          'fim',
          'encerrado',
        ]);
        expect(raizesPorFatia).toEqual([
          ...[...w.contas, ...w.contas].map((conta) => [raizDe(conta)]),
          w.contas.map(raizDe),
        ]);
      } else {
        // Every conta's arm abandoned at its read's checkpoint: the queue phase skips them all.
        expect(fases(fatias.map((f) => f.resultado))).toEqual([
          'fila/li-preco',
          'fila/li-preco',
          'fila/li-preco',
          'fim',
          'fim',
          'fim',
          'fim',
          'encerrado',
        ]);
        expect(raizesPorFatia).toEqual([...w.contas, ...w.contas].map((conta) => [raizDe(conta)]));
      }
      for (const conta of w.contas) {
        const { contadores } = raizFinal(w, conta);
        expect([contadores[C.leituraCompleta], contadores.armaFalhou]).toEqual([
          1,
          errosPorConta === 0 ? undefined : 1,
        ]);
      }
      expect(
        log.linhas.filter((l) => l.nivel !== 'info').map((l) => [l.meta.motivo, l.meta.contaId]),
      ).toEqual(
        errosPorConta === 0 ? [] : w.contas.map((conta) => [MOTIVO_LOTE_PRECO_EXCEDIDO_LI, conta]),
      );
    },
  );
});

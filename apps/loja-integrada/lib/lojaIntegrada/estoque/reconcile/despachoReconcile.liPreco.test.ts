/**
 * `despachoReconcile.ts`, the price store read's wiring (master plan step 13, PR 13-f2): the
 * `li-preco` phase between the parents phase and the end, driven slice by slice in the GOLDEN
 * world (`testing/reconcilePrecoLi.ts`, imported, never edited) with the by-id reader bound to the
 * package's own and the store's `set/` paths answered by the invented dynamic store
 * (`testing/lojaPrecoReconcileLi.ts`); every other store path is the stock world's.
 *
 * With no reader bound — every harness built before this phase — the slice reads no price from
 * the store: ONE WARNING, then the end, as before. No call to the store: the global `fetch` throws.
 * Invented ids and prices only.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  type EnviadoPrecoLi,
  FASE_RECONCILE_ESTOQUE_LI,
  FASE_RECONCILE_PRECO_LI,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  entradaSnapshotPrecoLiSchema,
} from '@delfrance/schemas';

import { chavePrecoNaoBaixadoLi } from '../../avisos/avisos';
import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  CHAMADAS_ENV_LI,
  VALVULA_ENV_LI,
} from '../../core/valvulas';
import { type EscritaFake, grpc } from '../../testing/fakeDb';
import { filaPrecoGravadora } from '../../testing/filaPrecoReconcileLi';
import {
  lojaPrecoReconcileLi,
  type LojaPrecoReconcileLi,
} from '../../testing/lojaPrecoReconcileLi';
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
  CONTADOR_LEITURA_PRECO_LI,
  LIMITE_BYTES_LISTAS_PRECO_LI,
} from './candidatosPrecoReconcile';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  camposDoRegistroDoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';
import { MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI } from './estadoPrecoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.liPreco.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const C = CONTADOR_LEITURA_PRECO_LI;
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

/** The store ids the catalogue's first conta is asked for (its valid children with a target). */
const IDS_A = [1001, 1002, 1003, 1004, 1007];
/** The second conta's one child. */
const IDS_B = [2001];

/** The world, its store answering every asked id with a row (`over` replaces some). */
function mundo(
  ambiente: AmbienteLi,
  o: {
    readonly passos?: Parameters<typeof mundoReconcilePrecoLi>[0]['passos'];
    readonly linhas?: Readonly<Record<number, Parameters<typeof linhaPrecoLi>[1]>>;
  } = {},
) {
  __resetAllReadCaches();
  const m = mundoReconcilePrecoLi({
    ambiente,
    ...(o.passos === undefined ? {} : { passos: o.passos }),
  });
  const loja = lojaPrecoReconcileLi({
    linhas: [...IDS_A, ...IDS_B].map((id) => [id, linhaPrecoLi(id, o.linhas?.[id] ?? {})] as const),
  });
  return { m, loja };
}

/** The world's store, with the by-id paths answered by `loja`. */
function fetchComposto(m: MundoReconcilePrecoLi, loja: LojaPrecoReconcileLi): typeof fetch {
  return (entrada, init) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    return new URL(texto).pathname.startsWith('/v1/produto_preco')
      ? loja.fetch(entrada, init)
      : m.plataforma.fetch(entrada, init);
  };
}

const tarefa = (seq: number, extra: Readonly<Record<string, unknown>> = {}) => ({
  tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  execucaoId: RUN_A,
  seq,
  ...extra,
});

interface Cadeia {
  readonly resultados: ResultadoReconcileLi[];
  /** The error a slice threw, which stops the chain; `null` when it ended. */
  readonly erro: unknown;
  /** The `seq` of the last slice run. */
  readonly seq: number;
  /** What the LAST slice run wrote. */
  readonly escritas: readonly EscritaFake[];
}

/**
 * Slices from `seq` until one does not hand off, one throws, or `ate` says so: each with the
 * world's clock (begun `atrasoInicioMs` before it: a slice met late in its budget), `extra` deps
 * and `db` (the world's traced one by default).
 */
async function cadeia(
  m: MundoReconcilePrecoLi,
  o: {
    readonly extra?: Partial<DepsReconcileEstoqueLi>;
    readonly seq?: number;
    readonly primeira?: Readonly<Record<string, unknown>>;
    readonly db?: Firestore;
    readonly atrasoInicioMs?: number;
    readonly ate?: (r: ResultadoReconcileLi) => boolean;
  } = {},
): Promise<Cadeia> {
  const resultados: ResultadoReconcileLi[] = [];
  let seq = o.seq ?? 0;
  for (let n = 0; n < 80; n += 1) {
    const inicio = m.fake.escritas.length;
    // A slice that throws stops the chain: its error is the result (never a catch clause).
    const r = await despacharReconcileEstoqueLi(
      o.db ?? m.db,
      tarefa(seq, n === 0 ? (o.primeira ?? {}) : {}),
      m.deps({ inicioMs: m.relogio.agora - (o.atrasoInicioMs ?? 0), ...o.extra }),
    ).then(
      (resultado) => ({ resultado, erro: null }),
      (err: unknown) => ({ resultado: null, erro: err }),
    );
    const escritas = m.fake.escritas.slice(inicio);
    if (r.resultado === null) return { resultados, erro: r.erro, seq, escritas };
    resultados.push(r.resultado);
    if (r.resultado.kind !== 'continua' || o.ate?.(r.resultado) === true) {
      return { resultados, erro: null, seq, escritas };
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

const contadoresDe = (m: MundoReconcilePrecoLi, raiz: string): Record<string, number> => {
  const ultimo = m.fake.ler(raiz)?.ultimoReconcilePreco as
    | { readonly contadores: Record<string, number> }
    | null
    | undefined;
  return ultimo?.contadores ?? {};
};

/** The stock side of a run: what the price arm must never move (the MIRROR suite's measure). */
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
    avisos: m.fake.escritas.filter((e) => e.caminho.startsWith('avisos/')).map(sem),
    enfileiradas: m.estoque.enviadas.map((t) => linhaEstavelLi(t)),
  };
}

/* -------------------------------------------------------------------------- */
/*                               No reader bound                              */
/* -------------------------------------------------------------------------- */

describe('no reader bound (every harness built before this phase)', () => {
  it.each([0, 4_000, 9_000, 12_000])(
    'per-read step %i ms: ONE WARNING `leitor-ausente`, then the end — never a slice in `li-preco`, no store price read, no Firestore read before the warning',
    { timeout: 30_000 },
    async (porLeituraMs) => {
      const { m } = mundo(PRECO_DRY, { passos: { porLeituraMs } });
      const marcas: { msg: string; motivo: unknown; getAlls: number; leituras: number }[] = [];
      const logger = {
        info: (msg: string, meta: Record<string, unknown> = {}) => {
          marcas.push({
            msg,
            motivo: meta.motivo,
            getAlls: m.getAlls.length,
            leituras: m.fake.leituras.length,
          });
          m.log.logger.info(msg, meta);
        },
        warn: (msg: string, meta: Record<string, unknown> = {}) => {
          marcas.push({
            msg,
            motivo: meta.motivo,
            getAlls: m.getAlls.length,
            leituras: m.fake.leituras.length,
          });
          m.log.logger.warn(msg, meta);
        },
        error: (msg: string, meta: Record<string, unknown> = {}) => {
          m.log.logger.error(msg, meta);
        },
      };
      const r = await cadeia(m, { extra: { logger } });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(fases(r.resultados).some((f) => f.endsWith('li-preco'))).toBe(false);
      const ausente = marcas.filter((l) => l.motivo === 'leitor-ausente');
      expect(ausente).toHaveLength(1);
      // Nothing read between the parents phase's last line and the warning.
      const ultimoAlvo = marcas.filter((l) => l.msg.includes('alvos da conta calculados')).at(-1);
      expect(ultimoAlvo).toBeDefined();
      expect([ausente[0]?.getAlls, ausente[0]?.leituras]).toEqual([
        ultimoAlvo?.getAlls,
        ultimoAlvo?.leituras,
      ]);
      expect(m.plataforma.requisicoes.some((q) => q.caminho.includes('produto_preco'))).toBe(false);
      for (const raiz of [RAIZ_A, RAIZ_B]) {
        expect(contadoresDe(m, raiz)[C.leituraCompleta]).toBeUndefined();
        expect(m.fake.ler(raiz)?.reconcilePreco ?? null).toBeNull();
      }
      expect(m.log.linhas.filter((l) => l.nivel === 'error')).toEqual([]);
    },
  );

  it(
    '⚠️ a run met INSIDE li-preco by a slice with no reader, late in its budget: the warning still comes FIRST — no budget check before it — and the run moves to its end',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(PRECO_DRY);
      // With the reader bound, until a slice hands off inside the store read.
      const extra = { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) };
      let seq = 0;
      let dentro = false;
      for (let n = 0; n < 80 && !dentro; n += 1) {
        const r = await despacharReconcileEstoqueLi(
          m.db,
          tarefa(seq),
          m.deps({ inicioMs: m.relogio.agora, ...extra }),
        );
        if (r.kind !== 'continua') break;
        seq = r.seq;
        dentro = r.fasePreco === FASE_RECONCILE_PRECO_LI.liPreco;
        m.relogio.agora += m.entreFatiasMs;
      }
      expect(dentro).toBe(true);
      // The next slice has no reader, and began 60 s ago: no unit fits any more.
      const r = await despacharReconcileEstoqueLi(
        m.db,
        tarefa(seq),
        m.deps({ inicioMs: m.relogio.agora - 60_000 }),
      );
      expect(r).toMatchObject({ kind: 'continua', fase: 'fim' });
      expect(r.kind === 'continua' ? r.fasePreco : undefined).toBeUndefined();
      expect(m.log.linhas.filter((l) => l.meta.motivo === 'leitor-ausente')).toHaveLength(1);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                 The read bound                             */
/* -------------------------------------------------------------------------- */

describe('the store read, the reader bound', () => {
  it(
    'the path: … → fila/pais-preco → fila/li-preco → the end; a slice cut inside li-preco hands off with it, and each id is asked ONCE',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(PRECO_DRY);
      const extra = { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) };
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
      expect(colapsadas).toContain('fila/li-preco');
      const cortada = r.resultados.find(
        (x) => x.kind === 'continua' && x.fasePreco === FASE_RECONCILE_PRECO_LI.liPreco,
      );
      expect(
        cortada === undefined ? null : camposDoRegistroDoReconcileLi(cortada, tarefa(0)),
      ).toMatchObject({ fase: 'fila', fasePreco: 'li-preco' });
      expect(loja.pedidos().flat()).toEqual([...IDS_A, ...IDS_B]);
      expect(loja.recusadas()).toBe(0);
      for (const [raiz, ids] of [
        [RAIZ_A, IDS_A],
        [RAIZ_B, IDS_B],
      ] as const) {
        expect(contadoresDe(m, raiz)).toMatchObject({
          [C.leituraCompleta]: 1,
          [C.pedidos]: ids.length,
          [C.chamadasPreco]: 1,
        });
        expect(m.fake.ler(raiz)?.reconcilePreco).toBeNull();
      }
      expect(m.log.linhas.filter((l) => l.nivel === 'error')).toEqual([]);
      // The store read wrote no bucket: the price buckets' writes are exactly those of the same
      // world with no reader bound.
      const semLeitor = mundo(PRECO_DRY);
      expect((await cadeia(semLeitor.m)).erro).toBeNull();
      const baldes = (x: MundoReconcilePrecoLi) =>
        x.fake.escritas
          .filter((e) => e.caminho.startsWith('sincPrecoLojaIntegrada/'))
          .filter((e) => e.caminho.includes('/snapshot/'))
          .map((e) => linhaEstavelLi({ verbo: e.verbo, caminho: e.caminho, dados: e.dados }));
      expect(baldes(m).length).toBeGreaterThan(0);
      expect(baldes(m)).toEqual(baldes(semLeitor.m));
    },
  );

  it(
    'a price-only run (no stock valve) reads by id the same way',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(SO_PRECO);
      const r = await cadeia(m, { extra: { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) } });
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(loja.pedidos().flat()).toEqual([...IDS_A, ...IDS_B]);
      expect(contadoresDe(m, RAIZ_A)[C.leituraCompleta]).toBe(1);
    },
  );

  it(
    'a 429 ends the slice with the 60 s continuation; the next slice asks the SAME batch',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(SO_PRECO);
      loja.proximas.push(429);
      const r = await cadeia(m, { extra: { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) } });
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      const pausada = r.resultados.findIndex(
        (x) => x.kind === 'continua' && x.fasePreco === FASE_RECONCILE_PRECO_LI.liPreco,
      );
      expect(pausada).toBeGreaterThanOrEqual(0);
      expect(m.fila.enfileirados.map((e) => e.atrasoS)).toContain(60);
      const [primeira, segunda] = loja.pedidos();
      expect(primeira).toEqual(IDS_A);
      expect(segunda).toEqual(IDS_A);
      expect(contadoresDe(m, RAIZ_A)).toMatchObject({ [C.pausas429]: 1, [C.leituraCompleta]: 1 });
    },
  );

  it(
    'a 5xx on attempt 0: the slice writes its progress at the SAME seq — the root in the LAST batch with the run document — and rethrows the ORIGINAL error; the retry resumes at the failing batch; ⚠️ NEAR-MISS on the last attempt it halves',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(SO_PRECO);
      loja.proximas.push(500);
      const extra = { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) };
      const r = await cadeia(m, { extra });
      expect(r.erro).toMatchObject({ name: 'LiHttpError', status: 500 });
      const run = m.fake.ler(CAMINHO_RUN_RECONCILE_LI);
      expect(run).toMatchObject({ seq: r.seq, fase: 'fila', fasePreco: 'li-preco' });
      const doRun = m.fake.escritas.filter((e) => e.caminho === CAMINHO_RUN_RECONCILE_LI).at(-1);
      const daRaiz = m.fake.escritas.filter((e) => e.caminho === RAIZ_A).at(-1);
      expect(daRaiz?.lote).toBeDefined();
      expect(daRaiz?.lote).toBe(doRun?.lote);
      expect(m.fake.ler(RAIZ_A)?.reconcilePreco).toMatchObject({ balde: 0, apos: null, lote: 100 });

      // The retry (attempt 1) at the same seq asks the same batch, answered.
      const retry = await cadeia(m, { extra: { ...extra, tentativa: 1 }, seq: r.seq });
      expect(retry.erro).toBeNull();
      expect(loja.pedidos().slice(0, 2)).toEqual([IDS_A, IDS_A]);
      expect(contadoresDe(m, RAIZ_A)[C.leituraCompleta]).toBe(1);

      // NEAR-MISS: the same failure on the queue's LAST attempt halves instead of rethrowing.
      const outro = mundo(SO_PRECO);
      outro.loja.proximas.push(500);
      const ultimaTentativa = await cadeia(outro.m, {
        extra: {
          lerPrecosPorIdLi,
          fetch: fetchComposto(outro.m, outro.loja),
          tentativa: TASK_MAX_ATTEMPTS - 1,
        },
      });
      expect(ultimaTentativa.erro).toBeNull();
      expect(outro.loja.pedidos().slice(0, 2)).toEqual([IDS_A, IDS_A.slice(0, 2)]);
      expect(contadoresDe(outro.m, RAIZ_A)).toMatchObject({
        [C.metadesDeLote]: 1,
        [C.leituraCompleta]: 1,
      });
    },
  );
});

describe('the store read’s budget', () => {
  it(
    'counts from the SLICE’s start: every slice met 49 s into its budget (reads and calls free) still fits an ERP or parents unit (20 s), never a by-id call (22 s) — it hands off inside li-preco with NO call',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(SO_PRECO, { passos: { porLeituraMs: 0, porChamadaMs: 0 } });
      const r = await cadeia(m, {
        extra: { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) },
        atrasoInicioMs: 49_000,
        ate: (x) =>
          x.kind === 'continua' &&
          (x.fasePreco === FASE_RECONCILE_PRECO_LI.liPreco ||
            x.fase === FASE_RECONCILE_ESTOQUE_LI.fim),
      });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toMatchObject({
        kind: 'continua',
        fase: 'fila',
        fasePreco: 'li-preco',
      });
      expect(loja.requisicoes).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                         Containment: the li-preco MIRROR                   */
/* -------------------------------------------------------------------------- */

/** The same clock model for both runs: reads cost no time (the MIRROR suite's model). */
const PASSOS_ESPELHO = { porLeituraMs: 0, porChamadaMs: 9_000 } as const;

describe('a fault in the store read never moves the stock flow', () => {
  it.each([
    ['TypeError', () => new TypeError('falha injetada')],
    ['RangeError', () => new RangeError('falha injetada')],
    [
      'ZodError',
      () => entradaSnapshotPrecoLiSchema.safeParse({}).error ?? new TypeError('inalcançável'),
    ],
  ] as const)(
    'a %s from the reader on every call: stock EQUAL to the price-unset run; each conta armaFalhou with ONE ERROR (fase li-preco), unfinished, no refused-lowering aviso',
    { timeout: 30_000 },
    async (classe, erro) => {
      const base = mundo(AMBIENTE_ESTOQUE_LIGADO_LI, { passos: PASSOS_ESPELHO });
      const rBase = await cadeia(base.m);
      const { m, loja } = mundo(PRECO_ON, { passos: PASSOS_ESPELHO });
      const r = await cadeia(m, {
        extra: { lerPrecosPorIdLi: () => Promise.reject(erro()), fetch: fetchComposto(m, loja) },
      });
      expect(r.erro).toBeNull();
      expect(ladoEstoque(m, r.resultados)).toEqual(ladoEstoque(base.m, rBase.resultados));
      const erros = m.log.linhas.filter((l) => l.nivel === 'error');
      expect(erros.map((l) => [l.meta.motivo, l.meta.fase, l.meta.contaId, l.meta.classe])).toEqual(
        [
          ['arma-preco-falhou', 'li-preco', CONTA_PRECO_A, classe],
          ['arma-preco-falhou', 'li-preco', CONTA_PRECO_B, classe],
        ],
      );
      for (const raiz of [RAIZ_A, RAIZ_B]) {
        expect(contadoresDe(m, raiz)).toMatchObject({ armaFalhou: 1 });
        expect(contadoresDe(m, raiz)[C.leituraCompleta]).toBeUndefined();
      }
      expect(m.fake.escritas.some((e) => e.caminho.includes('lojaIntegradaPrecoNaoBaixado'))).toBe(
        false,
      );
    },
  );

  it(
    'a TypeError for the FIRST conta only: that conta faults once, the other is read whole',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(PRECO_DRY, { passos: PASSOS_ESPELHO });
      let chamadas = 0;
      const r = await cadeia(m, {
        extra: {
          lerPrecosPorIdLi: (cliente, ids, opts) => {
            chamadas += 1;
            return chamadas === 1
              ? Promise.reject(new TypeError('falha injetada'))
              : lerPrecosPorIdLi(cliente, ids, opts);
          },
          fetch: fetchComposto(m, loja),
        },
      });
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(
        m.log.linhas.filter((l) => l.nivel === 'error').map((l) => [l.meta.contaId, l.meta.fase]),
      ).toEqual([[CONTA_PRECO_A, 'li-preco']]);
      expect(contadoresDe(m, RAIZ_A)).toMatchObject({ armaFalhou: 1 });
      expect(contadoresDe(m, RAIZ_B)).toMatchObject({ [C.leituraCompleta]: 1, [C.pedidos]: 1 });
      expect(loja.pedidos()).toEqual([IDS_B]);
    },
  );

  it(
    'a Firestore failure in a bucket load on the LAST attempt: ONE ERROR `tentativas-esgotadas` (fase li-preco), the conta unfinished, the run ends and releases the lease normally; before it, checkpoint and rethrow',
    { timeout: 30_000 },
    async () => {
      const comFalha = (m: MundoReconcilePrecoLi): Firestore =>
        new Proxy(m.db, {
          get(t, prop) {
            if (prop === 'getAll') {
              return (...args: unknown[]) => {
                const caminhos = args.map((a) => String((a as { path?: unknown }).path));
                // The store read's read-only window: four buckets of the first conta.
                if (
                  caminhos.length === 4 &&
                  caminhos.every((c) => c.startsWith(`${RAIZ_A}/snapshot/`))
                ) {
                  return Promise.reject(grpc(14, 'indisponível (inventado)'));
                }
                return (t.getAll as (...a: unknown[]) => unknown)(...args);
              };
            }
            const valor: unknown = Reflect.get(t, prop, t);
            return typeof valor === 'function'
              ? (valor as (...a: unknown[]) => unknown).bind(t)
              : valor;
          },
        });
      // Price only, so the conta is loaded without its buckets in the read's slice.
      const ultima = mundo(SO_PRECO, { passos: { porLeituraMs: 25_000 } });
      const r = await cadeia(ultima.m, {
        db: comFalha(ultima.m),
        extra: {
          lerPrecosPorIdLi,
          fetch: fetchComposto(ultima.m, ultima.loja),
          tentativa: TASK_MAX_ATTEMPTS - 1,
        },
      });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(
        ultima.m.log.linhas
          .filter((l) => l.nivel === 'error')
          .map((l) => [l.meta.motivo, l.meta.fase, l.meta.contaId]),
      ).toEqual([['tentativas-esgotadas', 'li-preco', CONTA_PRECO_A]]);
      expect(contadoresDe(ultima.m, RAIZ_A)).toMatchObject({ tentativasEsgotadas: 1 });
      expect(contadoresDe(ultima.m, RAIZ_A)[C.leituraCompleta]).toBeUndefined();
      expect(contadoresDe(ultima.m, RAIZ_B)[C.leituraCompleta]).toBe(1);
      expect(ultima.m.fake.ler(CAMINHO_RUN_RECONCILE_LI)?.emExecucaoAteMs).toBe(0);

      const antes = mundo(SO_PRECO, { passos: { porLeituraMs: 25_000 } });
      const r0 = await cadeia(antes.m, {
        db: comFalha(antes.m),
        extra: { lerPrecosPorIdLi, fetch: fetchComposto(antes.m, antes.loja), tentativa: 0 },
      });
      expect(r0.erro).toMatchObject({ code: 14 });
      expect(antes.m.fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({
        seq: r0.seq,
        fasePreco: 'li-preco',
      });
      // The FAILING slice checkpoints before it rethrows: its own run-document write, and the
      // conta's root (its new cursor) in that same last batch.
      const doRun = r0.escritas.filter((e) => e.caminho === CAMINHO_RUN_RECONCILE_LI);
      const daRaiz = r0.escritas.filter((e) => e.caminho === RAIZ_A);
      expect(doRun).toHaveLength(1);
      expect(doRun[0]?.dados).toMatchObject({ fasePreco: 'li-preco' });
      expect(daRaiz.at(-1)?.lote).toBeDefined();
      expect(daRaiz.at(-1)?.lote).toBe(doRun[0]?.lote);
      expect(daRaiz.at(-1)?.dados).toMatchObject({
        reconcilePreco: { execucaoId: RUN_A, balde: 0, apos: null },
      });
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                   The run's own request, and the refused lowering           */
/* -------------------------------------------------------------------------- */

/** Both contas' children shown ABOVE their targets in the store: a lowering each. */
const ACIMA = { 1001: { cheio: '99.9900' }, 2001: { cheio: '99.9900' } } as const;

/** The store ids the read logged as a price difference for `conta` (each one a candidate). */
const candidatosDaLeitura = (m: MundoReconcilePrecoLi, conta: string): unknown[] =>
  m.log.linhas
    .filter((l) => l.msg.endsWith('diferença de preço na loja'))
    .filter((l) => l.meta.contaId === conta)
    .map((l) => l.meta.idLi);

describe('lowerings', () => {
  it(
    'the run’s request for conta A with permitirBaixar: A’s lowering is a candidate — ⚠️ NEAR-MISS B’s identical lowering is refused',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(SO_PRECO, { linhas: ACIMA });
      await cadeia(m, {
        primeira: { precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar: true } },
        extra: { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) },
      });
      // The dry-run queue start (PR 13-f3) empties the stored list: a candidate is its line.
      expect(candidatosDaLeitura(m, CONTA_PRECO_A)).toContain('1001');
      expect(contadoresDe(m, RAIZ_A)[C.naoBaixados]).toBeUndefined();
      expect(contadoresDe(m, RAIZ_B)).toMatchObject({ [C.naoBaixados]: 1 });
      expect(candidatosDaLeitura(m, CONTA_PRECO_B)).not.toContain('2001');
    },
  );

  it(
    '⚠️ NEAR-MISS: the run’s request for conta A WITHOUT permitirBaixar: A’s lowering is refused, never a candidate',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(SO_PRECO, { linhas: ACIMA });
      await cadeia(m, {
        primeira: { precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar: false } },
        extra: { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) },
      });
      expect(contadoresDe(m, RAIZ_A)).toMatchObject({ [C.naoBaixados]: 1, [C.leituraCompleta]: 1 });
      // The dry-run queue start (PR 13-f3) empties the stored list: a candidate is its line.
      expect(candidatosDaLeitura(m, CONTA_PRECO_A)).not.toContain('1001');
    },
  );

  it(
    'under `on` and canary `*`, a FINISHED read raises the refused-lowering aviso; not under dry-run (ONE INFO)',
    { timeout: 30_000 },
    async () => {
      // The nightly (no request) sends nothing — only a request sends — yet its finished read
      // still raises the aviso.
      const noturno = mundo(PRECO_ON, { linhas: ACIMA });
      const precoNoturno = filaPrecoGravadora();
      await cadeia(noturno.m, {
        extra: {
          lerPrecosPorIdLi,
          fetch: fetchComposto(noturno.m, noturno.loja),
          agendadorPreco: () => precoNoturno.agendador,
        },
      });
      expect(precoNoturno.tentativas).toEqual([]);
      expect(noturno.m.fake.ler(`avisos/${chavePrecoNaoBaixadoLi(CONTA_PRECO_A)}`)).toMatchObject({
        tipo: 'lojaIntegradaPrecoNaoBaixado',
        params: { produtos: 1, baixadosNoErp: 0, amostra: 'fa-1' },
      });
      const { m, loja } = mundo(PRECO_ON, { linhas: ACIMA });
      // A request for A that may not lower: the price producer bound, as in production.
      const preco = filaPrecoGravadora();
      await cadeia(m, {
        extra: {
          lerPrecosPorIdLi,
          fetch: fetchComposto(m, loja),
          agendadorPreco: () => preco.agendador,
        },
        primeira: { precoSolicitado: { contaId: CONTA_PRECO_A, permitirBaixar: false } },
      });
      // A refused lowering is never ENQUEUED: A's other differences go out, its lowered child
      // (the aviso's sample) does not.
      const deA = preco.enviadas
        .filter((e) => e.tarefa.contaId === CONTA_PRECO_A)
        .map((e) => e.tarefa.produtoId);
      expect(deA.length).toBeGreaterThan(0);
      expect(deA).not.toContain('fa-1');
      expect(m.fake.ler(`avisos/${chavePrecoNaoBaixadoLi(CONTA_PRECO_A)}`)).toMatchObject({
        tipo: 'lojaIntegradaPrecoNaoBaixado',
        params: { produtos: 1, baixadosNoErp: 0, amostra: 'fa-1' },
      });
      const seco = mundo(PRECO_DRY, { linhas: ACIMA });
      await cadeia(seco.m, {
        extra: { lerPrecosPorIdLi, fetch: fetchComposto(seco.m, seco.loja) },
      });
      expect(seco.m.fake.ler(`avisos/${chavePrecoNaoBaixadoLi(CONTA_PRECO_A)}`)).toBeUndefined();
      expect(
        seco.m.log.linhas.filter(
          (l) => l.meta.tipo === 'lojaIntegradaPrecoNaoBaixado' && l.meta.contaId === CONTA_PRECO_A,
        ),
      ).toHaveLength(1);
    },
  );

  it.each([
    ['no reader bound', 'ausente'],
    ['the read switch off', 'desligada'],
    ['the conta parked by a 401', 'estacionada'],
    ['the read interrupted by a second refused id', 'interrompida'],
  ] as const)(
    '⚠️ NEAR-MISS: after a read that did not finish (%s) an OPEN refused-lowering aviso stays untouched',
    { timeout: 30_000 },
    async (_caso, como) => {
      const ambiente: AmbienteLi =
        como === 'desligada' ? { ...PRECO_ON, [CHAMADAS_ENV_LI]: 'off' } : PRECO_ON;
      const { m, loja } = mundo(ambiente, { linhas: ACIMA });
      const chave = `avisos/${chavePrecoNaoBaixadoLi(CONTA_PRECO_A)}`;
      m.fake.seed(chave, {
        tipo: 'lojaIntegradaPrecoNaoBaixado',
        conta: CONTA_PRECO_A,
        resolvidoEm: null,
      });
      if (como === 'estacionada') loja.proximas.push(401);
      if (como === 'interrompida') {
        loja.falharCom.set(1001, 404);
        loja.falharCom.set(1007, 404);
      }
      await cadeia(m, {
        extra: como === 'ausente' ? {} : { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) },
      });
      expect(m.fake.escritasEm(chave)).toEqual([]);
      expect(contadoresDe(m, RAIZ_A)[C.leituraCompleta]).toBeUndefined();
    },
  );

  it(
    '⚠️ a conta whose PARENTS phase failed on the queue’s last attempt (a Firestore failure, contained) is never read: no request for its ids, its targets incomplete, an OPEN refused-lowering aviso neither read nor written — the other conta is read whole',
    { timeout: 30_000 },
    async () => {
      const { m, loja } = mundo(PRECO_ON, { linhas: ACIMA });
      const chave = `avisos/${chavePrecoNaoBaixadoLi(CONTA_PRECO_A)}`;
      m.fake.seed(chave, {
        tipo: 'lojaIntegradaPrecoNaoBaixado',
        conta: CONTA_PRECO_A,
        resolvidoEm: null,
      });
      // Only the parents phase reads this parent (it has no link): its one masked read fails.
      m.fake.falharLeitura('produtos/pai-b', grpc(14, 'indisponível (inventado)'));
      const r = await cadeia(m, {
        extra: {
          lerPrecosPorIdLi,
          fetch: fetchComposto(m, loja),
          tentativa: TASK_MAX_ATTEMPTS - 1,
        },
      });
      expect(r.erro).toBeNull();
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(
        m.log.linhas
          .filter((l) => l.nivel === 'error')
          .map((l) => [l.meta.motivo, l.meta.fase, l.meta.contaId]),
      ).toEqual([['tentativas-esgotadas', 'pais-preco', CONTA_PRECO_A]]);
      expect(loja.pedidos()).toEqual([IDS_B]);
      const a = contadoresDe(m, RAIZ_A);
      expect(a).toMatchObject({ tentativasEsgotadas: 1 });
      expect([a.paisConcluido, a[C.leituraCompleta], a[C.pedidos]]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      expect(m.fake.leituras.includes(chave)).toBe(false);
      expect(m.fake.escritasEm(chave)).toEqual([]);
      expect(contadoresDe(m, RAIZ_B)).toMatchObject({ paisConcluido: 1, [C.leituraCompleta]: 1 });
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                                   The bytes                                */
/* -------------------------------------------------------------------------- */

describe('the root’s byte reserve', () => {
  it(
    'a root driven to the lists’ cap never trips the checkpoint’s per-document bound — not even after the end',
    { timeout: 60_000 },
    async () => {
      // A memory sized so the root sits a few hundred bytes under the lists' cap: the read's
      // candidates fill it, the lowest dropped, and the end still fits the document bound.
      const memoria: EnviadoPrecoLi[] = Array.from({ length: 12_930 }, (_, k) => ({
        i: String(100_000 + k),
        h: '1111:0:2222:0',
        n: 1,
      }));
      const { m, loja } = mundo(SO_PRECO, {
        linhas: Object.fromEntries(IDS_A.map((id) => [id, { cheio: '0.0100' }])),
      });
      m.fake.seed(RAIZ_A, { enviadosPreco: memoria });
      const r = await cadeia(m, { extra: { lerPrecosPorIdLi, fetch: fetchComposto(m, loja) } });
      expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
      expect(m.log.linhas.filter((l) => l.meta.motivo === 'documento-preco-excedido')).toEqual([]);
      const c = contadoresDe(m, RAIZ_A);
      expect(c[C.leituraCompleta]).toBe(1);
      expect(c[C.candidatosDescartados]).toBeGreaterThan(0);
      expect(c.armaFalhou).toBeUndefined();
      expect(LIMITE_BYTES_LISTAS_PRECO_LI).toBeLessThan(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI);
    },
  );
});

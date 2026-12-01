/**
 * `faseLiPreco.ts` (master plan step 13, PR 13-f2): the daily reconcile's by-id PRICE store read,
 * one unit at a time, against `testing/fakeDb.ts` and the invented dynamic store
 * (`testing/lojaPrecoReconcileLi.ts`, exact no-slash `set/` paths only) — the REAL context loader,
 * the package's real by-id reader and client, the shared park. Every case pins what it read and
 * called.
 *
 * No call to the store: the global `fetch` is stubbed to throw in every test of this file, and the
 * invented store is the only `fetch` a context gets. Invented ids and prices only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { LiConfigError, lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  type EntradaSnapshotPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  FORMA_PROMO_LIMPA_LI,
  MAX_PAUSAS_429_LI,
  type ReconcileContaPrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { LiEstacionamentoEmConflitoError } from '../../core/erros';
import { CHAMADAS_ENV_LI } from '../../core/valvulas';
import { FakeDb, type DocData, grpc, increment } from '../../testing/fakeDb';
import { TOKEN_B, caminhoCredencial, gravadorDeLog, seedCredencial } from '../../testing/fixtures';
import {
  type LojaPrecoReconcileLi,
  lojaPrecoReconcileLi,
} from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  RUN_A,
  RUN_B,
  loggerGravador,
  refDeposito,
  seedContaComDeposito,
} from '../../testing/reconcileEstoqueLi';
import { dbRastreadoLi } from '../../testing/reconcilePrecoLi';
import { CONTADOR_LEITURA_PRECO_LI } from './candidatosPrecoReconcile';
import { type EstadoContaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import { FaseLiPrecoReconcileLi, type PassoFaseLiPrecoLi } from './faseLiPreco';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('faseLiPreco.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const C = CONTADOR_LEITURA_PRECO_LI;
const CONTA = 'C1';
const CONTA_DA_FASE = { idx: 0, contaId: CONTA } as const;
const RAIZ = `sincPrecoLojaIntegrada/${CONTA}`;
const CREDENCIAL = caminhoCredencial(CONTA);
const TABELAS = { normal: 'tab-n', promocional: null };
const caminhoBalde = (id: string) => `${RAIZ}/snapshot/${id}`;

const v = (
  p: string,
  a: EntradaSnapshotPrecoLi['a'] = { c: 1111, q: null },
  extra: Partial<EntradaSnapshotPrecoLi> = {},
): EntradaSnapshotPrecoLi => ({
  p,
  f: FLAG_ENTRADA_PRECO_LI.valido,
  ...(a == null ? {} : { a }),
  ...extra,
});

/** Entries for `ids`, each a valid child whose target the default store row already shows. */
const alvos = (ids: readonly number[]): Record<string, EntradaSnapshotPrecoLi> =>
  Object.fromEntries(ids.map((id) => [String(id), v(`prod-${String(id)}`)]));

/** The order the read asks in: bucket, then numeric. */
const naOrdem = (ids: readonly number[]) =>
  [...ids].sort((a, b) => (a % 32 !== b % 32 ? (a % 32) - (b % 32) : a - b));

const faixa = (desde: number, n: number) => Array.from({ length: n }, (_, k) => desde + k);

/** A store holding a row for each id: the default row shows the default target. */
const lojaCom = (ids: readonly number[]) =>
  lojaPrecoReconcileLi({ linhas: ids.map((id) => [id, linhaPrecoLi(id)] as const) });

interface OpcoesCenario {
  readonly entradas?: Readonly<Record<string, EntradaSnapshotPrecoLi>>;
  readonly raiz?: Readonly<DocData>;
  readonly contadores?: Readonly<Record<string, number>>;
  /** `false`: the parents phase never concluded the conta (no `paisConcluido` in its root). */
  readonly paisConcluido?: false;
  /** Buckets written by ANOTHER run. */
  readonly outros?: readonly string[];
  /** The credential's fields, or `false` for none at all. */
  readonly credencial?: Readonly<DocData> | false;
}

/**
 * One priced conta at `li-preco`, as the parents phase leaves it (`paisConcluido`): its conta,
 * credential, price root and 32 buckets.
 */
function cenario(o: OpcoesCenario = {}): FakeDb {
  __resetAllReadCaches();
  const db = new FakeDb();
  seedContaComDeposito(db, CONTA, refDeposito('dep-1'));
  if (o.credencial !== false) seedCredencial(db, CONTA, o.credencial ?? {});
  db.seed(RAIZ, {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: TABELAS,
      amostras: {},
      contadores: {
        ...(o.paisConcluido === false ? {} : { paisConcluido: 1 }),
        ...(o.contadores ?? {}),
      },
      candidatos: [],
      mantidos: [],
    },
    ...(o.raiz ?? {}),
  });
  const porBalde = new Map<string, Record<string, EntradaSnapshotPrecoLi>>();
  for (const [idLi, entrada] of Object.entries(o.entradas ?? {})) {
    const b = baldeSnapshotEstoqueLi(idLi) ?? '';
    porBalde.set(b, { ...(porBalde.get(b) ?? {}), [idLi]: entrada });
  }
  for (let n = 0; n < 32; n += 1) {
    const id = String(n).padStart(2, '0');
    db.seed(caminhoBalde(id), {
      execucaoId: o.outros?.includes(id) === true ? RUN_B : RUN_A,
      e: porBalde.get(id) ?? {},
      anteriores: {},
    });
  }
  return db;
}

interface OpcoesFase {
  readonly ambiente?: Readonly<Record<string, string | undefined>>;
  readonly tentativa?: number;
  readonly baldes?: 'todos' | 'nenhum';
  readonly leitor?: typeof lerPrecosPorIdLi;
  readonly limite?: number;
  readonly permitirBaixar?: boolean;
  /** Elapsed slice time when the units run (default 0). */
  readonly decorridoMs?: number;
  readonly fetch?: typeof globalThis.fetch;
  /** Called with the state right after it loads (a test seam for an in-memory change). */
  readonly aoCarregar?: (e: EstadoContaPrecoLi) => void;
}

/** The store read of one slice over `fake`, recording everything. */
function montar(fake: FakeDb, loja: LojaPrecoReconcileLi, o: OpcoesFase = {}) {
  const { db, getAlls } = dbRastreadoLi(fake);
  const log = loggerGravador();
  const sink = gravadorDeLog();
  const esperas: number[] = [];
  let estado: EstadoContaPrecoLi | null | undefined;
  const estadoDe = async (): Promise<EstadoContaPrecoLi | null> => {
    if (estado === undefined) {
      const lidos = await carregarEstadosPrecoLi(db, RUN_A, [CONTA_DA_FASE], {
        baldes: o.baldes ?? 'nenhum',
      });
      estado = lidos.get(CONTA) ?? null;
      if (estado !== null) o.aoCarregar?.(estado);
    }
    return estado;
  };
  const fase = new FaseLiPrecoReconcileLi({
    db,
    deps: {
      ambiente: o.ambiente ?? { [CHAMADAS_ENV_LI]: 'on' },
      agoraMs: () => AGORA_RECONCILE_MS + (o.decorridoMs ?? 0),
      esperar: (ms) => {
        esperas.push(ms);
        return Promise.resolve();
      },
      increment,
      tentativa: o.tentativa ?? 0,
      idTarefa: 'tarefa-1',
      logger: log.logger,
      fetch: o.fetch ?? loja.fetch,
      escrever: sink.escrever,
      lerPrecosPorIdLi: o.leitor ?? lerPrecosPorIdLi,
    },
    execucaoId: RUN_A,
    inicioMs: AGORA_RECONCILE_MS,
    forma: FORMA_PROMO_LIMPA_LI.nulo,
    permitirBaixarDe: (contaId) => contaId === CONTA && o.permitirBaixar === true,
    estadoDe,
    ...(o.limite === undefined ? {} : { limiteBytesListas: o.limite }),
  });
  /** Units until one that is not `unidade`. */
  const correr = async (): Promise<PassoFaseLiPrecoLi[]> => {
    const passos: PassoFaseLiPrecoLi[] = [];
    for (let n = 0; n < 2_000; n += 1) {
      const passo = await fase.unidade(CONTA_DA_FASE);
      passos.push(passo);
      if (passo.tipo !== 'unidade') return passos;
    }
    throw new Error('a leitura não terminou');
  };
  const e = (): EstadoContaPrecoLi => {
    if (estado == null) throw new Error('estado não carregado');
    return estado;
  };
  const n = (nome: string) => e().contador(nome);
  /** The root's pending write, as it would land. */
  const raiz = (): Readonly<Record<string, unknown>> => {
    const [w] = e().escritasDaRaiz();
    return w === undefined || w.tipo === 'apagar' ? {} : w.dados;
  };
  const cursor = () => e().cursorPreco();
  const linhas = (nivel: 'info' | 'warn' | 'error') =>
    log.linhas.filter((l) => l.nivel === nivel).map((l) => l.meta.motivo ?? l.msg);
  return { fase, db, getAlls, log, sink, esperas, estadoDe, correr, e, n, raiz, cursor, linhas };
}

/** Lands the state's pending writes on `fake` (an `update` of whole fields), as a checkpoint does. */
function gravar(fake: FakeDb, e: EstadoContaPrecoLi): void {
  for (const w of e.escritas()) {
    if (w.tipo !== 'gravar') continue;
    fake.seed(w.ref.path, { ...(fake.ler(w.ref.path) ?? {}), ...w.dados });
  }
}

const cursor = (over: Partial<ReconcileContaPrecoLi> = {}): ReconcileContaPrecoLi => ({
  execucaoId: RUN_A,
  balde: 0,
  apos: null,
  lote: 100,
  iniciadoEmMs: AGORA_RECONCILE_MS,
  ...over,
});

/* -------------------------------------------------------------------------- */
/*                              The context FIRST                             */
/* -------------------------------------------------------------------------- */

describe('the context FIRST', () => {
  it('⚠️ the read switch off: the context’s line, chamadasDesligadas, the read ended — ZERO calls and ZERO Firestore reads past the root', async () => {
    const fake = cenario({ entradas: alvos([1024]) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja, { ambiente: { [CHAMADAS_ENV_LI]: 'off' } });
    await m.estadoDe();
    const lidas = fake.leituras.length;
    expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(loja.requisicoes).toEqual([]);
    expect(fake.leituras.slice(lidas)).toEqual([]);
    expect(m.sink.linhas.map((l) => l.campos.evento)).toEqual(['chamada-bloqueada']);
    expect(m.log.linhas).toEqual([]);
    expect(m.e().raiz.execucaoPreco.contadores).toEqual({
      paisConcluido: 1,
      chamadasDesligadas: 1,
      leituraEncerrada: 1,
    });
    expect(m.n(C.leituraCompleta)).toBe(0);
    // The conta's read is over for the run: a later unit does nothing.
    expect(await m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'conta-encerrada' });
    expect(m.sink.linhas).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: `ON` is not `on` — the switch is off', async () => {
    const fake = cenario({ entradas: alvos([1024]) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja, { ambiente: { [CHAMADAS_ENV_LI]: 'ON' } });
    expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(loja.requisicoes).toEqual([]);
    expect(m.n('chamadasDesligadas')).toBe(1);
  });

  it('a conta not priced by this run, one whose price arm failed or whose read ended: NO context at all (no line, no read)', async () => {
    const fatos: readonly Readonly<Record<string, number>>[] = [
      { armaFalhou: 1 },
      { leituraEncerrada: 1 },
    ];
    for (const contadores of fatos) {
      for (const chave of ['on', 'off']) {
        const fake = cenario({ entradas: alvos([1024]), contadores });
        const loja = lojaPrecoReconcileLi();
        const m = montar(fake, loja, { ambiente: { [CHAMADAS_ENV_LI]: chave } });
        await m.estadoDe();
        const lidas = fake.leituras.length;
        expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
        expect(fake.leituras.slice(lidas)).toEqual([]);
        expect(m.sink.linhas).toEqual([]);
        expect(loja.requisicoes).toEqual([]);
      }
    }
    // Another run's root: not priced.
    const fake = cenario({ entradas: alvos([1024]) });
    fake.seed(RAIZ, { execucaoPreco: { execucaoId: RUN_B, tabelas: TABELAS } });
    const m = montar(fake, lojaPrecoReconcileLi());
    expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(fake.leituras).toEqual([RAIZ]);
    expect(m.sink.linhas).toEqual([]);
  });

  it('⚠️ a conta whose parents phase never concluded it (no `paisConcluido`: a failure contained on the last attempt left targets missing): NO context, no call, no read past the root, never a finished read — ⚠️ NEAR-MISS concluded, the same buckets are read to the end', async () => {
    // 1024 has its target; 1056, in the same bucket, has none.
    const entradas = { '1024': v('a'), '1056': v('b', null) };
    for (const chave of ['on', 'off']) {
      const fake = cenario({ entradas, paisConcluido: false });
      const loja = lojaCom([1024]);
      const m = montar(fake, loja, { ambiente: { [CHAMADAS_ENV_LI]: chave } });
      await m.estadoDe();
      const lidas = fake.leituras.length;
      expect(await m.correr(), chave).toEqual([{ tipo: 'conta-encerrada' }]);
      expect(fake.leituras.slice(lidas), chave).toEqual([]);
      expect(m.sink.linhas, chave).toEqual([]);
      expect(m.log.linhas, chave).toEqual([]);
      expect(loja.requisicoes, chave).toEqual([]);
      expect(m.n(C.leituraCompleta), chave).toBe(0);
      expect(m.cursor(), chave).toBeNull();
    }
    const fake = cenario({ entradas });
    const loja = lojaCom([1024]);
    const m = montar(fake, loja);
    expect(await m.correr()).toEqual([{ tipo: 'unidade' }, { tipo: 'conta-encerrada' }]);
    expect(loja.pedidos()).toEqual([[1024]]);
    expect(m.n(C.semAlvo)).toBe(1);
    expect(m.n(C.leituraCompleta)).toBe(1);
  });

  it('a parked, an inactive, a gone conta and a missing or corrupt credential: the stock names, ONE WARNING each, no call', async () => {
    const parada = {
      reconexaoPendente: { desdeMs: AGORA_RECONCILE_MS, status: 401, refCredencial: 'a.1' },
    };
    const casos: [string, OpcoesCenario, (db: FakeDb) => void][] = [
      ['contaParada', { credencial: parada }, () => undefined],
      [
        'contaInativa',
        {},
        (db) => {
          seedContaComDeposito(db, CONTA, refDeposito('dep-1'), { ativo: false });
        },
      ],
      [
        'contaAusente',
        {},
        (db) => {
          db.seed('integracao/C1', { tipo: 1, nome: 'outra', ativo: true });
        },
      ],
      ['credencialAusente', { credencial: false }, () => undefined],
      [
        'credencialInvalida',
        {},
        (db) => {
          db.seed(CREDENCIAL, { personalToken: 1 });
        },
      ],
    ];
    for (const [motivo, opcoes, preparar] of casos) {
      const fake = cenario({ entradas: alvos([1024]), ...opcoes });
      preparar(fake);
      const loja = lojaPrecoReconcileLi();
      const m = montar(fake, loja);
      expect(await m.correr(), motivo).toEqual([{ tipo: 'conta-encerrada' }]);
      expect(m.n(motivo), motivo).toBe(1);
      expect(m.n(C.leituraEncerrada), motivo).toBe(1);
      expect(
        m.log.linhas.map((l) => [l.nivel, l.meta.motivo]),
        motivo,
      ).toEqual([['warn', motivo]]);
      expect(loja.requisicoes, motivo).toEqual([]);
    }
  });

  it('the context comes BEFORE the cursor: the switch off, or a parked conta, stores no cursor — the root’s write never names one', async () => {
    const desligada = montar(cenario({ entradas: alvos([1024]) }), lojaPrecoReconcileLi(), {
      ambiente: { [CHAMADAS_ENV_LI]: 'off' },
    });
    expect(await desligada.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(desligada.cursor()).toBeNull();
    expect(Object.hasOwn(desligada.raiz(), 'reconcilePreco')).toBe(false);

    const parada = montar(
      cenario({
        entradas: alvos([1024]),
        credencial: {
          reconexaoPendente: { desdeMs: AGORA_RECONCILE_MS, status: 401, refCredencial: 'a.1' },
        },
      }),
      lojaPrecoReconcileLi(),
    );
    expect(await parada.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(parada.n('contaParada')).toBe(1);
    expect(parada.cursor()).toBeNull();
    expect(Object.hasOwn(parada.raiz(), 'reconcilePreco')).toBe(false);
  });

  it('the context is loaded ONCE per conta per slice: one credential read for the load, then one per request', async () => {
    const ids = faixa(6000, 150);
    const fake = cenario({ entradas: alvos(ids) });
    const loja = lojaCom(ids);
    const m = montar(fake, loja);
    await m.correr();
    expect(m.n(C.leituraCompleta)).toBe(1);
    expect(loja.requisicoes).toHaveLength(2);
    expect(fake.leituras.filter((c) => c === CREDENCIAL)).toHaveLength(1 + 2);
  });

  it('no budget for one call: the slice ends before the context is loaded', async () => {
    const fake = cenario({ entradas: alvos([1024]) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja, { decorridoMs: 48_001 });
    expect(await m.correr()).toEqual([{ tipo: 'sem-orcamento' }]);
    expect(fake.leituras).toEqual([RAIZ]);
    expect(loja.requisicoes).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                           The cursor and the buckets                       */
/* -------------------------------------------------------------------------- */

describe('the cursor', () => {
  it('a first read stores a NEW cursor of the run, then moves it past every answered call', async () => {
    const fake = cenario({ entradas: alvos([1024, 1025]) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja);
    expect(await m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'unidade' });
    expect(m.raiz().reconcilePreco).toEqual(cursor({ balde: 1, apos: '1025', lote: 100 }));
    expect(await m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'conta-encerrada' });
    expect(m.raiz().reconcilePreco).toEqual(cursor({ balde: 32, apos: null }));
  });

  it('a mid-run resume asks only after `apos`; another run’s cursor (same place) is restarted', async () => {
    const ids = [1024, 1056, 1088, 1025];
    const meu = cenario({
      entradas: alvos(ids),
      raiz: { reconcilePreco: cursor({ balde: 0, apos: '1056', lote: 7, iniciadoEmMs: 5 }) },
    });
    const loja = lojaPrecoReconcileLi();
    const m = montar(meu, loja);
    await m.fase.unidade(CONTA_DA_FASE);
    expect(loja.pedidos()).toEqual([[1088, 1025]]);
    expect(m.raiz().reconcilePreco).toEqual(
      cursor({ balde: 1, apos: '1025', lote: 14, iniciadoEmMs: 5 }),
    );

    const alheio = cenario({
      entradas: alvos(ids),
      raiz: { reconcilePreco: cursor({ execucaoId: RUN_B, balde: 0, apos: '1056' }) },
    });
    const loja2 = lojaPrecoReconcileLi();
    const m2 = montar(alheio, loja2);
    await m2.fase.unidade(CONTA_DA_FASE);
    expect(loja2.pedidos()).toEqual([[1024, 1056, 1088, 1025]]);
  });

  it('the cursor rides the root across slices: the next slice asks the ids after it, each id once', async () => {
    const ids = faixa(3000, 250);
    const fake = cenario({ entradas: alvos(ids) });
    const loja = lojaPrecoReconcileLi();
    const m1 = montar(fake, loja);
    expect(await m1.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'unidade' });
    gravar(fake, m1.e());
    const m2 = montar(fake, loja);
    await m2.correr();
    const pedidos = loja.pedidos().flat();
    expect(pedidos).toEqual(naOrdem(ids));
    expect(m2.n(C.pedidos)).toBe(250);
    expect(m2.n(C.leituraCompleta)).toBe(1);
  });
});

describe('the buckets', () => {
  it('read-only loads, a window of 4 consecutive buckets at a time — and NO bucket written', async () => {
    const ids = faixa(4000, 64);
    const fake = cenario({ entradas: alvos(ids) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja);
    await m.correr();
    const doBalde = m.getAlls.filter((g) => g.caminhos.some((c) => c.includes('/snapshot/')));
    expect(doBalde.map((g) => g.caminhos.length)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
    expect(doBalde[0]?.caminhos).toEqual(['00', '01', '02', '03'].map(caminhoBalde));
    expect(m.e().escritasDosBaldes()).toEqual([]);
    expect(
      m
        .e()
        .escritas()
        .map((w) => w.ref.path),
    ).toEqual([RAIZ]);
  });

  it('IN MEMORY first: a conta the slice holds with its buckets is read from them — ⚠️ NEAR-MISS a target set in this slice is asked, while the stored bucket would not have it', async () => {
    const fake = cenario({ entradas: { '1024': v('p1', null), '1025': v('p2') } });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja, {
      baldes: 'todos',
      aoCarregar: (e) => {
        e.definirAlvo('1024', { c: 2222, q: null });
      },
    });
    await m.correr();
    expect(loja.pedidos()).toEqual([[1024, 1025]]);
    expect(m.getAlls.filter((g) => g.caminhos.length === 4)).toEqual([]);
    expect(m.n(C.semAlvo)).toBe(0);
    // The store read itself marks no bucket to write (the target's bucket was the test's).
    expect(
      m
        .e()
        .escritasDosBaldes()
        .map((w) => w.ref.path),
    ).toEqual([caminhoBalde('00')]);

    // The same conta loaded without its buckets reads the STORED bucket: no target there.
    const loja2 = lojaPrecoReconcileLi();
    const m2 = montar(fake, loja2);
    await m2.correr();
    expect(loja2.pedidos()).toEqual([[1025]]);
    expect(m2.n(C.semAlvo)).toBe(1);
  });

  it('a held conta in memory (`todos`, unchanged) marks NO bucket to write after the whole read', async () => {
    const fake = cenario({ entradas: alvos(faixa(5000, 40)) });
    const m = montar(fake, lojaPrecoReconcileLi(), { baldes: 'todos' });
    await m.correr();
    expect(m.n(C.leituraCompleta)).toBe(1);
    expect(m.e().escritasDosBaldes()).toEqual([]);
  });

  it('a load that no longer fits the budget ends the slice before any bucket read; ⚠️ NEAR-MISS with the buckets in memory the call still fits', async () => {
    const fake = cenario({ entradas: alvos([1024]) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja, { decorridoMs: 30_000 });
    expect(await m.correr()).toEqual([{ tipo: 'sem-orcamento' }]);
    expect(m.getAlls.filter((g) => g.caminhos.some((c) => c.includes('/snapshot/')))).toEqual([]);
    expect(loja.requisicoes).toEqual([]);
    const loja2 = lojaPrecoReconcileLi();
    const m2 = montar(fake, loja2, { decorridoMs: 30_000, baldes: 'todos' });
    await m2.fase.unidade(CONTA_DA_FASE);
    expect(loja2.pedidos()).toEqual([[1024]]);
  });

  it('a valid entry with no target and a bucket of another run: counted once per run, ONE ERROR each, never asked', async () => {
    // 1056 has no target (bucket 00); bucket 01 is another run's; 1026 (bucket 02) is askable.
    const fake = cenario({
      entradas: { '1024': v('a'), '1056': v('b', null), '1025': v('c'), '1026': v('d') },
      outros: ['01'],
    });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja);
    await m.correr();
    expect(loja.pedidos()).toEqual([[1024, 1026]]);
    expect(m.n(C.semAlvo)).toBe(1);
    expect(m.n(C.baldesDeOutraExecucao)).toBe(1);
    expect(
      m.log.linhas
        .filter((l) => l.nivel === 'error')
        .map((l) => [l.meta.motivo, l.meta.ids ?? l.meta.baldes]),
    ).toEqual([
      ['entrada-sem-alvo', ['1056']],
      ['balde-de-outra-execucao', ['01']],
    ]);
  });

  it('what ONE call passes is counted one per entry and one per bucket: two entries with no target, two buckets of another run', async () => {
    // Bucket 00 in order: 1024 (asked), 1056 and 1088 (no target), 1120 (asked).
    const semAlvo = cenario({
      entradas: { '1024': v('a'), '1056': v('b', null), '1088': v('c', null), '1120': v('d') },
    });
    const loja = lojaCom([1024, 1120]);
    const m = montar(semAlvo, loja);
    await m.correr();
    expect(loja.pedidos()).toEqual([[1024, 1120]]);
    expect(m.n(C.semAlvo)).toBe(2);

    // 1024 in bucket 00, 1027 in bucket 03; buckets 01 and 02 are another run's.
    const outros = cenario({ entradas: { '1024': v('a'), '1027': v('d') }, outros: ['01', '02'] });
    const loja2 = lojaCom([1024, 1027]);
    const m2 = montar(outros, loja2);
    await m2.correr();
    expect(loja2.pedidos()).toEqual([[1024, 1027]]);
    expect(m2.n(C.baldesDeOutraExecucao)).toBe(2);
  });

  it('⚠️ an entry passed by a call that FAILED is counted only when the cursor settles past it — once', async () => {
    // Bucket 00 in order: 1024 (asked), 1056 (no target), 2048 (always refused).
    const fake = cenario({ entradas: { '1024': v('a'), '1056': v('b', null), '2048': v('c') } });
    const loja = lojaPrecoReconcileLi();
    loja.falharCom.set(2048, 404);
    const m = montar(fake, loja);
    await m.correr();
    expect(loja.pedidos()).toEqual([[1024, 2048], [1024], [2048]]);
    expect(m.n(C.semAlvo)).toBe(1);
    expect(m.n(C.pedidos)).toBe(1);
    expect(m.linhas('error')).toEqual(['entrada-sem-alvo', 'id-recusado']);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  One call                                  */
/* -------------------------------------------------------------------------- */

describe('one answered call', () => {
  it('the exact ids, the verdicts counted, the candidates in the root, ONE INFO per candidate', async () => {
    const fake = cenario({
      entradas: {
        '1024': v('reflete', { c: 1111, q: null }),
        '1025': v('sobe', { c: 2222, q: null }),
        '1026': v('desce', { c: 999, q: null }),
      },
      raiz: { enviadosPreco: [{ i: '1025', h: '1:0:1:0', n: 1 }] },
    });
    const loja = lojaPrecoReconcileLi({ linhas: [[1026, linhaPrecoLi(1026)]] });
    loja.linhas.set(1024, linhaPrecoLi(1024));
    loja.linhas.set(1025, linhaPrecoLi(1025));
    const m = montar(fake, loja);
    expect(await m.correr()).toEqual([{ tipo: 'unidade' }, { tipo: 'conta-encerrada' }]);
    expect(loja.pedidos()).toEqual([[1024, 1025, 1026]]);
    expect(loja.recusadas()).toBe(0);
    expect(m.e().raiz.execucaoPreco.contadores).toMatchObject({
      chamadasPreco: 1,
      pedidos: 3,
      avaliados: 3,
      refletidos: 1,
      candidatos: 1,
      naoBaixados: 1,
      leituraCompleta: 1,
      leituraEncerrada: 1,
    });
    expect(m.e().candidatosPreco()).toEqual([
      { i: '1025', p: 'sobe', d: 1111, h: '2222:0:1111:0' },
    ]);
    expect(m.e().mantidosPreco()).toEqual([]);
    expect(m.e().amostra('nao-baixado')).toEqual(['desce']);
    expect(
      m.log.linhas
        .filter((l) => l.msg.includes('diferença de preço'))
        .map((l) => [l.nivel, l.meta.idLi, l.meta.produtoId, l.meta.d, l.meta.h]),
    ).toEqual([['info', '1025', 'sobe', 1111, '2222:0:1111:0']]);
    // No anomaly ⇒ no WARNING; the end's INFO.
    expect(m.log.linhas.filter((l) => l.nivel === 'warn')).toEqual([]);
    expect(m.log.linhas.at(-1)?.msg).toContain('leitura de preços da conta concluída');
    expect(m.esperas).toEqual([2_000]);
  });

  it('a conta that may lower (the run’s own request) gets the lowering as a candidate', async () => {
    const fake = cenario({ entradas: { '1026': v('desce', { c: 999, q: null }) } });
    const m = montar(fake, lojaCom([1026]), { permitirBaixar: true });
    await m.correr();
    expect(
      m
        .e()
        .candidatosPreco()
        .map((c) => [c.i, c.d]),
    ).toEqual([['1026', -112]]);
    expect(m.n(C.naoBaixados)).toBe(0);
  });

  it('the entry’s previous target rides the question: a refused lowering the ERP itself made (the previous target above) is counted baixadosNoErp', async () => {
    const fake = cenario({
      entradas: { '1026': v('desce', { c: 999, q: null }, { ap: { c: 1500, q: null } }) },
    });
    const m = montar(fake, lojaCom([1026]));
    await m.correr();
    expect(m.n(C.naoBaixados)).toBe(1);
    expect(m.n(C.baixadosNoErp)).toBe(1);
  });

  it('an answer whose only anomaly is a REPEATED id: ONE WARNING `ids-nao-lidos`', async () => {
    const loja = lojaPrecoReconcileLi();
    loja.porId.set(1024, 'repetido');
    const m = montar(cenario({ entradas: alvos([1024]) }), loja);
    await m.correr();
    expect(m.n(C.repetidos)).toBe(1);
    expect(m.linhas('warn')).toEqual(['ids-nao-lidos']);
  });

  it('ids that do not read: kept with their memory rows, counted, ONE grouped WARNING per call — and one for an answer naming what was not asked', async () => {
    const fake = cenario({
      entradas: alvos([1024, 1025, 1026, 1027]),
      raiz: {
        enviadosPreco: [
          { i: '1024', h: '1:0:1:0', n: 1 },
          { i: '1025', h: '2:0:2:0', n: 2 },
        ],
      },
    });
    const loja = lojaPrecoReconcileLi();
    loja.porId.set(1024, 'nao-encontrado');
    loja.porId.set(1025, 'sem-resposta');
    loja.porId.set(1026, 'ilegivel');
    loja.porId.set(1027, 'repetido');
    const m = montar(fake, loja);
    await m.correr();
    expect(m.e().candidatosPreco()).toEqual([]);
    expect(m.e().mantidosPreco()).toEqual([
      { i: '1024', h: '1:0:1:0', n: 1 },
      { i: '1025', h: '2:0:2:0', n: 2 },
    ]);
    expect(m.e().raiz.execucaoPreco.contadores).toMatchObject({
      naoEncontrados: 1,
      semResposta: 1,
      ilegiveis: 1,
      repetidos: 1,
    });
    const avisos = m.log.linhas.filter((l) => l.nivel === 'warn');
    expect(avisos.map((l) => l.meta.motivo)).toEqual(['ids-nao-lidos']);
    expect(avisos[0]?.meta).toMatchObject({
      naoEncontrados: ['1024'],
      semResposta: ['1025'],
      ilegiveis: [{ idLi: '1026', campos: ['cheio'] }],
      repetidos: ['1027'],
    });
  });

  it('an answer naming an id not asked: ONE WARNING `respostas-fora-do-pedido`', async () => {
    const fake = cenario({ entradas: alvos([1024]) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja, {
      // An answer that also names an id nobody asked for.
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ objects: [linhaPrecoLi(1024), linhaPrecoLi(1099)] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    });
    await m.correr();
    expect(m.n(C.naoPedidos)).toBe(1);
    expect(
      m.log.linhas.filter((l) => l.nivel === 'warn').map((l) => [l.meta.motivo, l.meta.naoPedidos]),
    ).toEqual([['respostas-fora-do-pedido', ['1099']]]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 The halving                                */
/* -------------------------------------------------------------------------- */

describe('a batch the store refuses: halving', () => {
  it('a 404 batch of 100 ⇒ the next call asks its FIRST HALF; an answered call doubles back; a lone failing id is SKIPPED (ONE ERROR, its memory row kept, lote 100)', async () => {
    const ids = faixa(6000, 130);
    const ordem = naOrdem(ids);
    const recusado = ordem[10] ?? 0;
    const fake = cenario({
      entradas: alvos(ids),
      raiz: { enviadosPreco: [{ i: String(recusado), h: '7:0:7:0', n: 2 }] },
    });
    const loja = lojaCom(ids);
    loja.falharCom.set(recusado, 404);
    const m = montar(fake, loja);
    await m.correr();
    const pedidos = loja.pedidos();
    expect(pedidos[0]).toEqual(ordem.slice(0, 100));
    expect(pedidos[1]).toEqual(ordem.slice(0, 50));
    // Every other id answered exactly once.
    const respondidos = pedidos.filter((p) => !p.includes(recusado)).flat();
    expect([...respondidos].sort((a, b) => a - b)).toEqual(
      ids.filter((id) => id !== recusado).sort((a, b) => a - b),
    );
    expect(m.n(C.pedidos)).toBe(129);
    expect(m.n(C.idsPulados)).toBe(1);
    expect(m.n(C.metadesDeLote)).toBeGreaterThan(0);
    expect(m.n(C.leituraCompleta)).toBe(1);
    expect(m.e().mantidosPreco()).toEqual([{ i: String(recusado), h: '7:0:7:0', n: 2 }]);
    const erros = m.log.linhas.filter((l) => l.nivel === 'error');
    expect(erros.map((l) => [l.meta.motivo, l.meta.idLi, l.meta.status])).toEqual([
      ['id-recusado', String(recusado), 404],
    ]);
    // Right after the skip, the next call asks the bound again.
    const depois = pedidos.findIndex((p) => p.length === 1 && p[0] === recusado);
    expect(pedidos[depois + 1]?.length).toBe(Math.min(100, ordem.length - 11));
  });

  it('a lone failing id that is the LAST one asked: its memory row still reaches the ROOT, with no answered call after it', async () => {
    const linha = { i: '6032', h: '7:0:7:0', n: 2 };
    // 6000 and 6032 share bucket 16, in that order; 6032 always refused.
    const fake = cenario({ entradas: alvos([6000, 6032]), raiz: { enviadosPreco: [linha] } });
    const loja = lojaCom([6000, 6032]);
    loja.falharCom.set(6032, 404);
    const m = montar(fake, loja);
    await m.correr();
    expect(loja.pedidos()).toEqual([[6000, 6032], [6000], [6032]]);
    expect(m.n(C.idsPulados)).toBe(1);
    expect(m.n(C.leituraCompleta)).toBe(1);
    expect(m.e().mantidosPreco()).toEqual([linha]);
    expect((m.raiz().execucaoPreco as { mantidos?: unknown } | undefined)?.mantidos).toEqual([
      linha,
    ]);
  });

  it('a SECOND lone failing id ENDS the read there: ONE ERROR, not finished, that id NOT settled', async () => {
    const ids = faixa(6000, 40);
    const ordem = naOrdem(ids);
    const primeiro = ordem[3] ?? 0;
    const segundo = ordem[20] ?? 0;
    const fake = cenario({ entradas: alvos(ids) });
    const loja = lojaCom(ids);
    loja.falharCom.set(primeiro, 404);
    loja.falharCom.set(segundo, 301);
    const m = montar(fake, loja);
    const passos = await m.correr();
    expect(passos.at(-1)).toEqual({ tipo: 'conta-encerrada' });
    expect(m.n(C.leituraInterrompida)).toBe(1);
    expect(m.n(C.leituraCompleta)).toBe(0);
    expect(m.linhas('error')).toEqual(['id-recusado', 'leitura-interrompida']);
    const fim = m.log.linhas.at(-1);
    expect(fim?.meta).toMatchObject({ idLi: String(segundo), status: 301 });
    // The cursor stops BEFORE the second id.
    const c = m.cursor();
    expect(c?.apos).toBe(String(ordem[19]));
    expect(m.n(C.pedidos)).toBe(19);
  });

  it.each([
    ['a 5xx', 500],
    ['a dropped connection', 'rede'],
    ['an answer accounting for no id', 'vazia'],
  ] as const)(
    '%s before the last attempt ⇒ `falha` (cursor and lote unchanged); ⚠️ NEAR-MISS on the LAST attempt it halves',
    async (_, falha) => {
      const ids = faixa(6000, 10);
      const fake = cenario({ entradas: alvos(ids) });
      const loja = lojaPrecoReconcileLi();
      loja.proximas.push(falha);
      const m = montar(fake, loja, { tentativa: 0 });
      const passo = await m.fase.unidade(CONTA_DA_FASE);
      expect(passo.tipo).toBe('falha');
      expect(m.cursor()).toEqual(cursor());
      expect(m.n(C.metadesDeLote)).toBe(0);
      expect(m.n(C.pedidos)).toBe(0);

      // The attempt BEFORE the last is not the last: still `falha`, never a halving.
      expect(TASK_MAX_ATTEMPTS).toBeGreaterThanOrEqual(3);
      const penultima = lojaPrecoReconcileLi();
      penultima.proximas.push(falha);
      const mp = montar(cenario({ entradas: alvos(ids) }), penultima, {
        tentativa: TASK_MAX_ATTEMPTS - 2,
      });
      expect((await mp.fase.unidade(CONTA_DA_FASE)).tipo).toBe('falha');
      expect(mp.cursor()).toEqual(cursor());
      expect(mp.n(C.metadesDeLote)).toBe(0);

      const loja2 = lojaPrecoReconcileLi();
      loja2.proximas.push(falha);
      const m2 = montar(cenario({ entradas: alvos(ids) }), loja2, {
        tentativa: TASK_MAX_ATTEMPTS - 1,
      });
      expect(await m2.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'unidade' });
      expect(m2.n(C.metadesDeLote)).toBe(1);
      expect(m2.cursor()).toEqual(cursor({ lote: 5 }));
    },
  );

  it('LiConfigError ends the conta’s read (ONE ERROR `recusa-da-loja`), no halving; ⚠️ NEAR-MISS a 404 halves', async () => {
    const fake = cenario({ entradas: alvos(faixa(6000, 10)) });
    const m = montar(fake, lojaPrecoReconcileLi(), {
      leitor: () =>
        Promise.reject(new LiConfigError('ids', { operacao: 'x', refCredencial: null })),
    });
    expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(m.n(C.recusasDaLoja)).toBe(1);
    expect(m.n(C.metadesDeLote)).toBe(0);
    expect(m.linhas('error')).toEqual(['recusa-da-loja']);
    const loja = lojaPrecoReconcileLi();
    loja.proximas.push(404);
    const m2 = montar(cenario({ entradas: alvos(faixa(6000, 10)) }), loja);
    expect(await m2.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'unidade' });
    expect(m2.n(C.metadesDeLote)).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/*                           429, 401/403, last attempt                       */
/* -------------------------------------------------------------------------- */

describe('the store’s refusals of the conta', () => {
  it('a 429 PAUSES: cursor and lote unchanged, one pause; at the limit the read ends (ONE WARNING), not finished', async () => {
    const fake = cenario({
      entradas: alvos(faixa(6000, 10)),
      raiz: { reconcilePreco: cursor({ lote: 25 }) },
    });
    const loja = lojaPrecoReconcileLi();
    loja.proximas.push(429);
    const m = montar(fake, loja);
    expect(await m.correr()).toEqual([{ tipo: 'pausa' }]);
    expect(m.n(C.pausas429)).toBe(1);
    expect(m.cursor()).toEqual(cursor({ lote: 25 }));
    expect(m.n(C.pedidos)).toBe(0);

    // One pause BEFORE the limit still pauses, and reaches it.
    const quase = cenario({
      entradas: alvos(faixa(6000, 10)),
      contadores: { pausas429: MAX_PAUSAS_429_LI - 1 },
    });
    const lojaQuase = lojaPrecoReconcileLi();
    lojaQuase.proximas.push(429);
    const mq = montar(quase, lojaQuase);
    expect(await mq.correr()).toEqual([{ tipo: 'pausa' }]);
    expect(mq.n(C.pausas429)).toBe(MAX_PAUSAS_429_LI);
    expect(mq.n(C.limiteDeChamadas)).toBe(0);

    const cheio = cenario({
      entradas: alvos(faixa(6000, 10)),
      contadores: { pausas429: MAX_PAUSAS_429_LI },
    });
    const loja2 = lojaPrecoReconcileLi();
    loja2.proximas.push(429);
    const m2 = montar(cheio, loja2);
    expect(await m2.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(m2.n(C.limiteDeChamadas)).toBe(1);
    expect(m2.n(C.leituraCompleta)).toBe(0);
    expect(m2.log.linhas.map((l) => [l.nivel, l.meta.motivo])).toEqual([
      ['warn', 'limite-de-chamadas'],
    ]);
  });

  it.each([401, 403] as const)(
    'a %i PARKS the conta through the shared mapper: the credential parked, contaParada, the read ended',
    async (status) => {
      const fake = cenario({ entradas: alvos(faixa(6000, 10)) });
      const loja = lojaPrecoReconcileLi();
      loja.proximas.push(status);
      const m = montar(fake, loja);
      expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
      expect(fake.ler(CREDENCIAL)?.reconexaoPendente).toMatchObject({ status });
      expect(m.n('contaParada')).toBe(1);
      expect(m.n(C.leituraEncerrada)).toBe(1);
      expect(m.n(C.leituraCompleta)).toBe(0);
      expect(loja.pedidos()).toHaveLength(1);
    },
  );

  it('⚠️ NEAR-MISS: a 401 for an OLDER token (a newer one saved meanwhile) is retried, nothing parked — on the last attempt the read ends', async () => {
    const montarComTroca = (tentativa: number) => {
      const fake = cenario({ entradas: alvos(faixa(6000, 10)) });
      const loja = lojaPrecoReconcileLi();
      loja.proximas.push(401);
      const m = montar(fake, loja, {
        tentativa,
        fetch: (entrada, init) => {
          seedCredencial(fake, CONTA, {
            personalToken: TOKEN_B,
            tokenAtualizadoEmMs: AGORA_RECONCILE_MS,
          });
          return loja.fetch(entrada, init);
        },
      });
      return { fake, m };
    };
    const a = montarComTroca(0);
    expect((await a.m.fase.unidade(CONTA_DA_FASE)).tipo).toBe('falha');
    expect(a.fake.ler(CREDENCIAL)?.reconexaoPendente ?? null).toBeNull();
    expect(a.m.n('contaParada')).toBe(0);

    // The attempt before the last is not the last: retried again, the read not ended.
    const penultima = montarComTroca(TASK_MAX_ATTEMPTS - 2);
    expect((await penultima.m.fase.unidade(CONTA_DA_FASE)).tipo).toBe('falha');
    expect(penultima.m.n(C.tentativasEsgotadas)).toBe(0);
    expect(penultima.m.linhas('error')).toEqual([]);

    const b = montarComTroca(TASK_MAX_ATTEMPTS - 1);
    expect(await b.m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'conta-encerrada' });
    expect(b.m.n(C.tentativasEsgotadas)).toBe(1);
    expect(b.m.linhas('error')).toEqual(['tentativas-esgotadas']);
  });

  it('the park failing on its own (Firestore unavailable) is retried: `falha` with that error before the last attempt; on the last, the read ends', async () => {
    const montarComFalha = (tentativa: number) => {
      const fake = cenario({ entradas: alvos(faixa(6000, 10)) });
      fake.falharEscrita(CREDENCIAL, grpc(14, 'indisponível (inventado)'));
      const loja = lojaPrecoReconcileLi();
      loja.proximas.push(401);
      return { fake, m: montar(fake, loja, { tentativa }) };
    };
    const a = montarComFalha(0);
    expect(await a.m.fase.unidade(CONTA_DA_FASE)).toMatchObject({
      tipo: 'falha',
      erro: { code: 14 },
    });
    expect(a.fake.ler(CREDENCIAL)?.reconexaoPendente ?? null).toBeNull();
    expect(a.m.n('contaParada')).toBe(0);

    const b = montarComFalha(TASK_MAX_ATTEMPTS - 1);
    expect(await b.m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'conta-encerrada' });
    expect(b.m.n(C.tentativasEsgotadas)).toBe(1);
    expect(b.m.n(C.leituraCompleta)).toBe(0);
    expect(b.m.linhas('error')).toEqual(['tentativas-esgotadas']);
  });

  it('a park contention thrown by the call is retried, and ends the read on the last attempt (defensive, through an injected reader: the shipped reader never throws it)', async () => {
    const conflito = () => Promise.reject(new LiEstacionamentoEmConflitoError(CONTA, 3));
    const a = montar(cenario({ entradas: alvos([1024]) }), lojaPrecoReconcileLi(), {
      leitor: conflito,
    });
    expect((await a.fase.unidade(CONTA_DA_FASE)).tipo).toBe('falha');
    const b = montar(cenario({ entradas: alvos([1024]) }), lojaPrecoReconcileLi(), {
      leitor: conflito,
      tentativa: TASK_MAX_ATTEMPTS - 1,
    });
    expect(await b.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'conta-encerrada' });
    expect(b.n(C.tentativasEsgotadas)).toBe(1);
  });

  it('another flow parks the conta mid-read: the next request is refused at the credential, the read ended', async () => {
    const fake = cenario({ entradas: alvos(faixa(6000, 150)) });
    const loja = lojaPrecoReconcileLi();
    const m = montar(fake, loja);
    expect(await m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'unidade' });
    seedCredencial(fake, CONTA, {
      reconexaoPendente: { desdeMs: AGORA_RECONCILE_MS, status: 401, refCredencial: 'a.1' },
    });
    expect(await m.fase.unidade(CONTA_DA_FASE)).toEqual({ tipo: 'conta-encerrada' });
    expect(loja.pedidos()).toHaveLength(1);
    expect(m.n('contaParada')).toBe(1);
  });

  it('a failure the read does not own (a coding bug in the reader) is rethrown as-is', async () => {
    const fake = cenario({ entradas: alvos([1024]) });
    const bug = new TypeError('defeito inventado');
    const m = montar(fake, lojaPrecoReconcileLi(), { leitor: () => Promise.reject(bug) });
    await expect(m.fase.unidade(CONTA_DA_FASE)).rejects.toBe(bug);
  });
});

/* -------------------------------------------------------------------------- */
/*                       The finished read and the root bound                 */
/* -------------------------------------------------------------------------- */

describe('the finished read', () => {
  it('the anomaly bound at its edge: exactly the bound ⇒ no ERROR; one more ⇒ ONE ERROR, leituraSuspeita', async () => {
    const naBorda = cenario({ entradas: alvos(faixa(7000, 50)) });
    const m = montar(naBorda, lojaPrecoReconcileLi());
    await m.correr();
    expect(m.n(C.naoEncontrados)).toBe(50);
    expect(m.n(C.leituraCompleta)).toBe(1);
    expect(m.n(C.leituraSuspeita)).toBe(0);
    expect(m.linhas('error')).toEqual([]);

    const acima = cenario({ entradas: alvos(faixa(7000, 51)) });
    const m2 = montar(acima, lojaPrecoReconcileLi());
    await m2.correr();
    expect(m2.n(C.leituraSuspeita)).toBe(1);
    expect(m2.log.linhas.filter((l) => l.nivel === 'error').map((l) => l.meta)).toEqual([
      expect.objectContaining({
        motivo: 'leitura-suspeita',
        naoEncontrados: 51,
        semResposta: 0,
        pedidos: 51,
        limite: 50,
      }),
    ]);
  });

  it('the bound counts not-found AND unanswered ids: 25 + 25 sit at it (no ERROR); 25 + 26 pass it (ONE ERROR)', async () => {
    const mistura = async (semResposta: number) => {
      const ids = faixa(7000, 25 + semResposta);
      const loja = lojaPrecoReconcileLi();
      for (const id of ids.slice(25)) loja.porId.set(id, 'sem-resposta');
      const m = montar(cenario({ entradas: alvos(ids) }), loja);
      await m.correr();
      return m;
    };
    const naBorda = await mistura(25);
    expect([naBorda.n(C.naoEncontrados), naBorda.n(C.semResposta)]).toEqual([25, 25]);
    expect(naBorda.n(C.leituraSuspeita)).toBe(0);
    expect(naBorda.linhas('error')).toEqual([]);

    const acima = await mistura(26);
    expect(acima.n(C.leituraSuspeita)).toBe(1);
    expect(acima.log.linhas.filter((l) => l.nivel === 'error').map((l) => l.meta)).toEqual([
      expect.objectContaining({
        motivo: 'leitura-suspeita',
        naoEncontrados: 25,
        semResposta: 26,
        limite: 50,
      }),
    ]);
  });

  it('⚠️ NEAR-MISS: an UNREADABLE id does not count toward the bound — 50 not found and one unreadable stay at it', async () => {
    const loja = lojaPrecoReconcileLi();
    loja.porId.set(7050, 'ilegivel');
    const m = montar(cenario({ entradas: alvos(faixa(7000, 51)) }), loja);
    await m.correr();
    expect(m.n(C.naoEncontrados)).toBe(50);
    expect(m.n(C.ilegiveis)).toBe(1);
    expect(m.n(C.leituraSuspeita)).toBe(0);
    expect(m.linhas('error')).toEqual([]);
  });

  it(
    'the bound is 2 % of the ids ASKED, not of the ids evaluated: 2 600 asked and 51 not found sit under it (52)',
    // 26 calls through the real client: generous on a slow runner.
    { timeout: 60_000 },
    async () => {
      const ids = faixa(8000, 2_600);
      const loja = lojaCom(ids.slice(51));
      const m = montar(cenario({ entradas: alvos(ids) }), loja);
      await m.correr();
      expect(m.n(C.pedidos)).toBe(2_600);
      expect(m.n(C.naoEncontrados)).toBe(51);
      expect(m.n(C.leituraSuspeita)).toBe(0);
      expect(m.linhas('error')).toEqual([]);
    },
  );

  it('a root that cannot hold the kept rows: ONE ERROR `raiz-preco-cheia`, the batch NOT settled, the read not finished', async () => {
    const fake = cenario({ entradas: alvos(faixa(6000, 5)) });
    const m = montar(fake, lojaPrecoReconcileLi(), { limite: 10 });
    expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(m.n(C.raizCheia)).toBe(1);
    expect(m.n(C.leituraCompleta)).toBe(0);
    expect(m.n(C.pedidos)).toBe(0);
    expect(m.cursor()).toEqual(cursor());
    expect(m.linhas('error')).toEqual(['raiz-preco-cheia']);
  });

  it('a call the root cannot hold settles NOTHING: the entry with no target before it is neither counted nor logged', async () => {
    // Bucket 00: 1024 has no target, 1056 is askable.
    const fake = cenario({ entradas: { '1024': v('a', null), '1056': v('b') } });
    const m = montar(fake, lojaPrecoReconcileLi(), { limite: 10 });
    expect(await m.correr()).toEqual([{ tipo: 'conta-encerrada' }]);
    expect(m.n(C.raizCheia)).toBe(1);
    expect(m.n(C.semAlvo)).toBe(0);
    expect(m.linhas('error')).toEqual(['raiz-preco-cheia']);
  });

  it('a candidate the cap drops is logged `descartado: true`, the one it keeps `false`', async () => {
    const entradas = {
      '1025': v('a'.repeat(400), { c: 2222, q: null }),
      '1057': v('b'.repeat(400), { c: 3333, q: null }),
    };
    const sonda = montar(cenario({ entradas }), lojaCom([1025, 1057]));
    const base = (await sonda.estadoDe())?.bytesDaRaizSemListasPreco() ?? 0;
    // One ~470-byte candidate fits beside the cursor and a counter; two do not.
    const m = montar(cenario({ entradas }), lojaCom([1025, 1057]), { limite: base + 300 + 470 });
    await m.correr();
    expect(m.n(C.candidatos)).toBe(2);
    expect(m.n(C.candidatosDescartados)).toBe(1);
    expect(
      m
        .e()
        .candidatosPreco()
        .map((c) => c.i),
    ).toEqual(['1057']);
    expect(
      m.log.linhas
        .filter((l) => l.msg.includes('diferença de preço'))
        .map((l) => [l.meta.idLi, l.meta.descartado]),
    ).toEqual([
      ['1025', true],
      ['1057', false],
    ]);
  });

  it('an unreadable memory is read as empty: ONE WARNING per run', async () => {
    const fake = cenario({
      entradas: alvos(faixa(6000, 150)),
      raiz: { enviadosPreco: [{ i: 'x' }] },
    });
    const m = montar(fake, lojaCom(faixa(6000, 150)));
    await m.correr();
    expect(m.n(C.memoriaIlegivel)).toBe(1);
    expect(m.linhas('warn')).toEqual(['memoria-ilegivel']);
    expect(m.n(C.leituraCompleta)).toBe(1);
  });
});

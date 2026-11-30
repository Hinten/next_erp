/**
 * `despachoReconcile.ts` with the price arm (master plan step 13, PR 13-f1): a checkpoint's batches
 * and ONE price document's byte bound, through the real dispatch against `testing/fakeDb.ts`.
 *
 *  - "The checkpoint's batches": the pure plan (`lotesDoCheckpointLi`: with no price write, the
 *    stock-only batches exactly; every price root in the LAST batch, which never carries more than
 *    400 per-conta writes); then a price-only run of 13 priced contas whose checkpoint needs two
 *    batches and whose LAST one fails — at the end of the slice, and at the progress checkpoint
 *    before a rethrow — and whose retry must leave every price document and the run document as a
 *    run with no failure leaves them: nothing counted twice, no target skipped, the carry once.
 *  - ONE document's bound (`estadoPrecoReconcile.ts`, "The commit's bytes"): exactly the largest
 *    price document fits and nothing changes; one byte under contains that conta alone (ONE ERROR
 *    `documento-preco-excedido`, counted — in the conta's `ultimoReconcilePreco` too when its end
 *    ran in that slice), and the stock side is the run's without the bound. The root is held as
 *    STORED: a field its `update` keeps (`enviadosPreco`) counts.
 *
 * Invented ids and prices. No call to the store: the global `fetch` throws in every test.
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, VALVULA_ENV_LI } from '../../core/valvulas';
import {
  type DocData,
  type EscritaFake,
  FakeDb,
  asDb,
  grpc,
  increment,
} from '../../testing/fakeDb';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
  RUN_B,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
  refDeposito,
  seedContaComDeposito,
  seedLinkFilho,
  seedProduto,
} from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  CONTA_PRECO_B,
  type FatiaRastreadaLi,
  type MundoReconcilePrecoLi,
  encadearReconcilePrecoLi,
  linhaEstavelLi,
  TABELA_NORMAL_A,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { CONTADORES_DE_PRECO_DO_RUN_LI } from './armasReconcile';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
  lotesDoCheckpointLi,
} from './despachoReconcile';
import { bytesDaEscritaPrecoLi } from './estadoPrecoReconcile';
import { type EscritaSincLi, MAX_ESCRITAS_LOTE_RECONCILE_LI } from './execucaoReconcile';
import { IDS_BALDES_SNAPSHOT_LI } from './snapshotReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.lotes.preco.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

/* -------------------------------------------------------------------------- */
/*                         The checkpoint's batches, pure                      */
/* -------------------------------------------------------------------------- */

/** `n` writes named `prefixo/0`, `prefixo/1`, … (only the path matters to the plan). */
function escritas(prefixo: string, n: number): EscritaSincLi[] {
  return Array.from({ length: n }, (_, i) => ({
    tipo: 'gravar' as const,
    ref: { path: `${prefixo}/${String(i)}` } as unknown as DocumentReference,
    dados: {},
    versao: null,
  }));
}

const caminhos = (ws: readonly EscritaSincLi[]): string[] => ws.map((w) => w.ref.path);

/** The batches as the end-of-slice checkpoint split them before the price arm (front first). */
function lotesDeAntes(todas: readonly EscritaSincLi[]): {
  readonly antes: EscritaSincLi[][];
  readonly ultimo: EscritaSincLi[];
} {
  const resto = [...todas];
  const antes: EscritaSincLi[][] = [];
  while (resto.length > MAX_ESCRITAS_LOTE_RECONCILE_LI) {
    antes.push(resto.splice(0, MAX_ESCRITAS_LOTE_RECONCILE_LI));
  }
  return { antes, ultimo: resto };
}

describe('lotesDoCheckpointLi — the checkpoint’s batches', () => {
  it.each([0, 1, 399, 400, 401, 799, 800, 801, 1203])(
    'with NO price root (the price valve unset), %i writes split exactly as before the price arm',
    (n) => {
      const ws = escritas('estoque', n);
      const plano = lotesDoCheckpointLi({ divisiveis: ws, finais: [] });
      const antes = lotesDeAntes(ws);
      expect(plano.antes.map(caminhos)).toEqual(antes.antes.map(caminhos));
      expect(caminhos(plano.ultimo)).toEqual(caminhos(antes.ultimo));
    },
  );

  it.each([
    // [divisible writes, price roots, sizes of the earlier batches]
    [416, 13, [400]],
    [387, 13, []],
    [388, 13, [388]],
    [0, 400, []],
    [5, 400, [5]],
    [1203, 1, [400, 400, 400]],
    [802, 7, [400, 400]],
  ] as const)(
    '%i divisible writes + %i price roots ⇒ earlier batches %j; EVERY root in the LAST batch, at most 400 per-conta writes in any',
    (nDivisiveis, nFinais, tamanhos) => {
      const divisiveis = escritas('balde', nDivisiveis);
      const finais = escritas('raiz', nFinais);
      const { antes, ultimo } = lotesDoCheckpointLi({ divisiveis, finais });
      expect(antes.map((l) => l.length)).toEqual(tamanhos);
      for (const lote of [...antes, ultimo]) {
        expect(lote.length).toBeLessThanOrEqual(MAX_ESCRITAS_LOTE_RECONCILE_LI);
      }
      expect(antes.flat().some((w) => w.ref.path.startsWith('raiz/'))).toBe(false);
      expect(caminhos(ultimo.slice(-nFinais))).toEqual(caminhos(finais));
      // Nothing lost, nothing repeated, the divisible writes in their order.
      expect([...antes.flat(), ...ultimo].map((w) => w.ref.path)).toEqual([
        ...caminhos(divisiveis),
        ...caminhos(finais),
      ]);
    },
  );

  it('more price roots than ONE batch holds is a RangeError (never a silent split); NEAR-MISS: exactly 400 fit', () => {
    expect(() =>
      lotesDoCheckpointLi({
        divisiveis: [],
        finais: escritas('raiz', MAX_ESCRITAS_LOTE_RECONCILE_LI + 1),
      }),
    ).toThrow(RangeError);
    expect(
      lotesDoCheckpointLi({
        divisiveis: [],
        finais: escritas('raiz', MAX_ESCRITAS_LOTE_RECONCILE_LI),
      }).ultimo,
    ).toHaveLength(MAX_ESCRITAS_LOTE_RECONCILE_LI);
  });
});

/* -------------------------------------------------------------------------- */
/*                 A split checkpoint whose LAST batch fails                   */
/* -------------------------------------------------------------------------- */

/** 13 priced contas: 13 roots + 13 × 32 buckets = 429 writes, so a checkpoint needs two batches. */
const N_CONTAS = 13;
const contaDe = (i: number): string => `L${String(i).padStart(2, '0')}`;
const CONTAS = Array.from({ length: N_CONTAS }, (_, i) => contaDe(i + 1));
const raizDe = (conta: string): string => `sincPrecoLojaIntegrada/${conta}`;
const baldeDe = (conta: string, id: string): string => `${raizDe(conta)}/snapshot/${id}`;
/** Each conta's ONE child sits in bucket `'20'` (store id 32·k + 20). */
const idLiDe = (i: number): number => 32 * (100 + i) + 20;
const PAI_DA_ULTIMA = 'pai-ultima';

/**
 * The world: per conta a depósito and a normal tabela, ONE linked child with its own price, and the
 * previous run's bucket `'20'` holding that child's target (the carry). The LAST conta's child has a
 * propagating parent, so its target needs the parents unit's read.
 */
function semearContas(fake: FakeDb): void {
  CONTAS.forEach((conta, n) => {
    const i = n + 1;
    const tabela = `tab-${conta}`;
    seedContaComDeposito(fake, conta, refDeposito(`dep-${conta}`), {
      tabelaNormalOuterRef: `documents/listaDePrecos/${tabela}`,
    });
    const produtoId = `p-${conta}`;
    seedProduto(fake, produtoId, {
      precos: { [tabela]: { valor: 10 + i } },
      ...(i === N_CONTAS ? { paiId: PAI_DA_ULTIMA } : {}),
    });
    seedLinkFilho(fake, produtoId, 'l1', conta, idLiDe(i));
    fake.seed(baldeDe(conta, '20'), {
      execucaoId: RUN_B,
      e: { [String(idLiDe(i))]: { p: produtoId, f: 'v', a: { c: 1111, q: null } } },
      anteriores: {},
    });
  });
  seedProduto(fake, PAI_DA_ULTIMA, {
    precos: { [`tab-${contaDe(N_CONTAS)}`]: { valor: 77.77 } },
  });
}

/**
 * The fake behind a Proxy whose `batch()` fails the first `falhas` commits that carry a
 * checkpoint's patch — an `update` of the run document naming `fase` (the end of a slice, and the
 * progress checkpoint; an earlier batch of a split checkpoint names only the lease) — with gRPC 14,
 * before anything lands. Every other member is the fake's own.
 */
function dbQueFalhaOUltimoLote(fake: FakeDb, falhas: number): Firestore {
  let restantes = falhas;
  const alvo = asDb(fake);
  type LoteFake = ReturnType<FakeDb['batch']>;
  return new Proxy(alvo, {
    get(t, prop) {
      if (prop === 'batch') {
        return () => {
          const lote = fake.batch();
          let comPatch = false;
          const embrulho = {
            create: (ref: unknown, dados: DocData) => {
              lote.create(ref, dados);
              return embrulho;
            },
            update: (ref: unknown, patch: DocData, pre?: Parameters<LoteFake['update']>[2]) => {
              const caminho = (ref as { readonly path?: unknown }).path;
              if (caminho === CAMINHO_RUN_RECONCILE_LI && Object.hasOwn(patch, 'fase')) {
                comPatch = true;
              }
              lote.update(ref, patch, pre);
              return embrulho;
            },
            set: (ref: unknown, dados: DocData) => {
              lote.set(ref, dados);
              return embrulho;
            },
            delete: (ref: unknown) => {
              lote.delete(ref);
              return embrulho;
            },
            commit: async () => {
              if (comPatch && restantes > 0) {
                restantes -= 1;
                throw grpc(14, 'UNAVAILABLE');
              }
              return lote.commit();
            },
          };
          return embrulho;
        };
      }
      const valor: unknown = Reflect.get(t, prop, t);
      return typeof valor === 'function' ? (valor as (...a: unknown[]) => unknown).bind(t) : valor;
    },
  });
}

const SO_PRECO: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };

/** One slice of the run's first task at `tentativa`, the clock frozen (the whole run fits). */
function despachar(db: Firestore, tentativa: number): Promise<ResultadoReconcileLi> {
  const log = loggerGravador();
  const deps: DepsReconcileEstoqueLi = {
    ambiente: SO_PRECO,
    agoraMs: () => AGORA_RECONCILE_MS,
    inicioMs: AGORA_RECONCILE_MS,
    tentativa,
    idTarefa: null,
    esperar: () => Promise.resolve(),
    increment,
    agendador: () => agendadorGravador().agendador,
    agendadorEstoque: () => filaEstoqueGravadora().agendador,
    logger: log.logger,
    escrever: () => undefined,
    tamanhoPaginaCaminhada: 5,
  };
  return despacharReconcileEstoqueLi(
    db,
    { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq: 0 },
    deps,
  );
}

/** Every price document of the world and the run document, data only (no stamp). */
function estadoFinal(fake: FakeDb): Record<string, DocData | undefined> {
  const saida: Record<string, DocData | undefined> = {
    [CAMINHO_RUN_RECONCILE_LI]: fake.ler(CAMINHO_RUN_RECONCILE_LI),
  };
  for (const conta of CONTAS) {
    saida[raizDe(conta)] = fake.ler(raizDe(conta));
    for (const id of IDS_BALDES_SNAPSHOT_LI)
      saida[baldeDe(conta, id)] = fake.ler(baldeDe(conta, id));
  }
  return saida;
}

/** The run with no failure: ONE slice, the release. */
async function rodarSemFalha(): Promise<FakeDb> {
  const fake = new FakeDb();
  semearContas(fake);
  expect(await despachar(asDb(fake), 0)).toEqual({ kind: 'encerrado' });
  return fake;
}

/** The writes of each batch that landed, by batch number, in order. */
function lotes(fake: FakeDb): EscritaFake[][] {
  const porLote = new Map<number, EscritaFake[]>();
  for (const e of fake.escritas) {
    if (e.lote === undefined) continue;
    porLote.set(e.lote, [...(porLote.get(e.lote) ?? []), e]);
  }
  return [...porLote.entries()].sort(([a], [b]) => a - b).map(([, ws]) => ws);
}

const ehRaiz = (caminho: string): boolean => /^sincPrecoLojaIntegrada\/[^/]+$/.test(caminho);

/**
 * Every conta priced its ONE child exactly once: counted once (`validos`, `alvos`), its parents
 * phase done, its entry with a target and, from the carry, the previous run's target as `ap`.
 */
function cadaContaUmaVez(fake: FakeDb): void {
  const visto = CONTAS.map((conta, n) => {
    const contadores =
      (
        fake.ler(raizDe(conta))?.ultimoReconcilePreco as
          | { readonly contadores: Record<string, number> }
          | undefined
      )?.contadores ?? {};
    const entrada = (fake.ler(baldeDe(conta, '20'))?.e as Record<string, DocData> | undefined)?.[
      String(idLiDe(n + 1))
    ];
    return {
      conta,
      validos: contadores.validos,
      alvos: contadores.alvos,
      paisConcluido: contadores.paisConcluido,
      comAlvo: entrada?.a != null,
      ap: entrada?.ap,
    };
  });
  // Every conta at once, so a diff shows a count taken twice AND a target skipped.
  expect(visto).toEqual(
    CONTAS.map((conta) => ({
      conta,
      validos: 1,
      alvos: 1,
      paisConcluido: 1,
      comAlvo: true,
      ap: { c: 1111, q: null },
    })),
  );
}

describe('a split checkpoint whose LAST batch fails — the retry neither counts twice nor skips a target', () => {
  it('with no failure: the take, ONE earlier batch of buckets only, and the LAST batch holding EVERY price root beside the run document’s patch', async () => {
    const fake = await rodarSemFalha();
    const [tomada, primeiro, ultimo, ...resto] = lotes(fake);
    expect(resto).toEqual([]);
    if (tomada === undefined || primeiro === undefined || ultimo === undefined) {
      throw new Error('lotes a menos');
    }
    expect(tomada.filter((e) => ehRaiz(e.caminho)).map((e) => e.verbo)).toEqual(
      CONTAS.map(() => 'create'),
    );
    // The earlier batch: 400 buckets and the lease, no root, no cursor.
    expect(primeiro.filter((e) => ehRaiz(e.caminho))).toEqual([]);
    const runPrimeiro = primeiro.filter((e) => e.caminho === CAMINHO_RUN_RECONCILE_LI);
    expect(runPrimeiro.map((e) => Object.keys(e.dados ?? {}))).toEqual([['emExecucaoAteMs']]);
    expect(primeiro).toHaveLength(MAX_ESCRITAS_LOTE_RECONCILE_LI + 1);
    // The last: every root, the remaining buckets and the release.
    expect(ultimo.filter((e) => ehRaiz(e.caminho)).map((e) => e.caminho)).toEqual(
      CONTAS.map(raizDe),
    );
    expect(ultimo.find((e) => e.caminho === CAMINHO_RUN_RECONCILE_LI)?.dados).toMatchObject({
      seq: 1,
      emExecucaoAteMs: 0,
    });
    expect(ultimo.length).toBeLessThanOrEqual(MAX_ESCRITAS_LOTE_RECONCILE_LI + 1);
    cadaContaUmaVez(fake);
  });

  it('⚠️ the END-of-slice checkpoint: its last batch fails, its earlier one landed (buckets only) ⇒ the retry leaves every price document and the run document as the run with no failure', async () => {
    const limpo = estadoFinal(await rodarSemFalha());

    const fake = new FakeDb();
    semearContas(fake);
    const db = dbQueFalhaOUltimoLote(fake, 1);
    await expect(despachar(db, 0)).rejects.toSatisfy(
      (err: unknown) => isGrpcStatusError(err) && err.code === 14,
    );
    const pousados = lotes(fake);

    expect(await despachar(db, 1)).toEqual({ kind: 'encerrado' });
    cadaContaUmaVez(fake);
    expect(estadoFinal(fake)).toEqual(limpo);
    // What had landed before the failure: the take, then buckets only — never a root's progress.
    const [, primeiro, ...resto] = pousados;
    expect(resto).toEqual([]);
    expect(primeiro?.filter((e) => ehRaiz(e.caminho))).toEqual([]);
    expect(primeiro?.filter((e) => e.caminho.includes('/snapshot/'))).toHaveLength(
      MAX_ESCRITAS_LOTE_RECONCILE_LI,
    );
  });

  it('⚠️ the PROGRESS checkpoint before a rethrow (the last conta’s parent read fails): its last batch fails too ⇒ the retry leaves everything as the run with no failure', async () => {
    const limpo = estadoFinal(await rodarSemFalha());

    const fake = new FakeDb();
    semearContas(fake);
    fake.falharProximaLeitura(`produtos/${PAI_DA_ULTIMA}`, grpc(14, 'UNAVAILABLE'));
    const db = dbQueFalhaOUltimoLote(fake, 1);
    await expect(despachar(db, 0)).rejects.toSatisfy(
      (err: unknown) => isGrpcStatusError(err) && err.code === 14,
    );
    const pousados = lotes(fake);

    expect(await despachar(db, 1)).toEqual({ kind: 'encerrado' });
    cadaContaUmaVez(fake);
    expect(estadoFinal(fake)).toEqual(limpo);
    // The progress checkpoint split: its earlier batch had landed buckets only.
    const [, primeiro, ...resto] = pousados;
    expect(resto).toEqual([]);
    expect(primeiro?.filter((e) => ehRaiz(e.caminho))).toEqual([]);
  });

  it('NEAR-MISS: the progress checkpoint that LANDS — the retry resumes in the parents phase at the last conta, and still ends as the run with no failure', async () => {
    const limpo = estadoFinal(await rodarSemFalha());

    const fake = new FakeDb();
    semearContas(fake);
    fake.falharProximaLeitura(`produtos/${PAI_DA_ULTIMA}`, grpc(14, 'UNAVAILABLE'));
    const db = asDb(fake);
    await expect(despachar(db, 0)).rejects.toSatisfy(
      (err: unknown) => isGrpcStatusError(err) && err.code === 14,
    );
    expect(fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({
      seq: 0,
      fase: 'fila',
      fasePreco: 'pais-preco',
      idxConta: N_CONTAS - 1,
    });
    expect(await despachar(db, 1)).toEqual({ kind: 'encerrado' });
    cadaContaUmaVez(fake);
    expect(estadoFinal(fake)).toEqual(limpo);
  });
});

/* -------------------------------------------------------------------------- */
/*                         ONE price document's bound                         */
/* -------------------------------------------------------------------------- */

/** The same clock model for every run: Firestore reads cost no time (the MIRROR suite's). */
const PASSOS = { porLeituraMs: 0, porChamadaMs: 9_000 } as const;
const AMBOS: AmbienteLi = { ...AMBIENTE_ESTOQUE_LIGADO_LI, [VALVULA_ENV_LI.preco]: 'dry-run' };

interface Rodada {
  readonly m: MundoReconcilePrecoLi;
  readonly fatias: FatiaRastreadaLi[];
}

/**
 * Scenario A's world (stock `on`, price `dry-run`), with `semear` adding documents first, chained
 * to its end with `extra` deps.
 */
async function rodar(
  semear: (m: MundoReconcilePrecoLi) => void,
  extra: Partial<DepsReconcileEstoqueLi> = {},
): Promise<Rodada> {
  __resetAllReadCaches();
  const m = mundoReconcilePrecoLi({ ambiente: AMBOS, passos: PASSOS });
  semear(m);
  const fatias = await encadearReconcilePrecoLi(m, { extra });
  return { m, fatias };
}

/** Each price write the run made, with its size by the storage formula. */
function escritasDePreco(r: Rodada): { readonly caminho: string; readonly bytes: number }[] {
  return r.m.fake.escritas
    .filter((e) => e.caminho.startsWith('sincPrecoLojaIntegrada/') && e.dados !== null)
    .map((e) => ({
      caminho: e.caminho,
      bytes: bytesDaEscritaPrecoLi({
        tipo: 'gravar',
        ref: { path: e.caminho } as unknown as DocumentReference,
        dados: e.dados ?? {},
        versao: null,
      }),
    }));
}

/**
 * The size of `conta`'s price root as STORED after each write the run made to it, by the storage
 * formula: replayed over `semente` (what was seeded there), a `create` the whole payload and an
 * `update` its top-level fields over what was stored — the price writes are whole fields.
 */
function raizesArmazenadas(r: Rodada, conta: string, semente: DocData): number[] {
  const caminho = raizDe(conta);
  let guardado: DocData = semente;
  const tamanhos: number[] = [];
  for (const e of r.m.fake.escritas) {
    if (e.caminho !== caminho || e.dados === null) continue;
    if (e.verbo !== 'create' && e.verbo !== 'update') throw new Error(`verbo ${e.verbo} na raiz`);
    guardado = e.verbo === 'create' ? e.dados : { ...guardado, ...e.dados };
    tamanhos.push(
      bytesDaEscritaPrecoLi({
        tipo: 'gravar',
        ref: { path: caminho } as unknown as DocumentReference,
        dados: guardado,
        versao: null,
      }),
    );
  }
  return tamanhos;
}

/** The stock side of a run (the MIRROR suite's): results, run counters less the price arm's, writes, enqueues. */
function ladoEstoque(r: Rodada) {
  const run = r.m.fake.ler(CAMINHO_RUN_RECONCILE_LI);
  const contadores = { ...((run?.contadores ?? {}) as Record<string, number>) };
  for (const nome of CONTADORES_DE_PRECO_DO_RUN_LI) delete contadores[nome];
  const sem = (e: EscritaFake) =>
    linhaEstavelLi({ verbo: e.verbo, caminho: e.caminho, dados: e.dados });
  return {
    resultados: r.fatias.map((f) => f.resultado),
    contadores,
    escritasEstoque: r.m.fake.escritas
      .filter((e) => e.caminho.startsWith('sincEstoqueLojaIntegrada/'))
      .map(sem),
    avisos: r.m.fake.escritas.filter((e) => e.caminho.startsWith('avisos/')).map(sem),
    enfileiradas: r.m.estoque.enviadas.map((t) => linhaEstavelLi(t)),
  };
}

const errosDeDocumento = (r: Rodada) =>
  r.m.log.linhas.filter((l) => l.nivel === 'error' && l.meta.motivo === 'documento-preco-excedido');

const todasAsEscritas = (r: Rodada): string[] =>
  r.m.fake.escritas.map((e) => linhaEstavelLi({ c: e.caminho, d: e.dados, l: e.lote }));

/**
 * The near-miss and the bound, against the run with the default bound (`base`): at exactly the
 * largest price document nothing changes, write for write; ONE byte under, its conta alone is
 * contained — ONE ERROR naming the document with its bytes and the bound, `armaFalhou` and
 * `documentoExcedido` counted on its root, no price document of that size written — and the stock
 * side is the base run's.
 */
async function noLimiteEAcima(semear: (m: MundoReconcilePrecoLi) => void): Promise<{
  readonly acima: Rodada;
  readonly documento: string;
  readonly contaId: string;
}> {
  const base = await rodar(semear);
  const precos = escritasDePreco(base);
  const maior = Math.max(...precos.map((p) => p.bytes));
  const doMaior = precos.find((p) => p.bytes === maior);
  if (doMaior === undefined) throw new Error('nenhuma escrita de preço');
  const [, contaId = '', , documento = 'raiz'] = doMaior.caminho.split('/');

  const noLimite = await rodar(semear, { orcamentoBytesDocumentoPreco: maior });
  expect(errosDeDocumento(noLimite)).toEqual([]);
  expect(todasAsEscritas(noLimite)).toEqual(todasAsEscritas(base));

  const acima = await rodar(semear, { orcamentoBytesDocumentoPreco: maior - 1 });
  expect(errosDeDocumento(acima).map((l) => l.meta)).toEqual([
    {
      execucaoId: RUN_A,
      seq: expect.any(Number) as number,
      contaId,
      motivo: 'documento-preco-excedido',
      documento,
      bytes: maior,
      limite: maior - 1,
    },
  ]);
  const execucaoPreco = acima.m.fake.ler(raizDe(contaId))?.execucaoPreco as
    | { readonly contadores: Record<string, number> }
    | undefined;
  expect(execucaoPreco?.contadores).toMatchObject({ armaFalhou: 1, documentoExcedido: 1 });
  expect(Math.max(...escritasDePreco(acima).map((p) => p.bytes))).toBeLessThan(maior);
  expect(ladoEstoque(acima)).toEqual(ladoEstoque(base));
  return { acima, documento, contaId };
}

describe('ONE price document’s bound, through the dispatch — the stock side never moves', () => {
  it(
    'a BUCKET past it (a skewed id set: 20 more children of the first conta in bucket `11`)',
    { timeout: 60_000 },
    async () => {
      const { acima, documento, contaId } = await noLimiteEAcima((m) => {
        for (let k = 1; k <= 20; k += 1) {
          const produtoId = `extra-${String(k).padStart(2, '0')}`;
          seedProduto(m.fake, produtoId, { precos: { [TABELA_NORMAL_A]: { valor: 12.34 } } });
          seedLinkFilho(m.fake, produtoId, 'l1', CONTA_PRECO_A, 1035 + 32 * k);
        }
      });
      expect([contaId, documento]).toEqual([CONTA_PRECO_A, '11']);
      // The other conta was never touched by the bound.
      expect(
        (
          acima.m.fake.ler(raizDe(CONTA_PRECO_B))?.execucaoPreco as
            | { readonly contadores: Record<string, number> }
            | undefined
        )?.contadores,
      ).not.toHaveProperty('armaFalhou');
    },
  );

  it(
    '⚠️ the ROOT past it (a held child with a long produto id fills the `retido` sample): the root is CUT — its samples emptied, its counters kept — and still written with the conta’s end',
    { timeout: 60_000 },
    async () => {
      const longo = `longo-${'x'.repeat(1200)}`;
      const { acima, documento, contaId } = await noLimiteEAcima((m) => {
        // No price at the conta's tabela: the parents phase holds it, and samples its produto id.
        seedProduto(m.fake, longo, {});
        seedLinkFilho(m.fake, longo, 'l1', CONTA_PRECO_A, 1040);
      });
      expect([contaId, documento]).toEqual([CONTA_PRECO_A, 'raiz']);
      const raiz = acima.m.fake.ler(raizDe(CONTA_PRECO_A));
      expect(raiz?.execucaoPreco).toMatchObject({ amostras: {}, candidatos: [], mantidos: [] });
      // The bound held at the checkpoint of the slice whose price end ran: that end records it too.
      const contadores = (raiz?.execucaoPreco as { readonly contadores: Record<string, number> })
        .contadores;
      expect(contadores).toMatchObject({ armaFalhou: 1, documentoExcedido: 1 });
      expect(raiz?.ultimoReconcilePreco).toMatchObject({ execucaoId: RUN_A, contadores });
    },
  );
  it(
    '⚠️ the ROOT is held as Firestore will STORE it: a stored `enviadosPreco`, which every `update` keeps, counts toward the bound — the writes alone stay under it',
    { timeout: 60_000 },
    async () => {
      const longo = `longo-${'x'.repeat(1200)}`;
      // Invented memory rows, as a later build's queue phase would keep them on the root.
      const enviadosPreco = Array.from({ length: 2000 }, (_, k) => ({
        i: String(70_000 + k),
        h: `${String(k + 1)}:1111:999:1`,
        n: 1,
      }));
      const semente: DocData = {
        execucaoPreco: {
          execucaoId: RUN_B,
          tabelas: { normal: TABELA_NORMAL_A, promocional: null },
          amostras: {},
          contadores: {},
          candidatos: [],
          mantidos: [],
        },
        enviadosPreco,
      };
      const semear = (m: MundoReconcilePrecoLi): void => {
        seedProduto(m.fake, longo, {});
        seedLinkFilho(m.fake, longo, 'l1', CONTA_PRECO_A, 1040);
        m.fake.seed(raizDe(CONTA_PRECO_A), structuredClone(semente));
      };
      const base = await rodar(semear);
      expect(errosDeDocumento(base)).toEqual([]);
      const maior = Math.max(...raizesArmazenadas(base, CONTA_PRECO_A, semente));
      // Every price write measured alone fits even one byte under the stored root's size.
      expect(Math.max(...escritasDePreco(base).map((p) => p.bytes))).toBeLessThan(maior - 1);

      const noLimite = await rodar(semear, { orcamentoBytesDocumentoPreco: maior });
      expect(errosDeDocumento(noLimite)).toEqual([]);
      expect(todasAsEscritas(noLimite)).toEqual(todasAsEscritas(base));

      const acima = await rodar(semear, { orcamentoBytesDocumentoPreco: maior - 1 });
      expect(
        errosDeDocumento(acima).map((l) => [l.meta.contaId, l.meta.documento, l.meta.bytes]),
      ).toEqual([[CONTA_PRECO_A, 'raiz', maior]]);
      // The root cut and written, kept fields and all, under the bound; the memory never written.
      expect(Math.max(...raizesArmazenadas(acima, CONTA_PRECO_A, semente))).toBeLessThanOrEqual(
        maior - 1,
      );
      const raiz = acima.m.fake.ler(raizDe(CONTA_PRECO_A));
      expect(raiz?.enviadosPreco).toEqual(enviadosPreco);
      expect(raiz?.execucaoPreco).toMatchObject({
        amostras: {},
        contadores: { armaFalhou: 1, documentoExcedido: 1 },
      });
      expect(ladoEstoque(acima)).toEqual(ladoEstoque(base));
    },
  );
  it(
    'ONE ERROR for the run: a conta already contained is dropped again, silently, at every later checkpoint whose document still passes the bound (the previous run’s large carry, replaced at each load)',
    { timeout: 60_000 },
    async () => {
      // The previous run's bucket `'20'` of the first conta (no linked child of the catalogue sits
      // there): a carry of 60 ids no link names, so every load replaces it again with the same
      // `anteriores` — the largest document, past the bound at every checkpoint.
      const semear = (m: MundoReconcilePrecoLi): void => {
        const anteriores: Record<string, unknown> = {};
        for (let k = 100; k < 160; k += 1)
          anteriores[String(20 + 32 * k)] = { ap: { c: 1111, q: null } };
        m.fake.seed(`${raizDe(CONTA_PRECO_A)}/snapshot/20`, {
          execucaoId: RUN_B,
          e: {},
          anteriores,
        });
      };
      const base = await rodar(semear);
      const maior = Math.max(...escritasDePreco(base).map((p) => p.bytes));
      const acima = await rodar(semear, { orcamentoBytesDocumentoPreco: maior - 1 });
      // The bucket is loaded — and replaced — by more than one slice (the walk's, then the parents
      // phase's), so it passes the bound at more than one checkpoint.
      const balde20 = `${raizDe(CONTA_PRECO_A)}/snapshot/20`;
      expect(
        acima.fatias.filter((f) => f.getAlls.some((g) => g.caminhos.includes(balde20))).length,
      ).toBeGreaterThanOrEqual(2);
      expect(errosDeDocumento(acima).map((l) => [l.meta.contaId, l.meta.documento])).toEqual([
        [CONTA_PRECO_A, '20'],
      ]);
      const execucaoPreco = acima.m.fake.ler(raizDe(CONTA_PRECO_A))?.execucaoPreco as
        | { readonly contadores: Record<string, number> }
        | undefined;
      expect(execucaoPreco?.contadores).toMatchObject({ armaFalhou: 1, documentoExcedido: 1 });
      // The bucket was never written; the stock side is the base run's.
      expect(acima.m.fake.escritas.filter((e) => e.caminho === balde20)).toEqual([]);
      expect(ladoEstoque(acima)).toEqual(ladoEstoque(base));
    },
  );
});

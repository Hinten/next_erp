/**
 * The daily reconcile's PRICE QUEUE phase (`fila-preco`; master plan step 13, PR 13-f3) against
 * the REAL emulators (`ci-loja-integrada.yml`), IN PROCESS on the precedent of the price store
 * read's suite (`reconcilePrecoLeitura.tasks.test.ts`): every slice run by THIS process
 * (`despacharReconcileEstoqueLi`), its hand-offs RECORDED and driven by hand — so no deployed
 * reads-queue dispatch drives the same lease beside it — and the valves (stock `off`, price `on`
 * with the canary `*`) AND the read switch `on` passed as a PARAMETER (`ambiente`), never
 * `process.env`. The store is an invented scripted one handed in as `deps.fetch`
 * (`testing/lojaPrecoReconcileLi.ts`, the exact no-slash by-id path only), and the global `fetch`
 * is watched so nothing reaches the real host. The price sends go through the REAL producer root
 * (`criarAgendadorPrecoLiDoAmbiente`), behind a wrapper that records what each enqueue carried.
 * Each run's clock is FROZEN (an in-process number), so every instant below is exact.
 *
 * Only a request sends (`filaPrecoReconcile.ts`, "Only a request sends"): a run enqueues only for
 * the conta its own "Atualizar preços" request names, so every run that sends here carries one
 * for the suite's conta (`PEDIDO`, on its first slice), and its sends are `atualizacao` ones with
 * the request's `permitirBaixar`. A run with no request (the nightly) sends nothing.
 *
 * What the server proves here, beyond the offline suites:
 *  - **A.** Three askable children whose store rows sit under their targets: run 1 (a request)
 *    enqueues three ids-only sends, ACCEPTED by the Cloud Tasks emulator, named by the run's
 *    window and scheduled 8 000 ms apart; `slot-preco` CREATED holding only `proximoSlotMs` (the slot's floor plus three
 *    intervals), read twice (the run start's drain read, the one reservation: no 9 re-read), and
 *    the stock slot `atual.proximoSlotMs` absent; the conta's root with `candidatos` and
 *    `mantidos` empty and the memory `enviadosPreco` = three rows `n: 1`, sorted. Run 2 (another
 *    request, one hour past run 1's last instant): `slot-preco` UPDATED from the new floor with no 9,
 *    the same keys enqueued again, every row `n: 2`. No aviso, zero ERROR lines.
 *  - **B.** The drain: run 2 (the nightly, no request) two minutes after run 1 (a request), while
 *    run 1's reservations still hold the price slot ahead (the slot's floor is three minutes past the clock): ONE INFO
 *    `drenagem-em-curso`, nothing enqueued, `slot-preco` read once and its `updateTime` unchanged,
 *    `drenagem: 1` in the root (its rows `adiadosDrenagem`, never `naoSolicitada`), the memory
 *    emptied (a night with no send restarts the counts) and
 *    no `lojaIntegradaPrecoParado` decided: an OPEN divergence row, which run 1 (no drain)
 *    resolves, seeded open again before run 2 stays as it was, its `updateTime` unchanged.
 *
 * Isolation (`vitest.tasks.config.ts`, the price arm's rule set): conta, depósito, tabela and produto
 * ids no other suite seeds; the conta CREATED with no filial, its credential beside it; every
 * produto CREATED and never updated; every link create's anchor write awaited; no stock record; the
 * run document AND `slot-preco` wiped before and after each case; the teardown deletes the price
 * documents FIRST. The sends this suite enqueues dispatch (whenever the emulator runs them) to send
 * runs that stop at their write context — the lane's read switch is off — and write nothing.
 *
 * NOT proven here: named-task dedup, that Cloud Tasks honours `scheduleTime` (the recorded schedules
 * are what the producer handed the SDK), and any real store call (none before the cutover). Every id
 * and price is INVENTED (`testing/precoLi.ts` conventions).
 */
import {
  type DocumentData,
  DocumentReference,
  type DocumentSnapshot,
  FieldValue,
  type Firestore,
} from 'firebase-admin/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { URL_BASE_LI, lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  FASE_RECONCILE_ESTOQUE_LI,
  FASE_RECONCILE_PRECO_LI,
  ID_SLOT_PRECO_RECONCILE_LI,
  INTEGRACAO_TIPO,
  MOTIVO_PRECO_PARADO_LI,
  ORIGEM_TAREFA_PRECO_LI,
  TIPO_AVISO,
  TIPO_TAREFA_PRECO_LI,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  type TarefaPrecoLi,
  chaveDeAviso,
} from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';

import { criarAgendadorPrecoLiDoAmbiente } from '../../../../functions/src/agendadorPreco';
import { chavePrecoNaoBaixadoLi, chavePrecoSemErpLi } from '../../avisos/avisos';
import { CANARIO_ENV_LI, CHAMADAS_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import {
  type AgendadorPrecoLi,
  type OpcoesEnfileiramentoPrecoLi,
  idDaTarefaPrecoLi,
  janelaPrecoLi,
} from '../../preco/agendadorPreco';
import { INTERVALO_SLOT_PRECO_LOTE_LI_MS } from '../../preco/slotPrecoLi';
import { aguardarAncoraLi, comConta, semConta } from '../../testing/ancoraLi';
import { caminhoCredencial, credencialDoc, gravadorDeLog } from '../../testing/fixtures';
import { lojaPrecoReconcileLi } from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  agendadorGravador,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { pisoDoSlotEstoqueLi } from '../slotEstoqueLi';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';
import { CONTADOR_FILA_PRECO_LI, MOTIVO_FILA_PRECO_LI } from './filaPrecoReconcile';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const TASKS = Boolean(process.env.CLOUD_TASKS_EMULATOR_HOST);

/** Obviously fake ids, distinct from every other emulator suite's. */
const CONTA = 'conta-li-reconcile-preco-fila-ci';
const DEP = 'dep-li-reconcile-preco-fila-ci';
const TAB_N = 'tab-li-reconcile-preco-fila-ci-normal';
const RUN_PATH = 'reconcileEstoqueLojaIntegrada/atual';
const SLOT_PRECO_PATH = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
const RAIZ_PRECO_PATH = `sincPrecoLojaIntegrada/${CONTA}`;
const RAIZ_ESTOQUE_PATH = `sincEstoqueLojaIntegrada/${CONTA}`;

const F = CONTADOR_FILA_PRECO_LI;

/** The invented store parent every child link names (a `pai` entry: never asked). */
const ID_PAI = 1400;
const PAI = 'pr-li-recfila-ci-pai';

/**
 * The three askable children: ERP ROOTS with their own price at the normal tabela, each shown
 * UNDER its target in the store — so each is a candidate the nightly may send (raising a price is
 * never a lowering). `d` = target − store in centavos orders the sends: the largest first.
 */
const FILHOS = [
  { idLi: 1411, produtoId: 'pr-li-recfila-ci-a', valor: 33.33, loja: '30.0000', d: 333 },
  { idLi: 1422, produtoId: 'pr-li-recfila-ci-b', valor: 66.66, loja: '60.0000', d: 666 },
  { idLi: 1433, produtoId: 'pr-li-recfila-ci-c', valor: 77.77, loja: '70.0000', d: 777 },
] as const;

/** The send order: `d` descending (the candidates' one order). */
const ORDEM_DOS_ENVIOS: readonly string[] = [...FILHOS]
  .sort((a, b) => b.d - a.d)
  .map((f) => f.produtoId);

const IDS_LI_ORDENADOS: readonly string[] = FILHOS.map((f) => String(f.idLi)).sort(
  (a, b) => Number(a) - Number(b),
);

const PRODUTOS = [PAI, ...FILHOS.map((f) => f.produtoId)] as const;

/** Every aviso the price end can decide for the conta. */
const CHAVES_DOS_AVISOS: readonly string[] = [
  chavePrecoSemErpLi(CONTA),
  chavePrecoNaoBaixadoLi(CONTA),
  ...Object.values(MOTIVO_PRECO_PARADO_LI).map((motivo) =>
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: CONTA, entidade: motivo }),
  ),
];

/** The conta's `divergencia-em-massa` Parado row, and an OPEN one of an earlier run. */
const CHAVE_PARADO_DIVERGENCIA = chaveDeAviso({
  tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
  conta: CONTA,
  entidade: MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa,
});
const PARADO_ABERTO = {
  tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
  conta: CONTA,
  params: {
    loja: 'Loja fila de preço CI',
    motivo: MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa,
    produtos: 9,
  },
  relogioEvento: 1,
  resolvidoEm: null,
};

function db(): Firestore {
  return getAdminFirestore();
}

async function limpar(): Promise<void> {
  // The price documents FIRST (root and buckets), then the stock ones, then the run and the slot.
  await db().recursiveDelete(db().doc(RAIZ_PRECO_PATH));
  await db().recursiveDelete(db().doc(RAIZ_ESTOQUE_PATH));
  await db().doc(RUN_PATH).delete();
  await db().doc(SLOT_PRECO_PATH).delete();
  for (const produtoId of PRODUTOS) {
    const ref = db().collection('produtos').doc(produtoId);
    const links = await ref.collection('produtolojaintegrada').get();
    for (const link of links.docs) await link.ref.delete();
    if (!links.empty && (await ref.get()).exists) {
      await aguardarAncoraLi(db(), produtoId, semConta(CONTA), `sem a conta (${produtoId})`);
    }
    await db().recursiveDelete(ref);
  }
  // The conta and its credential.
  await db().recursiveDelete(db().collection('integracao').doc(CONTA));
  for (const chave of CHAVES_DOS_AVISOS) await db().collection('avisos').doc(chave).delete();
}

/** The conta by a CREATE (a depósito and a normal tabela, no filial), then its credential. */
async function semearConta(): Promise<void> {
  await db()
    .collection('integracao')
    .doc(CONTA)
    .create({
      tipo: INTEGRACAO_TIPO.lojaIntegrada,
      nome: 'Loja fila de preço CI',
      ativo: true,
      depositoOuterRef: `documents/depositos/${DEP}`,
      tabelaNormalOuterRef: `documents/listaDePrecos/${TAB_N}`,
    });
  await db().doc(caminhoCredencial(CONTA)).create(credencialDoc());
}

/** A produto by a CREATE, then its one link, the anchor's add awaited before anything reads it. */
async function semearProduto(produtoId: string, dados: DocumentData, link: DocumentData) {
  const ref = db().collection('produtos').doc(produtoId);
  await ref.create({ sku: `SKU-${produtoId}`, nome: `Produto ${produtoId}`, ...dados });
  await ref.collection('produtolojaintegrada').doc('l1').create(link);
  await aguardarAncoraLi(db(), produtoId, comConta(CONTA), `com a conta (${produtoId})`);
}

async function semearMundo(): Promise<void> {
  await semearConta();
  await semearProduto(
    PAI,
    {},
    {
      contaLojaIntegrada: `documents/integracao/${CONTA}`,
      id: ID_PAI,
      paiProdutoIntegradaId: null,
      grades: [1],
      removido: false,
    },
  );
  for (const f of FILHOS) {
    await semearProduto(
      f.produtoId,
      { precos: { [TAB_N]: { valor: f.valor } } },
      {
        contaLojaIntegrada: `documents/integracao/${CONTA}`,
        id: f.idLi,
        paiProdutoIntegradaId: ID_PAI,
        removido: false,
      },
    );
  }
}

/** One enqueue the wrapper saw, and whether the emulator accepted it. */
interface EnvioGravadoLi {
  readonly tarefa: TarefaPrecoLi;
  readonly opcoes: OpcoesEnfileiramentoPrecoLi;
  aceito: boolean;
}

/**
 * The REAL price producer root (`functions/src/agendadorPreco.ts`, the emulator's
 * `filaPrecoLojaIntegrada`) behind a wrapper that records each enqueue before forwarding it, and
 * marks it accepted once the root resolved.
 */
function produtorGravado(): {
  readonly raiz: () => AgendadorPrecoLi;
  readonly envios: EnvioGravadoLi[];
} {
  const envios: EnvioGravadoLi[] = [];
  return {
    envios,
    raiz: () => {
      const real = criarAgendadorPrecoLiDoAmbiente();
      return {
        async enfileirar(tarefa, opcoes) {
          const envio: EnvioGravadoLi = { tarefa, opcoes, aceito: false };
          envios.push(envio);
          await real.enfileirar(tarefa, opcoes);
          envio.aceito = true;
        },
      };
    },
  };
}

/**
 * The real Firestore behind a Proxy that counts every `getAll` touching `slot-preco`. Every other
 * member is the real one's, bound to it.
 */
function firestoreQueContaOSlot(alvo: Firestore, aoLerOSlot: () => void): Firestore {
  return new Proxy(alvo, {
    get(t, prop) {
      if (prop === 'getAll') {
        return async (...args: Parameters<Firestore['getAll']>): Promise<DocumentSnapshot[]> => {
          const refs = args.filter((a): a is DocumentReference => a instanceof DocumentReference);
          if (refs.some((r) => r.path === SLOT_PRECO_PATH)) aoLerOSlot();
          return t.getAll(...args);
        };
      }
      const valor: unknown = Reflect.get(t, prop, t);
      return typeof valor === 'function' ? (valor as (...a: unknown[]) => unknown).bind(t) : valor;
    },
  });
}

/** One run as the driver saw it. */
interface RunObservadoLi {
  readonly resultados: ResultadoReconcileLi[];
  readonly leiturasDoSlot: number;
  readonly envios: readonly EnvioGravadoLi[];
  readonly log: ReturnType<typeof loggerGravador>;
}

/** The store every run reads: the three rows under their targets, nothing else. */
function lojaDoMundo() {
  return lojaPrecoReconcileLi({
    linhas: FILHOS.map((f) => [f.idLi, linhaPrecoLi(f.idLi, { cheio: f.loja })] as const),
  });
}

/** The "Atualizar preços" request for the suite's conta, carried by a run's first slice. */
const PEDIDO = { contaId: CONTA, permitirBaixar: false } as const;

/**
 * Run `execucaoId` to its end, every slice at the FROZEN clock `agoraMs`; its first slice carries
 * `pedido` (or nothing: the nightly).
 */
async function rodar(
  execucaoId: string,
  agoraMs: number,
  pedido: typeof PEDIDO | null,
): Promise<RunObservadoLi> {
  __resetAllReadCaches();
  const loja = lojaDoMundo();
  let leiturasDoSlot = 0;
  const dbDaCadeia = firestoreQueContaOSlot(db(), () => {
    leiturasDoSlot += 1;
  });
  const log = loggerGravador();
  const chamadas = gravadorDeLog();
  const entregas = agendadorGravador();
  const produtor = produtorGravado();
  const resultados: ResultadoReconcileLi[] = [];
  const ambiente: DepsReconcileEstoqueLi['ambiente'] = {
    [VALVULA_ENV_LI.estoque]: MODO_LI.off,
    [VALVULA_ENV_LI.preco]: MODO_LI.on,
    [CANARIO_ENV_LI.preco]: '*',
    [CHAMADAS_ENV_LI]: MODO_LI.on,
  };
  let seq = 0;
  for (let n = 0; ; n += 1) {
    if (n >= 60) throw new Error('a cadeia do reconcile não terminou em 60 fatias');
    const r = await despacharReconcileEstoqueLi(
      dbDaCadeia,
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId,
        seq,
        ...(n === 0 && pedido !== null ? { precoSolicitado: pedido } : {}),
      },
      {
        ambiente,
        agoraMs: () => agoraMs,
        inicioMs: agoraMs,
        tentativa: 0,
        idTarefa: null,
        esperar: () => Promise.resolve(),
        increment: (by) => FieldValue.increment(by),
        agendador: () => entregas.agendador,
        agendadorEstoque: () => {
          throw new TypeError('reconcilePrecoFila.tasks: nenhum envio de estoque');
        },
        logger: log.logger,
        escrever: chamadas.escrever,
        fetch: loja.fetch,
        lerPrecosPorIdLi,
        tamanhoPaginaCaminhada: 3,
        agendadorPreco: produtor.raiz,
      },
    );
    resultados.push(r);
    if (r.kind !== 'continua') break;
    seq = r.seq;
  }
  // The store saw the exact by-id path only.
  expect(loja.recusadas()).toBe(0);
  return { resultados, leiturasDoSlot, envios: produtor.envios, log };
}

/** `[createTime, updateTime]` of a document, as `seconds.nanos` strings (`null` when absent). */
async function carimbos(caminho: string): Promise<readonly [string, string] | null> {
  const snap = await db().doc(caminho).get();
  if (!snap.exists || snap.createTime === undefined || snap.updateTime === undefined) return null;
  const s = (t: { seconds: number; nanoseconds: number }) =>
    `${String(t.seconds)}.${String(t.nanoseconds)}`;
  return [s(snap.createTime), s(snap.updateTime)];
}

async function raiz(): Promise<DocumentData | undefined> {
  return (await db().doc(RAIZ_PRECO_PATH).get()).data();
}

/** The conta's price counters as the end stored them. */
async function contadoresDoFim(): Promise<Record<string, number>> {
  return ((await raiz())?.ultimoReconcilePreco?.contadores ?? {}) as Record<string, number>;
}

/** The run released at its end, the suite's conta the run's only one. */
async function runEncerrado(r: RunObservadoLi, execucaoId: string): Promise<void> {
  expect(r.resultados.at(-1)).toEqual({ kind: 'encerrado' });
  const run = (await db().doc(RUN_PATH).get()).data();
  // Nothing else in the emulator is a conta of this run — else every counter below misleads.
  expect(run?.contas, 'outra conta com depósito ficou no emulador').toEqual([CONTA]);
  expect(run).toMatchObject({
    execucaoId,
    fase: FASE_RECONCILE_ESTOQUE_LI.fim,
    emExecucaoAteMs: 0,
  });
  // The run passed through the queue phase (the run start's hand-off).
  expect(
    r.resultados.some(
      (x) => x.kind === 'continua' && x.fasePreco === FASE_RECONCILE_PRECO_LI.filaPreco,
    ),
  ).toBe(true);
  // The STOCK slot is never written by price.
  expect(run).not.toHaveProperty('proximoSlotMs');
}

/** The run's three sends (its request's), as the producer handed them to the SDK, all accepted. */
function enviosDoRun(r: RunObservadoLi, inicioDoRunMs: number, primeiroMs: number): void {
  expect(r.envios.map((e) => e.aceito)).toEqual([true, true, true]);
  expect(r.envios.map((e) => e.tarefa.produtoId)).toEqual(ORDEM_DOS_ENVIOS);
  const janela = janelaPrecoLi(inicioDoRunMs);
  for (const [k, e] of r.envios.entries()) {
    // Ids only, named by the RUN's window, scheduled at exactly its reserved instant.
    expect(e.tarefa).toEqual({
      tipo: TIPO_TAREFA_PRECO_LI,
      contaId: CONTA,
      produtoId: ORDEM_DOS_ENVIOS[k],
      origem: ORIGEM_TAREFA_PRECO_LI.atualizacao,
      geracao: 0,
      baixar: PEDIDO.permitirBaixar,
      janela,
      tabelaNormalId: TAB_N,
      tabelaPromocionalId: null,
    });
    expect(e.opcoes.id).toBe(idDaTarefaPrecoLi(e.tarefa));
    expect(e.opcoes.agendarParaMs).toBe(primeiroMs + k * INTERVALO_SLOT_PRECO_LOTE_LI_MS);
  }
}

describe.skipIf(!EMULATED || !TASKS)(
  'the reconcile’s price queue phase, against the emulators',
  () => {
    const redeGlobal: string[] = [];

    beforeAll(() => {
      db();
    });

    beforeEach(async () => {
      __resetAllReadCaches();
      await limpar();
      const anterior = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          redeGlobal.push(url);
          return anterior(input, init);
        },
      );
    });

    afterEach(async () => {
      vi.unstubAllGlobals();
      __resetAllReadCaches();
      // The store was reached ONLY through the scripted `deps.fetch`.
      const loja = new URL(URL_BASE_LI).hostname;
      const vazadas = redeGlobal.filter((u) => new URL(u).hostname === loja);
      redeGlobal.length = 0;
      expect(vazadas).toEqual([]);
      await limpar();
    });

    afterAll(async () => {
      await limpar();
    });

    it(
      'price on + canary * as parameters, each run a request for the conta: run 1 creates slot-preco and enqueues three ids-only sends 8 s apart; run 2 an hour later updates it with no 9 and counts every key a second time',
      // Two whole runs on the real emulators; CI runners are several times slower.
      { timeout: 240_000 },
      async () => {
        // The emulator process must see the switch and the price valve OFF; only this process
        // passes them ON.
        expect(process.env[CHAMADAS_ENV_LI]).not.toBe('on');
        expect(process.env[VALVULA_ENV_LI.preco]).not.toBe('on');
        await semearMundo();

        // ---- Run 1 ----------------------------------------------------------------------------
        const t1 = AGORA_RECONCILE_MS;
        const run1 = await rodar('estoque-reconcile-ci-preco-fila-1', t1, PEDIDO);
        await runEncerrado(run1, 'estoque-reconcile-ci-preco-fila-1');
        // The slot did not exist: the reservation starts at the slot's floor, three sends on.
        const piso1 = pisoDoSlotEstoqueLi(t1);
        const slot1 = (await db().doc(SLOT_PRECO_PATH).get()).data();
        expect(slot1).toEqual({ proximoSlotMs: piso1 + 3 * INTERVALO_SLOT_PRECO_LOTE_LI_MS });
        const carimbos1 = await carimbos(SLOT_PRECO_PATH);
        expect(carimbos1).not.toBeNull();
        // Created by this one reservation: never updated since.
        expect(carimbos1?.[0]).toBe(carimbos1?.[1]);
        // The run start's drain read and the one reservation's read: no 9 re-read.
        expect(run1.leiturasDoSlot).toBe(2);
        enviosDoRun(run1, t1, piso1);

        const raiz1 = await raiz();
        expect(raiz1?.execucaoPreco?.candidatos).toEqual([]);
        expect(raiz1?.execucaoPreco?.mantidos).toEqual([]);
        const memoria1 = raiz1?.enviadosPreco as { i: string; h: string; n: number }[];
        expect(memoria1.map((l) => l.i)).toEqual(IDS_LI_ORDENADOS);
        expect(memoria1.map((l) => l.n)).toEqual([1, 1, 1]);
        expect(memoria1.every((l) => typeof l.h === 'string' && l.h.length > 0)).toBe(true);
        expect(await contadoresDoFim()).toMatchObject({
          [F.filaIniciada]: 1,
          [F.enfileirados]: 3,
          [F.reservasSlot]: 1,
        });

        // ---- Run 2, one hour past run 1's last instant -----------------------------------------
        const t2 = piso1 + 3 * INTERVALO_SLOT_PRECO_LOTE_LI_MS + 3_600_000;
        const run2 = await rodar('estoque-reconcile-ci-preco-fila-2', t2, PEDIDO);
        await runEncerrado(run2, 'estoque-reconcile-ci-preco-fila-2');
        const piso2 = pisoDoSlotEstoqueLi(t2);
        // Advanced from the NEW floor (the stored instant is long past), by an update.
        expect((await db().doc(SLOT_PRECO_PATH).get()).data()).toEqual({
          proximoSlotMs: piso2 + 3 * INTERVALO_SLOT_PRECO_LOTE_LI_MS,
        });
        const carimbos2 = await carimbos(SLOT_PRECO_PATH);
        expect(carimbos2?.[0]).toBe(carimbos1?.[0]);
        expect(carimbos2?.[1]).not.toBe(carimbos1?.[1]);
        expect(run2.leiturasDoSlot).toBe(2);
        enviosDoRun(run2, t2, piso2);
        // The same keys, enqueued on a second consecutive run: n 2.
        const memoria2 = (await raiz())?.enviadosPreco as { i: string; h: string; n: number }[];
        expect(memoria2).toEqual(memoria1.map((l) => ({ ...l, n: 2 })));
        expect(await contadoresDoFim()).toMatchObject({
          [F.filaIniciada]: 1,
          [F.enfileirados]: 3,
          [F.reservasSlot]: 1,
        });

        // No aviso raised (every count 0 resolves only an OPEN row), zero ERROR lines.
        for (const chave of CHAVES_DOS_AVISOS) {
          expect((await db().collection('avisos').doc(chave).get()).exists, chave).toBe(false);
        }
        for (const r of [run1, run2]) {
          expect(r.log.linhas.filter((l) => l.nivel === 'error')).toEqual([]);
          expect(
            r.log.linhas.filter((l) => l.meta.motivo === MOTIVO_FILA_PRECO_LI.drenagemEmCurso),
          ).toEqual([]);
        }
      },
    );

    it(
      'the drain: the nightly two minutes after a request’s run, while its sends still hold slot-preco ahead — ONE INFO, nothing enqueued, the slot untouched, the memory emptied, an open Parado row left as it was (the request’s run resolved one)',
      // Two whole runs on the real emulators; CI runners are several times slower.
      { timeout: 240_000 },
      async () => {
        expect(process.env[CHAMADAS_ENV_LI]).not.toBe('on');
        expect(process.env[VALVULA_ENV_LI.preco]).not.toBe('on');
        await semearMundo();

        // An OPEN divergence row of an earlier run: run 1 (a request that queued its sends, no
        // drain) answers it and resolves it.
        const parado = db().collection('avisos').doc(CHAVE_PARADO_DIVERGENCIA);
        await parado.set(PARADO_ABERTO);

        // A day after case A's clock, so no send here shares a name with one of case A's.
        const t1 = AGORA_RECONCILE_MS + 86_400_000;
        const run1 = await rodar('estoque-reconcile-ci-preco-fila-b1', t1, PEDIDO);
        await runEncerrado(run1, 'estoque-reconcile-ci-preco-fila-b1');
        enviosDoRun(run1, t1, pisoDoSlotEstoqueLi(t1));
        expect((await parado.get()).data()?.resolvidoEm).not.toBeNull();
        // Open again before run 2.
        await parado.set(PARADO_ABERTO);
        const paradoAntes = await carimbos(parado.path);
        const armazenado = pisoDoSlotEstoqueLi(t1) + 3 * INTERVALO_SLOT_PRECO_LOTE_LI_MS;
        const antes = await carimbos(SLOT_PRECO_PATH);
        expect(antes).not.toBeNull();

        // Two minutes later, the nightly (no request — a request's own conta is never drained):
        // another minute window (so the run is taken), the slot still ahead.
        const t2 = t1 + 120_000;
        expect(armazenado).toBeGreaterThan(t2);
        const run2 = await rodar('estoque-reconcile-ci-preco-fila-b2', t2, null);
        await runEncerrado(run2, 'estoque-reconcile-ci-preco-fila-b2');

        // ONE INFO, decided once for the run; nothing enqueued; the slot read once, never written.
        const drenagens = run2.log.linhas.filter(
          (l) => l.meta.motivo === MOTIVO_FILA_PRECO_LI.drenagemEmCurso,
        );
        expect(drenagens.map((l) => [l.nivel, l.meta.horizonteMs])).toEqual([
          ['info', armazenado - t2],
        ]);
        expect(run2.envios).toEqual([]);
        expect(run2.leiturasDoSlot).toBe(1);
        expect(await carimbos(SLOT_PRECO_PATH)).toEqual(antes);
        expect((await db().doc(SLOT_PRECO_PATH).get()).data()).toEqual({
          proximoSlotMs: armazenado,
        });

        // The conta: skipped by the drain, its candidates deferred; the memory holds no row of
        // a candidate the run did not enqueue, so the counts restart.
        const contadores = await contadoresDoFim();
        expect(contadores).toMatchObject({
          [F.filaIniciada]: 1,
          [F.drenagem]: 1,
          [F.adiadosDrenagem]: 3,
        });
        expect(contadores[F.enfileirados] ?? 0).toBe(0);
        expect(contadores[F.reservasSlot] ?? 0).toBe(0);
        // Drained, so its rows are the drain's, never counted naoSolicitada.
        expect(contadores[F.naoSolicitada] ?? 0).toBe(0);
        const raiz2 = await raiz();
        expect(raiz2?.execucaoPreco?.candidatos).toEqual([]);
        expect(raiz2?.enviadosPreco).toEqual([]);
        // No Parado decided for a drained conta: the open row untouched; no other aviso written;
        // zero ERROR lines.
        expect((await parado.get()).data()).toEqual(PARADO_ABERTO);
        expect(await carimbos(parado.path)).toEqual(paradoAntes);
        for (const chave of CHAVES_DOS_AVISOS.filter((c) => c !== CHAVE_PARADO_DIVERGENCIA)) {
          expect((await db().collection('avisos').doc(chave).get()).exists, chave).toBe(false);
        }
        for (const r of [run1, run2]) {
          expect(r.log.linhas.filter((l) => l.nivel === 'error')).toEqual([]);
        }
      },
    );
  },
);

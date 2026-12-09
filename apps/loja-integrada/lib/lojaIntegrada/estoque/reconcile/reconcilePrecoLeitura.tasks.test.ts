/**
 * The daily reconcile's PRICE STORE READ (`li-preco`; master plan step 13, PR 13-f2) against the
 * REAL emulators (`ci-loja-integrada.yml`), IN PROCESS on the precedent of the price arm's ERP
 * suite (`reconcilePreco.tasks.test.ts`, whose header keeps the read switch off and is left as it
 * is): every slice run by THIS process (`despacharReconcileEstoqueLi`), its hand-offs RECORDED and
 * driven by hand — so no deployed reads-queue dispatch drives the same lease beside it — and the
 * valves AND the read switch passed as a PARAMETER (`ambiente`), never `process.env`. The store is
 * an invented scripted one handed in as `deps.fetch` (`testing/lojaPrecoReconcileLi.ts`): it answers
 * the exact no-slash by-id path only, and the global `fetch` is watched so nothing reaches the real
 * host.
 *
 * What the server proves here, beyond the offline suites:
 *  - the REAL context loader reads the conta and its credential from the emulator, and the request
 *    carries that credential (the by-id reader is the package's own, as the functions codebase
 *    binds it);
 *  - the read's cursor is STORED in the conta's price root between two slices, and the next slice
 *    resumes after it — each id ANSWERED once across the run, in bucket order, then numeric order;
 *  - the store's first answer is a 429: the slice PAUSES (its hand-off 60 s later), the stored
 *    cursor and batch size do not move, and the next slice asks the same batch — so the answered
 *    call always runs in a slice that starts inside the read, whichever slice made the first one;
 *  - the store read writes NO bucket: every bucket's `updateTime` is unchanged by every slice that
 *    starts inside the read, down to the end;
 *  - the end, from the server: the read's counters in `ultimoReconcilePreco`, the one candidate in
 *    `execucaoPreco.candidatos`, the cursor cleared; no aviso under `dry-run` (ONE INFO line for
 *    the refused lowering instead), zero ERROR lines, the lease released.
 *
 * Isolation (`vitest.tasks.config.ts`, the price arm's rule set): conta, depósito, tabela and produto
 * ids no other suite seeds; the conta CREATED (a create never fires the depósito arm) with no
 * filial, so the conta trigger only reads; its credential beside it (the conta trigger never fires
 * on it); every produto CREATED and never updated, so the price trigger stops at its relevance gate;
 * every link create's anchor write awaited; no stock record, so the stock trigger never fires; the
 * run document AND the price slot wiped before and after the case; the teardown deletes the price
 * documents (root and buckets) FIRST, then the stock ones, the links (the anchor's last write
 * awaited), the produtos, the conta and its avisos.
 *
 * NOT proven here: Cloud Scheduler, named-task dedup, the deployed reader binding (pinned offline by
 * `functions/src/depsReconcileEstoque.test.ts`), and any real store (none before the cutover). Every
 * id and price is INVENTED (`testing/precoLi.ts` conventions).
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
  BALDES_SNAPSHOT_ESTOQUE_LI,
  FASE_RECONCILE_ESTOQUE_LI,
  FASE_RECONCILE_PRECO_LI,
  FLAG_ENTRADA_PRECO_LI,
  ID_SLOT_PRECO_RECONCILE_LI,
  INTEGRACAO_TIPO,
  MOTIVO_AMOSTRA_PRECO_LI,
  TIPO_AVISO,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';

import { chavePrecoNaoBaixadoLi, chavePrecoSemErpLi } from '../../avisos/avisos';
import { CHAMADAS_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import {
  ATRASO_CONTINUACAO_IMPORTACAO_LI_S,
  ATRASO_PAUSA_429_IMPORTACAO_LI_S,
} from '../../importacao/agendadorImportacao';
import { aguardarAncoraLi, comConta, semConta } from '../../testing/ancoraLi';
import { TOKEN_A, caminhoCredencial, credencialDoc, gravadorDeLog } from '../../testing/fixtures';
import { lojaPrecoReconcileLi } from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  agendadorGravador,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { CONTADOR_LEITURA_PRECO_LI } from './candidatosPrecoReconcile';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';
import { FLUXO_RECONCILE_PRECO_LI } from './faseLiPreco';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const TASKS = Boolean(process.env.CLOUD_TASKS_EMULATOR_HOST);

/** Obviously fake ids, distinct from every other emulator suite's. */
const CONTA = 'conta-li-reconcile-preco-leitura-ci';
const DEP = 'dep-li-reconcile-preco-leitura-ci';
const TAB_N = 'tab-li-reconcile-preco-leitura-ci-normal';
const RUN = 'estoque-reconcile-ci-preco-leitura';
const RUN_PATH = 'reconcileEstoqueLojaIntegrada/atual';
const SLOT_PRECO_PATH = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
const RAIZ_PRECO_PATH = `sincPrecoLojaIntegrada/${CONTA}`;
const RAIZ_ESTOQUE_PATH = `sincEstoqueLojaIntegrada/${CONTA}`;

const C = CONTADOR_LEITURA_PRECO_LI;

/** The invented store parent every child link names (a `pai` entry: never asked). */
const ID_PAI = 1200;
const PAI = 'pr-li-recleitura-ci-pai';

/**
 * The six askable children: ERP ROOTS with their own price at the normal tabela, linked to store
 * children spread over five buckets (two share bucket 03, so the numeric order inside a bucket is
 * seen too). What the invented store answers for each, and what the read must decide.
 */
const FILHOS = [
  // Reflected: the store shows the target.
  { idLi: 1250, produtoId: 'pr-li-recleitura-ci-a', valor: 11.11, loja: '11.1100' },
  { idLi: 1219, produtoId: 'pr-li-recleitura-ci-b', valor: 22.22, loja: '22.2200' },
  // Under-priced in the store: a candidate, d = 3333 − 3000.
  { idLi: 1251, produtoId: 'pr-li-recleitura-ci-c', valor: 33.33, loja: '30.0000' },
  // Over-priced in the store: lowering it is refused by the nightly.
  { idLi: 1262, produtoId: 'pr-li-recleitura-ci-d', valor: 44.44, loja: '55.5500' },
  // Not found, and not answered at all.
  { idLi: 1233, produtoId: 'pr-li-recleitura-ci-e', valor: 66.66, loja: null },
  { idLi: 1240, produtoId: 'pr-li-recleitura-ci-f', valor: 77.77, loja: null },
] as const;
const ID_NAO_ENCONTRADO = 1233;
const ID_SEM_RESPOSTA = 1240;
const ID_CANDIDATO = 1251;
const ID_NAO_BAIXADO = 1262;

/** A linked root with no price at the normal tabela: held (`sem-preco`), never asked. */
const ID_RETIDO = 1205;
const RETIDO = 'pr-li-recleitura-ci-retido';

const PRODUTOS = [PAI, RETIDO, ...FILHOS.map((f) => f.produtoId)] as const;

/** The asking order: bucket by bucket in numeric order, then the ids inside a bucket numerically. */
const ORDEM_ESPERADA: readonly number[] = FILHOS.map((f): number => f.idLi).sort((a, b) =>
  a % BALDES_SNAPSHOT_ESTOQUE_LI === b % BALDES_SNAPSHOT_ESTOQUE_LI
    ? a - b
    : (a % BALDES_SNAPSHOT_ESTOQUE_LI) - (b % BALDES_SNAPSHOT_ESTOQUE_LI),
);

const IDS_BALDES = Array.from({ length: BALDES_SNAPSHOT_ESTOQUE_LI }, (_, i) =>
  String(i).padStart(2, '0'),
);

function db(): Firestore {
  return getAdminFirestore();
}

function chavesDosAvisos(): string[] {
  return [chavePrecoSemErpLi(CONTA), chavePrecoNaoBaixadoLi(CONTA)];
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
  for (const chave of chavesDosAvisos()) await db().collection('avisos').doc(chave).delete();
}

/** The conta by a CREATE (a depósito and a normal tabela, no filial), then its credential. */
async function semearConta(): Promise<void> {
  await db()
    .collection('integracao')
    .doc(CONTA)
    .create({
      tipo: INTEGRACAO_TIPO.lojaIntegrada,
      nome: 'Loja leitura de preço CI',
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

const linkFilho = (id: number) => ({
  contaLojaIntegrada: `documents/integracao/${CONTA}`,
  id,
  paiProdutoIntegradaId: ID_PAI,
  removido: false,
});

/** Every bucket's `updateTime` on the server (`null` for an absent one), by bucket id. */
async function carimbosDosBaldes(): Promise<Record<string, string | null>> {
  const refs = IDS_BALDES.map((id) => db().doc(`${RAIZ_PRECO_PATH}/snapshot/${id}`));
  const snaps = await db().getAll(...refs);
  return Object.fromEntries(
    snaps.map((s) => [
      s.id,
      s.updateTime === undefined
        ? null
        : `${String(s.updateTime.seconds)}.${String(s.updateTime.nanoseconds)}`,
    ]),
  );
}

/** One slice as the driver saw it, with the server read right after it. */
interface FatiaObservadaLi {
  readonly resultado: ResultadoReconcileLi;
  /** The store requests made before this slice ended (a count into the store's log). */
  readonly requisicoesAte: number;
  /** The conta root's stored cursor right after the slice. */
  readonly cursor: unknown;
  readonly carimbos: Record<string, string | null>;
  /** Whether the slice read any price bucket. */
  readonly leuBaldes: boolean;
}

/**
 * The real Firestore behind a Proxy that moves `relogio` by `passoMs` on each `getAll` (so the
 * budget cuts the run across slices) and notes, per slice, whether a price bucket was read. Every
 * other member is the real one's, bound to it.
 */
function firestoreComRelogio(
  alvo: Firestore,
  relogio: { agora: number },
  passoMs: number,
  aoLerBalde: () => void,
): Firestore {
  return new Proxy(alvo, {
    get(t, prop) {
      if (prop === 'getAll') {
        return async (...args: Parameters<Firestore['getAll']>): Promise<DocumentSnapshot[]> => {
          const refs = args.filter((a): a is DocumentReference => a instanceof DocumentReference);
          if (refs.some((r) => r.path.startsWith(`${RAIZ_PRECO_PATH}/snapshot/`))) aoLerBalde();
          const snaps = await t.getAll(...args);
          relogio.agora += passoMs;
          return snaps;
        };
      }
      const valor: unknown = Reflect.get(t, prop, t);
      return typeof valor === 'function' ? (valor as (...a: unknown[]) => unknown).bind(t) : valor;
    },
  });
}

describe.skipIf(!EMULATED || !TASKS)(
  'the reconcile’s price store read, against the emulators',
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
      'price dry-run with the read switch ON as a parameter: the real context and by-id reader, a 429 pause, the cursor stored between slices, each id answered once, no bucket written, the counters and the candidate at the end',
      { timeout: 240_000 },
      async () => {
        // The emulator process must see the switch OFF; only this process passes it ON.
        expect(process.env[CHAMADAS_ENV_LI]).not.toBe('on');
        expect(process.env[VALVULA_ENV_LI.preco]).not.toBe('on');
        // The scenario's own premises: five buckets, two ids sharing one.
        expect(new Set(FILHOS.map((f) => baldeSnapshotEstoqueLi(String(f.idLi)))).size).toBe(5);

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
            linkFilho(f.idLi),
          );
        }
        await semearProduto(RETIDO, { precos: {} }, linkFilho(ID_RETIDO));

        const loja = lojaPrecoReconcileLi({
          linhas: FILHOS.flatMap((f) =>
            f.loja === null ? [] : [[f.idLi, linhaPrecoLi(f.idLi, { cheio: f.loja })] as const],
          ),
        });
        loja.porId.set(ID_NAO_ENCONTRADO, 'nao-encontrado');
        loja.porId.set(ID_SEM_RESPOSTA, 'sem-resposta');
        // The FIRST call is throttled: the read pauses, and the answered call comes in a later slice.
        loja.proximas.push(429);
        // The credential each request carried (read by the context loader from the server), and
        // each answer's status, in request order.
        const autorizacoes: (string | null)[] = [];
        const status: number[] = [];
        const fetchDaLoja: typeof globalThis.fetch = async (entrada, init) => {
          autorizacoes.push(new Headers(init?.headers).get('authorization'));
          const resposta = await loja.fetch(entrada, init);
          status.push(resposta.status);
          return resposta;
        };
        /** The ids of the ANSWERED requests among the first `ate`, in order. */
        const respondidos = (ate = loja.requisicoes.length): number[] =>
          loja
            .pedidos()
            .slice(0, ate)
            .flatMap((ids, i) => (status[i] === 200 ? ids : []));

        const relogio = { agora: AGORA_RECONCILE_MS };
        let leuBaldes = false;
        const dbDaCadeia = firestoreComRelogio(db(), relogio, 12_000, () => {
          leuBaldes = true;
        });
        const log = loggerGravador();
        const chamadas = gravadorDeLog();
        const entregas = agendadorGravador();
        const fatias: FatiaObservadaLi[] = [];
        const ambiente: DepsReconcileEstoqueLi['ambiente'] = {
          [VALVULA_ENV_LI.estoque]: MODO_LI.off,
          [VALVULA_ENV_LI.preco]: MODO_LI.dryRun,
          [CHAMADAS_ENV_LI]: MODO_LI.on,
        };
        let seq = 0;
        for (let n = 0; ; n += 1) {
          if (n >= 80) throw new Error('a cadeia do reconcile não terminou em 80 fatias');
          leuBaldes = false;
          const r = await despacharReconcileEstoqueLi(
            dbDaCadeia,
            { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN, seq },
            {
              ambiente,
              agoraMs: () => relogio.agora,
              inicioMs: relogio.agora,
              tentativa: 0,
              idTarefa: null,
              // The pacer's sleep moves the world's clock FAR past its 2 s, so a slice that made a
              // call has no room for another unit: the read spans slices.
              esperar: () => {
                relogio.agora += 50_000;
                return Promise.resolve();
              },
              increment: (by) => FieldValue.increment(by),
              agendador: () => entregas.agendador,
              agendadorEstoque: () => {
                throw new TypeError('reconcilePrecoLeitura.tasks: nenhum envio de estoque');
              },
              logger: log.logger,
              escrever: chamadas.escrever,
              fetch: fetchDaLoja,
              lerPrecosPorIdLi,
              tamanhoPaginaCaminhada: 3,
            },
          );
          const raiz = (await db().doc(RAIZ_PRECO_PATH).get()).data();
          fatias.push({
            resultado: r,
            requisicoesAte: loja.requisicoes.length,
            cursor: raiz?.reconcilePreco ?? null,
            carimbos: await carimbosDosBaldes(),
            leuBaldes,
          });
          if (r.kind !== 'continua') break;
          seq = r.seq;
          relogio.agora += 2_000;
        }

        expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
        expect(entregas.enfileirados.map((e) => e.seq)).toEqual(
          fatias.flatMap((f) => (f.resultado.kind === 'continua' ? [f.resultado.seq] : [])),
        );
        const run = (await db().doc(RUN_PATH).get()).data();
        // Nothing else in the emulator is a conta of this run — else every counter below misleads.
        expect(run?.contas, 'outra conta com depósito ficou no emulador').toEqual([CONTA]);
        expect(run).toMatchObject({
          execucaoId: RUN,
          fase: FASE_RECONCILE_ESTOQUE_LI.fim,
          emExecucaoAteMs: 0,
        });

        // ONLY exact by-id paths, in bucket then numeric order — never the held child, never the
        // store parent: the throttled batch, then the SAME batch again, answered; each id answered
        // once across the run.
        expect(loja.recusadas()).toBe(0);
        expect(loja.requisicoes.every((q) => q.metodo === 'GET' && q.consulta === '')).toBe(true);
        expect(loja.pedidos()).toEqual([ORDEM_ESPERADA, ORDEM_ESPERADA]);
        expect(status).toEqual([429, 200]);
        expect(respondidos()).toEqual(ORDEM_ESPERADA);
        // The pause: the slice that met the 429 handed off 60 s later, every other one 2 s later.
        const iPausa = fatias.findIndex((f) => f.requisicoesAte === 1);
        expect(fatias[iPausa]?.resultado).toMatchObject({
          kind: 'continua',
          fasePreco: FASE_RECONCILE_PRECO_LI.liPreco,
        });
        expect(entregas.enfileirados.map((e) => e.atrasoS)).toEqual(
          entregas.enfileirados.map((_, i) =>
            i === iPausa ? ATRASO_PAUSA_429_IMPORTACAO_LI_S : ATRASO_CONTINUACAO_IMPORTACAO_LI_S,
          ),
        );
        // The REAL context read the conta and the credential on the server: every request carried
        // the seeded credential, and the call lines are the store read's.
        expect(autorizacoes).toEqual(loja.requisicoes.map(() => `Basic ${TOKEN_A}`));
        const linhasDeChamada = chamadas.linhas.filter((l) => l.campos.evento === 'chamada');
        expect(linhasDeChamada).toHaveLength(loja.requisicoes.length);
        for (const l of linhasDeChamada) {
          expect(l.campos).toMatchObject({ conta: CONTA, fluxo: FLUXO_RECONCILE_PRECO_LI });
        }
        expect(chamadas.linhas.some((l) => l.campos.evento === 'chamada-bloqueada')).toBe(false);

        // The read spans slices, and between two of them the SERVER holds this run's cursor at
        // the last id ANSWERED so far (a paused batch moves nothing, its size neither). The slices
        // after the answered call read that cursor and re-ask nothing: the two requests above are
        // the store's whole traffic.
        const dentro = fatias.filter(
          (f) =>
            f.resultado.kind === 'continua' &&
            f.resultado.fasePreco === FASE_RECONCILE_PRECO_LI.liPreco,
        );
        expect(dentro.length).toBeGreaterThan(0);
        let comCursorAposUmaChamada = 0;
        for (const f of dentro) {
          const ultimo = respondidos(f.requisicoesAte).at(-1);
          // A slice whose budget ended before the read's first unit stored no cursor yet.
          if (ultimo === undefined && f.cursor === null) continue;
          expect(f.cursor).toMatchObject({
            execucaoId: RUN,
            lote: 100,
            iniciadoEmMs: expect.any(Number) as unknown,
            ...(ultimo === undefined
              ? { balde: 0, apos: null }
              : {
                  balde: Number(baldeSnapshotEstoqueLi(String(ultimo))),
                  apos: String(ultimo),
                }),
          });
          if (ultimo !== undefined) comCursorAposUmaChamada += 1;
        }
        expect(comCursorAposUmaChamada).toBeGreaterThan(0);

        // The store read writes NO bucket: a slice that STARTS inside the read leaves every
        // bucket's stamp as the slice before it left it — down to the end, the price end included.
        const comecamNaLeitura = fatias.flatMap((f, i) => {
          const antes = fatias[i - 1];
          return antes !== undefined &&
            antes.resultado.kind === 'continua' &&
            antes.resultado.fasePreco === FASE_RECONCILE_PRECO_LI.liPreco
            ? [{ antes, f }]
            : [];
        });
        expect(comecamNaLeitura.length).toBeGreaterThan(0);
        // Anti-vacuity: the answered call ran in one of them (it follows the pause), and one of
        // them READ buckets from the server (the read-only loads).
        expect(comecamNaLeitura.some(({ f }) => f.requisicoesAte === 2)).toBe(true);
        expect(fatias.findIndex((f) => f.requisicoesAte === 2)).toBeGreaterThan(iPausa);
        expect(comecamNaLeitura.some(({ f }) => f.leuBaldes)).toBe(true);
        for (const { antes, f } of comecamNaLeitura) expect(f.carimbos).toEqual(antes.carimbos);
        const primeira = comecamNaLeitura[0];
        expect(fatias.at(-1)?.carimbos).toEqual(primeira?.antes.carimbos);
        expect(Object.values(primeira?.antes.carimbos ?? {}).every((c) => c !== null)).toBe(true);
        // What the buckets hold is the walk's: the parent and the held child are never asked.
        const entrada = async (idLi: number) => {
          const id = baldeSnapshotEstoqueLi(String(idLi)) ?? '';
          const d = (await db().doc(`${RAIZ_PRECO_PATH}/snapshot/${id}`).get()).data();
          return (d?.e as Record<string, unknown> | undefined)?.[String(idLi)];
        };
        expect(await entrada(ID_PAI)).toEqual({ p: PAI, f: FLAG_ENTRADA_PRECO_LI.pai });
        expect(await entrada(ID_RETIDO)).toMatchObject({ p: RETIDO, a: { r: expect.any(String) } });
        expect(await entrada(ID_CANDIDATO)).toMatchObject({ a: { c: 3333, q: null } });

        // The end, from the server: the read FINISHED, its counters, the one candidate, the cursor
        // cleared.
        const raiz = (await db().doc(RAIZ_PRECO_PATH).get()).data();
        expect(raiz).toHaveProperty('reconcilePreco', null);
        const contadores = raiz?.ultimoReconcilePreco?.contadores as Record<string, number>;
        expect(contadores).toMatchObject({
          [C.leituraCompleta]: 1,
          [C.leituraEncerrada]: 1,
          [C.pedidos]: FILHOS.length,
          [C.avaliados]: 4,
          [C.refletidos]: 2,
          [C.candidatos]: 1,
          [C.naoBaixados]: 1,
          [C.naoEncontrados]: 1,
          [C.semResposta]: 1,
          [C.chamadasPreco]: loja.requisicoes.length,
          [C.pausas429]: 1,
        });
        for (const nome of [
          C.baixadosNoErp,
          C.candidatosDescartados,
          C.idsPulados,
          C.metadesDeLote,
          C.leituraSuspeita,
          C.leituraInterrompida,
          C.raizCheia,
          C.semAlvo,
          C.baldesDeOutraExecucao,
        ]) {
          expect(contadores[nome] ?? 0, nome).toBe(0);
        }
        // The one candidate (its line below) was consumed by the dry-run queue start (PR 13-f3):
        // nothing to enqueue, the list emptied — and no bucket written, no slot touched (above,
        // below).
        expect(contadores).toMatchObject({ filaIniciada: 1 });
        expect(raiz?.execucaoPreco?.candidatos).toEqual([]);
        expect(raiz?.execucaoPreco?.amostras?.[MOTIVO_AMOSTRA_PRECO_LI.naoBaixado]).toEqual([
          FILHOS.find((f) => f.idLi === ID_NAO_BAIXADO)?.produtoId,
        ]);

        // The lines: the finished read once, the one difference, the ids that did not read.
        const da = (trecho: string) =>
          log.linhas.filter((l) => l.msg.includes(trecho) && l.meta.contaId === CONTA);
        expect(da('leitura de preços da conta concluída')).toHaveLength(1);
        expect(da('diferença de preço na loja').map((l) => l.meta)).toEqual([
          expect.objectContaining({
            idLi: String(ID_CANDIDATO),
            produtoId: FILHOS.find((f) => f.idLi === ID_CANDIDATO)?.produtoId,
            d: 3333 - 3000,
            h: expect.any(String) as unknown,
          }),
        ]);
        expect(da('ids não lidos na resposta').map((l) => l.meta)).toEqual([
          expect.objectContaining({
            naoEncontrados: [String(ID_NAO_ENCONTRADO)],
            semResposta: [String(ID_SEM_RESPOSTA)],
          }),
        ]);
        expect(log.linhas.some((l) => l.meta.motivo === 'leitor-ausente')).toBe(false);
        // Under `dry-run` no aviso is read or written: ONE INFO line for the refused lowering.
        for (const chave of chavesDosAvisos()) {
          expect((await db().collection('avisos').doc(chave).get()).exists, chave).toBe(false);
        }
        expect(
          da('achado de preço da conta (sem aviso)')
            .filter((l) => l.meta.tipo === TIPO_AVISO.lojaIntegradaPrecoNaoBaixado)
            .map((l) => l.meta),
        ).toEqual([expect.objectContaining({ produtos: 1 })]);
        expect(log.linhas.filter((l) => l.nivel === 'error')).toEqual([]);
        // Nothing was enqueued but the chain's own hand-offs, and the price slot is untouched.
        expect((await db().doc(SLOT_PRECO_PATH).get()).exists).toBe(false);
      },
    );
  },
);

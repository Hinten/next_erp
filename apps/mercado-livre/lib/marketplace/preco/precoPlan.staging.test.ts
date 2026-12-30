/**
 * What the price job reads to plan its anchors, on the real staging Firestore
 * (Enterprise) — a guard over the plans measured on 2026-12-30.
 *
 * The anchors query is `paiId == null` + `integracoesComProduto array-contains
 * <conta>`, ordered by document id (`consultaDeAncoras`). Two facts measured
 * here decide how the job uses it:
 *
 *  - ⚠️ NO plan of it stops at its limit. The planner fetches and sorts every
 *    document its bounds leave, then applies the limit. A page bounded only by
 *    its cursor fetched every anchor of the conta after the cursor (and, on an
 *    index set without the `CONTAINS` index, every ROOT produto of any channel
 *    after it): a job of N anchors in pages of P fetched N² / (2 × P) documents
 *    or more.
 *  - A page given BOTH ends of its id range fetches the range.
 *
 * So the job reads the page boundaries once (`lerMarcosDoPlano`) and then reads
 * each page as a closed range. This suite pins both reads:
 *
 *  1. THE BOUNDARIES READ scans one index entry per anchor of the conta and
 *     fetches one document per anchor — no entry of another conta, no variation
 *     child, no document without the conta.
 *  2. A PAGE WITH BOTH ENDS scans and fetches its own anchors only.
 *
 * Both ceilings are the anchors the read returns plus one. They hold only on
 * `produtos(paiId ASC, integracoesComProduto CONTAINS, __name__ ASC)`: on the
 * ASC twin alone the boundaries read scans the entry of every root produto, and
 * a page with both ends fetches the neighbours inside its id range too. A red
 * here therefore also means that index is not READY on staging. The seed makes
 * each of those plans read provably past its ceiling.
 *
 * It also reports — without judging it — what a page bounded only by its cursor
 * reads today: the day that line shows a page that stops at its limit, the
 * boundaries are no longer needed.
 *
 * (Index entries are billed by BYTES: a plan's read units were `documents +
 * ceil(index bytes / 4 KiB)` on every plan measured.)
 *
 * Mock data only, under a per-run `e2e-` prefix, removed in `afterAll`; a
 * crashed run's leftovers are reclaimed by a later run.
 */
import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteDocumentSubtree } from '@delfrance/data/admin';
import { produtoCollection } from '@delfrance/data/admin/collections';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { contadoresDoCabecalho } from '@/lib/firebase/explainPlan.mjs';
import { STAGING } from '@/vitest.staging.setup';
import {
  consultaDeAncoras,
  consultaDeAncorasSemProjecao,
  consultaDeTodasAsAncorasSemProjecao,
  lerMarcosDoPlano,
} from './precoPlan';

/* --------------------------------- the seed -------------------------------- */

/** Every id this suite writes starts with this. */
const PREFIXO_DA_SUITE = 'e2e-mlpreco-';
/** This run's prefix: `e2e-mlpreco-<8 hex>`. */
const RUN = `${PREFIXO_DA_SUITE}${randomBytes(4).toString('hex')}`;
/** The conta whose pages are measured. No `integracao` document exists for it. */
const X = `${RUN}-x`;
/** The neighbours' conta. */
const VIZINHA = `${RUN}-w`;
/**
 * Carried by EVERY root produto this suite seeds, in every run: the handle the
 * stale sweep finds a crashed run's roots by, through the very query under test.
 */
const MARCA_DA_SUITE = `${PREFIXO_DA_SUITE}suite`;
/**
 * `paiId` of EVERY variation child this suite seeds, in every run — a parent
 * that is never created, and the handle the stale sweep finds the children by.
 */
const PAI_DA_SUITE = `${PREFIXO_DA_SUITE}pai`;
/** A leftover older than this is a crashed run's, never a live one's. */
const IDADE_SOBRA_MS = 2 * 60 * 60 * 1000;
const LIMITE_DE_SOBRAS = 200;

/** The page size here — small, so the seed holds several pages. */
const PAGINA = 3;
/** X's anchors: three pages. */
const ANCORAS_DE_X = 3 * PAGINA;
/** Neighbours seeded per anchor of X, sorted just BEFORE it by id. */
const VIZINHOS_POR_ANCORA = 1;
/** Variation children carrying X: what a scan not bounded on `paiId` also walks. */
const FILHOS_DE_X = 6;
/**
 * Subtree deletes run this many at a time. One at a time, 27 produtos did not
 * finish inside the 120 s hook limit on staging (2026-12-30): each walk lists
 * the subcollections the deployed triggers wrote.
 */
const APAGAR_EM_PARALELO = 9;
/**
 * The cleanup hook's own limit, above the config's 120 s. ⚠️ It counts in the
 * CI job's time budget (`timeout-minutes` of `ML staging Enterprise queries`,
 * derived in vitest.staging.config.ts): raise it, or add a case, and re-check.
 */
const LIMITE_DA_LIMPEZA_MS = 240_000;

const id = (i: number) => `${RUN}-${String(i).padStart(3, '0')}`;
/**
 * The ROOT produtos, ids in key order: n, X, n, X, … — so a walk in id order
 * that tests the conta on each row passes {@link VIZINHOS_POR_ANCORA} neighbour
 * per anchor.
 */
const SEMENTE = Array.from({ length: ANCORAS_DE_X * (VIZINHOS_POR_ANCORA + 1) }, (_, i) => ({
  id: id(i),
  conta: i % (VIZINHOS_POR_ANCORA + 1) === VIZINHOS_POR_ANCORA ? X : VIZINHA,
}));
const IDS_DE_X = SEMENTE.filter((s) => s.conta === X).map((s) => s.id);
const IDS_DOS_FILHOS = Array.from({ length: FILHOS_DE_X }, (_, i) => `${RUN}-f${i}`);
const TODOS_OS_IDS = [...SEMENTE.map((s) => s.id), ...IDS_DOS_FILHOS];

/* ------------------------------- the ceilings ------------------------------ */

/**
 * Entries or documents a read may touch beyond the anchors it returns: a seeking
 * scan read one entry past its range on the plans measured.
 */
const FOLGA = 1;
/** (1) The boundaries read: every anchor of X, once. */
const TETO_DOS_MARCOS = ANCORAS_DE_X + FOLGA;
/** (2) A page with both ends: its own anchors. */
const TETO_DA_PAGINA = PAGINA + FOLGA;
/** The boundaries the job must get for X: the last anchor of each full page. */
const MARCOS_DE_X = IDS_DE_X.filter((_, i) => (i + 1) % PAGINA === 0);
/** The page judged: X's SECOND one, between its first two boundaries. */
const DEPOIS_DE = MARCOS_DE_X[0]!;
const ATE = MARCOS_DE_X[1]!;
/** Root produtos seeded inside that id range, of BOTH contas. */
const RAIZES_NA_FAIXA = SEMENTE.filter((s) => s.id > DEPOIS_DE && s.id <= ATE).length;
/** X's anchors after that cursor: what the page fetches without its upper end. */
const ANCORAS_DEPOIS_DO_CURSOR = IDS_DE_X.filter((produtoId) => produtoId > DEPOIS_DE).length;

function relatar(linha: string): void {
  process.stdout.write(`${linha}\n`);
}

/**
 * Explain-analyze the PROXY of a classic query: the SDK's own pipeline
 * translation (`createFrom`) of the production builder's PROJECTION-LESS half —
 * never a hand-built pipeline, so the predicate, order, page size and cursor
 * judged are the ones production runs (Enterprise refuses a classic explain).
 * Returns the id of every row and the printed plan; `null` when the execution
 * carried none.
 */
async function explainProxy(
  db: Firestore,
  rotulo: string,
  consulta: FirebaseFirestore.Query,
): Promise<{ ids: string[]; plano: string | null }> {
  const snap = await db
    .pipeline()
    .createFrom(consulta)
    .execute({ explainOptions: { mode: 'analyze', outputFormat: 'text' } });
  const plano = snap.explainStats?.text ?? '';
  relatar(
    `\n----- anchors, ${rotulo} — PROXY plan (createFrom of the page query, no select) -----\n` +
      (plano.trim() === '' ? '(no plan text)' : plano),
  );
  return {
    ids: snap.results.map((r) => r.ref?.id ?? '(no ref)'),
    plano: plano.trim() === '' ? null : plano,
  };
}

async function semear(db: Firestore): Promise<void> {
  const writer = db.bulkWriter();
  // RAW, through the handle's `docRef`: only the fields the query reads. `nome`
  // is the id, so it carries the `e2e-` prefix too: the web e2e lanes' stale
  // sweep finds leaked produtos by their `nome`.
  for (const { id: produtoId, conta } of SEMENTE) {
    void writer.set(produtoCollection.docRef(db, {}, produtoId), {
      nome: produtoId,
      paiId: null,
      publicado: false,
      precos: {},
      integracoesComProduto: [conta, MARCA_DA_SUITE],
    });
  }
  for (const produtoId of IDS_DOS_FILHOS) {
    void writer.set(produtoCollection.docRef(db, {}, produtoId), {
      nome: produtoId,
      paiId: PAI_DA_SUITE,
      publicado: false,
      precos: {},
      // The conta under test: only `paiId` keeps a child out of X's pages.
      integracoesComProduto: [X],
    });
  }
  await writer.close();
}

async function apagar(db: Firestore, ids: readonly string[]): Promise<void> {
  const writer = db.bulkWriter();
  try {
    for (let i = 0; i < ids.length; i += APAGAR_EM_PARALELO) {
      await Promise.all(
        ids.slice(i, i + APAGAR_EM_PARALELO).map((produtoId) =>
          // The subtree: a deployed trigger may have written history rows under it.
          deleteDocumentSubtree(db, produtoCollection.docRef(db, {}, produtoId), { writer }),
        ),
      );
    }
  } finally {
    await writer.close();
  }
}

async function sobrasDaRodada(db: Firestore): Promise<string[]> {
  const porProduto = await Promise.all(
    TODOS_OS_IDS.map(async (produtoId) => {
      const restos: string[] = [];
      const ref = produtoCollection.docRef(db, {}, produtoId);
      if ((await ref.get()).exists) restos.push(ref.path);
      for (const col of await ref.listCollections()) {
        if (!(await col.select().limit(1).get()).empty) restos.push(`${col.path}/…`);
      }
      return restos;
    }),
  );
  return porProduto.flat();
}

/**
 * Reclaim what a crashed run left: every suite produto older than two hours —
 * the roots through their marker, the children through their `paiId`.
 * Returns how many it deleted, and how many younger ones of OTHER runs it saw
 * and left alone (a run in progress, or a leak not yet old enough).
 */
async function varrerSobrasAntigas(db: Firestore): Promise<{ apagados: number; vistos: number }> {
  const raizes = await consultaDeAncorasSemProjecao(db, {
    integracaoId: MARCA_DA_SUITE,
    pageLimit: LIMITE_DE_SOBRAS,
    afterAnchorId: null,
    ateAnchorId: null,
  })
    .select()
    .get();
  const filhos = await produtoCollection
    .ref(db, {})
    .where('paiId', '==', PAI_DA_SUITE)
    .select()
    .limit(LIMITE_DE_SOBRAS)
    .get();
  const limite = Date.now() - IDADE_SOBRA_MS;
  // Only an id of this suite: the marker on any other produto would be a bug
  // somewhere, never a reason to delete a real produto on a shared project.
  const daSuite = [...raizes.docs, ...filhos.docs].filter((d) => d.id.startsWith(PREFIXO_DA_SUITE));
  const velhos = daSuite.filter((d) => d.createTime.toMillis() < limite).map((d) => d.id);
  await apagar(db, velhos);
  return { apagados: velhos.length, vistos: daSuite.length - velhos.length };
}

/* ---------------------------------- suite ---------------------------------- */

describe.skipIf(!STAGING)('the price job’s anchors page on the real staging Firestore', () => {
  let db: Firestore;

  beforeAll(async () => {
    db = getAdminFirestore();
    const { apagados, vistos } = await varrerSobrasAntigas(db);
    relatar(
      `[staging] stale sweep under ${PREFIXO_DA_SUITE}: reclaimed ${apagados}, left ${vistos} ` +
        'younger produto(s) of other runs',
    );
    await semear(db);
    relatar(
      `[staging] run ${RUN} seeded ${SEMENTE.length} root produtos (${ANCORAS_DE_X} of X) and ` +
        `${FILHOS_DE_X} variation children of X`,
    );
    // POSITIVE existence: a mis-targeted database would make an empty page pass.
    expect((await produtoCollection.docRef(db, {}, IDS_DE_X[0]!).get()).exists).toBe(true);
    expect((await produtoCollection.docRef(db, {}, IDS_DOS_FILHOS[0]!).get()).exists).toBe(true);
  });

  afterAll(async () => {
    if (db == null) return;
    await apagar(db, TODOS_OS_IDS);
    let restos = await sobrasDaRodada(db);
    if (restos.length > 0) {
      // A deployed trigger can still be landing (a late history row); one more pass.
      await new Promise((r) => setTimeout(r, 3_000));
      await apagar(db, TODOS_OS_IDS);
      restos = await sobrasDaRodada(db);
    }
    expect(restos, `staging cleanup left documents behind under ${RUN}`).toEqual([]);
  }, LIMITE_DA_LIMPEZA_MS);

  /** One judged read: its plan's two scan counters, `null` when the plan omits one. */
  interface Leitura {
    rotulo: string;
    indice: number | null;
    documentos: number | null;
  }

  /**
   * Explain a projection-less query through the proxy, check it returns exactly
   * `esperado`, and report its counters.
   */
  async function medir(
    rotulo: string,
    consulta: FirebaseFirestore.Query,
    esperado: readonly string[],
  ): Promise<Leitura> {
    const { plano, ids } = await explainProxy(db, rotulo, consulta);
    expect(plano, `${rotulo}: the proxy returned no plan text`).not.toBeNull();
    expect(ids, `${rotulo}: the proxy read different anchors than production`).toEqual(esperado);
    const contadores = contadoresDoCabecalho(plano!);
    const indice = contadores['index row scanned'] ?? null;
    const documentos = contadores['entity row scanned'] ?? null;
    relatar(
      `[staging] anchors, ${rotulo}: index rows scanned ${indice ?? '?'}, entity rows scanned ` +
        `${documentos ?? '?'}, read units ${contadores['read units'] ?? '?'}`,
    );
    return { rotulo, indice, documentos };
  }

  /** Why a read is over its ceiling — empty when it is inside it. */
  function julgar({ rotulo, indice, documentos }: Leitura, teto: number): string[] {
    const motivos: string[] = [];
    // No counter is no proof: a plan that omits one must not pass on it.
    if (indice == null) motivos.push(`${rotulo} — NO_INDEX_COUNTER`);
    else if (indice > teto) motivos.push(`${rotulo} — INDEX_ROWS ${indice} > ${teto}`);
    if (documentos == null) motivos.push(`${rotulo} — NO_DOCUMENT_COUNTER`);
    else if (documentos > teto) motivos.push(`${rotulo} — DOCUMENTS ${documentos} > ${teto}`);
    return motivos;
  }

  it('the boundaries, then one closed range per boundary, read every anchor of the conta exactly once', async () => {
    const marcos = await lerMarcosDoPlano(db, { integracaoId: X, pageLimit: PAGINA });
    // The last anchor of each full page — no neighbour's id, no child's.
    expect(marcos).toEqual(MARCOS_DE_X);

    // The walk the job does, on the production query (projection included).
    const lidos: string[] = [];
    let cursor: string | null = null;
    for (const ate of [...marcos, null]) {
      const pagina = await consultaDeAncoras(db, {
        integracaoId: X,
        pageLimit: PAGINA,
        afterAnchorId: cursor,
        ateAnchorId: ate,
      }).get();
      lidos.push(...pagina.docs.map((d) => d.id));
      cursor = ate;
    }
    // `endAt` is inclusive and `startAfter` exclusive on the real SDK: a boundary
    // anchor is read by its own range and by no other. The tail here is empty.
    expect(lidos).toEqual(IDS_DE_X);
  });

  it('PLAN — the boundaries read and a page with both ends touch only their own anchors', async () => {
    // Anti-vacuity: a ceiling at or above what a failing plan reads proves nothing.
    expect(
      TETO_DOS_MARCOS,
      '(1) a scan not bounded on the conta reads every seeded root, and one not bounded on ' +
        'paiId reads the children too — seed more of both than the ceiling',
    ).toBeLessThan(Math.min(SEMENTE.length, ANCORAS_DE_X + FILHOS_DE_X));
    expect(
      TETO_DA_PAGINA,
      '(2) a page that ignores its upper end fetches every anchor after its cursor, and one ' +
        'that tests the conta on the document fetches every root in its range — both must be ' +
        'past the ceiling',
    ).toBeLessThan(Math.min(ANCORAS_DEPOIS_DO_CURSOR, RAIZES_NA_FAIXA));

    const marcos = await medir(
      'boundaries read',
      consultaDeTodasAsAncorasSemProjecao(db, X),
      IDS_DE_X,
    );
    const faixa = {
      integracaoId: X,
      pageLimit: PAGINA,
      afterAnchorId: DEPOIS_DE,
      ateAnchorId: ATE,
    };
    // The production page first: the proxy must read the same anchors.
    const producao = (await consultaDeAncoras(db, faixa).get()).docs.map((d) => d.id);
    expect(producao, 'the production query’s page with both ends').toEqual(
      IDS_DE_X.slice(PAGINA, 2 * PAGINA),
    );
    const pagina = await medir(
      'page with both ends',
      consultaDeAncorasSemProjecao(db, faixa),
      producao,
    );

    expect(
      [...julgar(marcos, TETO_DOS_MARCOS), ...julgar(pagina, TETO_DA_PAGINA)],
      'a read of the price job’s anchors touches more than its own anchors — is ' +
        'produtos(paiId, integracoesComProduto CONTAINS, __name__) READY? Read the plans ' +
        'printed above before raising a ceiling',
    ).toEqual([]);
  });

  it('REPORT — what a page bounded only by its cursor reads (the reason for the boundaries)', async () => {
    // Not judged: whether this page stops at its limit is Firestore's planner's
    // business. It read 6 documents for a page of 3 on 2026-12-30 (every anchor
    // of the conta after the cursor). If it ever reads 3, the boundaries can go.
    const soCursor = await medir(
      'page with a cursor only',
      consultaDeAncorasSemProjecao(db, {
        integracaoId: X,
        pageLimit: PAGINA,
        afterAnchorId: DEPOIS_DE,
        ateAnchorId: null,
      }),
      IDS_DE_X.slice(PAGINA, 2 * PAGINA),
    );
    relatar(
      `[staging] anchors, page with a cursor only: fetched ${soCursor.documentos ?? '?'} ` +
        `document(s) for a page of ${PAGINA}; ${ANCORAS_DEPOIS_DO_CURSOR} anchors of the conta ` +
        'sit after its cursor',
    );
  });
});

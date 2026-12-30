/**
 * What ONE page of the price job's anchors query reads, on the real staging
 * Firestore (Enterprise) — a guard over the plan measured on 2026-12-30.
 *
 * The query is `paiId == null` + `integracoesComProduto array-contains <conta>`,
 * ordered by document id, in pages of 25 (`consultaDeAncoras`; Shopee's
 * `lerPaginaDeFamiliasDePreco` has the same shape). What the planner does with
 * it today, and what this suite pins:
 *
 *  1. It bounds the index on `paiId [null]` ONLY. The conta is a filter applied
 *     to each index entry, so every page scans the entry of every ROOT produto
 *     of the project — never a variation child's.
 *  2. The conta is tested on the INDEX ENTRY, before any document is fetched:
 *     no page reads the document of a produto that lacks the conta.
 *  3. ⚠️ NO page stops at its limit. Both indexes that serve the query order
 *     the root entries by the ARRAY VALUE before the key, so key order has to
 *     be sorted: every page fetches the document of EVERY anchor of the conta
 *     after its cursor, sorts them, and returns the first few. With 9 anchors
 *     in pages of 3, the first page fetched 9 documents and the second 6.
 *
 * (1) is cheap: index entries are billed by BYTES — a plan's read units were
 * `documents + ceil(index bytes / 4 KiB)` on every plan measured (50 entries +
 * 9 documents = 11 units).
 *
 * (3) is the expensive part, and it is OPEN: a job of N anchors in pages of P
 * fetches about N² / (2 × P) documents, where reading each anchor once would be
 * N. The fix is not decided — an index with the array as `CONTAINS` (the scan
 * would then be bounded on the conta and already in key order; #705 saw the
 * planner prefer the ASC form with both declared, so it has to be measured),
 * or reading the conta's anchors once per job. Until one lands, this suite pins
 * (3) as the CEILING: it reds if a page starts to fetch more than the anchors
 * left after its cursor. When a fix lands, lower the two document ceilings to
 * the page size.
 *
 * What the ceilings rule out today: a scan that also walks the variation
 * children (several per root produto), and a page that fetches the document of
 * a produto without the conta. The seed makes each of those plans read provably
 * past its ceiling.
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
import { consultaDeAncoras, consultaDeAncorasSemProjecao } from './precoPlan';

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
/** The cleanup hook's own limit, above the config's 120 s. */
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
 * (1) Index entries a page may scan beyond the project's root produtos: the
 * seeking page scanned one more than the root count on both measured runs, and
 * another lane may create a root produto between the count and the plan.
 */
const FOLGA_DE_RAIZES = 3;
/** (2)+(3) Documents the page WITHOUT a cursor may fetch: every anchor of X. */
const DOCUMENTOS_DA_PRIMEIRA_PAGINA = ANCORAS_DE_X;
/** The cursor of the second page judged: the last anchor of X's FIRST page. */
const CURSOR = IDS_DE_X[PAGINA - 1]!;
/** (2)+(3) Documents a page with that cursor may fetch: X's anchors after it. */
const DOCUMENTOS_DA_PAGINA_COM_CURSOR = ANCORAS_DE_X - PAGINA;
/**
 * Root produtos seeded after that cursor, of BOTH contas: the fewest documents
 * a page with it fetches when the conta is tested on the document, not on the
 * index entry.
 */
const RAIZES_DEPOIS_DO_CURSOR = SEMENTE.filter((s) => s.id > CURSOR).length;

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

/** How many ROOT produtos the project holds right now (an aggregation, no documents). */
async function contarRaizes(db: Firestore): Promise<number> {
  const snap = await produtoCollection.ref(db, {}).where('paiId', '==', null).count().get();
  return snap.data().count;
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

  it('PLAN — a page of anchors scans root produtos only, and fetches only documents of its conta', async () => {
    // Anti-vacuity: a ceiling at or above what a failing plan reads proves nothing.
    expect(
      FOLGA_DE_RAIZES,
      '(1) a scan not bounded on paiId must read past the root count by more than the slack — ' +
        'seed more children than the slack',
    ).toBeLessThan(FILHOS_DE_X);
    expect(
      DOCUMENTOS_DA_PRIMEIRA_PAGINA,
      '(2) a plan that fetches root documents before testing the conta must read past the ' +
        'first-page ceiling — seed more neighbours',
    ).toBeLessThan(SEMENTE.length);
    expect(
      DOCUMENTOS_DA_PAGINA_COM_CURSOR,
      '(2) with a cursor too, a plan that fetches root documents before testing the conta must ' +
        'read past the ceiling — re-derive it after changing the seed',
    ).toBeLessThan(RAIZES_DEPOIS_DO_CURSOR);

    const raizesAntes = await contarRaizes(db);

    const lerPagina = async (
      rotulo: string,
      afterAnchorId: string | null,
      esperado: readonly string[],
    ): Promise<{ rotulo: string; indice: number | null; documentos: number | null }> => {
      const pagina = { integracaoId: X, pageLimit: PAGINA, afterAnchorId };
      // The production query's own page, derived from the seed: X's anchors in
      // id order — no neighbour, and no variation child although each carries X.
      const producao = (await consultaDeAncoras(db, pagina).get()).docs.map((d) => d.id);
      expect(producao, `the production query’s ${rotulo}`).toEqual(esperado);

      // Its plan, through the proxy of the SAME page minus the projection.
      const { plano, ids } = await explainProxy(
        db,
        rotulo,
        consultaDeAncorasSemProjecao(db, pagina),
      );
      expect(plano, `${rotulo}: the proxy returned no plan text`).not.toBeNull();
      expect(ids, `${rotulo}: the proxy read a different page than production`).toEqual(producao);

      const contadores = contadoresDoCabecalho(plano!);
      const indice = contadores['index row scanned'] ?? null;
      const documentos = contadores['entity row scanned'] ?? null;
      relatar(
        `[staging] anchors, ${rotulo}: index rows scanned ${indice ?? '?'}, entity rows scanned ` +
          `${documentos ?? '?'}, read units ${contadores['read units'] ?? '?'}`,
      );
      return { rotulo, indice, documentos };
    };

    const primeira = await lerPagina('first page', null, IDS_DE_X.slice(0, PAGINA));
    const comCursor = await lerPagina('second page', CURSOR, IDS_DE_X.slice(PAGINA, 2 * PAGINA));

    // The larger count: a root created or deleted by another lane meanwhile
    // moves the ceiling by one, never the verdict (the slack covers it).
    const raizes = Math.max(raizesAntes, await contarRaizes(db));
    const tetoDoIndice = raizes + FOLGA_DE_RAIZES;
    relatar(
      `[staging] anchors: ${raizes} root produtos — index ceiling ${tetoDoIndice}; a scan that ` +
        `also walks the seeded children reads at least ${raizes + FILHOS_DE_X}`,
    );

    const motivos: string[] = [];
    const julgar = (
      { rotulo, indice, documentos }: typeof primeira,
      tetoDeDocumentos: number,
    ): void => {
      // No counter is no proof: a plan that omits one must not pass on it.
      if (indice == null) motivos.push(`${rotulo} — NO_INDEX_COUNTER`);
      else if (indice > tetoDoIndice) {
        motivos.push(`${rotulo} — INDEX_ROWS ${indice} > ${tetoDoIndice} (not bounded on paiId)`);
      }
      if (documentos == null) motivos.push(`${rotulo} — NO_DOCUMENT_COUNTER`);
      else if (documentos > tetoDeDocumentos) {
        motivos.push(`${rotulo} — DOCUMENTS ${documentos} > ${tetoDeDocumentos}`);
      }
    };
    julgar(primeira, DOCUMENTOS_DA_PRIMEIRA_PAGINA);
    julgar(comCursor, DOCUMENTOS_DA_PAGINA_COM_CURSOR);

    expect(
      motivos,
      'a page of the anchors query reads more than the plan measured on 2026-12-30 — read the ' +
        'plans printed above before raising a ceiling',
    ).toEqual([]);
  });
});

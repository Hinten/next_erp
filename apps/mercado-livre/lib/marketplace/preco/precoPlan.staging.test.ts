/**
 * What ONE page of the price job's anchors query reads, measured on the real
 * staging Firestore (Enterprise).
 *
 * The question (2026-12-29 cost review): the query is `paiId == null` +
 * `integracoesComProduto array-contains <conta>`, ordered by document id, in
 * pages of 25. It rides `produtos(paiId ASC, integracoesComProduto ASC,
 * __name__ ASC)`. If the planner can only bound that index on `paiId` — the
 * array term a filter on each entry, the id order a sort — then EVERY page
 * reads every root produto of the project, and a job of N anchors reads
 * N / 25 × (all roots). The stock gate (`scripts/check-stock-indexes.mjs`)
 * asserts the `paiId [null]` bound and nothing about the conta, so it cannot
 * tell the two apart.
 *
 * This suite can: it seeds root produtos for a conta of its own, interleaved in
 * id order with as many neighbours that lack the conta, and holds the
 * plan's read counters against a ceiling a page that only reads its own rows
 * stays under and every other plan exceeds.
 *
 * Mock data only, under a per-run `e2e-` prefix, removed in `afterAll`; a
 * crashed run's leftovers are reclaimed by the next run.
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
 * Carried by EVERY produto this suite seeds, in every run: the handle the stale
 * sweep finds a crashed run's leftovers by, through the very query under test.
 */
const MARCA_DA_SUITE = `${PREFIXO_DA_SUITE}suite`;
/** A leftover older than this is a crashed run's, never a live one's. */
const IDADE_SOBRA_MS = 2 * 60 * 60 * 1000;
const LIMITE_DE_SOBRAS = 200;

/** The page size here — small, so the seed holds several pages. */
const PAGINA = 3;
/** X's anchors: three pages. */
const ANCORAS_DE_X = 3 * PAGINA;
/** Neighbours seeded per anchor of X, sorted just BEFORE it by id. */
const VIZINHOS_POR_ANCORA = 1;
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
 * Ids in key order: n, X, n, X, … — so a walk in id order that tests the
 * conta on each row passes {@link VIZINHOS_POR_ANCORA} neighbour per anchor.
 */
const SEMENTE = Array.from({ length: ANCORAS_DE_X * (VIZINHOS_POR_ANCORA + 1) }, (_, i) => ({
  id: id(i),
  conta: i % (VIZINHOS_POR_ANCORA + 1) === VIZINHOS_POR_ANCORA ? X : VIZINHA,
}));
const IDS_DE_X = SEMENTE.filter((s) => s.conta === X).map((s) => s.id);

/**
 * The most rows a page may read, index entries and documents each: its own
 * rows, plus one for a scan that peeks past its limit.
 */
const LEITURA_MAXIMA = PAGINA + 1;
/**
 * The FEWEST rows any other plan reads on this seed, on at least one of the two
 * pages judged:
 *  - a SORT over the conta's entries reads all of them on the first page;
 *  - a walk in id order that tests the conta per row reads the neighbours too;
 *  - a cursor tested per row re-reads every earlier anchor on the last page;
 *  - a range bounded on `paiId` alone reads every seeded produto (and every
 *    real root produto of the project besides).
 */
const PISO_DAS_FALHAS = Math.min(
  ANCORAS_DE_X,
  PAGINA * (VIZINHOS_POR_ANCORA + 1),
  ANCORAS_DE_X - PAGINA,
  SEMENTE.length,
);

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
  for (const { id: produtoId, conta } of SEMENTE) {
    // RAW, through the handle's `docRef`: only the fields the query reads.
    void writer.set(produtoCollection.docRef(db, {}, produtoId), {
      // The id, so the name carries the `e2e-` prefix too: the web e2e lanes'
      // stale sweep finds leaked produtos by their `nome`.
      nome: produtoId,
      paiId: null,
      publicado: false,
      precos: {},
      integracoesComProduto: [conta, MARCA_DA_SUITE],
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
    SEMENTE.map(async ({ id: produtoId }) => {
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
 * Reclaim what a crashed run left: every suite produto older than two hours.
 * Returns how many it deleted, and how many younger ones of OTHER runs it saw
 * and left alone (a run in progress, or a leak not yet old enough).
 */
async function varrerSobrasAntigas(db: Firestore): Promise<{ apagados: number; vistos: number }> {
  const snap = await consultaDeAncorasSemProjecao(db, {
    integracaoId: MARCA_DA_SUITE,
    pageLimit: LIMITE_DE_SOBRAS,
    afterAnchorId: null,
  })
    .select()
    .get();
  const limite = Date.now() - IDADE_SOBRA_MS;
  // Only an id of this suite: the marker on any other produto would be a bug
  // somewhere, never a reason to delete a real produto on a shared project.
  const daSuite = snap.docs.filter((d) => d.id.startsWith(PREFIXO_DA_SUITE));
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
    relatar(`[staging] run ${RUN} seeded ${SEMENTE.length} root produtos (${ANCORAS_DE_X} of X)`);
    // POSITIVE existence: a mis-targeted database would make an empty page pass.
    expect((await produtoCollection.docRef(db, {}, IDS_DE_X[0]!).get()).exists).toBe(true);
  });

  afterAll(async () => {
    if (db == null) return;
    const todos = SEMENTE.map((s) => s.id);
    await apagar(db, todos);
    let restos = await sobrasDaRodada(db);
    if (restos.length > 0) {
      // A deployed trigger can still be landing (a late history row); one more pass.
      await new Promise((r) => setTimeout(r, 3_000));
      await apagar(db, todos);
      restos = await sobrasDaRodada(db);
    }
    expect(restos, `staging cleanup left documents behind under ${RUN}`).toEqual([]);
  }, LIMITE_DA_LIMPEZA_MS);

  it('PLAN — a page of anchors reads its own rows, not the root produtos of every conta', async () => {
    // Anti-vacuity: a ceiling at or above what a failure reads proves nothing.
    expect(
      LEITURA_MAXIMA,
      'the read ceiling must sit below what a sort, a per-row conta test, a per-row cursor or a ' +
        'paiId-only range reads on this seed — re-derive it after changing the seed',
    ).toBeLessThan(PISO_DAS_FALHAS);

    const julgarPagina = async (
      rotulo: string,
      afterAnchorId: string | null,
      esperado: readonly string[],
    ): Promise<string[]> => {
      const pagina = { integracaoId: X, pageLimit: PAGINA, afterAnchorId };
      // The production query's own page, derived from the seed.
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
      const entidades = contadores['entity row scanned'] ?? null;
      relatar(
        `[staging] anchors, ${rotulo}: index rows scanned ${indice ?? '?'}, entity rows scanned ` +
          `${entidades ?? '?'}, read units ${contadores['read units'] ?? '?'} — ceiling ` +
          `${LEITURA_MAXIMA}, a failing plan reads at least ${PISO_DAS_FALHAS}`,
      );

      const motivos: string[] = [];
      // No counter is no proof: a plan that prints neither must not pass.
      if (indice == null && entidades == null) motivos.push(`${rotulo} — NO_READ_COUNTER`);
      if (indice != null && indice > LEITURA_MAXIMA) {
        motivos.push(`${rotulo} — INDEX_ROWS ${indice} > ${LEITURA_MAXIMA}`);
      }
      if (entidades != null && entidades > LEITURA_MAXIMA) {
        motivos.push(`${rotulo} — ENTITY_ROWS ${entidades} > ${LEITURA_MAXIMA}`);
      }
      return motivos;
    };

    // The FIRST page and the LAST: a sort costs most on the first (it reads the
    // conta's every entry before its limit), a cursor tested per row on the last.
    const motivos = [
      ...(await julgarPagina('first page', null, IDS_DE_X.slice(0, PAGINA))),
      ...(await julgarPagina(
        'last page',
        IDS_DE_X[ANCORAS_DE_X - PAGINA - 1]!,
        IDS_DE_X.slice(-PAGINA),
      )),
    ];
    expect(
      motivos,
      'a page of the anchors query read more than its own rows — read the plans printed above',
    ).toEqual([]);
  });
});

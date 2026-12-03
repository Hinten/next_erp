/**
 * The link audit’s production index and scan-cost checks (#1200). Staging
 * supplies the planner and read counters for the collection-group walk and
 * the open-avisos read. The fixtures share a unique namespace and are removed
 * after each run. Each proxy plan is additionally checked against its
 * production query’s actual results.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { avisoCollection, produtoCollection } from '@delfrance/data/admin/collections';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  RECUSA_EXPLAIN_ENTERPRISE_RE,
  classicoServeAvisosAbertos,
  classicoServeVarredura,
  julgarPlanoDaVarredura,
  julgarPlanoDosAvisosAbertos,
} from '@/lib/firebase/explainPlan.mjs';
import { STAGING } from '@/vitest.staging.setup';
import {
  consultaDaVarredura,
  consultaDaVarreduraSemProjecao,
} from '../anuncios/linksNaoEnumerados';
import {
  consultaDosAvisosAbertos,
  consultaDosAvisosAbertosSemProjecao,
} from './auditoriaNaoEnumerados';
import {
  AVISOS_ABERTOS,
  AVISOS_RESOLVIDOS,
  FORMAS_DE_X,
  LINKS,
  OUTRA,
  P,
  PAGINA,
  PREFIXO_DA_SUITE,
  RUN,
  X,
  contasDo,
  encontrarSobras,
  escritos,
  limpar,
  relatar,
  semearAvisos,
  semearProdutosELinks,
  sobras,
  varrerSobrasAntigas,
} from './auditoriaNaoEnumerados.fixture';

/**
 * The most index rows a BOUNDED page may read — summed over every node on the
 * CG index, and as the plan's whole `index row scanned`: EXACTLY the page.
 * Calibrated on the real one-form plans of 2026-10-08 (`__planos__/
 * varredura-uma-forma*.txt`): one `contaOuterRef ==` stream reads the rows it
 * returns (`records scanned` == the page, with and without a cursor, and no
 * extra row for reaching the end of its range).
 */
const LEITURA_MAXIMA_DA_VARREDURA = PAGINA;
/**
 * The seeded link entries that sort BELOW a ref form in the CG index. Plain
 * string order is Firestore's order here: every ref is ASCII, where UTF-16 and
 * UTF-8 order agree.
 */
function abaixoDaForma(ref: string): number {
  return LINKS.filter((l) => {
    const r = l.dados.contaOuterRef;
    return typeof r === 'string' && r < ref;
  }).length;
}
/**
 * The FEWEST rows any failure mode reads on THIS seed, over X's ref forms: a
 * cursor tested per entry reads every one of the form's links to reach its last
 * page, a sort reads every one of them on the first page, and an UNBOUNDED scan
 * (a push-down over a bare `ranges: /`) that stops at its Limit reads
 * everything sorted below the form's first entry plus the page — which is why W
 * is seeded, just below X's lower form (the higher one has every lower-form ref
 * of the seed below it). X2 sorts ABOVE X: a scan that stops at its Limit never
 * reaches it, so it is no witness here. (e) asserts the ceiling sits below this,
 * so a seed or page-size change cannot quietly make the counter check unable to
 * tell a walk from a seek.
 */
const PISO_DAS_FALHAS_DA_VARREDURA = Math.min(
  ...FORMAS_DE_X.map(({ ref, caminhos }) => Math.min(caminhos.length, abaixoDaForma(ref) + PAGINA)),
);

/** How long the seed waits for the deployed link trigger's heal to land. */
const ESPERA_GATILHO_MS = 30_000;
async function restaurarDerivaDepoisDoGatilho(db: Firestore): Promise<boolean> {
  // The deployed link trigger: wait for its heal on the drifted produto, then
  // undo it (see the header). A produto write does not re-fire a LINK trigger.
  const limite = Date.now() + ESPERA_GATILHO_MS;
  let gatilhoObservado = false;
  while (Date.now() < limite) {
    const contas = await contasDo(db, P.derivado);
    if (Array.isArray(contas) && contas.includes(X)) {
      gatilhoObservado = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  await produtoCollection.merge(db, {}, P.derivado, { integracoesComProduto: [OUTRA] });
  return gatilhoObservado;
}

/**
 * A verdict in one line: PASS, or FAIL with its codes — then how the plan was
 * bounded, or else which node was judged. ⚠️ `detalhe` is computed BEFORE the
 * residual and sort checks (so on such a FAIL it still describes the bounds, and
 * printed bare it reads like a pass) and is null once a bound or counter check
 * failed — which is not the same as "no node on the index".
 */
function resumoDoVeredicto(v: {
  motivos: readonly { codigo: string }[];
  detalhe: string | null;
  alvo: { identifier: string | null } | null;
}): string {
  const estado =
    v.motivos.length === 0 ? 'PASS' : `FAIL [${v.motivos.map((m) => m.codigo).join(', ')}]`;
  const como =
    v.detalhe ??
    (v.alvo == null
      ? 'no node on the expected index/collection carries a bound'
      : `judged node ${v.alvo.identifier ?? '(no identifier)'}`);
  return `${estado} — ${como}`;
}

/* ------------------------------- the explains ------------------------------ */

type IndicesUsados = Parameters<typeof classicoServeVarredura>[0];

/**
 * The classic explain, or `null` when Enterprise refuses it (the documented
 * refusal — a statement about the API, never about the index). Any other error
 * rethrows (rule 6).
 */
async function explainClassico(consulta: FirebaseFirestore.Query): Promise<IndicesUsados | null> {
  try {
    const { metrics } = await consulta.explain({ analyze: true });
    return (metrics.planSummary.indexesUsed ?? []) as IndicesUsados;
  } catch (err) {
    if (
      isGrpcStatusError(err) &&
      err.code === 3 &&
      RECUSA_EXPLAIN_ENTERPRISE_RE.test(err.message)
    ) {
      return null;
    }
    throw err;
  }
}

/**
 * Explain-analyze the PROXY of a classic query: the SDK's own pipeline
 * translation (`createFrom`) of the production builder's PROJECTION-LESS half
 * (`consultaDaVarreduraSemProjecao` / `consultaDosAvisosAbertosSemProjecao`) —
 * never a hand-built pipeline, so the predicate, order, page size and cursor
 * judged are the ones production runs. Returns the document path of every row
 * (so a case can hold them against the production query's own page) and the
 * printed plan text.
 *
 * ⚠️ Never the production object itself: `createFrom` emits its `select` BEFORE
 * the `exists(__name__)` / `sort(__name__)` stages it derives from the order,
 * the projection drops the key, and the pipeline returns zero rows and no
 * `explainStats` (staging, 2026-10-08 — the docblock of
 * `consultaDaVarreduraSemProjecao` has the stage list). That is why this FAILS
 * on zero rows or a missing plan rather than handing a case an empty string:
 * either is that quirk come back, or a predicate that matches nothing, and a
 * verdict over no plan proves nothing.
 */
async function explainProxy(
  db: Firestore,
  consulta: FirebaseFirestore.Query,
): Promise<{ caminhos: string[]; plano: string }> {
  const snap = await db
    .pipeline()
    .createFrom(consulta)
    .execute({ explainOptions: { mode: 'analyze', outputFormat: 'text' } });
  expect(
    snap.results.length,
    'the PROXY returned ZERO rows — if the explained query carries a select(), createFrom ' +
      'dropped the document key before its own exists(__name__)/sort(__name__) stages; explain ' +
      'the …SemProjecao builder instead',
  ).toBeGreaterThan(0);
  const plano = snap.explainStats?.text ?? '';
  expect(plano.trim(), 'the PROXY returned no explainStats plan text').not.toBe('');
  return { caminhos: snap.results.map((r) => r.ref?.path ?? '(no ref)'), plano };
}

/* ---------------------------------- suite ---------------------------------- */

describe.skipIf(!STAGING)('the #1200 link audit on the real staging Firestore (Enterprise)', () => {
  let db: Firestore;
  let gatilhoObservado = false;
  /** The seed finished — only then must the stale sweep's reads reach all of it. */
  let semeado = false;
  beforeAll(async () => {
    db = getAdminFirestore();
    const reclamados = await varrerSobrasAntigas(db);
    if (reclamados > 0)
      relatar(`[staging] reclaimed ${reclamados} stale doc(s) under ${PREFIXO_DA_SUITE}`);
    await semearProdutosELinks(db);
    gatilhoObservado = await restaurarDerivaDepoisDoGatilho(db);
    await semearAvisos(db);
    semeado = true;
    relatar(
      `[staging] run ${RUN} seeded; deployed link trigger ${gatilhoObservado ? 'observed and undone' : `not observed within ${ESPERA_GATILHO_MS / 1000}s`}`,
    );
    // POSITIVE existence: a mis-targeted database would make every later
    // "absent"/"empty" assertion pass for the wrong reason.
    expect((await produtoCollection.docRef(db, {}, P.saudavel).get()).exists).toBe(true);
  });

  afterAll(async () => {
    if (db == null) return;
    // What the stale sweep's reads reach of THIS run — read before the cleanup
    // deletes it, judged after, so a failed read or check never skips the
    // cleanup. Whatever they cannot reach, a crashed run would leave for good.
    let alcancados: Awaited<ReturnType<typeof encontrarSobras>> | null = null;
    try {
      if (semeado) alcancados = await encontrarSobras(db, (snap) => snap.ref.path.includes(RUN));
    } finally {
      await limpar(db);
    }
    let restos = await sobras(db);
    if (restos.length > 0) {
      // A deployed trigger can still be landing (the delete cascade, a late
      // history row); one more pass, then the verdict.
      await new Promise((r) => setTimeout(r, 3_000));
      await limpar(db);
      restos = await sobras(db);
    }
    expect(restos, `staging cleanup left documents behind under ${RUN}`).toEqual([]);
    if (alcancados != null) {
      expect(
        alcancados.produtos.map((ref) => ref.id).sort(),
        'the stale sweep cannot reach every produto this run seeded — a crashed run would leave ' +
          'the rest on staging (every seeded produto must hang a link under a suite conta)',
      ).toEqual([...escritos.produtos].sort());
      expect(
        alcancados.avisos.map((ref) => ref.id).sort(),
        'the stale sweep cannot reach every aviso this run seeded — open rows ride [null], the ' +
          'resolved witness [RESOLVIDO_SENTINELA_US]',
      ).toEqual([...escritos.avisos].sort());
    }
  });

  it('(e) PLAN — every page of the walk, in each ref form, rides the COLLECTION_GROUP produtoMercadoLivre(contaOuterRef, __name__) index as one bounded, seeking, unsorted stream', async () => {
    // Anti-vacuity: a ceiling at or above what a failure reads proves nothing.
    expect(
      LEITURA_MAXIMA_DA_VARREDURA,
      'the read ceiling must sit below what a non-seeking cursor, a sort or an unbounded scan ' +
        'reads on this seed — re-derive it (or seed more links) after changing PAGINA or LINKS',
    ).toBeLessThan(PISO_DAS_FALHAS_DA_VARREDURA);
    // …and the witness below X's lower form the floor counts is really seeded.
    expect(
      Math.min(...FORMAS_DE_X.map(({ ref }) => abaixoDaForma(ref))),
      'no seeded link sorts below X’s lower ref form — W is gone from LINKS',
    ).toBeGreaterThan(0);

    /**
     * Judge ONE page of the audit's walk — the production query object and its
     * projection-less proxy — and return its motivo CODES, labelled (the full
     * messages go to the CI log). Every page is judged (and printed) before the
     * case asserts, so a failure on one never hides another's plan.
     *
     * The FIRST page (no cursor) and the LAST (the cursor leaving exactly
     * {@link PAGINA} links of the form after it), because the two failure modes
     * a counter can see cost most at opposite ends: a page whose stage SORTS
     * reads every link of the form before its limit — on the last page that is
     * just the page — and a cursor tested entry by entry re-reads every earlier
     * link of the form first.
     */
    const julgarPagina = async (
      rotulo: string,
      contaRef: string,
      afterLinkPath: string | null,
      esperado: readonly string[],
    ): Promise<string[]> => {
      const pagina = { integracaoId: X, contaRef, pageLimit: PAGINA, afterLinkPath };
      const consulta = consultaDaVarredura(db, pagina);

      // Classic first. Enterprise refuses it today; the day it does not, its
      // real plan is the better evidence.
      const usados = await explainClassico(consulta);
      if (usados != null) {
        expect(
          classicoServeVarredura(usados),
          `${rotulo}: classic plan rides ${JSON.stringify(usados)}, not COLLECTION_GROUP (contaOuterRef ASC, __name__ ASC)`,
        ).toBe(true);
      }

      // The proxy explains the SAME page minus its projection (see explainProxy).
      const { caminhos, plano } = await explainProxy(
        db,
        consultaDaVarreduraSemProjecao(db, pagina),
      );
      relatar(
        `\n----- walk, ${rotulo} — PROXY plan (createFrom of the walk's query, no select) -----\n${plano}`,
      );
      // …and that page is the production query's own: the same rows in the
      // same order, derived from the seed.
      const producao = (await consulta.get()).docs.map((d) => d.ref.path);
      expect(producao, `the production query’s ${rotulo}`).toEqual(esperado);
      expect(caminhos, `${rotulo}: the proxy read a different page than production`).toEqual(
        producao,
      );

      // Bounded on the conta, seeking the cursor, unsorted — by the plan's
      // range tree, and within the ceiling by its read counters
      // (explainPlan.mjs). A push-down alone, or a cursor tested per entry,
      // prints the same lines as the walk of every conta / the quadratic walk,
      // so neither passes on shape; a sort fails whatever the counters say.
      const veredicto = julgarPlanoDaVarredura(plano, {
        comCursor: afterLinkPath != null,
        leituraMaxima: LEITURA_MAXIMA_DA_VARREDURA,
      });
      relatar(
        `[staging] walk verdict, ${rotulo}: ${resumoDoVeredicto(veredicto)} — read counters ` +
          `${JSON.stringify(veredicto.leitura)}, whole query ${veredicto.leituraTotal}, ` +
          `ceiling ${LEITURA_MAXIMA_DA_VARREDURA}`,
      );
      for (const m of veredicto.motivos) relatar(`  ${rotulo} — [${m.codigo}] ${m.mensagem}`);
      return veredicto.motivos.map((m) => `${rotulo} — ${m.codigo}`);
    };

    const codigos: string[] = [];
    for (const [i, { ref, caminhos }] of FORMAS_DE_X.entries()) {
      codigos.push(
        ...(await julgarPagina(`form ${i}, first page`, ref, null, caminhos.slice(0, PAGINA))),
        ...(await julgarPagina(
          `form ${i}, last page`,
          ref,
          caminhos[caminhos.length - PAGINA - 1]!,
          caminhos.slice(-PAGINA),
        )),
      );
    }
    expect(
      codigos,
      'a walk page’s proxy plan failed its verdict — read the plans printed above',
    ).toEqual([]);
  });

  it('(e) PLAN — the open-avisos read rides avisos(resolvidoEm) as the closed [null] point range and scans exactly the rows it returns', async () => {
    // The audit's very query object — its cap and projection included.
    const consulta = consultaDosAvisosAbertos(db);

    const usados = await explainClassico(consulta);
    if (usados != null) {
      expect(
        classicoServeAvisosAbertos(usados),
        `classic plan rides ${JSON.stringify(usados)}, not (resolvidoEm ASC, __name__ ASC)`,
      ).toBe(true);
    }

    // The proxy explains the SAME read minus its projection (see explainProxy).
    const { caminhos, plano } = await explainProxy(db, consultaDosAvisosAbertosSemProjecao(db));
    relatar(
      `\n----- open avisos — PROXY plan (createFrom of the audit's read, no select) -----\n${plano}`,
    );
    // It is the production read's result: this run's OPEN rows, never its
    // resolved one — compared on this run's ids only, because the rest of
    // staging's bell may move between two reads.
    const daRodada = (caminhosLidos: readonly string[]) =>
      caminhosLidos.filter((c) => c.includes(RUN)).sort();
    const caminhoDe = (chave: string) => avisoCollection.docRef(db, {}, chave).path;
    expect(daRodada(caminhos), 'the proxy read the wrong rows').toEqual(
      AVISOS_ABERTOS.map(caminhoDe).sort(),
    );
    expect(
      daRodada((await consulta.get()).docs.map((d) => d.ref.path)),
      'the proxy read different rows than the production query',
    ).toEqual(daRodada(caminhos));

    // The ceiling is the rows the proxy RETURNED: a bounded read scans exactly
    // those. Anti-vacuity: an unbounded or half-open scan of avisos(resolvidoEm)
    // also reads every RESOLVED aviso after the [null] run — so the ceiling
    // proves something only while at least one such row exists, sits in that
    // index (a numeric resolvidoEm) and is NOT among the rows returned.
    const teto = caminhos.length;
    expect(
      AVISOS_RESOLVIDOS.length,
      'no RESOLVED aviso is seeded — nothing would tell the [null] run from a walk of the index',
    ).toBeGreaterThan(0);
    for (const chave of AVISOS_RESOLVIDOS) {
      const snap = await avisoCollection.docRef(db, {}, chave).get();
      expect(typeof snap.get('resolvidoEm'), `${chave}: a resolved row in the index`).toBe(
        'number',
      );
      expect(daRodada(caminhos)).not.toContain(caminhoDe(chave));
    }

    const veredicto = julgarPlanoDosAvisosAbertos(plano, { leituraMaxima: teto });
    relatar(
      `[staging] open-avisos verdict: ${resumoDoVeredicto(veredicto)} — read counters ` +
        `${JSON.stringify(veredicto.leitura)}, whole query ${veredicto.leituraTotal}, ` +
        `ceiling ${teto} (rows returned)`,
    );
    for (const m of veredicto.motivos) relatar(`  open avisos — [${m.codigo}] ${m.mensagem}`);
    expect(
      veredicto.motivos.map((m) => m.codigo),
      'the open-avisos proxy plan failed its verdict — read the plan printed above',
    ).toEqual([]);
    // The counter itself, not just "within": the scan read EXACTLY what it returned.
    expect(veredicto.leitura?.valor, 'index rows scanned by the judged node(s)').toBe(teto);
  });
});

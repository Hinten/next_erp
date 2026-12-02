import {
  FieldPath,
  FieldValue,
  type DocumentSnapshot,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  adicionarContaSeViva,
  sobrevivemAnunciosDoProduto,
  type SentinelasDeArray,
} from '@delfrance/data/admin/produtos';

import { aplicarAdicoesNaAncora } from '../ancora/aplicarAdicoes';
import {
  emPiscinaOrdenada,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import { leituraDeFilhos, linhaDeFilhosPulados, parseArgsDoCenso } from './opcoes';
import {
  CLASSE,
  censar,
  contagemPorConta,
  contasShopee,
  linhaDeRecusa,
  linhaDoGate,
  produtosDosVinculos,
  recusaSemContasShopee,
  type Achado,
  type ContaLida,
  type FilhoLido,
  type MotivoDeRecusa,
  type ProdutoLido,
  type ResultadoDoCenso,
  type VinculoLido,
} from './transform';

/**
 * The Shopee anchor census (#1910): every produto holding a `prodshopee` link, checked against
 * `produtos.integracoesComProduto`. Dry run by default; `--apply` adds the missing Shopee contas
 * and nothing else. Runbook: `tools/migrations/shopee-integracoes-com-produto.README.md`. The
 * decisions are `transform.ts`; this file is Firestore I/O and nothing else.
 *
 *   pnpm --filter @delfrance/migrations migrate:shopee-integracoes-com-produto --project <id>
 *   pnpm --filter @delfrance/migrations migrate:shopee-integracoes-com-produto --project <id> --apply
 *
 * ## What it reads, in order
 *
 * 1. `integracao`, masked to `tipo`: which contas exist and of which channel. No Shopee conta ⇒ a
 *    REFUSAL before anything else is read.
 * 2. Every `prodshopee` doc, by document KEY:
 *    `collectionGroup('prodshopee').select(conta, item_id, estadoAnuncio).orderBy(documentId()).limit(300)`
 *    with `startAfter`, on the DECLARED key index `prodshopee (__name__ ASC)`, collection-group
 *    scope (`key-walks.json`). Enterprise has no implicit key index; without one each page scans
 *    the whole group. A per-conta query would be worse twice over: the only composite on the
 *    group is `(item_id, contaProdutoShopeeOuterRef)`, which a conta-only filter cannot ride, and
 *    an equality on the two canonical ref forms misses a ref the shared reader folds (a leading
 *    slash) and every link of a conta whose doc is gone, the silent direction. The mask is
 *    exactly what `anuncioShopeeVivo` and `contaDoLinkShopee` read.
 * 3. The produtos those links name, point reads (`getAll`, chunks of 200) masked to
 *    `integracoesComProduto` + `paiId`.
 * 4. For each existing ROOT produto holding a live listing of a Shopee conta, its children:
 *    `produtos.where('paiId', '==', <root>).select('integracoesComProduto')`, which rides the
 *    declared `produtos (paiId ASC, nome ASC)` prefix. A pool of {@link CONCORRENCIA} roots at a
 *    time. It feeds the report-only `shopee-filho-sem-conta` class only, so it is OPTIONAL
 *    (`opcoes.ts`): `--apply` never reads it, and `--sem-filhos` skips it on a dry run or
 *    `--report-only`. A run that skips it prints `FILHOS: NAO-AVALIADO`, never a zero.
 *
 * ## The write path (`--apply`)
 *
 * For each `shopee-ausente` pair, ONE call of the core's guarded, read-derived add
 * (`adicionarContaSeViva` in `@delfrance/data/admin/produtos`) bound to the shared Shopee
 * survivor read (`sobrevivemAnunciosDoProduto`, the same one the anchor trigger's remove runs),
 * through the shared apply leg (`../ancora/aplicarAdicoes.ts`, which carries the abort contract).
 * Never the trigger's unguarded add: this census's evidence is a walk page, not an event, and a
 * stale union landing after the listing was removed would stay listed for good, because the
 * removal's own trigger already ran and ignores every later write to a link that no longer
 * counts. The core re-reads the produto's links inside its own read set and adds only while one
 * still counts.
 *
 * - A `false` from the core (the listing stopped counting, or the produto is gone) is a
 *   `divergente` row, never a change. A re-run classifies it afresh.
 * - Anything the core rethrows aborts the run, after every started add settled and was logged.
 *   It is idempotent: run it again.
 * - Every other class never reaches it, `shopee-campo-invalido` included (a union over a
 *   non-array overwrites it; a person fixes the field and re-runs).
 *
 * ## Refusals (exit 1, in every mode, before any row or write)
 *
 * No Shopee conta (decided before the walk), or no live listing judged (decided after read 3,
 * before read 4 is paid for): the gate line reads `GATE shopee: NAO-AVALIADO <motivo>`, never
 * `0 0`, and the run throws. The second still prints the count table and the
 * `AVISO shopee: conta-inexistente` line first: listings that all name a re-created or renamed
 * conta refuse that way, and the table names the id they point at.
 *
 * ## ⛔ Agents never run this. It runs in the migration window only — root `CLAUDE.md` rule 8.
 */

export const NOME_DO_CENSO = 'shopee-integracoes-com-produto';

const PAGE_SIZE = 300;
/** Documents per `getAll`: Firestore accepts more, this keeps a request small. */
const GET_ALL_CHUNK = 200;
/** Roots read (and, on `--apply`, produtos added to) at once. */
export const CONCORRENCIA = 8;

/** The masked fields of each read. The readers in `transform.ts` read nothing else. */
export const CAMPOS_DO_VINCULO = [
  'contaProdutoShopeeOuterRef',
  'item_id',
  'estadoAnuncio',
] as const;
export const CAMPOS_DO_PRODUTO = ['integracoesComProduto', 'paiId'] as const;
export const CAMPOS_DO_FILHO = ['integracoesComProduto'] as const;

/** The census could not judge the corpus. Thrown after the gate line is printed. */
export class CensoNaoAvaliado extends Error {
  constructor(readonly motivo: MotivoDeRecusa) {
    super(
      `GATE shopee: NAO-AVALIADO ${motivo}. Nothing was written. Check --project, the database ` +
        'and that the import has finished' +
        (motivo === 'sem-anuncios-vivos'
          ? ', and whether the listings name a conta id that no longer exists: a re-created or ' +
            'renamed conta prints an "AVISO shopee: conta-inexistente" line above, and the count ' +
            'table names the id'
          : '') +
        ' (runbook: shopee-integracoes-com-produto.README.md).',
    );
    this.name = 'CensoNaoAvaliado';
  }
}

/** The array sentinels the core needs, by NAME (a swap would make the add remove). */
export const SENTINELAS: SentinelasDeArray = {
  arrayUnion: (id) => FieldValue.arrayUnion(id),
  arrayRemove: (id) => FieldValue.arrayRemove(id),
};

/** What the `--apply` leg calls. Injected so the I/O tests can watch every call. */
export interface DependenciasDoCenso {
  readonly adicionarContaSeViva: typeof adicionarContaSeViva;
  readonly sobrevivemAnunciosDoProduto: typeof sobrevivemAnunciosDoProduto;
  readonly sentinelas: SentinelasDeArray;
}

export const DEPENDENCIAS_DO_CENSO: DependenciasDoCenso = {
  adicionarContaSeViva,
  sobrevivemAnunciosDoProduto,
  sentinelas: SENTINELAS,
};

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(message);
}

/* -------------------------------------------------------------------------- */
/*                                   Reads                                     */
/* -------------------------------------------------------------------------- */

async function lerContas(ctx: MigrationContext): Promise<ContaLida[]> {
  const snap = await ctx.db.collection('integracao').select('tipo').get();
  return snap.docs.map((d) => ({ id: d.id, tipo: d.get('tipo') as unknown }));
}

/** Every `prodshopee` doc, page by page on the declared key index. */
async function lerVinculos(ctx: MigrationContext): Promise<VinculoLido[]> {
  const vinculos: VinculoLido[] = [];
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = ctx.db
      .collectionGroup('prodshopee')
      .select(...CAMPOS_DO_VINCULO)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    for (const doc of snap.docs) {
      vinculos.push({ caminho: doc.ref.path, dados: doc.data() as Record<string, unknown> });
    }
    if (snap.size < PAGE_SIZE) return vinculos;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function lerProduto(snap: DocumentSnapshot): ProdutoLido {
  if (!snap.exists) return { existe: false, integracoesComProduto: undefined, paiId: undefined };
  const dados = (snap.data() ?? {}) as Record<string, unknown>;
  return {
    existe: true,
    integracoesComProduto: dados.integracoesComProduto,
    paiId: dados.paiId,
  };
}

async function lerProdutos(
  ctx: MigrationContext,
  ids: readonly string[],
): Promise<Map<string, ProdutoLido>> {
  const produtos = new Map<string, ProdutoLido>();
  for (let i = 0; i < ids.length; i += GET_ALL_CHUNK) {
    const refs = ids
      .slice(i, i + GET_ALL_CHUNK)
      .map((id) => produtoCollection.docRef(ctx.db, {}, id));
    const snaps = await ctx.db.getAll(...refs, { fieldMask: [...CAMPOS_DO_PRODUTO] });
    for (const snap of snaps) produtos.set(snap.id, lerProduto(snap));
  }
  return produtos;
}

/** One root's children, masked. The order of the answer is never relied on (`transform.ts` sorts). */
async function lerFilhos(ctx: MigrationContext, raizId: string): Promise<FilhoLido[]> {
  const snap = await produtoCollection
    .ref(ctx.db, {})
    .where('paiId', '==', raizId)
    .select(...CAMPOS_DO_FILHO)
    .get();
  return snap.docs.map((d) => ({
    id: d.id,
    integracoesComProduto: (d.data() as Record<string, unknown>).integracoesComProduto,
  }));
}

/* -------------------------------------------------------------------------- */
/*                                  Output                                     */
/* -------------------------------------------------------------------------- */

function gravar(ctx: MigrationContext, achado: Achado): void {
  if (achado.classe === CLASSE.shopeeAusente) {
    ctx.sink.change(achado.caminho, achado.campo, achado.valor, achado.contaId);
    return;
  }
  ctx.sink.skip(
    achado.caminho,
    achado.campo,
    { conta: achado.contaId, valor: achado.valor },
    achado.classe,
  );
}

function logarResumo(resultado: ResultadoDoCenso): void {
  log(`[${NOME_DO_CENSO}] contagem por (canal, conta, classe):`);
  for (const linha of contagemPorConta(resultado.achados)) {
    log(`  ${linha.canal} conta=${linha.contaId ?? '-'} ${linha.classe}=${linha.n}`);
  }
  for (const [contaId, n] of resultado.anunciosVivosPorConta) {
    log(`  shopee conta=${contaId} anuncios-vivos=${n}`);
  }
  log(linhaDoGate(resultado.gate));
  if (resultado.gate.contaInexistente > 0) {
    log(
      `AVISO shopee: conta-inexistente=${resultado.gate.contaInexistente} anúncio(s) vivo(s) ` +
        'apontam para uma conta que não existe. Um número grande aqui é o retrato de anúncios de ' +
        'uma conta recriada com outro id (com o gate em 0 0, ou NAO-AVALIADO quando todos ' +
        'apontam para ela): a tabela acima dá o id, e o JSONL do dry-run, cada anúncio. Leia ' +
        'antes de seguir.',
    );
  }
}

/**
 * Print the summary, then refuse: exit 1, no row, no write, in every mode. The summary is what
 * tells a re-created conta (its listings counted as `shopee-conta-inexistente`, the WARNING
 * printed) from a wrong project or database.
 */
function recusar(resultado: ResultadoDoCenso, motivo: MotivoDeRecusa): never {
  logarResumo(resultado);
  throw new CensoNaoAvaliado(motivo);
}

/* -------------------------------------------------------------------------- */
/*                                 The body                                    */
/* -------------------------------------------------------------------------- */

/** The census's own options, parsed off the command line by `parseArgsDoCenso` (`opcoes.ts`). */
export interface OpcoesDoCenso {
  /** `--sem-filhos`: skip read 4 on a dry run or `--report-only`. */
  readonly semFilhos: boolean;
}

/** The migration body, bound to its `--apply` dependencies and the census's own options. */
export function criarCenso(
  deps: DependenciasDoCenso = DEPENDENCIAS_DO_CENSO,
  opcoes: OpcoesDoCenso = { semFilhos: false },
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return async function run(ctx: MigrationContext): Promise<MigrationSummary> {
    /* -- 1. Contas ---------------------------------------------------------- */
    const contas = await lerContas(ctx);
    const contasDoCanal = contasShopee(contas);
    // Refused before the walk: on the wrong project there is nothing worth paying to read.
    const semContas = recusaSemContasShopee(contas);
    if (semContas !== null) {
      log(linhaDeRecusa(semContas, 0, null));
      throw new CensoNaoAvaliado(semContas);
    }
    log(`[${NOME_DO_CENSO}] ${contasDoCanal.length} conta(s) Shopee: ${contasDoCanal.join(', ')}`);

    /* -- 2. Every link, by key ---------------------------------------------- */
    const vinculos = await lerVinculos(ctx);
    log(`[${NOME_DO_CENSO}] ${vinculos.length} vínculo(s) prodshopee lido(s)`);

    /* -- 3. The produtos they name ------------------------------------------ */
    const produtos = await lerProdutos(ctx, produtosDosVinculos(vinculos));

    // The second refusal depends on reads 1 to 3 only (read 4 feeds a report-only class), so it is
    // decided before read 4's query per root is paid for. This pass also names those roots.
    const semFilhos = censar({ contas, vinculos, produtos, filhos: null });
    if (semFilhos.gate.recusa !== null) recusar(semFilhos, semFilhos.gate.recusa);

    /* -- 4. The children of each root with a live listing (optional) -------- */
    let filhos: Map<string, FilhoLido[]> | null = null;
    let filhosLidos = 0;
    const leitura4 = leituraDeFilhos({ apply: ctx.apply, semFilhos: opcoes.semFilhos });
    if (leitura4.ler) {
      const raizes = semFilhos.raizesComAnuncioVivo;
      const { resultados, primeiraFalha } = await emPiscinaOrdenada(raizes, CONCORRENCIA, (raiz) =>
        lerFilhos(ctx, raiz),
      );
      if (primeiraFalha !== undefined) throw primeiraFalha.reason;
      filhos = new Map();
      resultados.forEach((r, i) => {
        if (r?.status !== 'fulfilled') return;
        filhos!.set(raizes[i]!, r.value);
        filhosLidos += r.value.length;
      });
    }

    const resultado = filhos === null ? semFilhos : censar({ contas, vinculos, produtos, filhos });
    const docsScanned = contas.length + vinculos.length + produtos.size + filhosLidos;

    /* -- Refusal: before any row and any write, in every mode --------------- */
    // The same gate as above; checked again so no row is ever written under a refusal.
    if (resultado.gate.recusa !== null) recusar(resultado, resultado.gate.recusa);

    if (!ctx.reportOnly) for (const achado of resultado.achados) gravar(ctx, achado);
    logarResumo(resultado);
    if (!leitura4.ler) log(linhaDeFilhosPulados(leitura4.motivo));
    const produtosNoPlano = new Set(resultado.plano.map((a) => a.produtoId)).size;

    if (!ctx.apply) {
      log(
        `[${NOME_DO_CENSO}] ${resultado.plano.length} conta(s) a adicionar em ${produtosNoPlano} ` +
          `produto(s). ${ctx.reportOnly ? 'REPORT-ONLY' : 'DRY-RUN'}: nada foi escrito.`,
      );
      return { docsScanned, docsChanged: produtosNoPlano };
    }

    const aplicado = await aplicarAdicoesNaAncora(
      ctx,
      NOME_DO_CENSO,
      resultado.plano,
      // Through the deps object at call time — never a function taken from it at bind time.
      (produtoId, contaId) =>
        deps.adicionarContaSeViva(
          ctx.db,
          produtoId,
          contaId,
          deps.sobrevivemAnunciosDoProduto(ctx.db, produtoId, contaId),
          deps.sentinelas,
        ),
      CONCORRENCIA,
    );
    log(
      `[${NOME_DO_CENSO}] adicionados=${aplicado.adicionados} divergentes=${aplicado.divergentes} ` +
        '(grep "divergente" no JSONL: o anúncio deixou de contar, ou o produto sumiu).',
    );
    log(`[${NOME_DO_CENSO}] Rode o dry-run de novo: o GATE shopee deve ler 0 0.`);
    return { docsScanned, docsChanged: aplicado.produtos };
  };
}

export const run = criarCenso();

if (isMainModule(import.meta.url)) {
  // The census's own flag comes off first: the shared parser refuses any flag it does not know.
  const { semFilhos, resto } = parseArgsDoCenso(process.argv.slice(2));
  await runMigration(NOME_DO_CENSO, criarCenso(DEPENDENCIAS_DO_CENSO, { semFilhos }), resto, {
    reportOnly: true,
  });
}

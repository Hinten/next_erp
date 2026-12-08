import {
  FieldPath,
  FieldValue,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  adicionarContaSeViva,
  sobrevivemVinculosDoProdutoAmazon,
  type SentinelasDeArray,
} from '@delfrance/data/admin/produtos';

import { aplicarAdicoesNaAncora } from '../ancora/aplicarAdicoes';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  CLASSE,
  censar,
  contasAmazon,
  linhaDeRecusa,
  linhaDoGate,
  linhasDasContagens,
  type EntradaDoCenso,
  type MotivoDeRecusa,
  type ResultadoDoCenso,
} from './transform';

/**
 * The Amazon anchor census (W11): every `prodAmazon` link against
 * `produtos.integracoesComProduto`. Dry run by default; `--apply` adds the missing Amazon contas
 * and writes nothing else. The decisions are `transform.ts`; this file is Firestore I/O.
 * Runbook: `tools/migrations/amazon-integracoes-com-produto.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <id>
 *   pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <id> --apply
 *
 * ## The reads
 *
 * 1. `integracao`, masked to `tipo`. No Amazon conta: a refusal before the walks.
 * 2. Every `prodAmazon` doc, then 3. every produto, both masked and paged by document KEY on their
 *    declared indexes (`key-walks.json`): Enterprise has no implicit key index, and without one
 *    each page scans the whole collection. Links first, on purpose: a link created between the two
 *    walks shows at worst as an extra array entry (a count), never as a false gap.
 *
 * ## The write (`--apply`)
 *
 * Per gap, ONE read-derived add of the shared core (`adicionarContaSeViva`), bound to the survivor
 * read of the TITULAR, the produto whose link the walk saw: the produto itself or, for a root, the
 * linked child. Tier 1 (root `CLAUDE.md` rule 7): the evidence is a walk page, not an event, so the
 * core re-reads that partition inside its own read set and adds only while a link still counts. A
 * `false` is a `divergente` row, and the next run picks another titular if one is left. The shared
 * apply leg (`../ancora/aplicarAdicoes.ts`) carries the abort contract. Idempotent: run it again.
 *
 * Agents never run this. It runs in the migration window (root `CLAUDE.md` rule 8).
 */

export const NOME_DO_CENSO = 'amazon-integracoes-com-produto';

const PAGE_SIZE = 1000;
/** Produtos added to at once: about two round trips each. */
const CONCORRENCIA = 8;

/** The masks: exactly what `transform.ts` reads off each doc. */
const CAMPOS_DO_VINCULO = [
  'contaAmazonOuterRef',
  'sku',
  'asin',
  'produtoAmazonPaiOuterRef',
  'listingStatus',
  'issues',
  'submitStatus',
] as const;
const CAMPOS_DO_PRODUTO = ['integracoesComProduto', 'paiId', 'sku', 'nome'] as const;

/** The array sentinels the core needs, by NAME (a swap would make the add remove). */
const SENTINELAS: SentinelasDeArray = {
  arrayUnion: (id) => FieldValue.arrayUnion(id),
  arrayRemove: (id) => FieldValue.arrayRemove(id),
};

/** The census could not judge the corpus. Thrown after the refusal line is printed. */
export class CensoNaoAvaliado extends Error {
  constructor(readonly motivo: MotivoDeRecusa) {
    super(
      `${linhaDeRecusa(motivo)}. Nothing was written. Check --project, the database, that the ` +
        'import has finished, and whether the links name a conta id that no longer exists ' +
        '(runbook: amazon-integracoes-com-produto.README.md).',
    );
    this.name = 'CensoNaoAvaliado';
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(message);
}

/** Walk `base` by document key, page by page. Stops on the first page that is not full. */
async function lerPorChave(
  base: Query,
  receber: (doc: QueryDocumentSnapshot) => void,
): Promise<void> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    snap.docs.forEach(receber);
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function gravar(ctx: MigrationContext, r: ResultadoDoCenso): void {
  for (const a of r.plano) {
    ctx.sink.change(`produtos/${a.produtoId}`, 'integracoesComProduto', a.armazenado, a.contaId);
  }
  for (const a of r.achados) {
    const campo = a.classe === CLASSE.campoInvalido ? 'integracoesComProduto' : 'prodAmazon';
    ctx.sink.skip(a.caminho, campo, a.valor, a.classe);
  }
  // One row per conta: the runbook compares the list with the listing report.
  for (const [conta, { skus }] of r.porConta) {
    ctx.sink.skip(`integracao/${conta}`, 'prodAmazon', { conta, skus }, 'amazon-skus-vinculados');
  }
}

/** The migration body, bound to the guarded add (injected so the I/O tests can watch each call). */
export function criarCenso(
  adicionar: typeof adicionarContaSeViva = adicionarContaSeViva,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return async function run(ctx: MigrationContext): Promise<MigrationSummary> {
    const snapDasContas = await ctx.db.collection('integracao').select('tipo').get();
    const contas = snapDasContas.docs.map((d) => ({ id: d.id, tipo: d.get('tipo') as unknown }));
    // On the wrong project there is nothing worth paying to read.
    if (contasAmazon(contas).length === 0) {
      log(linhaDeRecusa('sem-contas-amazon'));
      throw new CensoNaoAvaliado('sem-contas-amazon');
    }

    const vinculos: Array<EntradaDoCenso['vinculos'][number]> = [];
    await lerPorChave(ctx.db.collectionGroup('prodAmazon').select(...CAMPOS_DO_VINCULO), (d) =>
      vinculos.push({ caminho: d.ref.path, dados: d.data() }),
    );
    const produtos: Array<EntradaDoCenso['produtos'][number]> = [];
    await lerPorChave(ctx.db.collection('produtos').select(...CAMPOS_DO_PRODUTO), (d) =>
      produtos.push({ id: d.id, dados: d.data() }),
    );
    log(`[${NOME_DO_CENSO}] lidos: prodAmazon=${vinculos.length} produtos=${produtos.length}`);

    const resultado = censar({ contas, vinculos, produtos });
    const { plano } = resultado;
    for (const linha of linhasDasContagens(resultado)) log(linha);
    log(linhaDoGate(resultado));
    // After the counts (they name a conta id that no longer exists), before any row or write.
    if (resultado.vinculos === 0) throw new CensoNaoAvaliado('sem-vinculos');

    gravar(ctx, resultado);
    const docsScanned = contas.length + vinculos.length + produtos.length;
    const produtosNoPlano = new Set(plano.map((a) => a.produtoId)).size;
    log(
      `[${NOME_DO_CENSO}] ${plano.length} conta(s) a adicionar em ${produtosNoPlano} produto(s). ` +
        (ctx.apply ? 'APPLY: adicionando.' : 'DRY-RUN: nada foi escrito.'),
    );
    if (!ctx.apply) return { docsScanned, docsChanged: produtosNoPlano };

    const titulares = new Map(plano.map((a) => [`${a.produtoId}/${a.contaId}`, a.titularId]));
    const aplicado = await aplicarAdicoesNaAncora(
      ctx,
      NOME_DO_CENSO,
      plano,
      (produtoId, contaId) =>
        adicionar(
          ctx.db,
          produtoId,
          contaId,
          sobrevivemVinculosDoProdutoAmazon(
            ctx.db,
            titulares.get(`${produtoId}/${contaId}`)!,
            contaId,
          ),
          SENTINELAS,
        ),
      CONCORRENCIA,
    );
    log(
      `[${NOME_DO_CENSO}] adicionados=${aplicado.adicionados} divergentes=${aplicado.divergentes}. ` +
        'Rode o dry-run de novo: o GATE amazon deve ler ausente=0.',
    );
    return { docsScanned, docsChanged: aplicado.produtos };
  };
}

export const run = criarCenso();

if (isMainModule(import.meta.url)) {
  await runMigration(NOME_DO_CENSO, run);
}

import {
  FieldPath,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  produtoCollection,
  produtoLojaIntegradaLinkCollection,
} from '@delfrance/data/admin/collections';

import {
  emPiscinaOrdenada,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  CAMPOS_DO_VINCULO,
  COLECAO_DOS_VINCULOS,
  decidirNaTransacao,
  linhasDoResumo,
  NOME_DA_PASSAGEM,
  type Orfao,
  planejar,
  produtosDosVinculos,
  recusaDoTeto,
  selecionar,
  separarOpcoes,
  VEREDICTO,
  type Veredicto,
  type VinculoLido,
} from './transform';

/**
 * Delete the Loja Integrada link documents whose produto no longer exists — the leftovers the
 * legacy app left behind when it deleted a produto without its `produtolojaintegrada`
 * subcollection, carried over by the cutover import. Runbook:
 * `tools/migrations/li-vinculos-orfaos.README.md`. The decisions are `transform.ts`; this file is
 * Firestore I/O and nothing else.
 *
 *   pnpm --filter @delfrance/migrations migrate:li-vinculos-orfaos --project <id>
 *   pnpm --filter @delfrance/migrations migrate:li-vinculos-orfaos --project <id> --apply
 *   … --somente-cobertos   # only orphans whose store product a live link still carries
 *
 * ## What it reads
 *
 * 1. Every `produtolojaintegrada` document, by document KEY:
 *    `collectionGroup(...).select(conta, id, removido).orderBy(documentId()).limit(500)` with
 *    `startAfter`, on the declared, PERMANENT group key index `produtolojaintegrada (__name__
 *    ASC)` (`key-walks.json`; the Loja Integrada nightly stock reconcile walks it every night).
 *    About 8.2k documents on production; three projected fields each.
 * 2. Every produto those links name: point reads (`getAll`, chunks of {@link GET_ALL_CHUNK})
 *    masked to ONE field, {@link CAMPO_DO_PRODUTO}. Only existence is used.
 *
 * ## The write (`--apply`)
 *
 * One transaction per orphan ({@link apagarSeOrfao}): it re-reads the produto AND the link, and
 * deletes the link only when the produto is still missing and the link still exists. The walk
 * only NOMINATES the candidate; the verdict comes from the transaction's own reads (root
 * `CLAUDE.md` rule 7, class A). So:
 *
 * - a produto RE-CREATED after the walk (the same id written again) keeps its link: the
 *   transaction reads it, answers `produto-existe`, and deletes nothing;
 * - a produto created DURING the transaction contends with the transaction's read of it, and the
 *   retry re-derives the verdict from a fresh read;
 * - a produto created AFTER the commit finds no link. That is the correct order of events (the
 *   link was an orphan when it went), and a link is written by the produto's own writer (the
 *   Loja Integrada product import, the publish flow), never inherited from a dead produto.
 *
 * Orphans run {@link CONCORRENCIA} at a time: every transaction touches a different link, and two
 * orphans of one produto only read the same missing produto. Before it rethrows a failure, every
 * transaction already started settles, no new one starts, and every settled one is logged in plan
 * order.
 *
 * ## What a delete fires
 *
 * `onProdutoLojaIntegradaLinkChanged` (the `integracoesComProduto` anchor trigger,
 * `apps/loja-integrada/functions`) sees the delete and checks the produto's anchor: the produto
 * is missing, the core's guarded remove narrows `NOT_FOUND`, and nothing is written. It never
 * calls Loja Integrada. Nothing else watches these documents. Deleting a link changes nothing in
 * the store.
 *
 * ## The runner's `writes` figure
 *
 * The transactions commit outside the runner's `BatchWriter`; each delete that committed is
 * reported to it (`registrarCommitExterno`), so the closing `… N writes` equals `apagados=`.
 */

/** Link documents per key page. */
export const TAMANHO_DA_PAGINA = 500;
/** Produtos per `getAll`. */
export const GET_ALL_CHUNK = 200;
/** Orphans deleted at once. */
export const CONCORRENCIA = 8;
/**
 * The one field the produto reads project. Only `exists` is used; the mask keeps every other
 * field of a produto out of this process.
 */
export const CAMPO_DO_PRODUTO = ['paiId'] as const;
/** The `field` of every JSONL row: the whole document is the unit. */
export const ROTULO_DO_REGISTRO = 'documento';

/** `--apply` was refused before any delete. */
export class TetoDeOrfaosExcedido extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TetoDeOrfaosExcedido';
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(message);
}

/* -------------------------------------------------------------------------- */
/*                                   Reads                                     */
/* -------------------------------------------------------------------------- */

/** Every `produtolojaintegrada` document, page by page on the declared group key index. */
export async function lerVinculos(db: Firestore): Promise<VinculoLido[]> {
  const vinculos: VinculoLido[] = [];
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = db
      .collectionGroup(COLECAO_DOS_VINCULOS)
      .select(...CAMPOS_DO_VINCULO)
      .orderBy(FieldPath.documentId())
      .limit(TAMANHO_DA_PAGINA);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    for (const doc of snap.docs) {
      vinculos.push({ caminho: doc.ref.path, dados: doc.data() as Record<string, unknown> });
    }
    if (snap.size < TAMANHO_DA_PAGINA) return vinculos;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/** The ids among `ids` whose produto document exists. */
export async function produtosQueExistem(
  db: Firestore,
  ids: readonly string[],
): Promise<Set<string>> {
  const existentes = new Set<string>();
  for (let i = 0; i < ids.length; i += GET_ALL_CHUNK) {
    const refs = ids.slice(i, i + GET_ALL_CHUNK).map((id) => produtoCollection.docRef(db, {}, id));
    if (refs.length === 0) continue;
    const snaps = await db.getAll(...refs, { fieldMask: [...CAMPO_DO_PRODUTO] });
    for (const snap of snaps) if (snap.exists) existentes.add(snap.id);
  }
  return existentes;
}

/* -------------------------------------------------------------------------- */
/*                                   Write                                     */
/* -------------------------------------------------------------------------- */

/**
 * Delete one orphan if, inside the transaction, its produto is still missing and the link still
 * exists. Class A (`firestore-transaction-inventory.test.js`): the verdict comes from this
 * transaction's own reads alone.
 */
export async function apagarSeOrfao(db: Firestore, orfao: Orfao): Promise<Veredicto> {
  const produtoRef = produtoCollection.docRef(db, {}, orfao.produtoId);
  const vinculoRef = produtoLojaIntegradaLinkCollection.docRef(
    db,
    { produtoId: orfao.produtoId },
    orfao.linkId,
  );
  return db.runTransaction(async (tx) => {
    const [produto, vinculo] = await tx.getAll(produtoRef, vinculoRef, {
      fieldMask: [...CAMPO_DO_PRODUTO],
    });
    const veredicto = decidirNaTransacao({
      produtoExiste: produto?.exists === true,
      vinculoExiste: vinculo?.exists === true,
    });
    if (veredicto === VEREDICTO.apagar) tx.delete(vinculoRef);
    return veredicto;
  });
}

/** The apply leg's dependency, injectable so the tests can drive a race. */
export interface Dependencias {
  readonly apagarSeOrfao: (db: Firestore, orfao: Orfao) => Promise<Veredicto>;
}

export const DEPENDENCIAS: Dependencias = { apagarSeOrfao };

function linhaDoOrfao(o: Orfao): Record<string, unknown> {
  return { contaId: o.contaId, idLi: o.idLi, coberto: o.coberto };
}

/* -------------------------------------------------------------------------- */
/*                                 The body                                    */
/* -------------------------------------------------------------------------- */

export interface OpcoesDaPassagem {
  /** `--somente-cobertos`: keep the orphans no live link covers. */
  readonly somenteCobertos: boolean;
}

export function criarPassagem(
  opcoes: OpcoesDaPassagem,
  deps: Dependencias = DEPENDENCIAS,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return async function run(ctx: MigrationContext): Promise<MigrationSummary> {
    const vinculos = await lerVinculos(ctx.db);
    const ids = produtosDosVinculos(vinculos);
    const existentes = await produtosQueExistem(ctx.db, ids);
    const plano = planejar(vinculos, existentes);
    const docsScanned = vinculos.length + ids.length;

    for (const linha of linhasDoResumo(plano, opcoes.somenteCobertos)) log(linha);
    for (const caminho of plano.foraDoFormato) {
      ctx.sink.skip(caminho, ROTULO_DO_REGISTRO, null, 'fora-do-formato');
    }
    const selecionados = selecionar(plano, opcoes.somenteCobertos);
    const escolhidos = new Set(selecionados.map((o) => o.caminho));
    for (const o of plano.orfaos) {
      if (!escolhidos.has(o.caminho)) {
        ctx.sink.skip(o.caminho, ROTULO_DO_REGISTRO, linhaDoOrfao(o), 'sem-outro-vinculo-mantido');
      }
    }

    if (!ctx.apply) {
      for (const o of selecionados) {
        ctx.sink.change(o.caminho, ROTULO_DO_REGISTRO, linhaDoOrfao(o), null);
      }
      const recusa = recusaDoTeto(selecionados.length);
      if (recusa !== null) log(`[${NOME_DA_PASSAGEM}] ⚠️ --apply recusaria: ${recusa}`);
      log(`[${NOME_DA_PASSAGEM}] DRY-RUN: nada foi apagado.`);
      return { docsScanned, docsChanged: selecionados.length };
    }

    const recusa = recusaDoTeto(selecionados.length);
    if (recusa !== null) throw new TetoDeOrfaosExcedido(recusa);

    const { resultados, primeiraFalha } = await emPiscinaOrdenada(selecionados, CONCORRENCIA, (o) =>
      deps.apagarSeOrfao(ctx.db, o),
    );
    let apagados = 0;
    const mantidos = new Map<string, number>();
    resultados.forEach((r, i) => {
      const o = selecionados[i];
      if (r === undefined || o === undefined) return; // never started: a re-run decides it
      if (r.status === 'rejected') {
        // It may or may not have committed; the next dry run says which.
        ctx.sink.skip(o.caminho, ROTULO_DO_REGISTRO, linhaDoOrfao(o), 'falhou');
        return;
      }
      if (r.value === VEREDICTO.apagar) {
        ctx.sink.change(o.caminho, ROTULO_DO_REGISTRO, linhaDoOrfao(o), null);
        ctx.writer.registrarCommitExterno(1);
        apagados += 1;
        return;
      }
      ctx.sink.skip(o.caminho, ROTULO_DO_REGISTRO, linhaDoOrfao(o), r.value);
      mantidos.set(r.value, (mantidos.get(r.value) ?? 0) + 1);
    });
    const detalhes = [...mantidos.entries()].map(([k, n]) => ` ${k}=${n}`).join('');
    log(`[${NOME_DA_PASSAGEM}] apagados=${apagados}${detalhes}`);
    if (primeiraFalha !== undefined) throw primeiraFalha.reason;
    log(`[${NOME_DA_PASSAGEM}] Rode o dry-run de novo: deve ler 0 órfão(s) a apagar.`);
    return { docsScanned, docsChanged: apagados };
  };
}

if (isMainModule(import.meta.url)) {
  // The pass's own flag comes off first: the shared parser refuses any flag it does not know.
  const { somenteCobertos, resto } = separarOpcoes(process.argv.slice(2));
  await runMigration(NOME_DA_PASSAGEM, criarPassagem({ somenteCobertos }), resto);
}

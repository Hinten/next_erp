/**
 * **Amazon's binding of `produtos.integracoesComProduto`** (master plan step 9b): the
 * channel-shaped half of the anchor whose neutral half lives in `@delfrance/data/admin/produtos`
 * (`integracoesComProduto.ts`).
 *
 * Read that module's header FIRST. It carries the reasoning: the FAILURE ASYMMETRY (a conta
 * listed with no counting link costs a skipped row; a counting link with no entry is a SILENT
 * omission, so when in doubt over-include), the race discipline of the two writes (rule 7: the
 * add is tier 0, an `arrayUnion`; the remove is tier 1, re-derived inside the core's guarded
 * write from the closure this module hands it), and why only the array key is ever written.
 * Nothing here restates it. What is Amazon's:
 *
 * ## Who reads the array
 *
 * No Amazon backend. The stock and price flows (steps 12 and 13) find a SKU through the link
 * partition, and `../estrutura.test.ts` pins that no production module of this app but this one
 * names the field. Its readers are in the web: the `/produtos` badge and filter, the "não
 * suportado" aviso, and the per-produto push, which calls a conta only when a selected produto's
 * array names it. A missing conta there leaves a selection out of a push silently; an extra one
 * costs one call that finds nothing to send.
 *
 * ## What counts, and for whom
 *
 * 1. A `prodAmazon` doc counts when {@link contaDoLinkAmazon} reads its conta and
 *    `vinculoAmazonConta` its `sku` (`@delfrance/schemas`, beside the link schema, where their
 *    EQUAL and NEAR-MISS pairs live). No status field is read. The conta reader is re-exported
 *    here, and this module's suite pins that it IS that copy.
 * 2. A root stands for its family: its array lists a conta while it or one of its children holds
 *    a counting link of it, which is what the manual routes reach for a selected root
 *    (`listings/selecaoManual.ts`). A child's array follows its own links. Root and child are
 *    `sondasDoProduto`'s grammar (`listings/sondasVinculos.ts`), restated in
 *    {@link raizDoTitularAmazon} because the trigger's import closure may not reach `listings/`;
 *    the suite pins the two against each other, and {@link CAMPOS_INDICE_FILHOS_ANCORA_AMAZON}
 *    against the routes' own children query.
 *
 * ## The remove reads more than the add, and that prefix is REMOVE-ONLY
 *
 * Before its survivor read, the remove's closure reads the produto masked to the anchor (gone, or
 * not holding the conta ⇒ keep: nothing to remove, nothing more read), then the conta masked to
 * `tipo` (a document of another channel ⇒ keep: a link doc may name any conta, and this trigger
 * never strips another channel's entry). ⚠️ Those two answers mean "nothing to remove" and "not
 * ours to remove", NOT "a counting link survives". The core's read-derived add
 * (`adicionarContaSeViva`) reads the same closure as "a counting link survives", so this prefix
 * handed to an add would list a conta with no counting link. So the prefix is module-private, and
 * the two BARE survivor reads ({@link sobrevivemVinculosDoProdutoAmazon},
 * {@link sobrevivemVinculosDaFamiliaAmazon}) are the only closures exported: they make no by-id
 * read of a produto or a conta, which the suite pins.
 *
 * ## The survivor reads are UNFILTERED
 *
 * `firestore.indexes.json` declares no COLLECTION-scope `prodAmazon` index, so a `where` on the
 * conta would be an undeclared predicate (on Enterprise a silent scan, billed by data scanned:
 * root rule 1), and it would also miss the ref forms the shared reader folds. A produto's
 * partition is listed whole, projected to `CAMPOS_VINCULO_ANCORA_AMAZON`, and filtered with the
 * plan's two readers: the shape the stock discovery already runs. The children query is the
 * routes' own family read on the declared `produtos (paiId ASC, nome ASC)` composite, keys only,
 * bounded: more than {@link LIMITE_FILHOS_ANCORA_AMAZON} children ⇒ keep (over-inclusive).
 *
 * ⚠️ No multi-document atomic write is spelled in this app (`../estrutura.test.ts` bans the
 * call's name in every file): the guarded remove is the core's inventoried site, and this module
 * only hands it a closure, so the transaction inventory gains no row. ⚠️ Narrow subpaths only
 * (`@delfrance/data/admin/produtos`, `@delfrance/data/admin/collections`): this module sits in
 * the Cloud Functions entrypoint graph (`functions/src/onProdutoAmazonLinkChanged.ts`).
 * Clock-free and env-free. No `catch`: the core narrows NOT_FOUND and rethrows everything else
 * (root rule 6).
 */
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  integracaoCollection,
  produtoAmazonLinkCollection,
  produtoCollection,
} from '@delfrance/data/admin/collections';
import {
  adicionarConta,
  planLinkChange,
  removerContaSeOrfa,
  type SentinelasDeArray,
} from '@delfrance/data/admin/produtos';
import {
  CAMPOS_VINCULO_ANCORA_AMAZON,
  INTEGRACAO_TIPO,
  contaDoLinkAmazon,
  naoDocId,
  vinculoAmazonConta,
  type integracaoSchema,
  type produtoSchema,
} from '@delfrance/schemas';

/** The anchor's conta reader: the ONE copy, in `@delfrance/schemas` (the header's point 1). */
export { contaDoLinkAmazon };

/**
 * The produto field this binding maintains: the app's ONE spelling of it (`../estrutura.test.ts`
 * pins that no other production module names it).
 */
export const CAMPO_ANCORA =
  'integracoesComProduto' as const satisfies keyof typeof produtoSchema.shape;

/**
 * The children query's fields, in the declared composite's order: the equality on the parent,
 * then the order the index is sorted by. The SAME pair as the manual routes' family read, which
 * the suite pins, so a root's anchor never reaches less than they do. A child stored without
 * `nome` is outside both, and outside the produto schema.
 */
export const CAMPOS_INDICE_FILHOS_ANCORA_AMAZON = [
  'paiId',
  'nome',
] as const satisfies ReadonlyArray<keyof typeof produtoSchema.shape>;

/**
 * How many children a root's survivor read lists before it stops reading and answers "keep".
 * Over the bound the root keeps the conta: the over-inclusive direction.
 */
export const LIMITE_FILHOS_ANCORA_AMAZON = 50;

const [CAMPO_PAI, CAMPO_ORDEM] = CAMPOS_INDICE_FILHOS_ANCORA_AMAZON;

/** The conta field the remove's prefix reads, masked: never a credential field. */
const CAMPO_TIPO = 'tipo' as const satisfies keyof typeof integracaoSchema.shape;

/** Firestore's reserved document ids. */
const ID_RESERVADO = /^__.*__$/;

/** Firestore's cap on a document id, in UTF-8 bytes. */
const MAX_BYTES_ID_DOCUMENTO = 1_500;

/**
 * The array sentinels the core cannot import for itself (`packages/data/src/admin/**` may only
 * `import type` from `firebase-admin`).
 *
 * ⚠️ ONE object with NAMED keys, not two positional callbacks: both have the type
 * `(id: string) => unknown`, so a swap would compile and make the ADD path remove the conta.
 */
const SENTINELAS: SentinelasDeArray = {
  arrayUnion: (id) => FieldValue.arrayUnion(id),
  arrayRemove: (id) => FieldValue.arrayRemove(id),
};

/** A guarded read the core evaluates inside its own read set. */
type LeituraGuardada = (tx: Transaction) => Promise<boolean>;

/** The holder's parent pointer, as {@link lerTitularAmazon} reads it. */
export interface TitularAmazon {
  readonly paiId: unknown;
}

/* --------------------------------------------------------------------------
 * Pure helpers
 * ------------------------------------------------------------------------ */

/**
 * What a `prodAmazon` write means for the array, decided from the event payload ALONE.
 *
 * Only these move membership: a create or delete of a counting link, a conta re-pointed, and a
 * `sku` that becomes (or stops being) a non-empty string. Everything else costs zero reads: every
 * step-12/13 outcome write-back, any status field, and a conta ref rewritten between its equal
 * forms. `check` is a candidate for removal, never a decision.
 */
export function planejarMudancaDeLinkAmazon(
  antes: Record<string, unknown> | null,
  depois: Record<string, unknown> | null,
): { add: string[]; check: string[] } {
  return planLinkChange(antes, depois, vinculoAmazonConta, contaDoLinkAmazon);
}

/**
 * The root a holder's links also count for, or `null` when the holder IS a root: its `paiId`
 * when that is a string, a document id and not its own id (`sondasDoProduto`'s grammar; the
 * suite pins the two). Pure.
 */
export function raizDoTitularAmazon(produtoId: string, titular: TitularAmazon): string | null {
  const paiId = titular.paiId;
  return typeof paiId === 'string' && !naoDocId(paiId) && paiId !== produtoId ? paiId : null;
}

/**
 * Can no document carry this conta id? `naoDocId`'s answer, plus the two limits it does not
 * screen: a reserved `__…__` id and one over 1,500 UTF-8 bytes. `.doc()` builds a reference for
 * either and only the backend refuses it, so a by-id read inside the guarded write could fail
 * every redelivery under `retry: true` instead of answering "no document". Pure.
 */
function contaSemDocumentoPossivel(contaId: string): boolean {
  return (
    naoDocId(contaId) ||
    ID_RESERVADO.test(contaId) ||
    new TextEncoder().encode(contaId).length > MAX_BYTES_ID_DOCUMENTO
  );
}

/* --------------------------------------------------------------------------
 * IO
 * ------------------------------------------------------------------------ */

/**
 * The holder, read ONCE and masked to its parent pointer, or `null` when it has no document.
 * Outside any guarded write: a produto never changes its parent, so `paiId` is a fact, not a
 * decision predicate.
 */
export async function lerTitularAmazon(
  db: Firestore,
  produtoId: string,
): Promise<TitularAmazon | null> {
  const [snap] = await db.getAll(produtoCollection.docRef(db, {}, produtoId), {
    fieldMask: [CAMPO_PAI],
  });
  if (snap?.exists !== true) return null;
  const dados = (snap.data() ?? {}) as Record<string, unknown>;
  return { paiId: dados[CAMPO_PAI] };
}

/**
 * Add a conta to the produto's array: the core's tier-0 write, bound to this app's `FieldValue`.
 * `false` means the produto is gone (the core never re-creates it).
 */
export function adicionarContaAmazon(
  db: Firestore,
  produtoId: string,
  contaId: string,
): Promise<boolean> {
  return adicionarConta(db, produtoId, contaId, SENTINELAS);
}

/**
 * BARE survivor read: does `produtos/<produtoId>` hold a `prodAmazon` link that counts for
 * `contaId`? Its partition listed whole (no filter, no order, no limit), projected to
 * `CAMPOS_VINCULO_ANCORA_AMAZON`, filtered with the plan's two readers.
 *
 * Returns the closure a guarded write runs; it reads only through its `tx`, and never a produto
 * or a conta by id (the header: this is a form an add may receive).
 */
export function sobrevivemVinculosDoProdutoAmazon(
  db: Firestore,
  produtoId: string,
  contaId: string,
): LeituraGuardada {
  return async (tx) => {
    const snap = await tx.get(
      produtoAmazonLinkCollection.ref(db, { produtoId }).select(...CAMPOS_VINCULO_ANCORA_AMAZON),
    );
    return snap.docs.some((d) => {
      const dados = (d.data() ?? {}) as Record<string, unknown>;
      return contaDoLinkAmazon(dados) === contaId && vinculoAmazonConta(dados);
    });
  };
}

/**
 * BARE survivor read of a ROOT's family: the root's own partition, then its children (keys only,
 * at most {@link LIMITE_FILHOS_ANCORA_AMAZON} + 1 listed), then each child's partition, stopping
 * at the first counting link. More than the bound ⇒ `true` and no child partition is read.
 */
export function sobrevivemVinculosDaFamiliaAmazon(
  db: Firestore,
  raizId: string,
  contaId: string,
): LeituraGuardada {
  const daRaiz = sobrevivemVinculosDoProdutoAmazon(db, raizId, contaId);
  return async (tx) => {
    if (await daRaiz(tx)) return true;
    const filhos = await tx.get(
      produtoCollection
        .ref(db, {})
        .where(CAMPO_PAI, '==', raizId)
        .orderBy(CAMPO_ORDEM)
        .select()
        .limit(LIMITE_FILHOS_ANCORA_AMAZON + 1),
    );
    if (filhos.docs.length > LIMITE_FILHOS_ANCORA_AMAZON) return true;
    for (const filho of filhos.docs) {
      if (await sobrevivemVinculosDoProdutoAmazon(db, filho.id, contaId)(tx)) return true;
    }
    return false;
  };
}

/**
 * The remove-only prefix (the header): the produto masked to the anchor, then the conta masked to
 * `tipo`, and only then `sobrevive`. Module-private: NEVER handed to an add.
 *
 * - No produto document, or an anchor that is not an array or does not hold `contaId` by EXACT
 *   equality (the equality `arrayRemove` applies) ⇒ keep, nothing more read.
 * - A conta document whose `tipo` is not Amazon's, an absent `tipo` included ⇒ keep: every doubt
 *   goes to over-inclusion. A conta id no document can carry
 *   ({@link contaSemDocumentoPossivel}) has no document, so it is not read. No document, or
 *   Amazon's ⇒ the survivor read decides.
 */
function soDeRemocao(
  db: Firestore,
  produtoId: string,
  contaId: string,
  sobrevive: LeituraGuardada,
): LeituraGuardada {
  return async (tx) => {
    const [produto] = await tx.getAll(produtoCollection.docRef(db, {}, produtoId), {
      fieldMask: [CAMPO_ANCORA],
    });
    if (produto?.exists !== true) return true;
    const lista: unknown = ((produto.data() ?? {}) as Record<string, unknown>)[CAMPO_ANCORA];
    if (!Array.isArray(lista) || !lista.includes(contaId)) return true;
    if (!contaSemDocumentoPossivel(contaId)) {
      const [conta] = await tx.getAll(integracaoCollection.docRef(db, {}, contaId), {
        fieldMask: [CAMPO_TIPO],
      });
      const tipo: unknown = ((conta?.data() ?? {}) as Record<string, unknown>)[CAMPO_TIPO];
      if (conta?.exists === true && tipo !== INTEGRACAO_TIPO.amazon) return true;
    }
    return sobrevive(tx);
  };
}

/**
 * Drop a conta from a produto's array once the guarded re-read proves it holds no counting link
 * of it: the core's tier-1 write, bound to the remove-only prefix around
 * {@link sobrevivemVinculosDoProdutoAmazon}. For a CHILD's own links.
 *
 * `true` when the conta was removed; `false` when it was kept or the produto is gone.
 */
export function removerContaAmazonSeOrfa(
  db: Firestore,
  produtoId: string,
  contaId: string,
): Promise<boolean> {
  return removerContaSeOrfa(
    db,
    produtoId,
    contaId,
    soDeRemocao(db, produtoId, contaId, sobrevivemVinculosDoProdutoAmazon(db, produtoId, contaId)),
    SENTINELAS,
  );
}

/**
 * The same write for a ROOT, around {@link sobrevivemVinculosDaFamiliaAmazon}: the root keeps the
 * conta while any member of its family holds a counting link of it.
 */
export function removerContaDaRaizAmazonSeOrfa(
  db: Firestore,
  raizId: string,
  contaId: string,
): Promise<boolean> {
  return removerContaSeOrfa(
    db,
    raizId,
    contaId,
    soDeRemocao(db, raizId, contaId, sobrevivemVinculosDaFamiliaAmazon(db, raizId, contaId)),
    SENTINELAS,
  );
}

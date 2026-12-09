import { createHash } from 'node:crypto';

import {
  derivarFilhoUnico,
  espelhoArmazenadoDoMembro,
  type ParentParaMembroUnico,
  skuPaiDoMembroUnico,
} from '@delfrance/schemas';

/**
 * The pure decision behind the #1398 conversion: turn a legacy **Produto
 * Simples** — a root produto with no children, holding its own stock — into a
 * **family of one**.
 *
 * ## ⭐ The existing document BECOMES the sole child; the PARENT is new
 *
 * The first version of this script kept the id on the parent and minted a child
 * at `sha256(parentId)`, then moved the available units onto it. That made the
 * conversion responsible for every reference to the old id — and on the
 * 2026-12-03 rehearsal corpus that was **30,480 kit composition references**
 * (one print produto was a component of 12,192 kits), a reserved remainder
 * stranded on the parent for a human to move, an estoque ledger left behind on a
 * document nobody sells any more, and units booked after the conversion swept by
 * nothing.
 *
 * Inverted, every one of those references is already right. The existing
 * document keeps its id, its estoque rows, their `historicoEstoque` ledger, its
 * `imposto`/`extraData` subdocs, its channel link subcollections, and every
 * kit, pedido line and `estoqueAplicado` key that names it — it only gains a
 * `paiId`. The conversion mints a NEW parent: a wrapper the `/produtos` list
 * shows (it lists roots only) and the operator edits, whose `filhoUnicoId`
 * points at the existing document. Nothing moves, so nothing can be lost
 * between two commits, and a reservation is released from the row it was taken
 * on.
 *
 * ⚠️ Setting `paiId` on an existing document is the ONE documented exception to
 * the owner's rule that a produto never changes its parent (2026-11-27, #2243).
 * It is Admin-only (rules do not bind it), it only ever turns a childless ROOT
 * into the sole child of a parent minted in the same atomic batch, and #2243's
 * `paiId`-writer inventory must list this file as an `exception`, not as
 * create-shaped.
 *
 * `migrate.ts` does the Firestore I/O and nothing else. Everything that decides
 * what changes lives here, so it can be unit-tested in `ci.yml`.
 *
 * ## Why a produto that already sells on Mercado Livre is SKIPPED
 *
 * ⛔ Converting one would break a live listing, in both models.
 *
 * Under **User Products**, publish's `'adotar'` arm is what seeds the sole
 * member's link with the existing item id. Give the produto a family here and
 * publish's fan-out runs from a parent with no link — so it POSTs a *second*
 * item, and `sweepRemovedMembers` then confirms the original as an orphan and
 * pauses-then-closes it. A live, selling listing with its sales history and its
 * ranking, gone, because a backfill was tidy.
 *
 * Under the **legacy** model the failure is quieter and just as real: a childless
 * produto publishes through `buildItemPayload` as a simple item, and one child
 * turns its next republish into a `variations[]` payload for a listing that has
 * none.
 *
 * So the rule is one line and covers both: **a produto carrying any
 * `produtoMercadoLivre` link is not this script's.** Those keep the shape they
 * have, which read-tolerance already handles correctly — a childless produto
 * resolves to itself — and publish converts them when it next runs. The count of
 * them is reported, because "the script skipped 300 produtos" must be a number a
 * human reads, not an inference.
 *
 * ## Why Shopee- and Loja Integrada-linked produtos are SKIPPED too
 *
 * ⛔ The inversion moves the sellable unit under a parent, and both channels
 * require their link to sit on a ROOT. Converting would strand the link on the
 * child:
 *
 *  - **Shopee** — the product import refuses a link whose owner carries a `paiId`
 *    (`linkSobFilho`, `apps/shopee/lib/shopee/produtos/resolveProduto.ts`), so a
 *    re-import would refuse the listing; publish and the draft flow refuse it; and
 *    the stock/price discovery sweeps enumerate roots only (`paiId == null`,
 *    `descobertaEstoque.ts`), so the new parent — which owns no `prodshopee` —
 *    would be found and the listing under the child never pushed.
 *  - **Loja Integrada** — the import cascade reads an owner with a `paiId` as
 *    `forma-ilegivel` and refuses it as `forma-diferente`
 *    (`apps/loja-integrada/lib/lojaIntegrada/importacao/resolucao.ts`): a re-import
 *    of that store product would stop matching.
 *
 * Any link document at all skips the produto — a Shopee draft, a hidden or blocked
 * LI link included. Those keep the Produto Simples shape every reader still
 * tolerates (a childless root resolves to itself), and each is counted.
 *
 * Amazon is NOT skipped: its links are a collection group keyed by SKU, the owner
 * is resolved through `unidadeVendavelDaRaiz`, and the sellable unit keeps its id
 * and its SKU.
 */

/* -------------------------------------------------------------------------- */
/*                                  The plan                                  */
/* -------------------------------------------------------------------------- */

/** Why a candidate is not converted. Every one is reported, never silent. */
export type MotivoPular =
  /** Already a family — the conversion ran, or publish/the importer got there first. */
  | 'ja-tem-filho'
  /** Carries a `paiId`: it is a child, not a root. */
  | 'nao-e-raiz'
  /** ⛔ Has a Mercado Livre link. See the module header — publish owns this one. */
  | 'tem-vinculo-mercado-livre'
  /** ⛔ Has a Shopee link (`prodshopee`). See the module header. */
  | 'tem-vinculo-shopee'
  /** ⛔ Has a Loja Integrada link (`produtolojaintegrada`). See the module header. */
  | 'tem-vinculo-loja-integrada'
  /**
   * ⛔ Its own sku ends in the sole-member suffix (`-UN`). Once it carries a
   * `paiId`, the despacho checkout's `buildScanIndex` reads that suffix as
   * DERIVED and registers the stripped code for it — `PARAFUSO` for a produto
   * really called `PARAFUSO-UN`, whose new parent is ALSO `PARAFUSO-UN` — so a
   * scan of some other produto's code would check this line off. See
   * {@link skuTerminaNoSufixoDoMembro}.
   */
  | 'sku-com-sufixo-de-membro';

export type PlanoDeConversao =
  | { tipo: 'pular'; motivo: MotivoPular }
  | {
      tipo: 'converter';
      /** The NEW parent's id — {@link idDoPaiNovo} of the existing document. */
      paiId: string;
      /** The new parent document, full. Written with `create`, never `set`. */
      paiDoc: Record<string, unknown>;
      /** The patch on the EXISTING document, which becomes the sole child. */
      filhoPatch: Record<string, unknown>;
    };

export interface EntradaConversao {
  produtoId: string;
  /** The existing produto's stored document, raw and FULL (not a projection). */
  produto: Record<string, unknown>;
  /** Does it already have at least one child? */
  temFilhos: boolean;
  /** Does it carry any `produtoMercadoLivre` link doc? */
  temVinculoMercadoLivre: boolean;
  /** Does it carry any `prodshopee` link doc (a draft included)? */
  temVinculoShopee: boolean;
  /** Does it carry any `produtolojaintegrada` link doc (hidden or blocked included)? */
  temVinculoLojaIntegrada: boolean;
}

/**
 * Would a reader that strips the sole-member suffix from a CHILD's sku invent a
 * parent code for this one? Exactly the gate `buildScanIndex`
 * (`apps/web/app/(app)/despacho/checkout/_components/resolveScan.ts`) applies to
 * a produto with a `paiId`: {@link skuPaiDoMembroUnico} answers something other
 * than the sku itself. Shared helper, so the two cannot drift on what "ends in
 * the suffix" means (a bare `-UN` strips to nothing and is answered unchanged —
 * no alias, no skip).
 */
export function skuTerminaNoSufixoDoMembro(sku: unknown): boolean {
  if (typeof sku !== 'string') return false;
  const base = skuPaiDoMembroUnico(sku);
  return base !== null && base !== sku.trim();
}

/* -------------------------------------------------------------------------- */
/*                                 Doc ids                                    */
/* -------------------------------------------------------------------------- */

/**
 * The new parent's produto id, derived from the existing document's.
 *
 * Deterministic, so the run is re-runnable without a marker: a second pass finds
 * the existing document already carrying `paiId` (a child, `nao-e-raiz`) and the
 * parent a family of one whose pointer is already right (`ja-correto`). The salt
 * keeps it apart from the id publish's retired `'criar'` arm minted for a sole
 * MEMBER (`sha256(<id>|up-sole-member)`, `upSoleMember.ts`) — that one named a
 * child, this one names a parent, and the two must never collide.
 *
 * ⚠️ It is NOT shared through `packages/schemas`, which `apps/web` reaches in the
 * browser: `node:crypto` has no place in that bundle. The formula is pinned by a
 * literal in `transform.test.ts` instead.
 */
export function idDoPaiNovo(produtoId: string): string {
  return createHash('sha256').update(`${produtoId}|familia-de-um-pai`).digest('hex');
}

/* -------------------------------------------------------------------------- */
/*                         The new parent's document                          */
/* -------------------------------------------------------------------------- */

/** A list field, or `null` — the schema's `.nullable().default(null)` shape. */
const listaOuNull = (v: unknown): unknown[] | null => (Array.isArray(v) ? [...v] : null);

/**
 * The fields the new parent carries that are NOT part of the member mirror — the
 * ones a family-of-one PARENT owns in a produto born that way (`Novo produto`:
 * the parent gets the full form, `buildMembroUnicoWriteOps`), copied verbatim
 * from the existing document. Each has a reader that looks at the PARENT:
 *
 *  - `precos`/`custo`/`propagatePriceToChildren` — a child's price is read
 *    through `precoDoFilhoNaTabela`, which answers the PARENT's entry while the
 *    parent propagates. `precos` must be an EXACT copy: P's create fires
 *    `onProdutoChanged`'s propagation (`paiId == null` and propagating), which
 *    compares the child's map with `samePrecos` and writes only on a difference
 *    — an exact copy is what makes that trigger a no-op.
 *  - `fotos`/`videos`/`anexos`/`fotosArquivosIds` — the `/produtos` `foto`
 *    column and the editor. The `arquivos` stay OWNED by the existing document
 *    (ownership is the storage path `produtos/<owner>/…`, and both orphan sweeps
 *    re-verify against that owner only), so the child must keep its own
 *    references: that is what protects the bytes, and the parent's copy is a
 *    second reference, never the only one.
 *  - `integracoesComProduto` — the per-conta anchor. Root-enumerated sweeps
 *    (`paiId == null AND integracoesComProduto array-contains <conta>`) and the
 *    Amazon/Loja Integrada anchors expect a ROOT to list its children's contas,
 *    and the child keeps its own for the family expansion. A parent with `[]`
 *    would drop the family out of every root-enumerated sweep.
 *  - the remaining catalogue fields (`codFornecedor`, `tabelaDeMedidasModaUid`,
 *    `ofereceFreteGratis`, `permiteVendaSemEstoque`, `crossdocking`), so the
 *    produto an operator now opens from `/produtos` reads as the one they knew.
 */
function camposDoPai(p: Record<string, unknown>): Record<string, unknown> {
  return {
    precos: p.precos ?? null,
    custo: p.custo ?? null,
    // Absent ⇒ the schema default (true). A childless root's flag had no
    // children to act on, so whatever it stores is carried as it is.
    propagatePriceToChildren: p.propagatePriceToChildren !== false,
    fotos: listaOuNull(p.fotos),
    videos: listaOuNull(p.videos),
    anexos: listaOuNull(p.anexos),
    fotosArquivosIds: listaOuNull(p.fotosArquivosIds),
    integracoesComProduto: listaOuNull(p.integracoesComProduto) ?? [],
    codFornecedor: p.codFornecedor ?? null,
    tabelaDeMedidasModaUid: p.tabelaDeMedidasModaUid ?? null,
    ofereceFreteGratis: p.ofereceFreteGratis === true,
    permiteVendaSemEstoque: p.permiteVendaSemEstoque === true,
    crossdocking: p.crossdocking ?? null,
  };
}

/**
 * The new parent's document, built from the existing produto it will wrap — the
 * INVERSE of `montarMembroUnico`.
 *
 * ## The mirror fields: `espelhoArmazenadoDoMembro` of the child, so the mirror starts in sync
 *
 * After the conversion the parent is the document an operator edits, and
 * `onProdutoChanged.sincronizarMembroUnico` keeps the member in step with a
 * THREE-WAY merge: a field moves only while the member still holds
 * `espelhoDoMembroUnico(paiAntes)[campo]`. Building the parent's mirrored fields
 * from `espelhoArmazenadoDoMembro(filho)` — the same normalisation the merge
 * applies to the member — makes `espelhoDoMembroUnico(pai)` equal the member's
 * stored projection on every plain field and on the four kit fields as a unit,
 * so the first edit of `nome`, a dimension, the categoria or the kit propagates
 * instead of reading as an operator divergence that freezes it for good.
 *
 * ## ⚠️ `sku`: BOTH documents keep the bare code — the member's is never re-derived
 *
 * The existing document is the sellable unit every channel listing, Balanço scan
 * and pedido line already knows by its SKU, and this script exists to change
 * nothing they read. So the member keeps `sku` exactly as stored, and the parent
 * carries the same trimmed code. That is the legacy "verbatim mirror" shape every
 * reader already folds: the order resolver's root rung (`sku` + `paiId == null`)
 * matches the parent alone and hops it to the member (`resolveProdutoPorSku.ts`),
 * the Balanço collapses parent + sole member (`colapsarPaiEFilhoUnico`), and
 * `ehMembroUnicoImplicito` accepts `sku === raiz.sku`.
 *
 * The alternatives are worse. A parent with NO sku leaves the order resolver to
 * its unscoped rung (a "sem vínculo" warning on every sale, and a KIT binds its
 * mirror instead of the parent that owns the composition). Renaming the member
 * to `<sku>-UN` changes the identity of a produto channels already sell.
 *
 * The cost is stated, not hidden: `espelhoDoMembroUnico(pai).sku` is `<sku>-UN`,
 * so the three-way merge reads `sku` as operator-diverged and a later sku edit
 * on the parent does NOT propagate to the member. That is the safe direction —
 * the member's sku is the channel identity, edited on the member itself.
 *
 * ⚠️ Taxonomy (`grupoDeVariacoesUid`/`variacoesUid`) is null on the parent and
 * left untouched on the member: a childless legacy root has no variation group
 * to inherit.
 */
export function montarPaiDoMembroUnico(
  filhoId: string,
  filho: Record<string, unknown>,
): Record<string, unknown> {
  const espelho = espelhoArmazenadoDoMembro(filho as ParentParaMembroUnico);
  return {
    ...espelho,
    ...camposDoPai(filho),
    paiId: null,
    filhoUnicoId: filhoId,
    ordem: null,
    grupoDeVariacoesUid: null,
    variacoesUid: null,
  };
}

/* -------------------------------------------------------------------------- */
/*                  The pointer, for a family that ALREADY exists              */
/* -------------------------------------------------------------------------- */

/** Why a family that already exists gains no pointer. Every one is reported. */
export type MotivoSemPonteiro =
  /** The fresh re-check found no child after all — pass 1's snapshot was stale. */
  | 'sem-filhos'
  /** More than one child: there is no single sellable unit to point at. */
  | 'muitos-filhos'
  /** ⛔ A produto whose only child is ITSELF. Corrupt, and reported. */
  | 'filho-e-o-proprio-pai'
  /** Already correct — the common case on a re-run. */
  | 'ja-correto'
  /**
   * ⛔ A stamp WOULD be due, but some kit names this produto and its parent
   * still holds AVAILABLE units. See {@link planejarPonteiro} — the pointer move
   * itself is what repoints those kits, through `onProdutoChanged`.
   */
  | 'residuo-disponivel-no-pai';

export type PlanoDePonteiro =
  | { tipo: 'nada'; motivo: MotivoSemPonteiro }
  /**
   * A stamp would be due, the produto is named by a kit, and the parent's
   * estoque has not been read yet: read it and plan again with
   * `disponivelNoPai`. Asked for only here, so the read stays bounded by the
   * kit-component set rather than by the corpus.
   */
  | { tipo: 'provar-residuo' }
  | {
      tipo: 'estampar';
      filhoUnicoId: string;
      /** The value being replaced, when there was a (wrong) one. Reported as DRIFT. */
      substituiu: string | null;
    };

/**
 * Stamp `filhoUnicoId` on a family of one that already exists.
 *
 * ## ⚠️ Why this is the migration's job at all
 *
 * Nothing backfills the pointer. Its four writers — ML publish, the ML importer,
 * `VariationManager` and produto creation — all fire on a WRITE, and
 * `apps/functions` only ever reads it. So a family publish created before #1398
 * keeps a null pointer for ever: `unidadeVendavel` resolves it to the PARENT,
 * whose available stock publish already moved to the child, and every kit naming
 * it reads 0. That is #1398's opening symptom, and without this arm it survives
 * its own migration untouched.
 *
 * ## ⚠️ It moves NO stock, deliberately
 *
 * Units already sitting on such a parent stay there. Relocating them is a
 * different operation with different arithmetic (the census sizes it as
 * `--target residuais`), and folding it in here would make one pass responsible
 * for two invariants. What keeps those units visible meanwhile is the reader's
 * family fallback, not this function.
 *
 * ## ⛔ ...which is why a kit-named family with a residue gets NO pointer
 *
 * The stamp is not inert. A run inside the cutover window fires triggers, and
 * `onProdutoChanged.reapontarKitsQueReferenciam` answers a pointer move
 * (null/wrong → child) by repointing every kit that names the parent at the
 * child, with no stock check — its docblock assumes the parent's stock has just
 * moved, which holds for publish's `'adotar'` arm but NOT for this arm, which
 * moves nothing. On a family whose parent still holds AVAILABLE units that turns
 * a working kit into a broken one: `bulkEstoquePlan` joins
 * `estoques.parentId equalAny componentesKitKeys`, so the child's missing row
 * scores 0 and the sweep pushes 0 to ML, and `calcularAlteracoesEstoque` keys
 * the sale on the raw map key, booking `0 − qty` on the child.
 *
 * Phase 2's own residue guard cannot undo that: it only stops the SCRIPT's
 * rewrite, and runs after the trigger already did the damage. So the decision is
 * taken here, before the write that would fire it — and a dry run, which fires
 * nothing, reports exactly what `--apply` will do.
 *
 * Scoped to produtos some kit names: a residue with no kit pointing at it harms
 * nothing through the trigger, and the pointer is still worth having (the
 * reader's family fallback keeps the parent's units visible meanwhile).
 *
 * ⚠️ AVAILABLE units (`moveriaTotal`), never "any stock": a parent holding only a
 * RESERVED remainder already satisfies #1398's invariant, matching phase 2's
 * guard and the runbook.
 *
 * ⚠️ The CONVERSION never reaches this arm for a produto it converts in the same
 * run: the new parent is minted pointing at the existing document, and a
 * re-run finds the pointer already right (`ja-correto`).
 *
 * @param filhos the LIVE child set, re-read rather than taken from pass 1's
 *   snapshot. Two entries are enough: the answer is only ever "exactly one or not".
 * @param nomeadoPorKit some produto's `componentesKit` names this one.
 * @param disponivelNoPai the parent's `moveriaTotal`, or `null` when it has not
 *   been read — the planner then answers `provar-residuo` instead of guessing.
 */
export function planejarPonteiro(args: {
  produtoId: string;
  filhoUnicoIdArmazenado: string | null | undefined;
  filhos: readonly { id: string }[];
  nomeadoPorKit: boolean;
  disponivelNoPai: number | null;
}): PlanoDePonteiro {
  if (args.filhos.length === 0) return { tipo: 'nada', motivo: 'sem-filhos' };
  const derivado = derivarFilhoUnico(args.filhos);
  if (derivado === null) return { tipo: 'nada', motivo: 'muitos-filhos' };
  // ⛔ A produto whose `paiId` names itself. `derivarFilhoUnico` does not check
  // this — it takes a child SET and has no parent to compare against — and a
  // pointer to self would make every stock read resolve in a circle.
  if (derivado === args.produtoId) return { tipo: 'nada', motivo: 'filho-e-o-proprio-pai' };

  const armazenado = args.filhoUnicoIdArmazenado ?? null;
  if (armazenado === derivado) return { tipo: 'nada', motivo: 'ja-correto' };
  // ⛔ Only once a stamp is really due — `ja-correto` moves no pointer, fires
  // nothing, and must not pay an estoque read. See the docblock.
  if (args.nomeadoPorKit) {
    if (args.disponivelNoPai === null) return { tipo: 'provar-residuo' };
    if (args.disponivelNoPai > 0) return { tipo: 'nada', motivo: 'residuo-disponivel-no-pai' };
  }
  // A stored pointer that disagrees with the live child set is DRIFT, and the
  // live set wins: `derivarFilhoUnico` is the only producer of this value.
  return { tipo: 'estampar', filhoUnicoId: derivado, substituiu: armazenado };
}

/**
 * Plan one produto's conversion, or say why it is skipped.
 *
 * ## ⚠️ What the existing document's patch carries — and what it must not
 *
 * `paiId` (the exception above), the stamp, and `filhoUnicoId: null` ONLY when a
 * stale pointer is stored: a child never points at a child, and `ehFamiliaDeUm`'s
 * `paiId` guard would ignore it anyway, but a stale value left on the sellable
 * unit is a denormalisation nothing would ever correct. Everything else —
 * `sku`, media, `precos`, kit fields, `integracoesComProduto` — is left exactly
 * as stored: those are what every existing reference reads.
 *
 * ## ⚠️ Idempotence is structural, not a flag
 *
 * After a successful run the existing document carries `paiId`, so a second pass
 * skips it as `nao-e-raiz`, and the parent reaches `migrate.ts`'s pointer arm as
 * a family of one whose pointer already matches (`ja-correto`, no write). The
 * new parent's id is derived from the child's, so there is nothing to look up.
 * Unlike the first version, nothing is stranded by that short-circuit: no unit
 * was ever moved, so a unit booked after the conversion lands on the sellable
 * unit like any other.
 */
export function planejarConversao(entrada: EntradaConversao): PlanoDeConversao {
  if (entrada.produto.paiId != null) return { tipo: 'pular', motivo: 'nao-e-raiz' };
  if (entrada.temFilhos) return { tipo: 'pular', motivo: 'ja-tem-filho' };
  if (entrada.temVinculoMercadoLivre) {
    return { tipo: 'pular', motivo: 'tem-vinculo-mercado-livre' };
  }
  if (entrada.temVinculoShopee) return { tipo: 'pular', motivo: 'tem-vinculo-shopee' };
  if (entrada.temVinculoLojaIntegrada) {
    return { tipo: 'pular', motivo: 'tem-vinculo-loja-integrada' };
  }
  if (skuTerminaNoSufixoDoMembro(entrada.produto.sku)) {
    return { tipo: 'pular', motivo: 'sku-com-sufixo-de-membro' };
  }

  const paiId = idDoPaiNovo(entrada.produtoId);
  const filhoPatch: Record<string, unknown> = { paiId };
  if (entrada.produto.filhoUnicoId != null) filhoPatch.filhoUnicoId = null;
  return {
    tipo: 'converter',
    paiId,
    paiDoc: montarPaiDoMembroUnico(entrada.produtoId, entrada.produto),
    filhoPatch,
  };
}

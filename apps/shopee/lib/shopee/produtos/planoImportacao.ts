/**
 * **The plan** of the Shopee listing import (#1517, step 9): everything the
 * importer has already READ (`PreparoImportacaoShopee`) → every write it is
 * going to make, as ORDERED DATA (`PlanoImportacaoShopee`). Nothing here
 * executes anything.
 *
 * Pure: no Firestore, no wire call, no ambient clock read and nothing from the
 * Next runtime. That is what makes the CLI's dry run structurally write-free —
 * it stops here — and what lets the whole decision surface of an import be
 * tested with literals.
 *
 * ## ⚠️ THE WRITE ORDER, and why each step sits where it does
 *
 * `aplicarImportacaoShopee` (wave 5) executes the plan in exactly this order:
 *
 *  1. **taxonomia** — the `grupoDeVariacoes` creates and guarded patches. First,
 *     because a conflict that loses its bounded retries refuses the ITEM
 *     (`taxonomia-em-conflito`) and must do so **before any produto write**:
 *     proceeding with a partial taxonomy leaves children whose combinations
 *     mismatch on the next import, and the combination rung then mints
 *     DUPLICATE children — a permanent duplicate bought for a transient
 *     conflict.
 *  2. **categorias** — create-if-absent, root→leaf, so a child's
 *     `categoriaPaiOuterRef` always points at a document that already exists.
 *  3. **the guarded price patch** (`precosPai`), on the UPDATE path only, and
 *     **BEFORE** the produto merge. Its precondition is the `updateTime` of the
 *     PREPARO's read of that produto — the read this plan was derived from,
 *     carried as {@link EscritaDePrecos.lastUpdateTime} — never a re-read in the
 *     writer. So the window it guards is the whole preparo → patch span: any
 *     write to the produto document in it (an operator saving the editor, the
 *     item webhook, a retrying import) fails FAILED_PRECONDITION and the
 *     importer re-plans once. Steps 1 and 2 write no produto document, so the
 *     import never invalidates its own stamp before the patch; the merge always
 *     writes (it carries `ultimaModificacao`), which BUMPS `updateTime`, and
 *     running it first would fail every price-writing import. When the listing
 *     turns an existing produto with NO children into a family, the family
 *     rule's `propagatePriceToChildren` rides this same patch, so price and flag
 *     land together or not at all. The CREATE-race arm's patch
 *     (`precosPaiNaCorrida`) has no preparo read behind it — the cascade never
 *     found that document — so the writer reads the collided document once,
 *     asks whether it has a child, and patches against THAT read, still BEFORE
 *     the arm's merge. ⚠️ The guard sees the PARENT DOCUMENT only: a child
 *     created in the window without a write to the parent (the ERP's own
 *     family-forming writer does stamp `filhoUnicoId` there in the same atomic
 *     write, and is seen) leaves the stamp alone, so the patch lands on a parent
 *     that now has a child, and `onProdutoChanged` then propagates the parent's
 *     map onto that child whenever the flag it ends with is not `false`.
 *  4. **the produto**, 5. **extraData**, 6. **estoque**, 7. **the parent link** —
 *     the link last of the four because its document path is what every child
 *     link points AT.
 *  8. **the children**, each in the same internal order (price patch → produto →
 *     estoque → link), each patch guarded by the preparo's read of THAT child.
 *     No earlier step of this import writes a child document; the one other
 *     writer that can move a child's stamp mid-run is `onProdutoChanged`
 *     mirroring the parent merge onto a sole member, and that is a concurrent
 *     writer like any other — the patch loses and the item re-plans.
 *  9. **`filhoUnicoId`** — after the child set is final, in the same unit of
 *     work, because it is a denormalisation of exactly that set.
 * 10. **the photos** — last, separate and RETRIABLE. The legacy committed its
 *     batch and then downloaded, leaving a produto with no images and no record
 *     that images were owed.
 *
 * ## ⚠️ Three refusals, all raised BEFORE a plan exists
 *
 * {@link planejarImportacaoShopee} throws `ShopeeImportBlockedError` for
 * `item-deletado`, `sem-nome` and `vinculo-inconsistente` before it builds
 * anything. That is the contract the job relies on to contain a blocked item: it
 * leaves no half-written produto, no half-written link and no orphan grupo
 * behind, so the next dispatch may retry the same id from a clean state.
 *
 * ## ⚠️ No clock, no microseconds
 *
 * `nowMs` arrives on the preparo — ONE read per dispatch, handed down. No
 * module under `produtos/` reads the ambient clock and none holds a microsecond
 * helper: every stamp this plan carries is MILLISECONDS, and Shopee's own
 * `create_time` / `update_time` (wire SECONDS) are never STORED. The one place
 * `create_time` is read at all is a DRAFT's adoption (#1911, below): it rides
 * {@link EscritaDeAdocaoDeRascunho.adocao} as the input the writer re-derives
 * the adoption from, and never reaches a document.
 *
 * ## ⚠️ The parent link may ADOPT a draft (#1911, D5 / K1-8)
 *
 * When the cascade hands over a DRAFT to adopt (`DocumentoLido.rascunhoAdotado`,
 * decided in `resolveProduto.ts` only for a draft that carries ATTEMPT evidence
 * and a listing created inside that attempt's window), the parent link is
 * {@link EscritaDeAdocaoDeRascunho} instead of a `merge`: the import's fields
 * WITHOUT the `...existente` spread (an `update` leaves every unnamed key
 * alone, so the same patch is valid against whatever the writer reads), the
 * first-time-only `dataCadastro` apart, and the keys that say "a publish is
 * still deciding" cleared — `publicacaoEmCurso`, `criacaoIncertaDesde` (with
 * its `criacaoIncertaSku`) and `falhaPublicacao`. Leaving the lock behind would read the listing
 * `em-andamento` / `incerta` for ever and block the produto's other drafts on
 * the conta. `links.ts` writes it as rule 7 tier 1.
 */
import type { ShopeeCategoria, ShopeeModel } from '@delfrance/integrations-shopee';
import { toOuterRef, type ImportacaoShopeeOptions } from '@delfrance/schemas';

import { MOTIVO_IMPORT_BLOQUEADO, ShopeeImportBlockedError } from './errosImportacao';
import { temModelosDe, type GrupoMemo, type ItemLido } from './itemLido';
import {
  CAMPOS_DO_PRECO_DA_FAMILIA,
  caminhoDoLinkDaListagem,
  dadosLinkListagem,
  dadosLinkVariacao,
  ehListagemDeletada,
  mapearFilho,
  mapearProdutoPai,
  type LinhaEstoqueLida,
  type MotivoEstoqueIgnorado,
  type MotivoPrecoIgnorado,
  type PaiDoFilhoShopee,
} from './mapeamento';
import type { MotivoSemPar } from './resolveProduto';
import {
  planejarTaxonomia,
  tiersDoItem,
  type ComboResolvido,
  type GrupoPlanejado,
} from './taxonomiaShopeeCore';

/* -------------------------------------------------------------------------- */
/*  The preparo — everything the IO layer already read                         */
/* -------------------------------------------------------------------------- */

/** A document this import already resolved, with the id it lives at. */
export interface DocumentoLido {
  readonly id: string;
  readonly raw: Record<string, unknown>;
  /**
   * The snapshot's write stamp. Set on every PRODUTO the cascade reads, because
   * the guarded price patch asserts it ({@link EscritaDePrecos.lastUpdateTime});
   * absent on a link row, whose write nothing guards. `unknown` because it is
   * the Admin SDK's `Timestamp` and nothing here reads it — it is handed
   * straight back to `update()`, the `DocumentoDeGrupo.updateTime` precedent.
   */
  readonly updateTime?: unknown;
  /**
   * `true` ONLY on the parent link the cascade found by ADOPTION (#1911, D5 /
   * K1-8): a DRAFT of this produto and conta that carries attempt evidence and
   * whose window holds this listing's `create_time` (`resolveProduto.ts`). The
   * plan then writes {@link EscritaDeAdocaoDeRascunho}, never a `merge`. Absent
   * on every other document — a rung-1 link, a produto, a child row.
   */
  readonly rascunhoAdotado?: boolean;
}

/** What the parent cascade settled. */
export interface PreparoProdutoPaiShopee {
  /** `null` ⇒ no produto resolved; the plan mints the deterministic id. */
  readonly existente: DocumentoLido | null;
  readonly extraData: Record<string, unknown> | null;
  /**
   * ⚠️ The `prodshopee` that resolved this parent sits under a produto whose
   * `paiId` is NOT null — a listing link under a CHILD. The order resolver's
   * SKU rung would then return that child as the parent for every line of the
   * listing, so the item is refused rather than written around.
   */
  readonly linkSobFilho: boolean;
  /**
   * Does the ERP already hold children for this produto? Half of the
   * "never stock a parent that owns children" test; the payload's `has_model` is
   * the other half, and the two part company when a seller consolidates a
   * listing.
   */
  readonly jaTemFilhos: boolean;
  readonly estoque: LinhaEstoqueLida | null;
}

/** What one model's cascade settled. */
export interface PreparoFilhoShopee {
  readonly modelo: ShopeeModel;
  readonly existente: DocumentoLido | null;
  /**
   * ⚠️ The `variashopee` that resolved this model points at a produto of ANOTHER
   * family. That document binds a model of THIS listing to someone else's child,
   * and the order resolver moves stock on it. The legacy resolved this by
   * DELETING the document; step 9 never deletes, so refusing loudly is the only
   * remaining honest move.
   */
  readonly vinculoDeOutraFamilia: boolean;
  /** ⚠️ Non-null ⇒ the item is refused — see `resolveProduto.ts`'s `MotivoSemPar`. */
  readonly semPar: MotivoSemPar | null;
  readonly link: DocumentoLido | null;
  readonly estoque: LinhaEstoqueLida | null;
}

/** Everything the write-free half READ, and the only input to the plan. */
export interface PreparoImportacaoShopee {
  readonly entrada: ItemLido;
  readonly integracaoId: string;
  /** MILLISECONDS. */
  readonly nowMs: number;
  readonly options: ImportacaoShopeeOptions;
  readonly tabelaNormalOuterRef: string | null;
  /**
   * ⚠️ Carried and DELIBERATELY never written — see `mapeamento.ts`'s header.
   * It is on the preparo so the CLI can say out loud that the conta HAS a
   * promotional table and that the import is not using it.
   */
  readonly tabelaPromocionalOuterRef: string | null;
  readonly depositoOuterRef: string | null;
  readonly pai: PreparoProdutoPaiShopee;
  /** One entry per model, in `get_model_list` order. Empty for a no-model listing. */
  readonly filhos: readonly PreparoFilhoShopee[];
  /**
   * The `prodshopee` document the parent cascade found, if any — the rung-1
   * link, or (#1911) a DRAFT to adopt, marked `rascunhoAdotado`.
   */
  readonly linkPai: DocumentoLido | null;
  /** The per-dispatch `grupoDeVariacoes` memo (C10). */
  readonly grupos: GrupoMemo;
  /** The category chain, ROOT-FIRST and inclusive. Empty for an unknown id. */
  readonly categorias: readonly ShopeeCategoria[];
  /**
   * The Shopee `image_id`s already cached on this produto's arquivos for THIS
   * integração. A picture whose id is here is not downloaded again.
   */
  readonly imagensJaCacheadas: readonly string[];
}

/* -------------------------------------------------------------------------- */
/*  The plan                                                                   */
/* -------------------------------------------------------------------------- */

/** A `categorias/shopee-<id>` document to create IF ABSENT, root-first. */
export interface CategoriaParaCriar {
  readonly docId: string;
  readonly data: Record<string, unknown>;
}

/** A produto write: the FULL document on create, a merge patch on update. */
export interface EscritaDeProduto {
  readonly produtoId: string;
  readonly criar: boolean;
  readonly data: Record<string, unknown>;
}

/** A stock write, keyed to the row that was READ. */
export interface EscritaDeEstoque {
  readonly produtoId: string;
  readonly docId: string;
  readonly criar: boolean;
  readonly data: Record<string, unknown>;
}

/** A link-document write: `merge` onto the resolved id, or `add` at a fresh one. */
export interface EscritaDeLink {
  readonly acao: 'add' | 'merge';
  /** The resolved document id on `merge`; `null` on `add` (Firestore mints it). */
  readonly docId: string | null;
  readonly dados: Record<string, unknown>;
}

/**
 * The keys an ADOPTION clears (#1911): the publish lock, the record of an
 * uncertain create (its start AND the SKU it sent — batch-A review) and the
 * failure stamp — every trace of "a publish of this draft is still deciding".
 * Written only on the arm that takes the draft.
 */
export const CAMPOS_LIMPOS_NA_ADOCAO_SHOPEE = {
  publicacaoEmCurso: null,
  criacaoIncertaDesde: null,
  criacaoIncertaSku: null,
  falhaPublicacao: null,
} as const;

/**
 * The PARENT link written by adopting a DRAFT (#1911, D5 / K1-8) — applied by
 * `links.ts` as rule 7 tier 1, never as a plain `merge`. Only the parent link
 * can be one: a draft has no `variashopee` rows, so a child link is always
 * {@link EscritaDeLink}.
 *
 * Data only, like every other write here: the writer re-reads the draft and
 * RE-DERIVES the adoption from that read ({@link adocao}) — the decision the
 * cascade made is never trusted across the gap.
 */
export interface EscritaDeAdocaoDeRascunho {
  readonly acao: 'adotar';
  /** The DRAFT's document id — the link the listing should end up at. */
  readonly docId: string;
  /**
   * The import's own link fields (`dadosLinkListagem` over NO stored document),
   * without `dataCadastro` — never the `...existente` spread: an `update`
   * leaves every unnamed key alone, so this patch is valid against ANY fresh
   * read of the draft.
   */
  readonly dados: Record<string, unknown>;
  /**
   * First-time-only keys (`dataCadastro`): written only when the document the
   * writer reads holds no value — re-derived per attempt, like the publish
   * claim's `publicadoEm`.
   */
  readonly seAusentes: Record<string, unknown>;
  /** {@link CAMPOS_LIMPOS_NA_ADOCAO_SHOPEE} — written only on the arm that takes the draft. */
  readonly limpeza: Readonly<Record<string, null>>;
  /** What the writer re-derives the adoption from, on its own fresh read. */
  readonly adocao: {
    readonly integracaoId: string;
    readonly itemId: number;
    /** SECONDS — the listing's `create_time` as Shopee reported it; `null` = unknown. */
    readonly createTimeS: number | null;
  };
}

/**
 * Which writer a guarded link write belongs to — it decides WHEN the ERP-edit
 * content fields (`CAMPOS_DE_EDICAO_ERP_SHOPEE`) may be written (rule 7 tier 1,
 * applied by `links.ts` on a fresh read per attempt):
 * - `importacao` — Shopee's read of the listing: content only while no ERP edit
 *   is pending;
 * - `write-back-1` — the publish's first write-back: content only while the
 *   revision the body was built from is still the stored one; a lost one
 *   stamps the pending flag at `nowMs` instead;
 * - `write-back-2` — the publish's read-back: content only while the revision is
 *   unchanged AND nothing is pending.
 */
export type GuardaDeEdicaoErpShopee =
  | { readonly tipo: 'importacao' }
  | { readonly tipo: 'write-back-1'; readonly revisao: number | null; readonly nowMs: number }
  | { readonly tipo: 'write-back-2'; readonly revisao: number | null };

/**
 * A field-wise guarded `update()` of an EXISTING link (PR1, edit-a-published-
 * listing). ⚠️ Never a `...existente` spread: an `update` leaves every unnamed key
 * alone, so the patch is valid against ANY fresh read, and the writer decides per
 * attempt whether the content keys ride along. Accepted deviation: `update()`
 * REPLACES nested maps (`description_info`, `pre_order`, `tax_info`) where the old
 * set-merge deep-merged them — Shopee's read wins whole.
 */
export interface EscritaDeLinkGuardada {
  readonly acao: 'merge-guardado';
  readonly docId: string;
  /** The full patch; the writer drops the CAMPOS_DE_EDICAO_ERP_SHOPEE keys when the guard says so. Never a ...existente spread. */
  readonly dados: Record<string, unknown>;
  /** First-time-only keys: written only when the fresh read holds undefined/null for that key. */
  readonly seAusentes: Record<string, unknown>;
  readonly guarda: GuardaDeEdicaoErpShopee;
}

/** The parent link's write: an ordinary link write, a guarded one, or a draft's adoption. */
export type EscritaDeLinkDaListagem =
  | EscritaDeLink
  | EscritaDeAdocaoDeRascunho
  | EscritaDeLinkGuardada;

/**
 * The guarded dotted-path price patch: on the UPDATE path, and on the
 * CREATE-race arm's collided document (`precosPaiNaCorrida`).
 */
export interface EscritaDePrecos {
  readonly produtoId: string;
  /**
   * `{ 'precos.<tabelaId>': { valor } }` — set-only; nothing ever deletes a key.
   * On the PARENT of a has-model listing that turns an existing produto with no
   * children into a family — or on the childless document a CREATE collided
   * with — it may also carry, or carry alone, `propagatePriceToChildren` (the
   * family rule, `planejarPrecoDaFamilia`); a child's patch never does.
   */
  readonly patch: Record<string, unknown>;
  /**
   * The `updateTime` of the PREPARO's read of this produto — the snapshot the
   * patch was derived from — asserted as the write's `lastUpdateTime`.
   *
   * ⚠️ It rides the plan so the writer has no stamp of its own to reach for. A
   * patch planned against the preparo's read and guarded by a re-read just
   * before the write is an unguarded write wearing a precondition: the window
   * it claims to cover is exactly the preparo → re-read span, and an operator's
   * save landing there is silently reverted. A plan without it is never written
   * (`aplicarPrecosShopee` throws), so a preparo that forgets the stamp is loud.
   * The one exception is {@link PlanoImportacaoShopee.precosPaiNaCorrida}, which
   * has no preparo read to carry: it leaves the plan `undefined`, and the writer
   * supplies the stamp of its own read of the collided document.
   */
  readonly lastUpdateTime: unknown;
}

/** One picture to fetch, paired with the id that makes it dedupable. */
export interface ParDeImagemShopee {
  readonly url: string;
  /** `null` when Shopee sent more URLs than ids — imported, but not dedupable. */
  readonly imageId: string | null;
}

/** One model's whole write plan. */
export interface PlanoFilhoShopee {
  readonly modelId: number;
  readonly produto: EscritaDeProduto | null;
  readonly precos: EscritaDePrecos | null;
  readonly estoque: EscritaDeEstoque | null;
  /** `null` ⇔ `model_id` is `0` — the child is created, the link is NOT written. */
  readonly link: EscritaDeLink | null;
  readonly precoIgnorado: MotivoPrecoIgnorado | null;
  readonly estoqueIgnorado: MotivoEstoqueIgnorado | null;
}

/** The ordered write plan for ONE listing. Data only — nothing here executes. */
export interface PlanoImportacaoShopee {
  readonly itemId: number;
  readonly produtoId: string;
  readonly criar: boolean;
  readonly nome: string;
  /** Step 1 — grupo creates and guarded patches, in tier order. */
  readonly taxonomia: readonly GrupoPlanejado[];
  /** Step 2 — create-if-absent, ROOT-FIRST. */
  readonly categorias: readonly CategoriaParaCriar[];
  /**
   * Step 3 — BEFORE the produto merge, guarded by the preparo's read of the
   * parent. `null` on create and when no price applies.
   */
  readonly precosPai: EscritaDePrecos | null;
  /** Step 4. */
  readonly produtoPai: EscritaDeProduto | null;
  /**
   * The keys of `produtoPai.data` the CREATE-race arm (`.create()` ⇒
   * ALREADY_EXISTS ⇒ a merge of the create document) must NOT merge: the
   * family rule's `precos` and `propagatePriceToChildren` on a has-model
   * listing. The CREATE decision assumed a NEW document, and the one already at
   * the deterministic id may hold an operator's price and flag — it is an
   * earlier attempt that stopped before its link (a blank or ambiguous
   * `item_sku` misses the SKU rung on the retry). Whether the rule then writes
   * them is {@link precosPaiNaCorrida}'s call. Empty on a no-model listing (its
   * race arm is unchanged) and on every update.
   */
  readonly camposForaDaCorrida: readonly string[];
  /**
   * The CREATE-race arm's own guarded patch — the family rule as it decides an
   * existing produto with NO children (both price options), in the same shape
   * as {@link precosPai}. The writer applies it only when the document the
   * `.create()` collided with has no ERP child (one `paiId` query), against its
   * OWN read of that document — taken before the query, and before the
   * race-arm merge so that merge cannot invalidate it; with a child it writes
   * nothing more, since that family's price and flag are the operator's. Its
   * `lastUpdateTime` is `undefined` in the plan (the preparo never read that
   * document), and the writer fills it from that read. `null` when
   * there is nothing to write (no decision, an option off, no model priced, no
   * normal table), on a no-model listing and on every update.
   */
  readonly precosPaiNaCorrida: EscritaDePrecos | null;
  /** Step 5. */
  readonly extraData: Record<string, unknown> | null;
  /** Step 6. */
  readonly estoquePai: EscritaDeEstoque | null;
  /**
   * Step 7 — written before the children, because its path is what they point
   * at. An ADOPTION (#1911) names the draft's id here, so the children's ref is
   * planned against it; if the writer has to fork to an `add` instead, the
   * child writer stamps the ref from the id it actually got back.
   */
  readonly linkPai: EscritaDeLinkDaListagem;
  /**
   * ⚠️ The parent link is an `add`, so its document id does not exist yet and no
   * child link below carries `produtoShopeeOuterRef`. Wave 5 MUST stamp it from
   * the id the `add` returned, through
   * {@link caminhoDoLinkDaListagem}. A forgotten stamp is LOUD, not silent: the
   * field is a required non-nullable `outerRefSchema`.
   */
  readonly linkPaiRefPendente: boolean;
  /** Step 8. */
  readonly filhos: readonly PlanoFilhoShopee[];
  /**
   * Step 9 — the DERIVATION INPUT, never the derived value.
   *
   * ⚠️ `derivarFilhoUnico` takes the FULL child set, and the full set is only
   * knowable after the writes land. So the plan carries the ids it is about to
   * create or keep, and wave 5 re-reads `paiId == produtoId` with `limit(2)` and
   * derives from THAT — a plan-time answer would be a confident wrong one for
   * any child this import did not touch.
   */
  readonly filhoUnico: { readonly paiId: string; readonly idsPlanejados: readonly string[] };
  /** Step 10 — retriable, after everything. */
  readonly fotos: { readonly baixar: readonly ParDeImagemShopee[]; readonly ignoradas: number };
  readonly precoPaiIgnorado: MotivoPrecoIgnorado | null;
  /**
   * The parent's `propagatePriceToChildren` this import writes (the family rule,
   * `planejarPrecoDaFamilia`) — inside `produtoPai.data` on CREATE, inside the
   * guarded `precosPai` patch when an existing produto with NO children becomes
   * the family — or `null` when it writes none, which an update of a parent
   * that already owns children always is: that flag is the operator's. Carried
   * apart so a surface can say it without re-reading either write. A CREATE
   * that collides (ALREADY_EXISTS) writes {@link precosPaiNaCorrida}'s flag
   * instead, or none — a plan cannot know it will collide.
   */
  readonly propagaPrecoPai: boolean | null;
  readonly estoquePaiIgnorado: MotivoEstoqueIgnorado | null;
  /** What the importer will report, as far as a PLAN can know it. */
  readonly resultado: {
    readonly variacoes: {
      readonly total: number;
      readonly criadas: number;
      readonly semLink: number;
    };
    readonly fotos: { readonly aBaixar: number; readonly ignoradas: number };
  };
}

/* -------------------------------------------------------------------------- */
/*  The refusals                                                               */
/* -------------------------------------------------------------------------- */

function recusar(preparo: PreparoImportacaoShopee): void {
  const itemId = preparo.entrada.itemId;

  // 1. A deleted listing, first and cheapest: nothing below it is worth deciding.
  //    Never a produto from a listing Shopee has removed.
  if (ehListagemDeletada(preparo.entrada)) {
    throw new ShopeeImportBlockedError(
      MOTIVO_IMPORT_BLOQUEADO.itemDeletado,
      itemId,
      'item_status de exclusão na leitura',
    );
  }

  // 2. A produto with no name is not a produto — `produtoSchema.nome` is
  //    `min(1)`, so this would throw at parse time with a Zod path instead of a
  //    reason the operator can act on.
  if ((preparo.entrada.base.item_name?.trim() ?? '') === '') {
    throw new ShopeeImportBlockedError(
      MOTIVO_IMPORT_BLOQUEADO.semNome,
      itemId,
      'item_name em branco',
    );
  }

  // 3. A link document that would bind the WRONG produto. Both arms are refused
  //    BEFORE any write, and the message names the operator's remedy.
  if (preparo.pai.linkSobFilho) {
    throw new ShopeeImportBlockedError(
      MOTIVO_IMPORT_BLOQUEADO.vinculoInconsistente,
      itemId,
      'prodshopee sob um produto filho — remova o documento de vínculo antigo',
    );
  }
  for (const filho of preparo.filhos) {
    if (filho.vinculoDeOutraFamilia) {
      throw new ShopeeImportBlockedError(
        MOTIVO_IMPORT_BLOQUEADO.vinculoInconsistente,
        itemId,
        `variashopee do modelo ${String(filho.modelo.model_id)} aponta para outra família`,
      );
    }
  }

  // 4. A variation that matches nothing in a produto that HAS variations. The
  //    whole item stops: importing the others would leave the family half linked.
  const semPar = preparo.filhos.filter((filho) => filho.semPar !== null);
  if (semPar.length > 0) {
    const causas = (Object.keys(FRASE_SEM_PAR) as MotivoSemPar[])
      .filter((motivo) => semPar.some((filho) => filho.semPar === motivo))
      .map((motivo) => FRASE_SEM_PAR[motivo]);
    throw new ShopeeImportBlockedError(
      MOTIVO_IMPORT_BLOQUEADO.variacoesNaoCasam,
      itemId,
      `${String(semPar.length)} de ${String(preparo.filhos.length)} variações do anúncio não ` +
        `casam com as do produto no ERP: ${causas.join('; ')}. Nada foi importado`,
    );
  }
}

/** One operator sentence per {@link MotivoSemPar} — the mechanism, never a name or a sku. */
const FRASE_SEM_PAR = {
  'tipos-de-opcao-diferentes':
    'os tipos de opção (tamanho, cor…) da Shopee e do ERP são diferentes, ou falta a opção no ERP',
  'mais-de-uma-candidata': 'mais de uma variação do ERP serve para a mesma variação da Shopee',
  'ja-vinculada':
    'a variação do ERP já está vinculada a outra variação da Shopee (se ela não existe mais, use ' +
    '“Reverificar” no anúncio e importe de novo)',
  'sem-opcoes': 'a Shopee não informou as opções (tamanho, cor…) de uma variação',
} as const satisfies Record<MotivoSemPar, string>;

/* -------------------------------------------------------------------------- */
/*  The plan builder                                                           */
/* -------------------------------------------------------------------------- */

/** `categorias/shopee-<category_id>` — the Shopee namespace inside a GLOBAL one. */
export const PREFIXO_CATEGORIA_SHOPEE = 'shopee-';

/**
 * ⚠️ PREFIXED, and the reason is the opposite of Mercado Livre's. ML uses the
 * bare `MLB…` id because the legacy Flutter app wrote the same document id;
 * there is **no legacy Shopee categoria corpus at all** (the Flutter provider
 * walked `parent_category_id` in memory and never created a Categoria document),
 * so the convergence argument does not transfer. `categorias` is a GLOBAL ERP
 * namespace shared with ML ids and operator-created documents, and a bare
 * integer is the one id shape an operator could plausibly type by hand.
 */
export function idCategoriaShopee(categoryId: number): string {
  return `${PREFIXO_CATEGORIA_SHOPEE}${String(categoryId)}`;
}

function rotuloDaCategoria(no: ShopeeCategoria): string {
  // `display_category_name` first: it is what the operator sees and what
  // `linksVariacoesShopee.name` carries.
  const nome = (no.display_category_name ?? no.original_category_name ?? '').trim();
  return nome.length > 0 ? nome : String(no.category_id);
}

function planejarCategorias(
  caminho: readonly ShopeeCategoria[],
  nowMs: number,
): readonly CategoriaParaCriar[] {
  return caminho.map((no, i) => ({
    docId: idCategoriaShopee(no.category_id),
    data: {
      nome: rotuloDaCategoria(no),
      // The deliberate cosmetic deviation ML already made: NAMES joined, not ids.
      nomeCompleto: caminho
        .slice(0, i + 1)
        .map(rotuloDaCategoria)
        .join(' > '),
      permiteCadastro: true,
      categoriaGoogleId: null,
      categoriaPaiOuterRef:
        i === 0 ? null : toOuterRef(`categorias/${idCategoriaShopee(caminho[i - 1]!.category_id)}`),
      timestamp: nowMs,
      ultimaModificacao: nowMs,
    },
  }));
}

function planejarFotos(preparo: PreparoImportacaoShopee): {
  readonly baixar: ParDeImagemShopee[];
  readonly ignoradas: number;
} {
  if (!preparo.options.importarFotos) return { baixar: [], ignoradas: 0 };
  const imagem = preparo.entrada.base.image;
  const urls = imagem?.image_url_list ?? [];
  const ids = imagem?.image_id_list ?? [];
  const cacheadas = new Set(preparo.imagensJaCacheadas);
  const baixar: ParDeImagemShopee[] = [];
  let ignoradas = 0;
  // ⚠️ The two arrays are PARALLEL-INDEXED and nothing guarantees equal lengths.
  // Pair by index; an extra URL is still imported (with no id, so not dedupable
  // next time) and an extra id is simply not a picture.
  for (const [i, url] of urls.entries()) {
    if (url.trim().length === 0) continue;
    const imageId = ids[i] ?? null;
    if (imageId !== null && cacheadas.has(imageId)) {
      ignoradas += 1;
      continue;
    }
    baixar.push({ url, imageId });
  }
  return { baixar, ignoradas };
}

/**
 * The whole import of ONE listing, as an ordered plan.
 *
 * ⚠️ It writes nothing and reads nothing. Every decision it makes is a function
 * of {@link PreparoImportacaoShopee}, which is why the CLI's dry run can stop
 * here and print exactly what a `--live` run would do.
 */
export function planejarImportacaoShopee(preparo: PreparoImportacaoShopee): PlanoImportacaoShopee {
  recusar(preparo);

  const { entrada, options, nowMs, integracaoId } = preparo;
  const temModelos = temModelosDe(entrada);
  const temFilhos = temModelos || preparo.pai.jaTemFilhos;

  // ---- 1. taxonomia --------------------------------------------------------
  const tiers = temModelos
    ? tiersDoItem({
        tiers: entrada.models?.tier_variation ?? [],
        padronizados: entrada.models?.standardise_tier_variation ?? [],
      })
    : [];
  const modelos = preparo.filhos.map((f) => f.modelo);
  const taxonomia: {
    readonly grupos: readonly GrupoPlanejado[];
    readonly combos: readonly ComboResolvido[];
  } =
    tiers.length > 0
      ? planejarTaxonomia({
          tiers,
          modelos,
          candidatos: preparo.grupos.docs,
          integracaoId,
          categoryId: entrada.base.category_id ?? 0,
          nomeCategoria:
            preparo.categorias.length > 0
              ? rotuloDaCategoria(preparo.categorias[preparo.categorias.length - 1]!)
              : '',
          nowMs,
        })
      : { grupos: [], combos: [] };

  // ---- 2. categorias -------------------------------------------------------
  // The whole leg is gated by `importarCategorias` upstream of the leaf ref —
  // never by `atualizarProdutoPai` — and an unknown category id is an empty
  // chain, which links nothing and fails nothing.
  const categorias = options.importarCategorias
    ? planejarCategorias(preparo.categorias, nowMs)
    : [];
  const folha = categorias[categorias.length - 1];
  const categoriaOuterRef = folha !== undefined ? toOuterRef(`categorias/${folha.docId}`) : null;

  // ---- 3..6. the parent ----------------------------------------------------
  const mapaPai = mapearProdutoPai({
    entrada,
    existente: preparo.pai.existente,
    existenteExtraData: preparo.pai.extraData,
    options,
    nowMs,
    integracaoId,
    tabelaNormalOuterRef: preparo.tabelaNormalOuterRef,
    depositoOuterRef: preparo.depositoOuterRef,
    categoriaOuterRef,
    temFilhos,
    jaTemFilhos: preparo.pai.jaTemFilhos,
    estoqueExistente: preparo.pai.estoque,
  });

  // ⚠️ ONE guarded patch for the parent's price AND the family rule's flag
  // (root CLAUDE.md rule 7, tier 1) — price and flag land together or not at
  // all, and neither ever rides the plain merge. A flag with no price (models
  // priced apart) goes through the same guard. Its stamp is the one the cascade
  // READ the parent with — the read price and flag were decided against — never
  // one the writer fetches later, so a save anywhere in the preparo → patch
  // window makes it lose. A child created in that window WITHOUT a write to the
  // parent does not move that stamp: a flag set to `true` there still lets the
  // produto trigger overwrite that child's map (`estoquePrecos.ts` documents it).
  const patchPai = patchDePrecoDoPai(mapaPai.precos, mapaPai.propagaPreco);
  const precosPai =
    !mapaPai.criar && Object.keys(patchPai).length > 0
      ? {
          produtoId: mapaPai.produtoId,
          patch: patchPai,
          lastUpdateTime: preparo.pai.existente?.updateTime,
        }
      : null;
  // The CREATE-race arm's patch, in the same shape — applied by the writer only
  // on a collided document with no ERP child (see `precosPaiNaCorrida`). The
  // mapper decides it on a has-model CREATE alone, so it is `null` elsewhere.
  // ⚠️ It carries NO stamp: the preparo never read that document (the cascade
  // missed it), so the writer supplies the stamp of its own read of it — and a
  // writer that forgot would be refused by `aplicarPrecosShopee`, never unguarded.
  const corrida = mapaPai.precoDaFamiliaNaCorrida;
  const patchCorrida = corrida ? patchDePrecoDoPai(corrida.precos, corrida.propagaPreco) : {};
  const precosPaiNaCorrida =
    Object.keys(patchCorrida).length > 0
      ? { produtoId: mapaPai.produtoId, patch: patchCorrida, lastUpdateTime: undefined }
      : null;

  const produtoPai =
    mapaPai.criar || Object.keys(mapaPai.patchProduto).length > 1
      ? {
          produtoId: mapaPai.produtoId,
          criar: mapaPai.criar,
          data: mapaPai.patchProduto,
        }
      : null;

  const estoquePai = mapaPai.estoque
    ? {
        produtoId: mapaPai.produtoId,
        docId: mapaPai.estoque.docId,
        criar: mapaPai.estoque.criar,
        data: montarEstoque(mapaPai.produtoId, mapaPai.estoque, preparo.depositoOuterRef, nowMs),
      }
    : null;

  // ---- 7. the parent link --------------------------------------------------
  // ⚠️ An ADOPTED draft (#1911) is never the plain merge: the merge spreads the
  // stored document, which would carry the draft's lock and its uncertainty
  // record forward onto a listing link (`escritaDeAdocao`).
  const linkPai: EscritaDeLinkDaListagem =
    preparo.linkPai !== null && preparo.linkPai.rascunhoAdotado === true
      ? escritaDeAdocao(entrada, preparo.linkPai.id, integracaoId, nowMs)
      : preparo.linkPai !== null
        ? // ⚠️ A RESOLVED link is a guarded field-wise write, never the spread
          // merge: the spread re-applied the stored content over a pending ERP
          // edit's fields (PR1). Nested maps are REPLACED (D-A).
          escritaGuardadaDaImportacao(entrada, preparo.linkPai.id, integracaoId, nowMs)
        : {
            acao: 'add',
            docId: null,
            dados: dadosLinkListagem(entrada, null, integracaoId, nowMs),
          };

  // ---- 8. the children -----------------------------------------------------
  // ⚠️ A child inherits the parent's EFFECTIVE value — what the parent document
  // will hold after this import — not what this import happens to be writing.
  // `nome`, `ehKit` and `ehUsado` are create-only and the dimension fields are
  // fill-blank, so on an update path the patch is usually SILENT about them and
  // reading it alone would give every child of an existing kit `ehKit: false`.
  const armazenadoPai = preparo.pai.existente?.raw ?? null;
  const efetivo = (chave: string): unknown =>
    mapaPai.patchProduto[chave] ?? armazenadoPai?.[chave] ?? null;

  const pai: PaiDoFilhoShopee = {
    produtoId: mapaPai.produtoId,
    nome: typeof efetivo('nome') === 'string' ? (efetivo('nome') as string) : '',
    ehKit: efetivo('ehKit') === true,
    ehUsado: efetivo('ehUsado') === true,
    categoriaOuterRef:
      categoriaOuterRef ??
      (typeof armazenadoPai?.categoriaProdutoOuterRef === 'string'
        ? armazenadoPai.categoriaProdutoOuterRef
        : null),
    pesoLiquidoKg: numeroOuNulo(efetivo('pesoLiquidoKg')),
    pesoBrutoKg: numeroOuNulo(efetivo('pesoBrutoKg')),
    alturaCm: numeroOuNulo(efetivo('alturaCm')),
    larguraCm: numeroOuNulo(efetivo('larguraCm')),
    profundidadeCm: numeroOuNulo(efetivo('profundidadeCm')),
  };

  const filhos: PlanoFilhoShopee[] = [];
  const idsPlanejados: string[] = [];
  let criadas = 0;
  let semLink = 0;

  for (const [i, preparoFilho] of preparo.filhos.entries()) {
    const combo = taxonomia.combos[i] ?? { grupoDeVariacoesUid: null, variacoesUid: null };
    const mapa = mapearFilho({
      entrada,
      modelo: preparoFilho.modelo,
      pai,
      taxonomia: combo,
      existente: preparoFilho.existente,
      options,
      nowMs,
      tabelaNormalOuterRef: preparo.tabelaNormalOuterRef,
      depositoOuterRef: preparo.depositoOuterRef,
      estoqueExistente: preparoFilho.estoque,
    });
    idsPlanejados.push(mapa.produtoId);
    if (mapa.criar) criadas += 1;

    // ⚠️ The parent's LINK path, not the parent's produto path — that is why the
    // parent link is written first. When the parent link is an `add` its id does
    // not exist yet, so the ref is OMITTED and wave 5 stamps it from the id the
    // `add` returned (`linkPaiRefPendente`).
    const link = dadosLinkVariacao(
      preparoFilho.modelo,
      linkPai.docId !== null ? caminhoDoLinkDaListagem(mapaPai.produtoId, linkPai.docId) : null,
      preparoFilho.link?.raw ?? null,
      integracaoId,
    );
    // A `model_id` of `0` is Shopee's "no model item" sentinel and is NEVER
    // written as a link: it would bind any line of any listing on the order
    // resolver's highest-priority rung. The CHILD is still created.
    const semLinkPorModelo =
      typeof preparoFilho.modelo.model_id !== 'number' || preparoFilho.modelo.model_id === 0;
    if (semLinkPorModelo) semLink += 1;

    filhos.push({
      modelId: preparoFilho.modelo.model_id,
      produto:
        mapa.criar || Object.keys(mapa.patchProduto).length > 1
          ? { produtoId: mapa.produtoId, criar: mapa.criar, data: mapa.patchProduto }
          : null,
      precos:
        !mapa.criar && mapa.precos !== null
          ? {
              produtoId: mapa.produtoId,
              patch: { [`precos.${mapa.precos.tabelaId}`]: { valor: mapa.precos.valor } },
              lastUpdateTime: preparoFilho.existente?.updateTime,
            }
          : null,
      estoque: mapa.estoque
        ? {
            produtoId: mapa.produtoId,
            docId: mapa.estoque.docId,
            criar: mapa.estoque.criar,
            data: montarEstoque(mapa.produtoId, mapa.estoque, preparo.depositoOuterRef, nowMs),
          }
        : null,
      link:
        semLinkPorModelo || link === null
          ? null
          : {
              acao: preparoFilho.link !== null ? 'merge' : 'add',
              docId: preparoFilho.link?.id ?? null,
              dados: link,
            },
      precoIgnorado: mapa.precoIgnorado,
      estoqueIgnorado: mapa.estoqueIgnorado,
    });
  }

  // ---- 10. photos ----------------------------------------------------------
  const fotos = planejarFotos(preparo);

  return {
    itemId: entrada.itemId,
    produtoId: mapaPai.produtoId,
    criar: mapaPai.criar,
    nome: pai.nome,
    taxonomia: taxonomia.grupos,
    categorias,
    precosPai,
    produtoPai,
    camposForaDaCorrida: mapaPai.criar && temModelos ? [...CAMPOS_DO_PRECO_DA_FAMILIA] : [],
    precosPaiNaCorrida,
    extraData: mapaPai.patchExtraData,
    estoquePai,
    linkPai,
    linkPaiRefPendente: linkPai.docId === null,
    filhos,
    filhoUnico: { paiId: mapaPai.produtoId, idsPlanejados },
    fotos,
    precoPaiIgnorado: mapaPai.precoIgnorado,
    propagaPrecoPai: mapaPai.propagaPreco,
    estoquePaiIgnorado: mapaPai.estoqueIgnorado,
    resultado: {
      variacoes: { total: filhos.length, criadas, semLink },
      fotos: { aBaixar: fotos.baixar.length, ignoradas: fotos.ignoradas },
    },
  };
}

/**
 * The parent link of an ADOPTED draft (#1911, D5 / K1-8) — see
 * {@link EscritaDeAdocaoDeRascunho}. The import's fields come from the SAME
 * builder every other listing link uses (`dadosLinkListagem`, so C9's brand
 * pair and `kitNativo` are written exactly as on a merge), over NO stored
 * document — `dataCadastro` set apart as first-time-only.
 */
function escritaDeAdocao(
  entrada: ItemLido,
  docId: string,
  integracaoId: string,
  nowMs: number,
): EscritaDeAdocaoDeRascunho {
  const { dataCadastro, ...dados } = dadosLinkListagem(entrada, null, integracaoId, nowMs);
  return {
    acao: 'adotar',
    docId,
    dados,
    seAusentes: { dataCadastro },
    limpeza: { ...CAMPOS_LIMPOS_NA_ADOCAO_SHOPEE },
    adocao: {
      integracaoId,
      itemId: entrada.itemId,
      createTimeS: entrada.base.create_time ?? null,
    },
  };
}

/**
 * The parent link of a RESOLVED (non-draft) listing — see
 * {@link EscritaDeLinkGuardada}. Same field set as an adoption's (the shared
 * `dadosLinkListagem` over NO stored document, `dataCadastro` first-time-only),
 * guarded as the import's own writer.
 */
function escritaGuardadaDaImportacao(
  entrada: ItemLido,
  docId: string,
  integracaoId: string,
  nowMs: number,
): EscritaDeLinkGuardada {
  const { dataCadastro, ...dados } = dadosLinkListagem(entrada, null, integracaoId, nowMs);
  return {
    acao: 'merge-guardado',
    docId,
    dados,
    seAusentes: { dataCadastro },
    guarda: { tipo: 'importacao' },
  };
}

/**
 * The guarded patch on a PARENT: the dotted normal-table price key and the
 * family rule's flag, each only when decided — `{}` when neither is.
 */
function patchDePrecoDoPai(
  precos: { readonly tabelaId: string; readonly valor: number } | null,
  propagaPreco: boolean | null,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (precos !== null) patch[`precos.${precos.tabelaId}`] = { valor: precos.valor };
  if (propagaPreco !== null) patch.propagatePriceToChildren = propagaPreco;
  return patch;
}

function numeroOuNulo(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function montarEstoque(
  produtoId: string,
  escrita: { readonly criar: boolean; readonly quantidade: number },
  depositoOuterRef: string | null,
  nowMs: number,
): Record<string, unknown> {
  return {
    parentId: produtoId,
    depositoOuterRef: depositoOuterRef !== null ? toOuterRef(depositoOuterRef) : null,
    quantidade: escrita.quantidade,
    ultimaModificacao: nowMs,
    ...(escrita.criar ? { dataCriacao: nowMs } : {}),
  };
}

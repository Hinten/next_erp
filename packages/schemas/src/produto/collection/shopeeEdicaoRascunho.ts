/**
 * **What a Shopee draft/listing edit may write — the ONE decision** (moved from
 * `apps/shopee/lib/shopee/anuncios/rascunho.ts`). Two surfaces author a
 * `prodshopee` link: the Shopee backend's draft routes and the ERP's MCP server
 * (`apps/functions`), whose approved proposals save through the Admin SDK. The
 * second cannot import the first, and a copy would drift toward plausible
 * (#1369), so the refusals, the comparisons and the stored keys live here.
 *
 * Pure and total: no clock (`nowMs`, MILLISECONDS, is a parameter), no
 * Firestore, no network. A refusal is DATA ({@link RecusaRascunhoShopee}); each
 * caller raises its own error class. The CALLER owns the race (rule 7): it
 * passes the document it has just read and writes `escrita` under that read —
 * a `lastUpdateTime` precondition in the route, the approval transaction in the
 * MCP — and re-runs the decision when that write loses. `escrita` / `dados` are
 * plain maps, still to go through `produtoShopeeLinkCollection`'s parse.
 */
import {
  ALVO_EDICAO_SHOPEE,
  CAMPO_RASCUNHO_SHOPEE,
  CODIGO_RASCUNHO_SHOPEE,
  MOTIVO_RASCUNHO_INVALIDO_SHOPEE,
  campoRascunhoShopeeSchema,
  camposDaBaseDoRascunhoShopee,
  camposDoRascunhoShopee,
  camposPresentesDoRascunhoShopee,
  estadoPublicacaoRascunhoShopee,
  mesmoValorDoRascunhoShopee,
  mesmoValorGravadoDoRascunhoShopee,
  vinculosQueExigemConfirmacaoShopee,
  type AlvoEdicaoShopee,
  type CampoRascunhoShopee,
  type CamposRascunhoShopee,
  type CodigoRascunhoShopee,
  type ConflitoRascunhoShopee,
  type MarcaRascunhoShopee,
  type MotivoRascunhoInvalidoShopee,
  type VinculoConflitanteShopee,
} from './shopeeRascunho';
import { ehKitVirtualEfetivo } from '../pureLogic/familia';
import {
  anuncioShopeeEditavel,
  ehRascunhoShopee,
  logisticaDoAnuncioEditavelShopee,
  mesclarLogisticaGravadaShopee,
  revisaoDeEdicaoErpShopee,
} from './shopeeLinkLeitura';
import { textoUtilizavelShopee } from '../../faixaShopee';
import { vinculoShopeeEhDaConta } from './vinculosShopee';

/* -------------------------------------------------------------------------- */
/*                                 the refusal                                 */
/* -------------------------------------------------------------------------- */

/** The HTTP status a refused draft operation answers with. */
export type StatusDaRecusaDeRascunhoShopee = 400 | 404 | 409 | 422;

/**
 * A draft operation REFUSED — nothing is to be written. `code` is `null` only on
 * the 400 (a create with no title to fall back to). `mensagem` is a pt-BR
 * mechanism sentence — ids and field names, never content.
 */
export interface RecusaRascunhoShopee {
  readonly status: StatusDaRecusaDeRascunhoShopee;
  readonly code: CodigoRascunhoShopee | null;
  /** The draft the request addressed. */
  readonly linkDocId: string;
  readonly mensagem: string;
  readonly conflitos?: readonly ConflitoRascunhoShopee[] | null;
  readonly aguardarMs?: number | null;
  readonly vinculos?: readonly VinculoConflitanteShopee[] | null;
  readonly motivo?: MotivoRascunhoInvalidoShopee | null;
}

/** Whole seconds, rounded UP, for a sentence — never for a decision. */
function segundos(ms: number): string {
  return String(Math.max(Math.ceil(ms / 1000), 0));
}

function listaDeVinculos(vinculos: readonly VinculoConflitanteShopee[]): string {
  return vinculos
    .map((v) =>
      v.rascunho ? `${v.linkDocId} (rascunho)` : `${v.linkDocId} (item ${String(v.itemId)})`,
    )
    .join(', ');
}

/** 404 `INEXISTENTE`: no such draft in this produto, or it is another conta's. */
export function recusaInexistenteShopee(linkDocId: string): RecusaRascunhoShopee {
  return {
    status: 404,
    code: CODIGO_RASCUNHO_SHOPEE.inexistente,
    linkDocId,
    mensagem:
      `o rascunho ${linkDocId} não existe neste produto, ou é de outra conta. Recarregue a ` +
      'aba. Nada foi gravado.',
  };
}

/**
 * 409 `JA_PUBLICADO` of the draft SAVE and DISCARD routes — the stored
 * document is no longer a draft. The sentence claims only what the read
 * showed — the document RECORDS a listing — never that the listing still
 * exists on Shopee: an adopted or claimed link may have been removed in Seller
 * Centre since (#1911 batch-B review round 5, the reservation's round-4 fix).
 */
export function recusaJaPublicadoShopee(linkDocId: string): RecusaRascunhoShopee {
  return {
    status: 409,
    code: CODIGO_RASCUNHO_SHOPEE.jaPublicado,
    linkDocId,
    mensagem:
      `o vínculo ${linkDocId} já não é um rascunho: ele já registra um anúncio da Shopee, ` +
      'que se edita como anúncio publicado. Recarregue a aba. Nada foi gravado.',
  };
}

/** 409 `EM_ANDAMENTO`: a publish holds the draft (its post-expiry grace included). */
export function recusaEmAndamentoShopee(
  linkDocId: string,
  aguardarMs: number,
  posExpiracao: boolean,
): RecusaRascunhoShopee {
  return {
    status: 409,
    code: CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento,
    linkDocId,
    aguardarMs,
    mensagem: posExpiracao
      ? `a publicação anterior do rascunho ${linkDocId} expirou, mas ainda pode estar ` +
        `terminando na Shopee — aguarde ${segundos(aguardarMs)} s e recarregue. Nada foi gravado.`
      : `o rascunho ${linkDocId} está sendo publicado agora — aguarde ` +
        `${segundos(aguardarMs)} s e recarregue para ver o resultado. Nada foi gravado.`,
  };
}

/** 409 `CONFLITO`: the document changed since the operator opened it, and in which fields. */
export function recusaPorConflitoShopee(
  linkDocId: string,
  conflitos: readonly ConflitoRascunhoShopee[],
): RecusaRascunhoShopee {
  return {
    status: 409,
    code: CODIGO_RASCUNHO_SHOPEE.conflito,
    linkDocId,
    conflitos,
    mensagem:
      `o rascunho ${linkDocId} mudou desde que foi aberto ` +
      `(${conflitos.map((c) => c.campo).join(', ')}). Recarregue para ver o que está ` +
      'gravado. Nada foi gravado.',
  };
}

/** 409 `ANUNCIO_NAO_EDITAVEL`: the link is not a published listing the ERP edits. */
function anuncioNaoEditavel(linkDocId: string): RecusaRascunhoShopee {
  return {
    status: 409,
    code: CODIGO_RASCUNHO_SHOPEE.anuncioNaoEditavel,
    linkDocId,
    mensagem:
      `o vínculo ${linkDocId} não é um anúncio publicado editável: ele é um rascunho, um kit ` +
      'nativo, ou um anúncio removido ou substituído. Recarregue a aba. Nada foi gravado.',
  };
}

/** 422 `ANUNCIO_EDICAO_INVALIDA`: an edit a PUBLISHED listing cannot take. */
function edicaoInvalidaDoAnuncio(linkDocId: string, mensagem: string): RecusaRascunhoShopee {
  return {
    status: 422,
    code: CODIGO_RASCUNHO_SHOPEE.anuncioEdicaoInvalida,
    linkDocId,
    mensagem: `${mensagem} Nada foi gravado.`,
  };
}

/** A non-empty string, or `null` — the publish dispatcher's reading of `paiId`. */
function textoOuNull(bruto: unknown): string | null {
  return typeof bruto === 'string' && bruto !== '' ? bruto : null;
}

/** Whether `bruto` is a stored list holding at least one entry. */
function listaNaoVazia(bruto: unknown): boolean {
  return Array.isArray(bruto) && bruto.length > 0;
}

/**
 * One of `shopeeRascunho.ts`'s two field comparisons — the CONFLICT one
 * (`mesmoValorDoRascunhoShopee`: a brand by `brand_id`) or the WRITE one
 * (`mesmoValorGravadoDoRascunhoShopee`: the brand PAIR). Every caller names
 * which question it asks; there is no default.
 */
type ComparacaoDoRascunho = typeof mesmoValorDoRascunhoShopee;

/**
 * The fields among `campos` whose `valores` (a `base`, or the document a
 * create retry would write) are NOT what `projecao` holds under `mesmo` — each
 * with what is stored now, in the projection's form.
 */
export function divergenciasDoRascunhoShopee(
  campos: readonly CampoRascunhoShopee[],
  projecao: CamposRascunhoShopee,
  valores: Partial<CamposRascunhoShopee>,
  mesmo: ComparacaoDoRascunho,
): ConflitoRascunhoShopee[] {
  return campos
    .filter((campo) => !mesmo(campo, projecao[campo], valores[campo]))
    .map((campo) => ({ campo, atual: projecao[campo] ?? null }));
}

/** The brand pair as its TWO stored keys — always both (D10); `null` ⇒ both `null`. */
function chavesDaMarca(marca: MarcaRascunhoShopee | null): {
  brand_id: number | null;
  original_brand_name: string | null;
} {
  return marca === null
    ? { brand_id: null, original_brand_name: null }
    : { brand_id: marca.brand_id, original_brand_name: marca.original_brand_name };
}

/* -------------------------------------------------------------------------- */
/*                                   the edit                                  */
/* -------------------------------------------------------------------------- */

/**
 * The stored keys one edited field writes: its own key — or, for `marca`, BOTH
 * brand keys (D10) — or, for `logistic_info`, the list AND its stamp (#2015's
 * rule: the same patch, the same condition). `attributes` is written as the
 * patch carries it: the REQUEST shape the body's write schema already
 * normalised to (D9), so the next identical save reads back EQUAL and writes
 * nothing. The clearing of the attributes a category change leaves behind is
 * the caller's ({@link limpaAtributosNaTrocaDeCategoria}), never this
 * function's.
 *
 * `logistic_info` (#1911 P15) is written as the whitelist parsed it, MERGED with
 * the stored raw list (`mesclarLogisticaGravadaShopee`): ONLY a TRUSTED stored
 * list (the publisher's one provenance predicate, applied inside schemas) carries
 * its `size_id` / `shipping_fee` over to a channel it still holds — the form
 * never sends them and a republish needs them. A draft's list was written by
 * this very route with neither, and a legacy draft's DISTRUSTED list (#2015)
 * carries nothing: the stamp below must not launder a value nobody confirmed.
 * On a PUBLISHED edit (`desligarOmitidos`) a channel the trusted stored list
 * holds ON and the edit omits is recorded `enabled: false`, so the republish
 * turns it off at Shopee instead of leaving it ON while the ERP lost it. Sorted by
 * `logistic_id`, each channel `{logistic_id, enabled, is_free}`, or `null`
 * («Automática», which the operator CHOSE, so it is stamped too) — with
 * `logisticaGravadaEm: nowMs` in the SAME object literal. This arm runs only
 * when the caller writes `logistic_info`, so the stamp rides the list's own
 * condition by construction: an edit that leaves the list alone (a title-only
 * save, or a list equal to the stored projection) writes neither key. ⚠️ ONE
 * literal with PLAIN keys: `logisticaProveniencia.test.ts` reads the writers
 * from the syntax tree, and a stamp spread in by the caller, a shorthand, a
 * later assignment or a computed key reds it.
 */
function escritaDoCampo(
  campo: CampoRascunhoShopee,
  patch: Partial<CamposRascunhoShopee>,
  nowMs: number,
  raw: Record<string, unknown>,
  publicado: boolean,
): Record<string, unknown> {
  switch (campo) {
    case CAMPO_RASCUNHO_SHOPEE.itemName:
      return { item_name: patch.item_name ?? null };
    case CAMPO_RASCUNHO_SHOPEE.description:
      return { description: patch.description ?? null };
    case CAMPO_RASCUNHO_SHOPEE.categoryId:
      return { category_id: patch.category_id ?? null };
    case CAMPO_RASCUNHO_SHOPEE.marca:
      return chavesDaMarca(patch.marca ?? null);
    case CAMPO_RASCUNHO_SHOPEE.attributes:
      return { attributes: patch.attributes ?? null };
    case CAMPO_RASCUNHO_SHOPEE.logisticInfo:
      return {
        logistic_info: mesclarLogisticaGravadaShopee(patch.logistic_info ?? null, raw, {
          desligarOmitidos: publicado,
        }),
        logisticaGravadaEm: nowMs,
      };
  }
}

/**
 * Whether this edit CLEARS the stored `attributes` (K1-12): the category is
 * among the fields WRITTEN (a real change, not a re-send of the stored one),
 * the patch does NOT name `attributes` itself — a patch that names them, even
 * with the stored list unchanged, is the operator choosing them for the new
 * category, so they are never wiped — and something is stored there at all
 * (`null`/absent is already clear: writing `null` over it would be a write
 * with nothing to say). The stored value is read RAW on purpose: a list that
 * PROJECTS to `[]` (nothing usable) or a value that is not a list still
 * belongs to the old category and goes. The baseline that decided this write
 * has already compared `base.attributes` against the projection, so what is
 * cleared is what the operator saw.
 */
function limpaAtributosNaTrocaDeCategoria(
  alterados: readonly CampoRascunhoShopee[],
  gravados: ReadonlySet<CampoRascunhoShopee>,
  raw: Record<string, unknown>,
): boolean {
  return (
    gravados.has(CAMPO_RASCUNHO_SHOPEE.categoryId) &&
    !alterados.includes(CAMPO_RASCUNHO_SHOPEE.attributes) &&
    raw.attributes !== null &&
    raw.attributes !== undefined
  );
}

/** What {@link decidirEdicaoShopee} answers. */
export type DecisaoDeEdicaoShopee =
  | { readonly tipo: 'recusa'; readonly recusa: RecusaRascunhoShopee }
  /** Every field already holds its value: write NOTHING, not even a stamp. */
  | { readonly tipo: 'sem-mudanca' }
  | {
      readonly tipo: 'gravar';
      /** The stored keys to merge, stamps included. */
      readonly escrita: Record<string, unknown>;
      /** The form fields written, canonical order. */
      readonly gravados: readonly CampoRascunhoShopee[];
    };

const recusar = (recusa: RecusaRascunhoShopee) => ({ tipo: 'recusa', recusa }) as const;

/**
 * Decide ONE edit over ONE read of the link (`raw`; `null` = absent). The order:
 * the address and mode, the publish lock (drafts only), the refusals only a
 * published listing has, the baseline (`base`, over the fields
 * `camposDaBaseDoRascunhoShopee(patch)` names), then the write comparison. The
 * reasoning of each is `atualizarRascunhoShopee`'s docblock in `apps/shopee`.
 *
 * ⚠️ `nowMs` is the instant of the WRITE: the lock is read at it and the stamps
 * hold it. A caller that decided earlier than it writes must decide again.
 */
export function decidirEdicaoShopee(args: {
  readonly raw: Record<string, unknown> | null;
  readonly integracaoId: string;
  readonly linkDocId: string;
  readonly alvo: AlvoEdicaoShopee;
  readonly base: Partial<CamposRascunhoShopee>;
  readonly patch: Partial<CamposRascunhoShopee>;
  readonly nowMs: number;
}): DecisaoDeEdicaoShopee {
  const { raw, integracaoId, linkDocId, alvo, base, patch, nowMs } = args;
  const publicado = alvo === ALVO_EDICAO_SHOPEE.anuncio;
  const alterados = camposPresentesDoRascunhoShopee(patch);
  // K1-12: the fields the baseline compares — the patch's, plus the
  // `attributes` a category change clears, or the `category_id` an
  // attributes-only list was chosen in (P13 Q1). Iterating `alterados` instead
  // would let a category change wipe an attribute save it never compared, and
  // an attribute list land on a category another operator moved it out of. Only
  // `alterados` is ever written.
  const vistos = camposDaBaseDoRascunhoShopee(patch);

  if (raw === null || !vinculoShopeeEhDaConta(raw, integracaoId)) {
    return recusar(recusaInexistenteShopee(linkDocId));
  }
  if (publicado) {
    if (!anuncioShopeeEditavel(raw)) return recusar(anuncioNaoEditavel(linkDocId));
  } else if (!ehRascunhoShopee(raw)) {
    return recusar(recusaJaPublicadoShopee(linkDocId));
  }

  // E-3: the publish lock is a DRAFT concern — a republish of a live listing
  // takes none, so these two checks never run on the published arm.
  const estado = estadoPublicacaoRascunhoShopee(raw, nowMs);
  if (!publicado && estado.tipo === 'em-andamento') {
    return recusar(recusaEmAndamentoShopee(linkDocId, estado.aguardarMs, estado.posExpiracao));
  }
  if (
    !publicado &&
    estado.tipo === 'incerta' &&
    alterados.includes(CAMPO_RASCUNHO_SHOPEE.categoryId)
  ) {
    // The exit after the import (#1911 batch-B review, round 3): the import
    // adopts this draft only with a readable window, one adoptable draft, a
    // known `create_time` and one parent produto (`produtos/resolveProduto.ts`)
    // — otherwise it links the listing apart, the draft stays `incerta` and
    // its category stays locked. Any `incerta` reading lands here, window or
    // not, so the sentence keys that exit on the draft still being there and
    // promises no adoption (the web words its own, FRASE_CATEGORIA_TRAVADA_SHOPEE).
    return recusar({
      status: 409,
      code: CODIGO_RASCUNHO_SHOPEE.categoriaTravada,
      linkDocId,
      mensagem:
        `a última tentativa de publicar o rascunho ${linkDocId} pode ter criado o anúncio na ` +
        'Shopee, na categoria gravada: ela não muda até isso se resolver. Confira no Seller ' +
        'Centre e importe o anúncio se ele existir; se ele não existir, ou se este rascunho ' +
        'continuar depois da importação, descarte este rascunho confirmando a criação ' +
        'incerta. Nada foi gravado.',
    });
  }

  if (publicado) {
    // Refusals only a PUBLISHED listing has, decided from THIS attempt's
    // fresh read and before anything is written.
    if (alterados.includes(CAMPO_RASCUNHO_SHOPEE.marca) && (patch.marca ?? null) === null) {
      return recusar(
        edicaoInvalidaDoAnuncio(
          linkDocId,
          'a marca (marca) de um anúncio publicado não pode ficar vazia: escolha uma marca ' +
            'ou «Sem marca».',
        ),
      );
    }
    if (
      alterados.includes(CAMPO_RASCUNHO_SHOPEE.logisticInfo) &&
      (patch.logistic_info ?? null) === null
    ) {
      return recusar(
        edicaoInvalidaDoAnuncio(
          linkDocId,
          'a logística (logistic_info) «Automática» só existe em rascunho: um anúncio publicado ' +
            'precisa de canais escolhidos.',
        ),
      );
    }
    // The save stamps the list as the ERP's, and «Republicar» then sends its
    // offs: over a list the ERP never wrote (legacy, or none) that would
    // vouch for offs nobody chose (`logisticaDoAnuncioEditavelShopee`).
    if (
      alterados.includes(CAMPO_RASCUNHO_SHOPEE.logisticInfo) &&
      !logisticaDoAnuncioEditavelShopee(raw)
    ) {
      return recusar(
        edicaoInvalidaDoAnuncio(
          linkDocId,
          'a logística (logistic_info) deste anúncio ainda não foi gravada pelo ERP: importe o ' +
            'anúncio (sem alterações pendentes) para gravar os canais atuais da Shopee e então ' +
            'edite-os.',
        ),
      );
    }
    if (
      alterados.includes(CAMPO_RASCUNHO_SHOPEE.attributes) &&
      (patch.attributes ?? []).length === 0 &&
      listaNaoVazia(raw.attributes)
    ) {
      return recusar(
        edicaoInvalidaDoAnuncio(
          linkDocId,
          'os atributos (attributes) de um anúncio publicado não podem ser esvaziados de uma vez: ' +
            'remova só os que não se aplicam.',
        ),
      );
    }
  }

  const projecao = camposDoRascunhoShopee(raw);
  const conflitos = divergenciasDoRascunhoShopee(
    vistos,
    projecao,
    base,
    mesmoValorDoRascunhoShopee,
  );
  if (conflitos.length > 0) return recusar(recusaPorConflitoShopee(linkDocId, conflitos));

  // The WRITE question, not the conflict one: a brand re-picked with its
  // name over the same stored id is something to write.
  const aGravar = alterados.filter(
    (campo) => !mesmoValorGravadoDoRascunhoShopee(campo, projecao[campo], patch[campo]),
  );
  if (aGravar.length === 0) return { tipo: 'sem-mudanca' };

  const escrita: Record<string, unknown> = {};
  const gravados = new Set<CampoRascunhoShopee>(aGravar);
  for (const campo of aGravar) {
    Object.assign(escrita, escritaDoCampo(campo, patch, nowMs, raw, publicado));
  }
  if (limpaAtributosNaTrocaDeCategoria(alterados, gravados, raw)) {
    if (publicado && listaNaoVazia(raw.attributes)) {
      // E-2: a republish omits an empty attribute list, so Shopee would keep
      // the OLD category's attributes — the new ones go in the same save.
      return recusar(
        edicaoInvalidaDoAnuncio(
          linkDocId,
          'trocar a categoria de um anúncio publicado exige enviar, no mesmo salvamento, os ' +
            'atributos (attributes) da nova categoria.',
        ),
      );
    }
    // The stored attributes belong to the OLD category — and the baseline
    // above proved they are the ones the operator saw.
    escrita.attributes = null;
    gravados.add(CAMPO_RASCUNHO_SHOPEE.attributes);
  }

  return {
    tipo: 'gravar',
    escrita: {
      ...escrita,
      // E-1: a published listing's edit is UNSENT until «Republicar»; the stamps
      // ride the same update, computed from THIS read (rule 7).
      ...(publicado
        ? {
            edicaoErpRevisao: (revisaoDeEdicaoErpShopee(raw) ?? 0) + 1,
            edicaoErpPendenteEm: nowMs,
          }
        : {}),
      ultimaModificacao: nowMs,
    },
    gravados: campoRascunhoShopeeSchema.options.filter((campo) => gravados.has(campo)),
  };
}

/* -------------------------------------------------------------------------- */
/*                                  the create                                 */
/* -------------------------------------------------------------------------- */

/**
 * Why this produto cannot carry a draft, or `null`: it does not exist (404), is
 * a variation child (422 `filho`) or a virtual kit (422 `kit-virtual`, whose
 * first publish is a native kit). Apart from {@link decidirCriacaoShopee} so a
 * caller can refuse before it reads the produto's links.
 */
export function recusaDoProdutoParaRascunhoShopee(args: {
  readonly produto: Record<string, unknown> | null;
  readonly produtoId: string;
  readonly linkDocId: string;
}): RecusaRascunhoShopee | null {
  const { produto, produtoId, linkDocId } = args;
  if (produto === null) {
    return {
      status: 404,
      code: CODIGO_RASCUNHO_SHOPEE.inexistente,
      linkDocId,
      mensagem: `o produto ${produtoId} não existe. Nada foi gravado.`,
    };
  }
  const paiId = textoOuNull(produto.paiId);
  if (paiId !== null) {
    return {
      status: 422,
      code: CODIGO_RASCUNHO_SHOPEE.produtoInvalido,
      linkDocId,
      motivo: MOTIVO_RASCUNHO_INVALIDO_SHOPEE.filho,
      mensagem:
        `o produto ${produtoId} é uma variação do produto ${paiId}: o anúncio é do produto ` +
        'pai, nunca de uma variação. Nada foi gravado.',
    };
  }
  if (ehKitVirtualEfetivo(produto)) {
    return {
      status: 422,
      code: CODIGO_RASCUNHO_SHOPEE.produtoInvalido,
      linkDocId,
      motivo: MOTIVO_RASCUNHO_INVALIDO_SHOPEE.kitVirtual,
      mensagem:
        `o produto ${produtoId} é um kit virtual: a primeira publicação dele é um kit nativo ` +
        'da Shopee, nunca um rascunho de anúncio comum. Nada foi gravado.',
    };
  }
  return null;
}

/** What {@link decidirCriacaoShopee} answers. */
export type DecisaoDeCriacaoShopee =
  | { readonly tipo: 'recusa'; readonly recusa: RecusaRascunhoShopee }
  | { readonly tipo: 'gravar'; readonly dados: Record<string, unknown> };

/**
 * Decide ONE draft create: the produto's own refusals, D15 (a second listing in
 * the conta needs `confirmarSegundoAnuncio`), the title, then the document.
 *
 * `vinculos` are the produto's links of this conta; the draft's own id is
 * excluded, so a retry never refuses itself. `contaOuterRef` must be the
 * canonical encoding — the conta filter every reader applies.
 */
export function decidirCriacaoShopee(args: {
  readonly produto: Record<string, unknown> | null;
  readonly vinculos: readonly { readonly id: string; readonly data: Record<string, unknown> }[];
  readonly integracaoId: string;
  readonly contaOuterRef: string;
  readonly produtoId: string;
  readonly linkDocId: string;
  readonly conteudo: Partial<Omit<CamposRascunhoShopee, 'logistic_info'>>;
  readonly confirmarSegundoAnuncio: boolean;
  readonly nowMs: number;
}): DecisaoDeCriacaoShopee {
  const { produto, vinculos, integracaoId, produtoId, linkDocId, conteudo, nowMs } = args;
  const recusa = recusaDoProdutoParaRascunhoShopee({ produto, produtoId, linkDocId });
  if (recusa !== null || produto === null) {
    return recusar(recusa ?? recusaInexistenteShopee(linkDocId));
  }

  // D15 — the SAME set the publish reservation re-checks.
  const exigem = vinculosQueExigemConfirmacaoShopee(vinculos, integracaoId, linkDocId);
  if (exigem.length > 0 && args.confirmarSegundoAnuncio !== true) {
    return recusar({
      status: 409,
      code: CODIGO_RASCUNHO_SHOPEE.contaJaTemAnuncio,
      linkDocId,
      vinculos: exigem,
      mensagem:
        `este produto já tem anúncio ou rascunho nesta conta (${listaDeVinculos(exigem)}): um ` +
        'novo rascunho levaria a um SEGUNDO anúncio, que a Shopee pode tratar como duplicata. ' +
        'Confirme o segundo anúncio para seguir. Nada foi gravado.',
    });
  }

  // The title is never blank: the whitelist already refused a blank
  // `item_name`, and the fallback is the produto's `nome` VERBATIM (D2).
  const nomeDoProduto =
    typeof produto.nome === 'string' && textoUtilizavelShopee(produto.nome) !== null
      ? produto.nome
      : null;
  const itemName = conteudo.item_name ?? nomeDoProduto;
  if (itemName === null) {
    return recusar({
      status: 400,
      code: null,
      linkDocId,
      mensagem:
        `o produto ${produtoId} não tem nome: informe item_name para criar o rascunho. Nada ` +
        'foi gravado.',
    });
  }

  return {
    tipo: 'gravar',
    dados: {
      contaProdutoShopeeOuterRef: args.contaOuterRef,
      item_id: null,
      item_name: itemName,
      description: conteudo.description ?? null,
      category_id: conteudo.category_id ?? null,
      ...chavesDaMarca(conteudo.marca ?? null),
      attributes: conteudo.attributes ?? null,
      dataCadastro: nowMs,
      ultimaModificacao: nowMs,
    },
  };
}

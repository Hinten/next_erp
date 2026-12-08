/**
 * The reads a product PUBLISH decides on (master-plan step 11):
 *
 *  - {@link lerProdutosPorSkuLi} — `GET /v1/produto/?sku=…`: which products of
 *    the store hold a SKU, asked before a create and again after one whose
 *    answer was lost;
 *  - {@link lerIdsDaListaLi}, {@link lerOpcoesDaListaLi},
 *    {@link lerImagensDaListaLi} — the lists of the FULL produto detail
 *    (`liProdutoCompletoDetalheSchema`, `types.ts`), each read whole or not at
 *    all. Pure and total.
 *
 * There is no function for the detail's `GET` itself: an edit reads it through
 * the write client's deciding read, because it needs the answer's text for its
 * restore line.
 *
 * Each one only reads and parses: no retry, no decision. Every error is the
 * client's, rethrown as-is.
 *
 * ## An empty answer has to be provably whole
 *
 * An empty search lets a first create go out, so it counts only when the answer
 * is provably whole: `'completa'` means it is the whole first page of a list
 * with no next page, whose own total equals the rows it carries. Any other
 * answer is `'incompleta'` (a next page, another offset, a total that is absent,
 * empty or different) or `'ilegivel'` (a row that does not say its id or its
 * SKU). The rows that DID read are returned in every case, so an exact hit still
 * counts on an incomplete page.
 *
 * ⚠️ The filter is never trusted, and this module never compares a SKU: whether
 * the store matches exactly, by prefix or whatever the case is not documented.
 * The caller compares each row's `sku` with the one it asked for.
 *
 * ⚠️ Unproven until captured: that the `sku` filter also answers variations and
 * trashed products. So `'completa'` with no exact row means the FILTER answered
 * no such product. After a create whose answer was lost it proves nothing
 * (`escrita.ts`), and it never allows a second `POST` by itself.
 *
 * The search sends exactly `sku` and `limit`: no `removido`, because the
 * unfiltered list holds live and trashed rows alike and a trashed product may
 * still hold its SKU; no `offset`, because only the first page is asked for. It
 * follows no `next` and so keeps no paging rule of its own.
 *
 * ## A list is read whole, or it is unreadable
 *
 * {@link ListaLidaLi} keeps four answers apart: read (`[]` is the store saying
 * "none"), absent, `null`, unreadable. ONE element that does not read makes the
 * whole list unreadable: a list short of one photo, one child or one option
 * would let a decision act on what it could not see. The order is kept and
 * nothing is de-duplicated.
 */
import { camposInvalidos } from '@delfrance/core/wire';
import {
  idDoRecursoLi,
  opcaoDoRecursoLi,
  type OpcaoDoRecursoLi,
  type RecursoUriLi,
} from '@delfrance/schemas';
import { z } from 'zod';

import type { LiLeituraClient } from './client';
import { LiConfigError } from './errors';
import type { OpcoesLeituraLi } from './pedidos';
import { CAMINHO_PRODUTOS_LI, MAX_LIMITE_PAGINA_PRODUTOS_LI } from './produtos';
import {
  type ImagemComIdLi,
  liEnvelopeSchema,
  liImagemComIdSchema,
  type LinhaPorSkuLi,
  liProdutoPorSkuLinhaSchema,
} from './types';

/* -------------------------------------------------------------------------- */
/*                               The SKU search                               */
/* -------------------------------------------------------------------------- */

/** One row the search could not read: its position and the field paths, never a value. */
export interface LinhaPorSkuIlegivelLi {
  /** Its 0-based position in the answer's `objects`. */
  readonly indice: number;
  readonly campos: readonly string[];
}

interface BuscaPorSkuBaseLi {
  /** The rows that read, in the order received. Their SKUs are the CALLER's to compare. */
  readonly linhas: readonly LinhaPorSkuLi[];
  readonly correlationId: string;
  /** The `ref` of the credential this read used. */
  readonly refCredencial: string;
}

/**
 * What the search answered. Only `'completa'` with no row of the exact SKU means
 * the filter answered no such product (module header).
 */
export type BuscaPorSkuLi =
  | (BuscaPorSkuBaseLi & { readonly busca: 'completa' })
  | (BuscaPorSkuBaseLi & { readonly busca: 'incompleta' })
  | (BuscaPorSkuBaseLi & {
      readonly busca: 'ilegivel';
      readonly ilegiveis: readonly LinhaPorSkuIlegivelLi[];
    });

/**
 * A SKU the search can send: a string, not blank, with no lone surrogate (URL
 * encoding replaces one, and the store would be asked for ANOTHER SKU).
 */
function skuPesquisavel(sku: unknown): sku is string {
  return typeof sku === 'string' && sku.trim() !== '' && !/\p{Surrogate}/u.test(sku);
}

/**
 * `GET /v1/produto/?sku={sku}&limit=100`: the store's products the `sku` filter
 * answers (module header). The SKU is sent VERBATIM, never trimmed, URL-encoded
 * by the client.
 *
 * Takes any client with the read client's `get`: a write flow passes
 * `{ get: (p) => escrita.lerAntesDeEscreverLi(p) }`.
 *
 * Refused before anything is read or fetched: a SKU that is not a string, is
 * blank or holds a lone surrogate (`LiConfigError('sku')`). A malformed envelope
 * is `LiSchemaError`.
 */
export async function lerProdutosPorSkuLi(
  cliente: LiLeituraClient,
  sku: string,
  opts: OpcoesLeituraLi = {},
): Promise<BuscaPorSkuLi> {
  const operacao = 'lerProdutosPorSku';
  // Checked at run time too: the type is a promise a cast or a JS caller can break.
  if (!skuPesquisavel(sku)) throw new LiConfigError('sku', { operacao, refCredencial: null });
  const resposta = await cliente.get({
    operacao,
    caminho: CAMINHO_PRODUTOS_LI,
    query: { sku, limit: MAX_LIMITE_PAGINA_PRODUTOS_LI },
    // The envelope alone can refuse the answer; each row is read below.
    schema: liEnvelopeSchema(z.unknown()),
    sinal: opts.sinal,
  });
  const { meta, objects } = resposta.dados;
  const linhas: LinhaPorSkuLi[] = [];
  const ilegiveis: LinhaPorSkuIlegivelLi[] = [];
  for (const [indice, bruta] of objects.entries()) {
    const lida = liProdutoPorSkuLinhaSchema.safeParse(bruta);
    if (lida.success) linhas.push(lida.data);
    else ilegiveis.push({ indice, campos: camposInvalidos(lida.error.issues) });
  }
  const { correlationId, refCredencial } = resposta;
  const base = { linhas, correlationId, refCredencial };
  if (ilegiveis.length > 0) return { ...base, busca: 'ilegivel', ilegiveis };
  // All three, or the answer is not provably whole. An absent, `null` or empty
  // total never equals a row count, so it is never "complete".
  const completa = meta.next === null && meta.offset === 0 && meta.total_count === objects.length;
  return { ...base, busca: completa ? 'completa' : 'incompleta' };
}

/* -------------------------------------------------------------------------- */
/*                       The lists of the full detail                         */
/* -------------------------------------------------------------------------- */

/** A list of the full produto detail, as it read (module header). */
export type ListaLidaLi<T> =
  /** Every element read. `[]`: the store says "none". */
  | { readonly leitura: 'ok'; readonly itens: readonly T[] }
  /** The key is missing: the answer did not say. */
  | { readonly leitura: 'ausente' }
  | { readonly leitura: 'nulo' }
  /** Not a list (`''` included), or a list with at least one unreadable element. */
  | { readonly leitura: 'ilegivel' };

/** {@link ListaLidaLi} of `valor`, each element through `lerItem` (`null`: unreadable). */
function lerLista<T>(valor: unknown, lerItem: (item: unknown) => T | null): ListaLidaLi<T> {
  if (valor === undefined) return { leitura: 'ausente' };
  if (valor === null) return { leitura: 'nulo' };
  if (!Array.isArray(valor)) return { leitura: 'ilegivel' };
  const itens: T[] = [];
  for (const bruto of valor as readonly unknown[]) {
    const item = lerItem(bruto);
    if (item === null) return { leitura: 'ilegivel' };
    itens.push(item);
  }
  return { leitura: 'ok', itens };
}

/**
 * The ids a list of resource URIs names (`categorias`, `grades`, `filhos`), each
 * read by the shared reader `idDoRecursoLi` for `recurso`, with no rule of its
 * own.
 */
export function lerIdsDaListaLi(valor: unknown, recurso: RecursoUriLi): ListaLidaLi<number> {
  return lerLista(valor, (uri) => idDoRecursoLi(uri, recurso));
}

/** The options a child's `variacoes` names, each read by the shared `opcaoDoRecursoLi`. */
export function lerOpcoesDaListaLi(valor: unknown): ListaLidaLi<OpcaoDoRecursoLi> {
  return lerLista(valor, opcaoDoRecursoLi);
}

/**
 * The photos of a detail's `imagens`, each with its own id (`liImagemComIdSchema`,
 * `types.ts`). One photo without a usable id makes the whole list unreadable.
 */
export function lerImagensDaListaLi(valor: unknown): ListaLidaLi<ImagemComIdLi> {
  return lerLista(valor, (imagem) => liImagemComIdSchema.safeParse(imagem).data ?? null);
}

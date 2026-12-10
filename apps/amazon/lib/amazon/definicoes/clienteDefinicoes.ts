/**
 * The Product Type Definitions calls of this app (master plan step 10): the ONE module that
 * calls the SP-API package's `buscarTiposProdutoAmazon` (`searchDefinitionsProductTypes`),
 * `lerDefinicaoProdutoAmazon` (`getDefinitionsProductType`) and `baixarEsquemaDefinicaoAmazon`
 * (the schema download), across `lib/`, `app/`, `functions/src` and `scripts/`
 * (`estrutura.test.ts`).
 *
 * The pre-signed link never leaves this module. {@link lerDefinicaoNaAmazon} answers the
 * definition WITHOUT `schema.link`, plus a function that downloads the schema behind it: the
 * link is held only inside that function, so no caller can store, log or answer it.
 *
 * - The two reads go through the context's READ client under the forced-refresh-once rule
 *   (`core/renovacaoUnica.ts`): a 401/403 refreshes once and reads once more.
 * - The download sits OUTSIDE that rule. The link is its own credential, so a 403 on it means
 *   the link expired (`expirado`), which a fresh definition read fixes and a token refresh
 *   does not.
 * - At most {@link MAX_DOWNLOADS_DEFINICAO_SIMULTANEOS} downloads run at once per instance
 *   ({@link comVagaDeDownloadDefinicao}): App Hosting gives an instance 512 MiB for up to 80
 *   requests, and one schema can be 4 MiB as text and several times that once parsed. A
 *   request over the limit gets {@link DOWNLOADS_DEFINICAO_OCUPADOS}, never a wait. The place
 *   is held from the download to the write (download, parse, compress, write) and released on
 *   every exit, a throw or an abort included.
 * - ⚠️ The places bound DOWNLOADS only. Opening a STORED copy (gunzip and `JSON.parse`, in
 *   `armazemDefinicoes.ts`) holds no place: a stored copy is at most 900,000 compressed bytes
 *   and 8 MiB inflated, it is the common path, and refusing it when the places are taken
 *   would turn a fresh copy into a 503. The parsed schema also outlives the place: the answer
 *   is built from it after the release. The definition route bounds its whole service calls
 *   in flight itself (`corpoDefinicao.ts`, "Memory").
 *
 * Thin on purpose: the query keys, the product type rule, the tolerant schemas and the
 * download's URL, deadline and size checks are the package's. A failure is thrown untouched,
 * with its own class: what it means is `decisaoDefinicao.ts`'s.
 */
import {
  type BuscaTiposProdutoAmazon,
  type DefinicaoProdutoAmazon,
  type EsquemaDefinicaoAmazon,
  type ParentescoDefinicao,
  baixarEsquemaDefinicaoAmazon,
  buscarTiposProdutoAmazon,
  lerDefinicaoProdutoAmazon,
} from '@delfrance/integrations-amazon-sp-api';

import type { ContextoAmazon } from '../core/contexto';
import { executarComRenovacaoUnica } from '../core/renovacaoUnica';

/** What the two reads need of a context: its read client and the access getter. */
export type ContextoDasDefinicoesAmazon = Pick<ContextoAmazon, 'cliente' | 'obterAcesso'>;

/** The product types Amazon suggests for `busca`, in Amazon's order. */
export async function buscarTiposNaAmazon(
  contexto: ContextoDasDefinicoesAmazon,
  busca: string,
  sinal?: AbortSignal,
): Promise<BuscaTiposProdutoAmazon> {
  const r = await executarComRenovacaoUnica(contexto, () =>
    buscarTiposProdutoAmazon(contexto.cliente, { busca }, sinal),
  );
  return r.dados;
}

/** A definition as the rest of the app sees it: `schema` holds the checksum, never the link. */
export type DefinicaoSemLinkAmazon = Omit<DefinicaoProdutoAmazon, 'schema'> & {
  readonly schema: { readonly checksum: string };
};

/** One definition read: the definition without its link, and the download of its schema. */
export interface LeituraDefinicaoAmazon {
  readonly definicao: DefinicaoSemLinkAmazon;
  /** The schema behind this read's pre-signed link, downloaded at once and never kept. */
  readonly baixarEsquema: (opcoes: {
    readonly fetch: typeof globalThis.fetch;
    readonly sinal?: AbortSignal;
  }) => Promise<EsquemaDefinicaoAmazon>;
}

/** Split a definition from its pre-signed link (module header). */
export function separarLinkDaDefinicao(dados: DefinicaoProdutoAmazon): LeituraDefinicaoAmazon {
  const { schema, ...resto } = dados;
  const link = schema.link.resource;
  return {
    definicao: { ...resto, schema: { checksum: schema.checksum } },
    baixarEsquema: (opcoes) => baixarEsquemaDefinicaoAmazon(link, opcoes),
  };
}

/** One product type's definition, for one seller and one parentage level. */
export async function lerDefinicaoNaAmazon(
  contexto: ContextoDasDefinicoesAmazon,
  entrada: {
    readonly tipoProduto: string;
    readonly parentesco: ParentescoDefinicao;
    readonly sellerId: string;
  },
  sinal?: AbortSignal,
): Promise<LeituraDefinicaoAmazon> {
  const r = await executarComRenovacaoUnica(contexto, () =>
    lerDefinicaoProdutoAmazon(contexto.cliente, entrada, sinal),
  );
  return separarLinkDaDefinicao(r.dados);
}

/** How many schema downloads may run at once on one instance (module header). */
export const MAX_DOWNLOADS_DEFINICAO_SIMULTANEOS = 2;

/** What {@link comVagaDeDownloadDefinicao} answers when every place is taken. */
export const DOWNLOADS_DEFINICAO_OCUPADOS = 'ocupado';

let downloadsEmCurso = 0;

/** How many places are taken now (a test reads it to prove each exit releases its place). */
export function downloadsDefinicaoEmCurso(): number {
  return downloadsEmCurso;
}

/**
 * Run `fn` holding one download place, or answer {@link DOWNLOADS_DEFINICAO_OCUPADOS} at once
 * when none is free. The place is released in `finally`, so a throw and an abort release it.
 */
export async function comVagaDeDownloadDefinicao<T>(
  fn: () => Promise<T>,
): Promise<T | typeof DOWNLOADS_DEFINICAO_OCUPADOS> {
  if (downloadsEmCurso >= MAX_DOWNLOADS_DEFINICAO_SIMULTANEOS) return DOWNLOADS_DEFINICAO_OCUPADOS;
  downloadsEmCurso += 1;
  try {
    return await fn();
  } finally {
    downloadsEmCurso -= 1;
  }
}

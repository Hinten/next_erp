/**
 * The write brake of a listing write (master plan step 11): a short fingerprint of what a product PUT
 * carries, kept with the reservation right before it, and the check of a later read against it. A
 * field the store no longer holds as it was echoed, or a sent field the store now holds empty, is a
 * strike: the job looks again, and a second strike on a later read stops it before any further write.
 * A sent field the store holds with a third, non-empty value was not kept as sent, which is no strike.
 *
 * Only the fields the PUT carries are fingerprinted, as the shared comparable texts; photos and the
 * URL are not (no PUT here touches them). A field the read does not say is never judged changed nor
 * equal: the job looks again.
 */
import { createHash } from 'node:crypto';
import type {
  ProdutoAlteradoLi,
  ProdutoCompletoDetalheLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type AnuncioLojaIntegrada,
  type CampoProdutoLi,
  campoProdutoLiSchema,
  valorPrecoLi,
} from '@delfrance/schemas';

import { valoresDoCorpoLi, valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import type { EcoProntoLi } from './ecoAnuncio';

export type EmEscritaAnuncioLi = AnuncioLojaIntegrada['emEscrita'][string];

/** Whether a price value is a full price above zero. */
export function precoAcimaDeZeroLi(v: unknown): boolean {
  const lido = valorPrecoLi(v);
  return typeof lido !== 'string' && lido.centavos > 0;
}

/**
 * What a shown variation still lacks to be on sale: a full price above zero, then a managed stock;
 * `null` when it has both. An empty stock flag is not a managed stock.
 */
export function faltaParaMostrarLi(d: {
  readonly preco_cheio?: unknown;
  readonly estoque_gerenciado?: unknown;
}): 'preco' | 'estoque' | null {
  if (!precoAcimaDeZeroLi(d.preco_cheio)) return 'preco';
  if (d.estoque_gerenciado !== true) return 'estoque';
  return null;
}

/** The first 16 hex characters of the SHA-256 of `valor` (UTF-8). `null` stays `null`. */
export function hashCurtoLi(valor: string): string;
export function hashCurtoLi(valor: string | null): string | null;
export function hashCurtoLi(valor: string | null): string | null {
  if (valor === null) return null;
  return createHash('sha256').update(valor, 'utf8').digest('hex').slice(0, 16);
}

/**
 * The fingerprint a PUT of `produto` to store product `idLi` leaves: every field the body carries,
 * as the store holds it when the body repeats it, else as it was and as sent; whether the store had a
 * price and managed stock (stored, never judged, for either member). A variation's price and stock
 * tasks send both again; one that gets no stock task keeps whatever the store did to its stock
 * management, and one whose price flow is closed keeps a wiped price until the flow opens.
 */
export function impressaoDoCorpoLi(
  detalhe: ProdutoCompletoDetalheLi,
  produto: ProdutoAlteradoLi,
  o: { readonly idLi: number; readonly despacho: string; readonly agoraMs: number },
): EmEscritaAnuncioLi {
  const naLoja = valoresDoProdutoLi(detalhe);
  const corpo = valoresDoCorpoLi(produto);
  const ecoados: Record<string, string | null> = {};
  const enviados: Record<string, { antes: string | null; enviado: string | null }> = {};
  for (const campo of campoProdutoLiSchema.options) {
    const enviado = corpo[campo];
    if (enviado === undefined) continue;
    const antes = naLoja[campo] ?? null;
    if (antes === enviado) ecoados[campo] = hashCurtoLi(enviado);
    else enviados[campo] = { antes: hashCurtoLi(antes), enviado: hashCurtoLi(enviado) };
  }
  return {
    idLi: o.idLi,
    resumo: {
      ecoados,
      enviados,
      tinhaPreco: precoAcimaDeZeroLi(detalhe.preco_cheio),
      estoqueGerenciado: detalhe.estoque_gerenciado === true,
    },
    vezes: 0,
    despacho: o.despacho,
    em: o.agoraMs,
  };
}

/** The fingerprint of a pause or a resume: the echo's body, which changes `ativo` alone. */
export function impressaoDoStatusLi(
  detalhe: ProdutoCompletoDetalheLi,
  eco: EcoProntoLi,
  o: { readonly idLi: number; readonly despacho: string; readonly agoraMs: number },
): EmEscritaAnuncioLi {
  return impressaoDoCorpoLi(detalhe, eco.produto, o);
}

export type VeredictoFreioLi =
  /** No fingerprint of this store product. */
  | { readonly kind: 'livre' }
  | { readonly kind: 'conferido' }
  /** The read does not say what the store holds in `campo`. */
  | { readonly kind: 'olhar-de-novo'; readonly campo: CampoProdutoLi }
  /** `vezes`: the strikes the fingerprint already had. */
  | { readonly kind: 'mudou'; readonly campo: CampoProdutoLi; readonly vezes: number }
  /** Sent fields the store holds with a third, non-empty value: not kept as sent, nothing lost. */
  | { readonly kind: 'nao-guardou'; readonly campos: readonly CampoProdutoLi[] };

/**
 * `detalhe` (store product `idLi`) against `entrada`, fields in enum order: a field the read does not
 * say, then an echoed field changed, then a sent field now empty — the first match wins. A sent field
 * as it was or as sent is kept; any other value is collected as not kept.
 */
export function conferirFreioLi(
  entrada: EmEscritaAnuncioLi | undefined,
  detalhe: ProdutoCompletoDetalheLi,
  idLi: number,
): VeredictoFreioLi {
  if (entrada === undefined || entrada.idLi !== idLi) return { kind: 'livre' };
  const { ecoados, enviados } = entrada.resumo;
  const valores = valoresDoProdutoLi(detalhe);
  const guardados = campoProdutoLiSchema.options.filter(
    (campo) => Object.hasOwn(ecoados, campo) || Object.hasOwn(enviados, campo),
  );
  const naoDiz = guardados.find((campo) => valores[campo] === undefined);
  if (naoDiz !== undefined) return { kind: 'olhar-de-novo', campo: naoDiz };
  for (const campo of guardados) {
    const agora = hashCurtoLi(valores[campo] ?? null);
    const ecoado = Object.hasOwn(ecoados, campo) ? ecoados[campo] : undefined;
    if (ecoado !== undefined && agora !== ecoado) {
      return { kind: 'mudou', campo, vezes: entrada.vezes };
    }
  }
  const naoGuardados: CampoProdutoLi[] = [];
  for (const campo of guardados) {
    const enviado = Object.hasOwn(enviados, campo) ? enviados[campo] : undefined;
    if (enviado === undefined) continue;
    const agora = hashCurtoLi(valores[campo] ?? null);
    if (agora === enviado.antes || agora === enviado.enviado) continue;
    if (agora === null) return { kind: 'mudou', campo, vezes: entrada.vezes };
    naoGuardados.push(campo);
  }
  return naoGuardados.length > 0
    ? { kind: 'nao-guardou', campos: naoGuardados }
    : { kind: 'conferido' };
}

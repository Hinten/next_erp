/**
 * The write brake of a pause or a resume (master plan step 11): a short fingerprint of what the main
 * product's PUT echoes, kept with the reservation right before it, and the check of a later read
 * against it. A field the store no longer holds as it was echoed is a strike: the job looks again,
 * and a second strike on a later read stops it before any further write.
 *
 * Only the fields the PUT carries are fingerprinted, as the shared comparable texts; photos, the URL,
 * the parent and the options are not (no PUT here touches them). A field the read does not say is
 * never judged changed nor equal: the job looks again.
 */
import { createHash } from 'node:crypto';
import type { ProdutoCompletoDetalheLi } from '@delfrance/integrations-loja-integrada';
import {
  type AnuncioLojaIntegrada,
  CAMPO_PRODUTO_LI,
  type CampoProdutoLi,
  campoProdutoLiSchema,
  valorPrecoLi,
} from '@delfrance/schemas';

import { valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import type { EcoProntoLi } from './ecoAnuncio';

export type EmEscritaAnuncioLi = AnuncioLojaIntegrada['emEscrita'][string];

/** Whether a price value is a full price above zero. */
export function precoAcimaDeZeroLi(v: unknown): boolean {
  const lido = valorPrecoLi(v);
  return typeof lido !== 'string' && lido.centavos > 0;
}

/** The first 16 hex characters of the SHA-256 of `valor` (UTF-8). `null` stays `null`. */
export function hashCurtoLi(valor: string | null): string | null {
  if (valor === null) return null;
  return createHash('sha256').update(valor, 'utf8').digest('hex').slice(0, 16);
}

/**
 * The fingerprint a PUT of `eco` to store product `idLi` leaves: every field the body carries but
 * `ativo`, as the store holds it; `ativo` as it was and as sent; whether the store had a price and
 * managed stock (kept, never judged for a main product).
 */
export function impressaoDoStatusLi(
  detalhe: ProdutoCompletoDetalheLi,
  eco: EcoProntoLi,
  o: { readonly idLi: number; readonly despacho: string; readonly agoraMs: number },
): EmEscritaAnuncioLi {
  const ecoados: Record<string, string | null> = {};
  for (const campo of campoProdutoLiSchema.options) {
    const valor = eco.valores[campo];
    if (campo !== CAMPO_PRODUTO_LI.ativo && valor !== undefined)
      ecoados[campo] = hashCurtoLi(valor);
  }
  return {
    idLi: o.idLi,
    resumo: {
      ecoados,
      enviados: {
        [CAMPO_PRODUTO_LI.ativo]: {
          antes: hashCurtoLi(valoresDoProdutoLi(detalhe).ativo ?? null),
          enviado: hashCurtoLi(eco.valores.ativo ?? null),
        },
      },
      tinhaPreco: precoAcimaDeZeroLi(detalhe.preco_cheio),
      estoqueGerenciado: detalhe.estoque_gerenciado === true,
    },
    vezes: 0,
    despacho: o.despacho,
    em: o.agoraMs,
  };
}

export type VeredictoFreioLi =
  /** No fingerprint of this store product. */
  | { readonly kind: 'livre' }
  | { readonly kind: 'conferido' }
  /** The read does not say what the store holds in `campo`. */
  | { readonly kind: 'olhar-de-novo'; readonly campo: CampoProdutoLi }
  /** `vezes`: the strikes the fingerprint already had. */
  | { readonly kind: 'mudou'; readonly campo: CampoProdutoLi; readonly vezes: number };

/** `detalhe` (store product `idLi`) against `entrada`; the first match wins, fields in enum order. */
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
  for (const campo of guardados) {
    const enviado = Object.hasOwn(enviados, campo) ? enviados[campo] : undefined;
    if (enviado === undefined) continue;
    const agora = hashCurtoLi(valores[campo] ?? null);
    if (agora !== enviado.antes && agora !== enviado.enviado) {
      return { kind: 'mudou', campo, vezes: entrada.vezes };
    }
  }
  return { kind: 'conferido' };
}

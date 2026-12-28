import { formatReais } from '@delfrance/core/money';
import { precoDaTabela, precoDoFilhoNaTabela, propagaPrecoAosFilhos } from '@delfrance/schemas';

import type { MercadoLivreEnvioPrecoListing, MercadoLivreEnvioPrecoResult } from './wire';

/**
 * What the produto's Mercado Livre tab says about PRICES around a publish: the
 * reminder a plain "Republicar" leaves, and the question "Republicar e atualizar
 * preços" asks before it lowers one.
 *
 * Pure — the editor owns the I/O and the dialog.
 */

/**
 * The sender's skip code for "the ERP price is LOWER and nobody allowed that"
 * (`precoDraftSend.ts`, gate 4). It judges the listing's LIVE price, which is why
 * the tab asks the backend instead of comparing the stored `precoPublicado`.
 *
 * ⚠️ If the backend ever renames it, the question stops appearing and the price
 * simply stays where it is: the first send never allows a decrease.
 */
const MOTIVO_REDUCAO_RETIDA = 'PRECO_ANTIGO_MAIOR';

/** How many listings the confirmation names before it says "e mais N". */
export const MAX_REDUCOES_LISTADAS = 10;

/** The listings whose decrease is waiting for the operator's yes. */
export function reducoesRetidas(
  listings: readonly MercadoLivreEnvioPrecoListing[],
): MercadoLivreEnvioPrecoListing[] {
  return listings.filter((l) => l.motivo === MOTIVO_REDUCAO_RETIDA);
}

/**
 * The sentence appended to the publish message when the listing was already on
 * Mercado Livre: a republish never sends its price, and nothing else says so.
 *
 * Both amounts appear only when both are known. A User-Products family stores no
 * `precoPublicado` (each member has its own price), so it gets the short form.
 */
export function avisoPrecoNaoEnviado(args: {
  precoErp: number | null;
  /** `link.precoPublicado` — the last price RECORDED, which ML may have moved since. */
  precoRegistrado: number | null;
}): string {
  const { precoErp, precoRegistrado } = args;
  const valores =
    precoErp != null && precoRegistrado != null
      ? `: ERP ${formatReais(precoErp)}, anúncio ${formatReais(precoRegistrado)} (último registrado)`
      : '';
  return `O preço não foi enviado${valores}. Para enviar, use “Republicar e atualizar preços”.`;
}

/** The saved produto and its children, as the price planner reads them. */
export interface FamiliaParaPreco {
  produtoId: string;
  precos: unknown;
  propagatePriceToChildren: unknown;
  filhos: readonly { id: string; precos: unknown }[];
}

/**
 * The ERP price behind one row of the send — `buildPrecoDrafts`' own rule, through
 * the same shared readers: a row that names a variation is priced as that child,
 * any other as the parent. `null` = not known here, never a guess.
 */
export function precoErpDaLinha(
  linha: Pick<MercadoLivreEnvioPrecoListing, 'produtoId' | 'variacaoProdutoId'>,
  familia: FamiliaParaPreco,
  tabelaId: string | null,
): number | null {
  if (linha.produtoId !== familia.produtoId) return null;
  if (linha.variacaoProdutoId == null) return precoDaTabela(familia.precos, tabelaId);
  const filho = familia.filhos.find((f) => f.id === linha.variacaoProdutoId);
  if (!filho) return null;
  return precoDoFilhoNaTabela(
    {
      precosDoPai: familia.precos,
      propagaPreco: propagaPrecoAosFilhos(familia.propagatePriceToChildren),
      precosDoFilho: filho.precos,
    },
    tabelaId,
  );
}

/**
 * One line of the confirmation.
 *
 * ⚠️ "de X para Y" only when X really is above Y. The sender also holds a listing
 * whose own price is fine but which has a VARIATION above the new price, and it
 * reports the listing's price — "de R$ 100 para R$ 110" would call a rise a cut.
 */
export function descreverReducao(precoAtual: number | null, precoErp: number | null): string {
  if (precoErp == null) {
    return precoAtual == null
      ? 'o preço do ERP é menor que o do anúncio'
      : `de ${formatReais(precoAtual)} para o preço do ERP, que é menor`;
  }
  if (precoAtual != null && precoAtual > precoErp) {
    return `de ${formatReais(precoAtual)} para ${formatReais(precoErp)}`;
  }
  return `para ${formatReais(precoErp)}, abaixo do preço atual de uma das variações`;
}

export interface AvisoEnvioPrecos {
  color: 'green' | 'yellow';
  title: string;
  message: string;
}

/**
 * The toast for one price send, or `null` when the confirmation dialog says it all.
 *
 * ⚠️ Per-listing failure is DATA on this rail, not an HTTP error: a 200 can carry
 * nothing but failures, so this reads the envelope instead of treating "no throw"
 * as success. When nothing went out it repeats the BACKEND's own reason — a
 * confirmed decrease refused for being too large must not end as a bare "0 de 1".
 */
export function avisoEnvioPrecos(
  result: Pick<MercadoLivreEnvioPrecoResult, 'resumo' | 'listings' | 'produtosSemEnvio'>,
  baixarPreco: boolean,
): AvisoEnvioPrecos | null {
  const { enviados, falhas } = result.resumo;
  const retidas = reducoesRetidas(result.listings).length;

  if (enviados > 0) {
    const total = enviados + result.resumo.pulados + falhas + result.resumo.naoTentados;
    return {
      color: 'green',
      title: 'Preços atualizados',
      message:
        `${enviados} de ${total} anúncio(s)${baixarPreco ? ' — reduções incluídas' : ''}.` +
        (falhas > 0 ? ` ${falhas} com falha.` : '') +
        (retidas > 0 ? ` ${retidas} com redução aguardando sua confirmação.` : ''),
    };
  }

  const motivos = [
    ...new Set(
      [
        ...result.listings.filter((l) => l.motivo !== MOTIVO_REDUCAO_RETIDA),
        ...result.produtosSemEnvio,
      ].map((l) => l.mensagem),
    ),
  ].filter((m) => m !== '');
  if (motivos.length === 0 && retidas > 0) return null;
  return {
    color: 'yellow',
    title: 'Nenhum preço enviado',
    message:
      (falhas > 0 ? `${falhas} com falha. ` : '') +
      (motivos.length > 0
        ? motivos.slice(0, 2).join(' ')
        : 'Nenhum anúncio elegível para atualização de preço.'),
  };
}

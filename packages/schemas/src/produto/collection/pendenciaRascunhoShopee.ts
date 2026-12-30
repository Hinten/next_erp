/**
 * The pt-BR sentence of each pendência of a Shopee draft
 * (`pendenciasDoRascunhoShopee`) — ONE wording for the produto's Shopee tab and
 * the ERP's MCP server. Pure.
 */
import { descreverFaixaShopee } from '../../faixaShopee';
import type { FaixaDto } from '../../taxonomiaShopeeDto';
import type { PendenciaRascunhoShopee } from './shopeeRascunho';

/**
 * The draft's "brand still to choose" — the pendência AND the copy of the
 * publish's `marca-nao-escolhida` refusal (one constant for both, §C #3).
 * "Sem marca" is a choice; nothing chosen is not.
 */
export const FRASE_MARCA_NAO_ESCOLHIDA_SHOPEE =
  'Escolha a marca deste rascunho (ou «Sem marca») antes de publicar.';

/** The draft names no category (a LEAF of the conta's Shopee tree). */
export const FRASE_PENDENCIA_CATEGORIA_AUSENTE_SHOPEE =
  'Escolha a categoria (uma categoria final da árvore da Shopee).';

/** Neither the draft nor the stored produto has a usable title. */
export const FRASE_PENDENCIA_SEM_NOME_SHOPEE =
  'O anúncio não tem título: escreva o título do anúncio.';

/** Neither the draft nor the stored produto (aba Descrição) has a usable description. */
export const FRASE_PENDENCIA_SEM_DESCRICAO_SHOPEE =
  'O anúncio não tem descrição: escreva uma aqui ou preencha a Descrição do produto (aba ' +
  'Descrição).';

/**
 * A title or description outside the category's band: its length (the TRIMMED
 * text's, the publisher's measure) and the band as the schemas describe it.
 */
export function fraseDoTextoForaDaFaixaShopee(
  qual: 'titulo' | 'descricao',
  comprimento: number,
  banda: FaixaDto | null | undefined,
): string {
  const oQue = qual === 'titulo' ? 'O título' : 'A descrição';
  return (
    `${oQue} tem ${String(comprimento)} caracteres; esta categoria aceita ` +
    `${descreverFaixaShopee(banda)}.`
  );
}

/**
 * Mandatory attributes left empty — the `atributo-obrigatorio` pendência, which
 * the draft's «Atributos» section fills (#1911 P13). `nomes` are the
 * pendência's own, joined as they come.
 */
export function fraseDosAtributosObrigatoriosShopee(nomes: readonly string[]): string {
  return `Preencha os atributos obrigatórios: ${nomes.join(', ')}.`;
}

/**
 * The sentence of ONE pendência (`pendenciasDoRascunhoShopee`,
 * `@delfrance/schemas` — the listing assembly's own predicates). Exhaustive by
 * type: a kind added there breaks the build here until it has a sentence.
 */
export function textoDaPendenciaRascunhoShopee(p: PendenciaRascunhoShopee): string {
  switch (p.tipo) {
    case 'sem-nome':
      return FRASE_PENDENCIA_SEM_NOME_SHOPEE;
    case 'titulo-fora-da-faixa':
      return fraseDoTextoForaDaFaixaShopee('titulo', p.comprimento, p.faixa);
    case 'sem-descricao':
      return FRASE_PENDENCIA_SEM_DESCRICAO_SHOPEE;
    case 'descricao-fora-da-faixa':
      return fraseDoTextoForaDaFaixaShopee('descricao', p.comprimento, p.faixa);
    case 'categoria-ausente':
      return FRASE_PENDENCIA_CATEGORIA_AUSENTE_SHOPEE;
    case 'atributo-obrigatorio':
      return fraseDosAtributosObrigatoriosShopee(p.nomes);
    case 'marca-nao-escolhida':
      return FRASE_MARCA_NAO_ESCOLHIDA_SHOPEE;
  }
}

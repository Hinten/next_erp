import { TIPO_VARIACAO } from '@delfrance/schemas';

const bag = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const rows = (v: unknown) => (Array.isArray(v) ? v.map(bag) : []);
const empty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length);

/** The groups a new product's preview selects, whose types decide if it needs a size chart. */
export const groupIds = (preview: Record<string, unknown>) =>
  rows(preview.grupos).flatMap((g) => (typeof g.grupoId === 'string' ? [g.grupoId] : []));

/**
 * What a new product's proposal still lacks to be complete, so the agent can send
 * a corrected one before the operator spends a review on it. Advice only: it is
 * never stored, because approval compares the stored preview and warnings.
 *
 * Weight and box are judged on the `input`, not the preview: an omitted one shows
 * there as the ERP default, which the agent should still replace with a real measure.
 */
export function missingFromProduct(
  preview: Record<string, unknown>,
  groupTypes: readonly unknown[],
  input: Record<string, unknown>,
): string[] {
  const product = bag(preview.depois);
  const extra = bag(product.extraData);
  const children = rows(preview.variacoes);
  const out: string[] = [];
  if (empty(bag(preview.fotos).after)) out.push('fotos: nenhuma foto na proposta.');
  if (empty(extra.descricao)) out.push('extraData.descricao: sem descrição.');
  if (empty(extra.marca)) out.push('extraData.marca: sem marca.');
  if (empty(product.categoriaProdutoOuterRef)) out.push('categoriaId: sem categoria.');
  // A kit's cost, weight and box come from its components.
  if (!product.ehKit) {
    if (empty(product.custo)) out.push('custo: sem custo, não há preço inicial.');
    const box = ['pesoBrutoKg', 'pesoLiquidoKg', 'alturaCm', 'larguraCm', 'profundidadeCm'].filter(
      (key) => empty(input[key]),
    );
    if (box.length) out.push('peso e embalagem: sem medida real em ' + box.join(', ') + '.');
  }
  if (groupIds(preview).length) {
    const without = children.filter((c) => empty(bag(c.depois).gtin));
    if (without.length)
      out.push(
        'detalhesVariacoes[].gtin: sem GTIN em ' +
          without.map((c) => String(bag(c.depois).sku ?? c.produtoId)).join(', ') +
          '.',
      );
  } else if (empty(product.gtin)) out.push('gtin: sem GTIN.');
  if (empty(preview.tabelaMedidas) && groupTypes.includes(TIPO_VARIACAO.tamanho))
    out.push('tabelaMedidas: produto com tamanhos e sem tabela de medidas.');
  return out;
}

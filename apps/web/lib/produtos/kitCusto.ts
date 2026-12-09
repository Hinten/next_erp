import { custoDoKit, type ComponentesKit, type Produto } from '@delfrance/schemas';

type ComponenteCusto = Pick<Produto, 'custo' | 'paiId'>;

/** Ler os componentes e os pais necessários para calcular o custo atual do kit. */
export async function carregarCustoDoKit<T extends ComponenteCusto>(
  componentes: ComponentesKit,
  carregarProdutos: (ids: string[]) => Promise<ReadonlyMap<string, T>>,
) {
  const produtos = await carregarProdutos(Object.keys(componentes));
  const custos = Object.fromEntries([...produtos].map(([id, produto]) => [id, produto.custo]));
  const pais = Object.fromEntries([...produtos].map(([id, produto]) => [id, produto.paiId]));
  const paisSemCustoProprio = new Set<string>();
  for (const produto of produtos.values()) {
    if (produto.custo == null && produto.paiId && !produtos.has(produto.paiId)) {
      paisSemCustoProprio.add(produto.paiId);
    }
  }
  if (paisSemCustoProprio.size > 0) {
    const produtosPais = await carregarProdutos([...paisSemCustoProprio]);
    for (const [id, produto] of produtosPais) custos[id] = produto.custo;
  }
  return { ...custoDoKit(componentes, custos, pais), produtos };
}

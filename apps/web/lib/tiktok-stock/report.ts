import { CSV_BOM, csvRow } from '@/lib/csv';
import type { EstoqueTikTokPorSku } from './stock';
import type { TikTokStockWorkbookRow } from './workbook';

const problemasDoEstoque = {
  'sku-nao-encontrado': 'SKU não encontrado no ERP',
  'sku-ambiguo': 'SKU ambíguo no ERP',
  'estoque-indeterminado': 'Estoque do ERP indeterminado',
} as const;

export interface LinhaExportacaoEstoqueTikTok {
  readonly linha: TikTokStockWorkbookRow;
  readonly quantidadeERP: number | null;
  readonly problemas: readonly string[];
}

function contar(valores: Iterable<string>): Map<string, number> {
  const contagens = new Map<string, number>();
  for (const valor of valores) contagens.set(valor, (contagens.get(valor) ?? 0) + 1);
  return contagens;
}

export function conferirEstoqueTikTok(
  linhas: readonly TikTokStockWorkbookRow[],
  porSku: ReadonlyMap<string, EstoqueTikTokPorSku>,
): LinhaExportacaoEstoqueTikTok[] {
  const idsTikTok = contar(linhas.map((linha) => linha.tiktokSkuId));
  const skus = contar(linhas.map((linha) => linha.sellerSku));
  const estoques = contar(
    linhas.flatMap((linha) => {
      const estoque = porSku.get(linha.sellerSku);
      return estoque && 'estoqueId' in estoque ? [estoque.estoqueId] : [];
    }),
  );

  return linhas.map((linha) => {
    const estoque = porSku.get(linha.sellerSku);
    const quantidade = estoque?.status === 'ok' ? estoque.quantidade : null;
    const quantidadeValida =
      quantidade !== null && Number.isSafeInteger(quantidade) && quantidade >= 0;
    const problemas: string[] = [];

    if (!linha.sellerSku.trim()) problemas.push('SKU do vendedor em branco');
    else if ((skus.get(linha.sellerSku) ?? 0) > 1) problemas.push('SKU do vendedor repetido');

    if ((idsTikTok.get(linha.tiktokSkuId) ?? 0) > 1) problemas.push('ID do SKU TikTok repetido');
    if (estoque && 'estoqueId' in estoque && (estoques.get(estoque.estoqueId) ?? 0) > 1) {
      problemas.push('Mais de uma linha usa o mesmo estoque do ERP');
    }
    if (estoque && estoque.status !== 'ok') problemas.push(problemasDoEstoque[estoque.status]);
    if (!estoque && linha.sellerSku.trim()) problemas.push('Estoque do ERP indeterminado');
    if (quantidade !== null && !quantidadeValida) problemas.push('Quantidade calculada inválida');

    if (!linha.warehouseLinked) problemas.push('SKU sem vínculo com o armazém');
    else if (linha.warehouseQuantity === null) problemas.push('Total do armazém inválido');
    if (linha.lockedQuantity === null) problemas.push('Quantidade bloqueada inválida');
    else if (linha.lockedQuantity > 0) problemas.push('Estoque bloqueado no TikTok Shop');

    return { linha, quantidadeERP: quantidadeValida ? quantidade : null, problemas };
  });
}

export function totaisParaTikTok(
  linhas: readonly LinhaExportacaoEstoqueTikTok[],
): ReadonlyMap<number, number> | null {
  if (linhas.length === 0) return null;
  const totais = new Map<number, number>();
  for (const { linha, quantidadeERP, problemas } of linhas) {
    if (quantidadeERP === null || problemas.length > 0) return null;
    totais.set(linha.rowNumber, quantidadeERP);
  }
  return totais;
}

export function gerarRelatorioEstoqueTikTok(
  linhas: readonly LinhaExportacaoEstoqueTikTok[],
): string {
  const colunas = csvRow([
    'Linha',
    'Produto',
    'SKU do vendedor',
    'ID do SKU TikTok',
    'Disponível no TikTok',
    'Estoque bloqueado no TikTok',
    'Total no armazém TikTok',
    'Disponível no ERP',
    'Status',
    'Detalhes',
  ]);
  const dados = linhas.map(({ linha, quantidadeERP, problemas }) =>
    csvRow([
      linha.rowNumber,
      linha.productName,
      linha.sellerSku,
      linha.tiktokSkuId,
      linha.availableQuantity,
      linha.lockedQuantity,
      linha.warehouseQuantity,
      quantidadeERP,
      problemas.length ? 'Revisar' : 'Pronto',
      problemas.join(' / '),
    ]),
  );
  return CSV_BOM + [colunas, ...dados, ''].join('\r\n');
}

import { describe, expect, it } from 'vitest';
import { conferirEstoqueTikTok, gerarRelatorioEstoqueTikTok, totaisParaTikTok } from './report';
import type { EstoqueTikTokPorSku } from './stock';
import type { TikTokStockWorkbookRow } from './workbook';

function linha(rowNumber: number, sellerSku: string): TikTokStockWorkbookRow {
  return {
    rowNumber,
    sellerSku,
    tiktokSkuId: `90000000000000000${rowNumber}`,
    productName: '=2+2',
    availableQuantity: 9,
    lockedQuantity: 0,
    warehouseQuantity: 9,
    warehouseLinked: true,
  };
}

function estoque(estoqueId: string, quantidade: number): EstoqueTikTokPorSku {
  return { status: 'ok', estoqueId, quantidade };
}

describe('relatório de reposição TikTok Shop', () => {
  it('preserves text SKU identifiers in the CSV and allows a genuine zero in the workbook', () => {
    const resultado = conferirEstoqueTikTok(
      [linha(10, '0012')],
      new Map([['0012', estoque('P1', 0)]]),
    );

    expect(totaisParaTikTok(resultado)).toEqual(new Map([[10, 0]]));
    expect(gerarRelatorioEstoqueTikTok(resultado)).toContain(
      "10;'=2+2;0012;9000000000000000010;9;0;9;0;Pronto;\r\n",
    );
  });

  it('lists every row needing review and gates the entire workbook', () => {
    const primeira = linha(10, '01');
    const resultado = conferirEstoqueTikTok(
      [
        primeira,
        { ...linha(11, '1'), lockedQuantity: 2 },
        { ...linha(12, ''), tiktokSkuId: primeira.tiktokSkuId },
        linha(13, 'ausente'),
        linha(14, 'ambíguo'),
        { ...linha(15, 'sem-armazém'), warehouseLinked: false },
        linha(16, '01'),
      ],
      new Map<string, EstoqueTikTokPorSku>([
        ['01', estoque('P1', 4)],
        ['1', estoque('P1', 4)],
        ['ausente', { status: 'sku-nao-encontrado' }],
        ['ambíguo', { status: 'sku-ambiguo' }],
      ]),
    );

    expect(resultado.map((row) => row.quantidadeERP)).toEqual([4, 4, null, null, null, null, 4]);
    expect(resultado[0]?.problemas).toEqual([
      'SKU do vendedor repetido',
      'ID do SKU TikTok repetido',
      'Mais de uma linha usa o mesmo estoque do ERP',
    ]);
    expect(resultado[1]?.problemas).toContain('Estoque bloqueado no TikTok Shop');
    const csv = gerarRelatorioEstoqueTikTok(resultado);
    expect(csv).toContain('SKU do vendedor em branco');
    expect(csv).toContain('SKU não encontrado no ERP');
    expect(csv).toContain('SKU ambíguo no ERP');
    expect(csv).toContain('SKU sem vínculo com o armazém');
    expect(csv.match(/;Revisar;/g)).toHaveLength(7);
    expect(totaisParaTikTok(resultado)).toBeNull();
  });
});

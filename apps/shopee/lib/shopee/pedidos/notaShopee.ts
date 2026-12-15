import { z } from 'zod';
import { centavosDeReais, roundReais } from '@delfrance/core/money';
import { wireNumber } from '@delfrance/core/wire';
import type { ShopeeOrderDetailRow } from '@delfrance/integrations-shopee';
import {
  MODALIDADE_FRETE,
  type ItemDoPedido,
  type ModalidadeFrete,
  type NotaShopee,
} from '@delfrance/schemas';

const valor = wireNumber()
  .refine((n) => n >= 0 && roundReais(n) === n && Number.isSafeInteger(centavosDeReais(n)))
  .transform(centavosDeReais);
// The December announcement uses different spellings in the table, formula
// and JSON. Treat conflicting aliases as a failed reconciliation.
const componentes = z.object({
  original_price: valor,
  seller_discount: valor,
  voucher_from_seller: valor,
  pix_discount_seller: valor,
  shopee_discount: valor,
  voucher_from_shopee: valor,
  pix_discount_shopee: valor,
  buyer_paid_shipping_fee: valor,
  buyer_transaction_fee: valor,
  commission_fee: valor.optional(),
  commision_fee: valor.optional(),
  service_fee: valor.optional(),
  commission_service_fee: valor.optional(),
  comission_service_fee: valor.optional(),
  Comission_service_fee: valor.optional(),
  invoice_expected_value: valor.optional(),
  Invoice_expected_value: valor.optional(),
});

// One order-level breakdown. Never sum multiple entries or execute the
// invoice_calculation string. Escrow and buyer_total_amount describe settlement.
export function calcularNotaShopee(
  detalhe: ShopeeOrderDetailRow,
  itens: readonly Pick<ItemDoPedido, 'ensureUniqueId' | 'quantidade'>[],
  modalidade: ModalidadeFrete,
): NotaShopee | null {
  if (modalidade !== MODALIDADE_FRETE.cif || detalhe.invoice_values == null) return null;
  const parsed = z.tuple([componentes]).safeParse(detalhe.invoice_values);
  if (!parsed.success)
    return { erro: 'invoice_values incompleto, inválido ou com mais de um registro.' };
  const [v] = parsed.data;
  const esperado = v.invoice_expected_value ?? v.Invoice_expected_value;
  if (
    esperado == null ||
    (v.Invoice_expected_value != null && esperado !== v.Invoice_expected_value)
  ) {
    return { erro: 'invoice_expected_value ausente ou divergente.' };
  }
  const comissao = v.commission_fee ?? v.commision_fee;
  const soma = comissao != null && v.service_fee != null ? comissao + v.service_fee : undefined;
  const limites = [
    soma,
    v.commission_service_fee,
    v.comission_service_fee,
    v.Comission_service_fee,
  ];
  const limite = limites.find((n) => n != null);
  if (
    limite == null ||
    limites.some((n) => n != null && n !== limite) ||
    (v.commision_fee != null && comissao !== v.commision_fee)
  ) {
    return { erro: 'Limite de comissão e taxa de serviço ausente ou divergente.' };
  }
  const vendedor = v.seller_discount + v.voucher_from_seller + v.pix_discount_seller;
  const plataforma = v.shopee_discount + v.voucher_from_shopee + v.pix_discount_shopee;
  const desconto = vendedor + Math.min(plataforma, limite);
  if (
    desconto > v.original_price ||
    v.original_price - desconto + v.buyer_paid_shipping_fee + v.buyer_transaction_fee !== esperado
  ) {
    return { erro: 'A composição da NF-e não confere com invoice_expected_value.' };
  }

  const linhas = [];
  let bruto = 0;
  for (const [index, item] of itens.entries()) {
    const linha = detalhe.item_list?.[index];
    const unitario = linha?.model_original_price;
    if (
      item.ensureUniqueId == null ||
      unitario == null ||
      unitario < 0 ||
      item.quantidade <= 0 ||
      !Number.isInteger(item.quantidade) ||
      linha?.model_quantity_purchased !== item.quantidade
    ) {
      return { erro: 'Confira os preços originais e quantidades dos itens da Shopee.' };
    }
    bruto += centavosDeReais(unitario * item.quantidade);
    linhas.push({ id: item.ensureUniqueId, quantidade: item.quantidade, unitario });
  }
  if (!linhas.length || linhas.length !== detalhe.item_list?.length || bruto !== v.original_price) {
    return { erro: 'Os itens não fecham com original_price da Shopee.' };
  }
  return {
    vProd: bruto / 100,
    vDesc: desconto / 100,
    vFrete: v.buyer_paid_shipping_fee / 100,
    vOutro: v.buyer_transaction_fee / 100,
    vNF: esperado / 100,
    itens: linhas,
  };
}

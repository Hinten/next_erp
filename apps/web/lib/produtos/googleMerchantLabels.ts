import type { MCP_PRODUTO_CAMPOS_MERCHANT } from '@delfrance/schemas';

/** The `extraData.googleMerchantData` fields as the product screen and the review name them. */
export const GOOGLE_MERCHANT_LABELS: Record<(typeof MCP_PRODUTO_CAMPOS_MERCHANT)[number], string> =
  {
    id: 'ID do Google Merchant',
    title: 'Título',
    google_product_category: 'Categoria de produto do Google',
    product_type: 'Tipo de produto',
    age_group: 'Faixa etária',
    gender: 'Gênero',
    material: 'Material',
    pattern: 'Padrão',
  };

import { mlPreflightSchema, mlPreflightResult } from '@delfrance/schemas/mercado-livre';
import { shopeePreflightResult, shopeePreflightSchema } from '@delfrance/schemas/shopee-preflight';
import { problemTools } from './listingProblems';
import { categoryRead, categoryTools } from './mlCategories';
import { chartTools, chartRead } from './mlCharts';
import { listingTools, listingRead } from './mlListings';
import { uptinRead, uptinTools } from './mlUptin';
import { askPreflight } from './preflightClient';
import { shopeeCategoryRead, shopeeCategoryTools } from './shopeeCategories';
import { shopeeListingRead, shopeeListingTools } from './shopeeListings';
import { McpError, type Tool } from './types';

const mercadoLivreTools: Record<string, Tool> = {
  ...listingTools,
  ...categoryTools,
  ...chartTools,
  ...uptinTools,
};
const shopeeTools: Record<string, Tool> = { ...shopeeListingTools, ...shopeeCategoryTools };
export const marketplaceTools: Record<string, Tool> = {
  ...mercadoLivreTools,
  ...shopeeTools,
  // Every channel at once, read from the ERP.
  ...problemTools,
};

/** What a tool asks its channel before it runs, or `undefined` when it asks nothing. */
export async function marketplaceRemote(
  name: string,
  input: Record<string, unknown>,
  uid: string,
): Promise<unknown> {
  const tool = marketplaceTools[name];
  if (!tool) throw new McpError('Consulta indisponível.');
  const checked = tool.schema.parse(input);
  const { integracaoId } = checked;
  if (Object.hasOwn(shopeeTools, name)) {
    const consulta = shopeeListingRead(name, checked) ?? shopeeCategoryRead(name, checked);
    if (!consulta) return undefined;
    return askPreflight(
      {
        url: process.env.ERP_MCP_SHOPEE_URL,
        disabled: 'A consulta à Shopee está desativada.',
        refused:
          'Não foi possível confirmar a conta, a categoria ou os anúncios na Shopee. Revise os identificadores e tente uma seleção menor.',
        result: shopeePreflightResult,
      },
      shopeePreflightSchema.parse({ uid, integracaoId, consulta }),
    );
  }
  const consulta =
    listingRead(name, checked) ??
    categoryRead(name, checked) ??
    chartRead(name, checked) ??
    uptinRead(name, checked);
  if (!consulta) return undefined;
  return askPreflight(
    {
      url: process.env.ERP_MCP_ML_URL,
      disabled: 'A consulta ao Mercado Livre está desativada.',
      refused:
        'Não foi possível confirmar a conta, a categoria, a guia ou os anúncios no Mercado Livre. Revise os identificadores e tente uma seleção menor.',
      result: mlPreflightResult,
    },
    mlPreflightSchema.parse({ uid, integracaoId, consulta }),
  );
}

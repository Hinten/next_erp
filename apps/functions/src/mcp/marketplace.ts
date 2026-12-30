import { GoogleAuth } from 'google-auth-library';
import {
  mlPreflightSchema,
  mlPreflightResult,
  type MlPreflight,
} from '@delfrance/schemas/mercado-livre';
import { problemTools } from './listingProblems';
import { categoryRead, categoryTools } from './mlCategories';
import { chartTools, chartRead } from './mlCharts';
import { listingTools, listingRead } from './mlListings';
import { uptinRead, uptinTools } from './mlUptin';
import { McpError, type Tool } from './types';

export const marketplaceTools: Record<string, Tool> = {
  ...listingTools,
  ...problemTools,
  ...categoryTools,
  ...chartTools,
  ...uptinTools,
};

/**
 * Only a deployment-configured Google service identity crosses this boundary.
 * The browser's Firebase credentials, MCP grant and ML tokens stay at their respective ends.
 */
export async function marketplaceRemote(
  name: string,
  input: Record<string, unknown>,
  uid: string,
): Promise<unknown> {
  const tool = marketplaceTools[name];
  if (!tool) throw new McpError('Consulta indisponível.');
  const checked = tool.schema.parse(input);
  const read =
    listingRead(name, checked) ??
    categoryRead(name, checked) ??
    chartRead(name, checked) ??
    uptinRead(name, checked);
  if (!read) return undefined;
  const payload: MlPreflight = mlPreflightSchema.parse({
    uid,
    integracaoId: checked.integracaoId,
    consulta: read,
  });
  const audience = process.env.ERP_MCP_ML_URL;
  if (!audience || !/^https:\/\/[a-z0-9.-]+\/api\/internal\/mcp\/preflight$/.test(audience))
    throw new McpError('A consulta ao Mercado Livre está desativada.');
  const client = await new GoogleAuth().getIdTokenClient(audience);
  const token = await client.idTokenProvider.fetchIdToken(audience);
  const response = await fetch(audience, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok)
    throw new McpError(
      'Não foi possível confirmar a conta, a categoria, a guia ou os anúncios no Mercado Livre. Revise os identificadores e tente uma seleção menor.',
    );
  return mlPreflightResult.parse(await response.json());
}

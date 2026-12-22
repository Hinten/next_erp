/**
 * Sellers API v1 (`sellers.json`): the ONE read a pasted refresh token is
 * validated with — `getMarketplaceParticipations`, `GET
 * /sellers/v1/marketplaceParticipations`, no parameters, through the READ
 * client: {@link lerParticipacoesAmazon}. Rate 0.016 requests per second,
 * burst 15 (the model's table).
 *
 * Its consumer is `apps/amazon`'s self-authorization script (a PRIVATE app
 * cannot use the website OAuth flow, so the seller pastes a self-authorized
 * refresh token instead). Written from the model and its sandbox example,
 * never from a live call.
 *
 * ## What it proves, and what it does NOT
 *
 * - A 200 proves the token is a working SP-API grant of THIS app (the LWA
 *   exchange before it proved the client pair) and lists the marketplaces the
 *   seller takes part in. The caller looks for Brazil
 *   ({@link participaDoMarketplaceBr}).
 * - It does NOT return a seller id. No field of either Sellers operation
 *   names one (`.master_plans/amazon/evidence/gap-seller-auth.md` §1), so a
 *   seller id the operator typed is NOT corroborated by this read.
 * - In NA it needs the Product Listing or Selling Partner Insights role; a
 *   missing role is the client's 401/403 (`AmazonAuthError`).
 *
 * ## The response is TOLERANT
 *
 * Every field `.nullish()`, every object `.passthrough()`, `payload` an array
 * of unknown length. `storeName` is not modelled: the store's name is never
 * read, kept or logged.
 */
import { z } from 'zod';

import { MARKETPLACE_ID_BR, type RespostaSpApi, type SpApiLeituraClient } from './client';

/** The model's `operationId`: the call's label on the observer's event. */
export const OPERACAO_PARTICIPACOES = 'getMarketplaceParticipations';

/** The path. No path parameter, no query. */
export const CAMINHO_PARTICIPACOES = '/sellers/v1/marketplaceParticipations';

/** One `MarketplaceParticipation`, tolerant; `storeName` deliberately unmodelled. */
const participacaoSchema = z
  .object({
    marketplace: z
      .object({
        id: z.string().nullish(),
        countryCode: z.string().nullish(),
      })
      .passthrough()
      .nullish(),
    participation: z
      .object({
        isParticipating: z.boolean().nullish(),
        hasSuspendedListings: z.boolean().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

/** `GetMarketplaceParticipationsResponse`, tolerant (module header). */
export const participacoesAmazonSchema = z
  .object({
    payload: z.array(participacaoSchema).nullish(),
  })
  .passthrough();

export type ParticipacoesAmazon = z.infer<typeof participacoesAmazonSchema>;

/**
 * `getMarketplaceParticipations`, through the read client. Every failure is
 * the client's own class (`errors.ts`).
 */
export async function lerParticipacoesAmazon(
  leitor: SpApiLeituraClient,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<ParticipacoesAmazon>> {
  return leitor.get({
    operacao: OPERACAO_PARTICIPACOES,
    caminho: CAMINHO_PARTICIPACOES,
    schema: participacoesAmazonSchema,
    sinal,
  });
}

/** What the answer says about the Brazil store. */
export type ParticipacaoBrAmazon =
  /** Brazil is listed and `isParticipating` is exactly `true`. */
  | 'participa'
  /** Brazil is listed, but `isParticipating` is not exactly `true`. */
  | 'nao-participa'
  /** Brazil is not listed at all. */
  | 'ausente';

/**
 * Brazil's row in the answer (`marketplace.id` EXACTLY {@link MARKETPLACE_ID_BR},
 * no fold). Pure. Two rows for the same id: any one participating wins.
 */
export function participaDoMarketplaceBr(dados: ParticipacoesAmazon): {
  readonly br: ParticipacaoBrAmazon;
  /** `hasSuspendedListings` of the participating BR row, `null` when unknown. */
  readonly anunciosSuspensos: boolean | null;
} {
  const linhas = (dados.payload ?? []).filter((p) => p.marketplace?.id === MARKETPLACE_ID_BR);
  if (linhas.length === 0) return { br: 'ausente', anunciosSuspensos: null };
  const ativa = linhas.find((p) => p.participation?.isParticipating === true);
  if (ativa === undefined) return { br: 'nao-participa', anunciosSuspensos: null };
  return {
    br: 'participa',
    anunciosSuspensos: ativa.participation?.hasSuspendedListings ?? null,
  };
}

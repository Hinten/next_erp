/**
 * Mercado Livre's half of a unit's evidence (#2094). Always read BEFORE a
 * transaction and never inside one, and read fresh right before each unit's
 * apply — census data is hours old by then.
 *
 * An uncertain answer is never evidence: any read that fails (network, 403,
 * 404 on the source, 5xx, reauth) makes the unit `nao-resolvido` downstream.
 * The one exception is the migration REPORT's 404, which is itself an answer
 * ("no migration report") and reaches the planner as `relatorio: null`.
 *
 * A 429 is not a unit-level answer at all: it throws {@link ContaLimitadaError}
 * so the caller stops calling ML for the WHOLE conta — the stock sweep shares
 * that quota, and a 429 it meets pauses the conta's sync.
 */
import {
  itemSchema,
  ML_MULTIGET_MAX_IDS,
  MercadoLivreError,
  MercadoLivreHttpError,
  type MercadoLivreApi,
  type MlItem,
  type MlMigrationLiveListing,
} from '@delfrance/integrations-mercado-livre';

import { consultarModeracoes } from '../anuncios/moderacoes';
import { parseUptinReplacements } from '../importacao/uptinVinculos';
import type { EvidenciaProvedor } from './tipos';

/** ML rate-limited this conta: stop calling it for the rest of the run. */
export class ContaLimitadaError extends Error {
  constructor(readonly integracaoId: string) {
    super(`O Mercado Livre limitou as requisições da conta ${integracaoId} (429).`);
    this.name = 'ContaLimitadaError';
  }
}

export type ProvedorApi = Pick<
  MercadoLivreApi,
  'getItem' | 'getItemsByIds' | 'getMigrationLiveListing' | 'getLastModeration'
>;

/** The attributes the takeover multigets destinations with. */
export const ATRIBUTOS_DESTINO = [
  'id',
  'seller_id',
  'family_id',
  'family_name',
  'user_product_id',
  'status',
  'sub_status',
  'category_id',
  'tags',
  'attributes',
  'attribute_combinations',
] as const;

/** Rethrow a 429 as the conta-wide stop; otherwise describe the ML failure. */
export function descreverFalhaMl(err: MercadoLivreError, integracaoId: string): string {
  if (err instanceof MercadoLivreHttpError) {
    if (err.status === 429) throw new ContaLimitadaError(integracaoId);
    return `${err.name} ${String(err.status)}`;
  }
  return err.name;
}

/** Multiget `ids` (any count), keeping only entries ML answered `200` with a parseable item. */
export async function lerItens(
  api: Pick<MercadoLivreApi, 'getItemsByIds'>,
  ids: readonly string[],
  atributos: readonly string[],
): Promise<Map<string, MlItem>> {
  const out = new Map<string, MlItem>();
  for (let i = 0; i < ids.length; i += ML_MULTIGET_MAX_IDS) {
    const lote = ids.slice(i, i + ML_MULTIGET_MAX_IDS);
    for (const entry of await api.getItemsByIds(lote, atributos)) {
      if (entry.code !== 200) continue;
      const parsed = itemSchema.safeParse(entry.body);
      if (!parsed.success || !lote.includes(parsed.data.id) || out.has(parsed.data.id)) continue;
      out.set(parsed.data.id, parsed.data);
    }
  }
  return out;
}

/** Read everything ML says about one source listing. */
export async function lerEvidenciaProvedor(
  api: ProvedorApi,
  integracaoId: string,
  itemId: string,
): Promise<EvidenciaProvedor> {
  try {
    const fonte = await api.getItem(itemId);
    let relatorio: MlMigrationLiveListing | null;
    try {
      relatorio = await api.getMigrationLiveListing(itemId);
    } catch (err) {
      if (!(err instanceof MercadoLivreHttpError) || err.status !== 404) throw err;
      relatorio = null;
    }
    const destinos = new Map<string, MlItem>();
    const moderacoes = new Map<string, unknown>();
    const parsed = relatorio ? parseUptinReplacements(relatorio, itemId) : null;
    if (parsed?.ok) {
      for (const [id, item] of await lerItens(api, parsed.newIds, ATRIBUTOS_DESTINO)) {
        destinos.set(id, item);
      }
      for (const [id, dest] of destinos) {
        moderacoes.set(id, await consultarModeracoes(api, id, dest.status, dest.sub_status));
      }
    }
    return { ok: true, fonte, relatorio, destinos, moderacoes };
  } catch (err) {
    if (err instanceof MercadoLivreError) {
      return { ok: false, detalhe: descreverFalhaMl(err, integracaoId) };
    }
    throw err;
  }
}

/**
 * The codes on a claim's RETURN label, saved on the incidente so an operator
 * holding the package can find the sale in the pedidos search.
 *
 * ML documents no lookup from a return shipment back to its claim or order:
 * `claims/search` has no such filter. So the codes are captured while the claim
 * is imported, into `incidente.codigosDevolucao`.
 *
 * Both of a shipment's codes are kept, `shipment_id` and `tracking_number`: ML's
 * reference does not say which one its label prints, and `tracking_number` is
 * often `null`. Every shipment counts, `return_from_triage` (ML's warehouse →
 * seller) included, since that is the one the seller may be holding.
 *
 * ⚠️ Tier 0 (root `CLAUDE.md` rule 7): the only write is `arrayUnion`. Codes are
 * added and never removed, so a late or repeated delivery cannot lose one, and
 * the claim's `relogioProvedorUs` watermark has nothing to say about it.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreValidationError,
  type MercadoLivreApi,
  type MlClaim,
  type MlClaimReturn,
} from '@delfrance/integrations-mercado-livre';
import { incidenteCollection } from '@delfrance/data/admin/collections';
import { normalizarRastreio } from '@delfrance/schemas';

/** `related_entities` member that says the claim has a return. */
const ENTIDADE_DEVOLUCAO = 'return';

/** Claim types that are a return by themselves, whatever `related_entities` says. */
const TIPOS_COM_DEVOLUCAO: ReadonlySet<string> = new Set(['return', 'returns', 'change']);

/**
 * Whether asking ML for this claim's return is worth a call. Only an explicit
 * list without `return` answers no; an absent list means ML did not say.
 */
export function podeTerDevolucao(claim: Pick<MlClaim, 'type' | 'related_entities'>): boolean {
  if (claim.type != null && TIPOS_COM_DEVOLUCAO.has(claim.type)) return true;
  // `== null`: a claim that did not come through the schema may lack the key.
  return claim.related_entities == null || claim.related_entities.includes(ENTIDADE_DEVOLUCAO);
}

/** Every code of the return's shipments, as the search normalises them, once each. */
export function codigosDaDevolucao(devolucao: Pick<MlClaimReturn, 'shipments'>): string[] {
  const codigos = devolucao.shipments
    .flatMap((envio) => [envio.shipment_id, envio.tracking_number])
    .flatMap((codigo) => (codigo == null ? [] : [normalizarRastreio(String(codigo))]))
    .filter((codigo) => codigo !== '');
  return [...new Set(codigos)];
}

export type DesfechoCodigosDevolucao = 'gravado' | 'sem-mudanca' | 'sem-incidente';

/**
 * The codes of `codigos` the incidente does not hold yet; `null` when there is
 * no incidente. Read-only, so the backfill's dry run answers with it too.
 */
export async function codigosDevolucaoNovos(
  db: Firestore,
  args: { pedidoId: string; incidenteId: string; codigos: readonly string[] },
): Promise<string[] | null> {
  const snap = await incidenteCollection
    .docRef(db, { pedidoId: args.pedidoId }, args.incidenteId)
    .get();
  if (!snap.exists) return null;
  const salvos: unknown = snap.get('codigosDevolucao');
  return args.codigos.filter((codigo) => !(Array.isArray(salvos) && salvos.includes(codigo)));
}

/** Add `codigos` to an EXISTING incidente. Writes nothing when it holds them all. */
export async function registrarCodigosDevolucao(
  db: Firestore,
  args: { pedidoId: string; incidenteId: string; codigos: readonly string[] },
): Promise<DesfechoCodigosDevolucao> {
  const novos = await codigosDevolucaoNovos(db, args);
  if (novos === null) return 'sem-incidente';
  if (novos.length === 0) return 'sem-mudanca';
  await incidenteCollection
    .docRef(db, { pedidoId: args.pedidoId }, args.incidenteId)
    .update({ codigosDevolucao: FieldValue.arrayUnion(...novos) });
  return 'gravado';
}

/**
 * The claim importer's last step: read the claim's return and save its codes.
 *
 * A refusal a retry cannot fix (a 4xx, a body that does not parse) is logged and
 * skipped. A rate limit, an outage and a network failure PROPAGATE, so the queue
 * runs the delivery again: this endpoint answers 429 often, and the caller has
 * already saved the incidente and the chat by now.
 */
export async function importarCodigosDevolucao(
  deps: { db: Firestore; api: Pick<MercadoLivreApi, 'getClaimReturns'> },
  args: { claim: MlClaim; pedidoId: string; incidenteId: string },
): Promise<void> {
  const { claim, pedidoId, incidenteId } = args;
  if (!podeTerDevolucao(claim)) return;

  let devolucao: MlClaimReturn | null;
  try {
    devolucao = await deps.api.getClaimReturns(claim.id);
  } catch (err) {
    const definitivo =
      err instanceof MercadoLivreValidationError ||
      (err instanceof MercadoLivreHttpError &&
        err.status < 500 &&
        err.status !== 429 &&
        err.status !== 408);
    if (!definitivo) throw err;
    console.warn('[mercado-livre] claim: devolução indisponível', {
      claimId: claim.id,
      status: err instanceof MercadoLivreHttpError ? err.status : null,
    });
    return;
  }
  if (devolucao === null) return;

  const codigos = codigosDaDevolucao(devolucao);
  if (codigos.length > 0)
    await registrarCodigosDevolucao(deps.db, { pedidoId, incidenteId, codigos });
}

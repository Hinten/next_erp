/**
 * `gravarAutorizacaoAmazon` — the ONE write of a seller's authorization into a
 * conta: the seller binding, the credential, the undo, the avisos and the
 * cache. Two callers, and only two:
 *
 *  - the OAuth callback (`conectar.ts`, steps 10–14), after it exchanged a
 *    consent code — the PUBLIC-app flow;
 *  - the self-authorization script (`autorizacaoManual.ts`), after it
 *    validated a refresh token the seller generated in Seller Central — the
 *    PRIVATE-app flow, where Amazon offers no OAuth redirect at all (MD9100).
 *
 * Both hand in an access token minted from the grant a moment ago and the
 * instant that exchange STARTED; everything after that is decided here, once,
 * so the two flows can never drift apart on a guard (root `CLAUDE.md`:
 * re-implementing a rule is the smell).
 *
 * ## The steps, in order (root `CLAUDE.md` rule 7)
 *
 *  1. **`gravarVendedor`** — the wrong-seller guard's COMMIT point (tier 1,
 *     `vinculoVendedor.ts`), BEFORE the credential write, so a refusal leaves
 *     nothing to undo. `mesmo-vendedor` writes nothing; `conta-ausente`,
 *     `vendedor-diferente`, `vendedor-em-outra-conta` and `conflito` stop here
 *     with ONE WARNING line (the conta id and the decision, never a seller id).
 *  2. **`salvarConsentimento`** — a FULL `set` of the new grant (tier 0):
 *     `autorizadoEmMs` = the exchange's start (the 365-day clock the expiry
 *     sweep reads, and half of the ref), `acessoRef` = THIS grant's ref, the
 *     park cleared. A concurrent park or refresh is defused by identity (the
 *     ref), exactly as `credentialStore.ts` says.
 *  3. **Re-read the conta** (uncached): deleted, or no longer an Amazon conta
 *     → `removerCredencial`, `conta-removida`. The delete cascade walks
 *     subcollections ONCE, so a credential landing after it would stay forever.
 *  4. **Avisos**, best effort: the reconexão resolved (clocked by step 2's
 *     `writeTime`), the reauthorization resolved (its clock starts again), the
 *     secret refusal resolved (the app pair just worked). A TRANSIENT gRPC
 *     failure is logged and the write still counts; anything else rethrows.
 *     The backstop poll's `amazonImportacaoParada` row is NOT touched here: its
 *     owner is the poll, which resolves it on its next clean run.
 *  5. **`invalidarContaEmCache`** on this process (others wait out the TTL, and
 *     `isFresh` already refuses a copy without a seller id).
 *
 * ⚠️ Never logged or returned: either token, the ref, a seller id.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { isTransientGrpcError } from '@delfrance/data/admin/grpcErrors';

import {
  MOTIVO_AVISO_AMAZON,
  resolverReautorizacao,
  resolverReconexaoPendente,
  resolverSegredoLwaRecusado,
} from '../avisos/avisos';
import { invalidarContaEmCache } from '../core/contaCache';
import { lerContaAmazon } from '../core/contas';
import { removerCredencial, salvarConsentimento } from '../core/credentialStore';
import type { LoggerAmazon } from '../core/log';
import { fingerprintDoRefreshToken, montarRef } from '../core/refCredencial';
import { gravarVendedor } from './vinculoVendedor';

/** Which flow is writing: the prefix of this module's log lines. A CLOSED set. */
export type OrigemAutorizacaoAmazon = 'oauth-callback' | 'autorizacao-manual';

/** A grant that was JUST proven to work: the exchange's answer, plus the seller. */
export interface AutorizacaoAmazon {
  /** The seller the conta is bound to — exactly as given, never trimmed or folded. */
  readonly sellingPartnerId: string;
  readonly refreshToken: string;
  /** The access token the exchange minted from {@link refreshToken}. */
  readonly accessToken: string;
  /** ms — when that exchange STARTED (`obtidoEmMs`): the 365-day clock and part of the ref. */
  readonly obtidoEmMs: number;
  /** The access token's lifetime, seconds, as LWA sent it. */
  readonly expiraEmS: number;
}

export interface GravacaoAutorizacaoDeps {
  /** Now, in MILLISECONDS — read per step, never captured. */
  readonly agora: () => number;
  readonly logger: LoggerAmazon;
  readonly origem: OrigemAutorizacaoAmazon;
}

/** A guard decision that refuses the write. */
export type RecusaVinculoAmazon =
  | 'conta-ausente'
  | 'vendedor-diferente'
  | 'vendedor-em-outra-conta'
  | 'conflito';

export type ResultadoGravacaoAutorizacao =
  /** The credential is stored; `vinculo` says whether the seller id was written now. */
  | { readonly tipo: 'gravada'; readonly vinculo: 'gravado' | 'mesmo-vendedor' }
  /** The guard refused at its commit point: NOTHING was written. */
  | { readonly tipo: 'vinculo-recusado'; readonly decisao: RecusaVinculoAmazon }
  /** The conta vanished while the credential landed: the credential was removed again. */
  | { readonly tipo: 'conta-removida' };

/** What {@link gravarAutorizacaoAmazon} stores in `credenciais/current`, built in ONE place. */
export function consentimentoDaAutorizacao(a: AutorizacaoAmazon): {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expirationDate: number;
  readonly autorizadoEmMs: number;
  readonly acessoRef: string;
} {
  return {
    access_token: a.accessToken,
    refresh_token: a.refreshToken,
    expirationDate: a.obtidoEmMs + a.expiraEmS * 1000,
    autorizadoEmMs: a.obtidoEmMs,
    acessoRef: montarRef(fingerprintDoRefreshToken(a.refreshToken), a.obtidoEmMs),
  };
}

/**
 * Run an aviso step that follows a write that already landed (module header,
 * step 4): only `isTransientGrpcError` is contained (4, 8, 10, 13, 14).
 */
async function semDerrubar(
  deps: GravacaoAutorizacaoDeps,
  integracaoId: string,
  passo: string,
  fn: () => Promise<unknown>,
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (!isTransientGrpcError(err)) throw err;
    deps.logger.warn(
      `[amazon/${deps.origem}] falha transitória num aviso; a conexão segue válida`,
      {
        integracaoId,
        passo,
        code: (err as { code: number }).code,
      },
    );
  }
}

export async function gravarAutorizacaoAmazon(
  db: Firestore,
  integracaoId: string,
  autorizacao: AutorizacaoAmazon,
  deps: GravacaoAutorizacaoDeps,
): Promise<ResultadoGravacaoAutorizacao> {
  const { logger, origem } = deps;

  // 1. The guard's commit point — before the credential write.
  const vinculo = await gravarVendedor(db, integracaoId, autorizacao.sellingPartnerId);
  if (vinculo !== 'gravado' && vinculo !== 'mesmo-vendedor') {
    logger.warn(`[amazon/${origem}] vínculo de vendedor recusado na gravação`, {
      integracaoId,
      decisao: vinculo,
    });
    return { tipo: 'vinculo-recusado', decisao: vinculo };
  }

  // 2. The new grant: a full set.
  const gravada = await salvarConsentimento(
    db,
    integracaoId,
    consentimentoDaAutorizacao(autorizacao),
  );

  // 3. Undo when the conta vanished while the consent landed.
  const depois = await lerContaAmazon(db, integracaoId);
  if (depois === null) {
    await removerCredencial(db, integracaoId);
    logger.warn(`[amazon/${origem}] conta removida durante a conexão; credencial desfeita`, {
      integracaoId,
    });
    return { tipo: 'conta-removida' };
  }

  // 4. Avisos, best effort.
  const nowMs = deps.agora();
  await semDerrubar(deps, integracaoId, 'reconexao', () =>
    resolverReconexaoPendente(
      db,
      integracaoId,
      MOTIVO_AVISO_AMAZON.consentimento,
      { nowMs },
      { relogioUs: gravada.versaoUs, lojaNome: depois.conta.nome },
    ),
  );
  await semDerrubar(deps, integracaoId, 'reautorizacao', () =>
    resolverReautorizacao(db, integracaoId, MOTIVO_AVISO_AMAZON.consentimento, { nowMs }),
  );
  await semDerrubar(deps, integracaoId, 'segredo-recusado', () =>
    resolverSegredoLwaRecusado(db, { nowMs }),
  );

  // 5. This process's cached copy may predate the seller id.
  invalidarContaEmCache(integracaoId);

  return { tipo: 'gravada', vinculo };
}

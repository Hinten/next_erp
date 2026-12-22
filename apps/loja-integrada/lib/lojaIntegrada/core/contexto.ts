/**
 * `loadLojaIntegradaContext` — what every Loja Integrada FLOW (step 3's poller
 * and task, and every later step) starts from: the conta, plus a read-only
 * client bound to its stored Personal Token.
 *
 * It REFUSES, in this order, each with its own class (`erros.ts`):
 *
 *  0. the READ SWITCH (`LOJA_INTEGRADA_CHAMADAS`, `core/valvulas.ts`) is not
 *     exactly `on` → `LiChamadasDesligadasError`, after ONE `chamada-bloqueada`
 *     line — and before ANY Firestore read and before a client exists (D17:
 *     mock only until the window sets the switch). The environment is a
 *     PARAMETER (`deps.ambiente`): nothing under `lib/lojaIntegrada` reads the
 *     process environment;
 *  1. no such conta, or not a Loja Integrada conta → `LiContaNaoEncontradaError`;
 *  2. `ativo === false` → `LiContaInativaError`;
 *  3. one UNCACHED credential read, to fail fast — none stored →
 *     `LiCredencialAusenteError`, corrupt → `LiCredencialInvalidaError` (paths
 *     only), parked → `LiContaParadaError`.
 *
 * ⚠️ The ORDER is part of the contract: the switch comes first because it is
 * what keeps an agent's process from ever reaching Loja Integrada; an inactive
 * conta is refused as inactive even when its credential is also missing,
 * corrupt or parked, so a deactivated conta never reads as "fix the token".
 *
 * ## Every call is PACED
 *
 * The getter waits `deps.ritmo.intervaloMs` (`core/ritmo.ts`) BEFORE it re-reads
 * the credential, so every request through a context is preceded by one full
 * interval. The package awaits the getter outside the request deadline, so the
 * wait never eats the call's own budget.
 *
 * The credential routes and the label routing route do NOT come through here:
 * the credential routes must be able to fix a parked or inactive conta, so they
 * read it uncached and require only `tipo === 3`, and the routing route calls
 * nothing. The paid re-check route (`GET …/pedidos/[pedidoId]/pagamento`,
 * `pedidos/conferenciaPagamento.ts`) DOES: its one read is a flow's read like
 * any other — switched, refused on a parked or inactive conta, and paced.
 *
 * ## The credential is re-read on EVERY request
 *
 * The client's `obterCredencial` re-reads `credenciaisLojaIntegrada/current`
 * each time the package asks (it asks once per request, and keeps nothing):
 *
 *  - a batch stops at its next request once another task parks the conta —
 *    the getter throws `LiContaParadaError` and no request is sent;
 *  - a token saved mid-batch is picked up by the next request;
 *  - the cost is one document read per Loja Integrada call, negligible at this
 *    channel's volume.
 *
 * The getter hands the package `{ token, ref: refDaCredencial(doc) }`, so every
 * `LiAuthError` names the exact credential version it refused — the park's
 * guard input.
 *
 * ## The credential VERSION, never the ref
 *
 * `versaoCredencial` is the version of the credential the loader read to fail
 * fast (step 3 above): the ref's version suffix, read through
 * `core/refCredencial.ts` — the save's own millisecond stamp, so a token saved
 * again, even the same one, is a new version. `null` when the stamp has no
 * version form. It is what a caller keys anything held per credential on, and
 * it costs no read of its own.
 *
 * `deps.aoUsarCredencial`, when given, is called inside the getter with the
 * VERSION of the credential each request is about to carry — after the re-read,
 * before the request is built — so a caller can tell whether every request of a
 * multi-request load ran under the version it started with (a token saved
 * midway is picked up by the next request). Only the version, never the ref, the
 * fingerprint or the token. Whatever it throws is what that call throws, and the
 * request is never sent; a request the getter refuses (a park) reports nothing.
 *
 * There is no local expiry refusal: `tokenExpiraEmMs` is advisory (a renewal in
 * the painel keeps the token alive past it; `null` is a token the operator
 * stated never expires), and Loja Integrada's 401 is the verdict.
 *
 * ## Every call is logged, and the caller cannot change how
 *
 * The client's observer is ALWAYS the app logger (`log.ts`), built here with
 * `conta` set to this context's `integracaoId` — after the caller's options, so
 * a call can never be logged under another conta. The caller passes only what
 * the logger adds to each line (`registro`: the flow, the attempt, the task and
 * notification ids, and a sink for tests), never an observer of its own: the raw
 * event carries the query and the full response text, and only `log.ts`
 * redacts it (`estrutura.test.ts` enforces the seam).
 *
 * ## The CDN reader lives here too, behind the same switch
 *
 * `cdn` is the package's photo reader (`criarLeitorCdnLi`), built HERE and
 * nowhere else (`estrutura.test.ts`), after every refusal above — so no photo can
 * be downloaded while the read switch is off, for a conta that is gone, inactive
 * or parked, or before the window (D17). It carries no credential at all (the
 * Personal Token belongs to the API host alone), takes the context's `fetch`
 * seam and correlation-id generator, and keeps the package's deadline and byte
 * cap. Building it calls nothing; only a flow that imports photos uses it.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  type CredencialLi,
  type LeitorCdnLi,
  type LiLeituraClient,
  criarClienteLeituraLi,
  criarLeitorCdnLi,
} from '@delfrance/integrations-loja-integrada';
import { INTEGRACAO_TIPO, type Integracao } from '@delfrance/schemas';

import { lerContaEmCache } from './contaCache';
import { refDaCredencial } from './credencial';
import { type CredencialLida, lerCredencial } from './credentialStore';
import { versaoDaRef } from './refCredencial';
import {
  LiChamadasDesligadasError,
  LiContaInativaError,
  LiContaNaoEncontradaError,
  LiContaParadaError,
  LiCredencialAusenteError,
} from './erros';
import { type OpcoesObservadorLi, criarObservadorLi } from './log';
import type { RitmoLi } from './ritmo';
import { type AmbienteLi, lerChaveDeChamadas, registrarChamadaBloqueadaLi } from './valvulas';

/**
 * Send `x-correlation-id` on the context client's requests. **`false` until the
 * master plan's §1.2 item 23 is settled**: the public document lists that header
 * only for the Enviali paths, and if `/v1` answered it with a 403 an enabled
 * header would PARK every conta on its first call. The id is still generated and
 * reaches the observer, so the app's logs correlate either way.
 */
export const ENVIAR_CORRELATION_ID_LI = false;

export interface ContextoLojaIntegrada {
  readonly integracaoId: string;
  readonly conta: Integracao;
  readonly cliente: LiLeituraClient;
  /** The photo reader (module header): no credential, built only here, behind the switch. */
  readonly cdn: LeitorCdnLi;
  /**
   * The VERSION of the credential this context was loaded with (module header):
   * the save's stamp as digits, never the ref or the fingerprint; `null` when the
   * stamp has no version form.
   */
  readonly versaoCredencial: string | null;
}

/** The operation name the read switch's refusal line carries. */
export const OPERACAO_CONTEXTO_LI = 'contexto';

export interface ContextoDeps {
  /**
   * The process environment, as the entry point passes it in — read for the
   * read switch only, ONCE, as the first statement. REQUIRED: a context built
   * without it would have to guess, and the only safe guess is "off".
   */
  readonly ambiente: AmbienteLi;
  /** The pacer (`core/ritmo.ts`): the wait before every request. REQUIRED. */
  readonly ritmo: RitmoLi;
  /**
   * What the logger adds to each line of this context's calls (step 3:
   * `{ fluxo: 'intake', tentativa, idTarefa, idNotificacao }`), and the sink
   * (tests). `conta` is not among them: it is always this context's id.
   */
  readonly registro?: Omit<OpcoesObservadorLi, 'conta'>;
  /**
   * Told the VERSION of the credential each request is about to carry (module
   * header): after the getter's re-read, before the request is built. `null`
   * when that stamp has no version form. Never the ref, the fingerprint or the
   * token. What it throws, the call throws, with no request sent.
   */
  readonly aoUsarCredencial?: (versao: string | null) => void;
  /** Test seams, forwarded as-is. */
  readonly fetch?: typeof globalThis.fetch;
  readonly gerarCorrelationId?: () => string;
}

/**
 * A credential usable for a request right now: present, parseable, not parked.
 * Shared with the WRITE context (`core/contextoEscrita.ts`), which reuses this
 * loader's refusals in this loader's order; this module never imports that one,
 * so no read route's closure can reach the write factory.
 *
 * @throws {LiCredencialAusenteError | LiCredencialInvalidaError | LiContaParadaError}
 */
export async function credencialUtilizavel(
  db: Firestore,
  integracaoId: string,
): Promise<CredencialLida> {
  const lida = await lerCredencial(db, integracaoId);
  if (lida === null) throw new LiCredencialAusenteError(integracaoId);
  const parada = lida.credencial.reconexaoPendente;
  if (parada !== null) throw new LiContaParadaError(integracaoId, parada.status, parada.desdeMs);
  return lida;
}

export async function loadLojaIntegradaContext(
  db: Firestore,
  integracaoId: string,
  deps: ContextoDeps,
): Promise<ContextoLojaIntegrada> {
  // FIRST: no Firestore read, no client, nothing at all while the switch is off.
  if (!lerChaveDeChamadas(deps.ambiente)) {
    // `conta` LAST: whatever `registro` carries, the line names this conta.
    registrarChamadaBloqueadaLi(OPERACAO_CONTEXTO_LI, deps.ambiente, {
      ...deps.registro,
      conta: integracaoId,
    });
    throw new LiChamadasDesligadasError(integracaoId);
  }

  const conta = await lerContaEmCache(db, integracaoId);
  if (conta === null || conta.tipo !== INTEGRACAO_TIPO.lojaIntegrada) {
    throw new LiContaNaoEncontradaError(integracaoId);
  }
  if (conta.ativo === false) throw new LiContaInativaError(integracaoId);

  // Fail fast: a flow that cannot make a single request should not start. The
  // same read gives the context its credential version (no read of its own).
  const lida = await credencialUtilizavel(db, integracaoId);
  const versaoCredencial = versaoDaRef(refDaCredencial(lida.credencial));

  const { ritmo, aoUsarCredencial } = deps;
  const cliente = criarClienteLeituraLi({
    obterCredencial: async (): Promise<CredencialLi> => {
      // The pacer FIRST, then the read: a park or a save that lands during the
      // wait is what this request sees (module header).
      await ritmo.esperar(ritmo.intervaloMs);
      // Re-read every time — never the copy read above (module header).
      const { credencial } = await credencialUtilizavel(db, integracaoId);
      const ref = refDaCredencial(credencial);
      // The VERSION only, before the request is built (module header).
      aoUsarCredencial?.(versaoDaRef(ref));
      return { token: credencial.personalToken, ref };
    },
    enviarCorrelationId: ENVIAR_CORRELATION_ID_LI,
    // `conta` LAST: whatever the options carry, the line names this conta.
    onChamada: criarObservadorLi({ ...deps.registro, conta: integracaoId }),
    fetch: deps.fetch,
    gerarCorrelationId: deps.gerarCorrelationId,
  });
  // After every refusal, like the client: no credential, the package's deadline and cap.
  const cdn = criarLeitorCdnLi({ fetch: deps.fetch, gerarCorrelationId: deps.gerarCorrelationId });

  return { integracaoId, conta, cliente, cdn, versaoCredencial };
}

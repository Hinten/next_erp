/**
 * The SELF-AUTHORIZATION of a conta — what `pnpm conta:autorizacao-manual`
 * (`scripts/conta-autorizacao-manual.ts`) runs. The script is thin: argv, the
 * project check, the hidden prompt and the printing; every decision is here so
 * it is tested.
 *
 * ## Why it exists
 *
 * Amazon's production app is PRIVATE. A private SP-API app has no OAuth Login
 * URI and no Redirect URI (Develop Apps shows neither field), so the website
 * authorization the "Conectar" button starts can never finish: Amazon answers
 * MD9100. A private app is authorized by its own seller instead: the PRIMARY
 * user clicks "Authorize app" in Seller Central (Apps and Services → Develop
 * Apps) and Amazon shows a refresh token, once. Each click mints a new token;
 * earlier ones stay valid until revoked there.
 *
 * ## The order, and why
 *
 *  1. **Configuration** (no I/O): the read switch exactly `on` (D11: nothing
 *     here calls Amazon otherwise) and a complete, usable LWA pair.
 *  2. **The conta's state** ({@link lerEstadoDaContaAmazon}): the guard's
 *     decision for the typed seller id, and what credential is stored now.
 *     A refusal stops HERE, BEFORE the operator pastes a token.
 *  3. **The token**, from the caller's `lerRefreshToken` (a hidden prompt):
 *     edges trimmed (a terminal paste may carry a space), then the package's own
 *     LWA predicate, so a value the exchange would refuse is refused unsent.
 *  4. **Validation at Amazon** ({@link validarAutorizacaoManualAmazon}): ONE LWA
 *     refresh exchange; ONE `getMarketplaceParticipations` (Brazil must be a
 *     participating marketplace); with `--sku`, ONE listings search under the
 *     typed seller id that must FIND that SKU.
 *  5. **The plan** ({@link planejarAutorizacaoManual}): `ja-gravada` when the
 *     SAME token is stored, unparked, for the same seller — nothing is written,
 *     so a re-run never moves the 365-day clock; otherwise `gravar`.
 *  6. **The write** (`--apply` only): {@link gravarAutorizacaoAmazon}, the SAME
 *     function the OAuth callback ends in — the guard's commit point, the full
 *     credential `set`, the undo, the avisos, the cache. A dry run stops before
 *     it and writes nothing at all.
 *
 * ## What it cannot prove: the seller id
 *
 * No documented SP-API call returns the authorizing seller's id, and whether
 * the Merchant Token Seller Central shows equals the `selling_partner_id` the
 * OAuth callback receives is NOT documented. So the typed id is TRUSTED unless
 * `--sku` names a SKU the seller has, and the search under that id finds it —
 * the only read whose answer depends on the seller id being right. A search
 * that answers without it, or refuses, stops the run. Every write still goes
 * through the guard: a conta already bound to a DIFFERENT seller id is refused,
 * so a migrated conta's stored id is the stronger check (the report says
 * whether they match, never either value).
 *
 * ## Why the app-pair refusal raises no aviso here
 *
 * The OAuth callback raises `amazonSegredoLwaRecusado` on `invalid_client`: its
 * pair IS the deployed one. This script's pair comes from the operator's shell,
 * so a refusal may only mean a wrong paste; the report says so instead.
 *
 * ⚠️ Never logged, returned in a report or written anywhere but the credential
 * document: the refresh token, the access token, the client secret, the ref or
 * its fingerprint, a seller id. The report and the evidence do not name the SKU
 * either; the listings search's CALL line keeps it in its excerpt, as every
 * listings read does (a seller-typed leaf `core/redacao.ts` keeps).
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  AmazonAuthError,
  AmazonHttpError,
  AmazonNetworkError,
  AmazonSchemaError,
  type CredencialSpApi,
  DADOS_LISTING_AMAZON,
  type ParticipacaoBrAmazon,
  type TokenAcessoLwa,
  credencialLwaValida,
  lerParticipacoesAmazon,
  participaDoMarketplaceBr,
} from '@delfrance/integrations-amazon-sp-api';

import { buscarListingsNaAmazon } from '../listings/listingsAmazon';
import {
  type ContextoAmazonDeps,
  criarLeitorSpApiAmazon,
  trocarRefreshTokenAmazon,
} from '../core/contexto';
import { lerCredencial } from '../core/credentialStore';
import { CredencialAmazonInvalidaError } from '../core/erros';
import type { LoggerAmazon } from '../core/log';
import { fingerprintDoRefreshToken, montarRef } from '../core/refCredencial';
import { lerChaveDeChamadasAmazon } from '../core/valvulas';
import {
  type AmbienteAmazon,
  type AplicacaoLwaAmazon,
  chavesLwaRecusadas,
  lerAplicacaoLwaAmazon,
} from '../env';
import { type ResultadoGravacaoAutorizacao, gravarAutorizacaoAmazon } from './gravarAutorizacao';
import { type DecisaoVinculoVendedor, lerVinculo } from './vinculoVendedor';

/** `jsonPayload.fluxo` of this flow's call lines, and its log prefix. */
export const FLUXO_AUTORIZACAO_MANUAL_AMAZON = 'autorizacao-manual';

/* -------------------------------------------------------------------------- */
/*                              The conta's state                             */
/* -------------------------------------------------------------------------- */

/** What is stored in `credenciais/current` right now. */
export type EstadoCredencialAmazon =
  /** Nothing: the poll's "sem credencial" aviso. */
  | 'ausente'
  /** A document that does not parse; a consent overwrites it whole. */
  | 'invalida'
  /** A credential Amazon refused: the conta is parked. */
  | 'parada'
  /** A usable credential: a write REPLACES it (earlier tokens stay valid at Amazon). */
  | 'ativa';

/** The conta's stored seller id against the typed one: equal or not, never either value. */
export type VendedorNaContaAmazon = 'ausente' | 'igual' | 'diferente';

export interface EstadoContaAutorizacaoAmazon {
  /** The guard's decision for the typed seller id (`vinculoVendedor.ts`). */
  readonly decisao: DecisaoVinculoVendedor;
  /** `null` when there is no Amazon conta with that id. */
  readonly nome: string | null;
  /** `ativo`; `null` when there is no conta. An inactive conta may be connected (a note). */
  readonly ativa: boolean | null;
  readonly vendedorNaConta: VendedorNaContaAmazon;
  readonly credencial: EstadoCredencialAmazon;
  /**
   * The STORED refresh token's fingerprint, kept only to tell a re-run from a
   * new token ({@link planejarAutorizacaoManual}). ⚠️ Never printed or logged.
   */
  readonly impressaoGuardada: string | null;
}

/**
 * The conta, the guard's decision and the stored credential, read UNCACHED.
 * Writes nothing. Firestore failures propagate.
 */
export async function lerEstadoDaContaAmazon(
  db: Firestore,
  integracaoId: string,
  sellingPartnerId: string,
): Promise<EstadoContaAutorizacaoAmazon> {
  const { lida, decisao } = await lerVinculo(db, integracaoId, sellingPartnerId);
  if (lida === null) {
    return {
      decisao,
      nome: null,
      ativa: null,
      vendedorNaConta: 'ausente',
      credencial: 'ausente',
      impressaoGuardada: null,
    };
  }
  const atual: unknown = lida.conta.selling_partner_id;
  const vendedorNaConta: VendedorNaContaAmazon =
    atual == null || atual === '' ? 'ausente' : atual === sellingPartnerId ? 'igual' : 'diferente';

  let credencial: EstadoCredencialAmazon;
  let impressaoGuardada: string | null = null;
  try {
    const guardada = await lerCredencial(db, integracaoId);
    if (guardada === null) credencial = 'ausente';
    else {
      credencial = guardada.credencial.reconexaoPendente === null ? 'ativa' : 'parada';
      impressaoGuardada = fingerprintDoRefreshToken(guardada.credencial.refresh_token);
    }
  } catch (err) {
    if (!(err instanceof CredencialAmazonInvalidaError)) throw err;
    credencial = 'invalida';
  }

  return {
    decisao,
    nome: typeof lida.conta.nome === 'string' ? lida.conta.nome : null,
    ativa: lida.conta.ativo !== false,
    vendedorNaConta,
    credencial,
    impressaoGuardada,
  };
}

/** A guard decision that refuses the run before the token is asked for. */
export type RecusaDoEstadoAmazon = Extract<
  DecisaoVinculoVendedor,
  'conta-ausente' | 'vendedor-diferente' | 'vendedor-em-outra-conta'
>;

/** Pure: the refusal the state already implies, or `null` when the run may go on. */
export function recusaDoEstado(estado: EstadoContaAutorizacaoAmazon): RecusaDoEstadoAmazon | null {
  switch (estado.decisao) {
    case 'conta-ausente':
    case 'vendedor-diferente':
    case 'vendedor-em-outra-conta':
      return estado.decisao;
    case 'gravar':
    case 'mesmo-vendedor':
      return null;
  }
}

/* -------------------------------------------------------------------------- */
/*                            Validation at Amazon                            */
/* -------------------------------------------------------------------------- */

/** Why Amazon did not prove the token. A CLOSED set: the report maps each one. */
export type FalhaValidacaoAmazon =
  /** LWA refused the APP (`invalid_client` / `unauthorized_client`): the shell's pair. */
  | 'lwa-aplicacao-recusada'
  /** LWA refused the TOKEN (`invalid_grant`, or a 401/403 without a code). */
  | 'lwa-token-recusado'
  /** LWA answered another 4xx (`invalid_request`, `invalid_scope`, …). */
  | 'lwa-recusou'
  /** The participations read answered 401/403: a missing role, or a refused token. */
  | 'sp-api-sem-permissao'
  /** Brazil is not among the seller's marketplaces. */
  | 'br-ausente'
  /** Brazil is listed but not participating. */
  | 'br-nao-participa'
  /** The search under the typed seller id answered without the SKU, or 404. */
  | 'sku-nao-encontrado'
  /** The search under the typed seller id was refused (401/403/4xx). */
  | 'sku-recusado'
  /** 429, 5xx, a network failure or a timeout: run it again later. */
  | 'amazon-indisponivel'
  /** An answer outside its schema, or an unexpected status. */
  | 'resposta-inesperada';

/** Which step failed, and how — class, status, LWA code. Never a message or a body. */
export interface DetalheFalhaAmazon {
  readonly etapa: 'lwa' | 'participacoes' | 'sku';
  readonly classe: string;
  readonly status: number | null;
  readonly codigoLwa: string | null;
}

/** What validation proved — printable, no secret. */
export interface ProvaAutorizacaoAmazon {
  readonly br: Extract<ParticipacaoBrAmazon, 'participa'>;
  /** `hasSuspendedListings` of the BR row; `null` when Amazon did not say. */
  readonly anunciosSuspensos: boolean | null;
  /** `confirmado-por-sku`: the search under the typed id found the SKU; otherwise TRUSTED as typed. */
  readonly vendedor: 'confirmado-por-sku' | 'nao-confirmado';
}

export type ValidacaoAutorizacaoAmazon =
  | {
      readonly ok: true;
      readonly prova: ProvaAutorizacaoAmazon;
      /** The LAST access token minted from the pasted token. ⚠️ Never printed. */
      readonly token: TokenAcessoLwa;
    }
  | {
      readonly ok: false;
      readonly falha: FalhaValidacaoAmazon;
      readonly detalhe: DetalheFalhaAmazon;
    };

/** The failure Amazon's error means at `etapa`, or `null` for anything else (rethrown). */
export function classificarFalhaAmazon(
  err: unknown,
  etapa: DetalheFalhaAmazon['etapa'],
): { readonly falha: FalhaValidacaoAmazon; readonly detalhe: DetalheFalhaAmazon } | null {
  const detalhe = (status: number | null, codigoLwa: string | null): DetalheFalhaAmazon => ({
    etapa,
    classe: (err as { name: string }).name,
    status,
    codigoLwa,
  });
  // Most-derived first: AmazonAuthError and the throttle are AmazonHttpErrors.
  if (err instanceof AmazonAuthError) {
    if (err.destino === 'lwa') {
      const app = err.codigoLwa === 'invalid_client' || err.codigoLwa === 'unauthorized_client';
      return {
        falha: app ? 'lwa-aplicacao-recusada' : 'lwa-token-recusado',
        detalhe: detalhe(err.status, err.codigoLwa),
      };
    }
    return {
      falha: etapa === 'sku' ? 'sku-recusado' : 'sp-api-sem-permissao',
      detalhe: detalhe(err.status, null),
    };
  }
  if (err instanceof AmazonHttpError) {
    if (err.transitorio)
      return { falha: 'amazon-indisponivel', detalhe: detalhe(err.status, null) };
    if (err.destino === 'lwa') return { falha: 'lwa-recusou', detalhe: detalhe(err.status, null) };
    if (etapa === 'sku') {
      return {
        falha: err.status === 404 ? 'sku-nao-encontrado' : 'sku-recusado',
        detalhe: detalhe(err.status, null),
      };
    }
    return { falha: 'resposta-inesperada', detalhe: detalhe(err.status, null) };
  }
  if (err instanceof AmazonNetworkError) {
    return { falha: 'amazon-indisponivel', detalhe: detalhe(null, null) };
  }
  if (err instanceof AmazonSchemaError) {
    return { falha: 'resposta-inesperada', detalhe: detalhe(err.status, null) };
  }
  return null;
}

export interface ValidacaoAutorizacaoDeps extends ContextoAmazonDeps {
  readonly aplicacao: AplicacaoLwaAmazon;
}

/**
 * Prove a pasted refresh token at Amazon (module header, step 4). Reads and
 * writes NO Firestore document. A failure Amazon explains is a result; any
 * other error (a config refusal, a bug) is thrown.
 */
export async function validarAutorizacaoManualAmazon(
  integracaoId: string,
  entrada: {
    readonly refreshToken: string;
    readonly sellingPartnerId: string;
    readonly sku: string | null;
  },
  deps: ValidacaoAutorizacaoDeps,
): Promise<ValidacaoAutorizacaoAmazon> {
  const registro = { ...deps.registro, fluxo: FLUXO_AUTORIZACAO_MANUAL_AMAZON };
  const credDeps = { ...deps, registro };
  // ONE opaque label for every exchange of this run: its version is all a call line carries.
  const ref = montarRef(fingerprintDoRefreshToken(entrada.refreshToken), deps.agora());
  const trocar = (): Promise<TokenAcessoLwa> =>
    trocarRefreshTokenAmazon(integracaoId, entrada.refreshToken, ref, credDeps);

  // 4a. ONE LWA refresh exchange.
  let token: TokenAcessoLwa;
  try {
    token = await trocar();
  } catch (err) {
    const f = classificarFalhaAmazon(err, 'lwa');
    if (f === null) throw err;
    return { ok: false, ...f };
  }

  // The SKU search's forced-refresh-once rule (`renovacaoUnica.ts`) may ask for a new token.
  let acesso: CredencialSpApi = { accessToken: token.accessToken, ref };
  const obterAcesso = async (opts?: { readonly forcarRenovacao?: boolean }) => {
    if (opts?.forcarRenovacao === true) {
      token = await trocar();
      acesso = { accessToken: token.accessToken, ref };
    }
    return acesso;
  };
  const cliente = criarLeitorSpApiAmazon(integracaoId, () => Promise.resolve(acesso), credDeps);

  // 4b. ONE participations read — no forced refresh: the token is a minute old.
  let br: ParticipacaoBrAmazon;
  let anunciosSuspensos: boolean | null;
  try {
    const resposta = await lerParticipacoesAmazon(cliente);
    ({ br, anunciosSuspensos } = participaDoMarketplaceBr(resposta.dados));
  } catch (err) {
    const f = classificarFalhaAmazon(err, 'participacoes');
    if (f === null) throw err;
    return { ok: false, ...f };
  }
  const semFalha = (falha: FalhaValidacaoAmazon): ValidacaoAutorizacaoAmazon => ({
    ok: false,
    falha,
    detalhe: { etapa: 'participacoes', classe: 'resposta', status: 200, codigoLwa: null },
  });
  if (br === 'ausente') return semFalha('br-ausente');
  if (br === 'nao-participa') return semFalha('br-nao-participa');

  // 4c. With --sku: the search under the typed seller id must FIND it.
  let vendedor: ProvaAutorizacaoAmazon['vendedor'] = 'nao-confirmado';
  if (entrada.sku !== null) {
    const sku = entrada.sku;
    try {
      const busca = await buscarListingsNaAmazon(
        { cliente, obterAcesso },
        {
          sellerId: entrada.sellingPartnerId,
          skus: [sku],
          incluir: [DADOS_LISTING_AMAZON.resumos],
        },
      );
      if (!busca.itens.some((item) => item.sku === sku)) {
        return {
          ok: false,
          falha: 'sku-nao-encontrado',
          detalhe: { etapa: 'sku', classe: 'resposta', status: 200, codigoLwa: null },
        };
      }
    } catch (err) {
      const f = classificarFalhaAmazon(err, 'sku');
      if (f === null) throw err;
      return { ok: false, ...f };
    }
    vendedor = 'confirmado-por-sku';
  }

  return { ok: true, prova: { br, anunciosSuspensos, vendedor }, token };
}

/* -------------------------------------------------------------------------- */
/*                                  The plan                                  */
/* -------------------------------------------------------------------------- */

export type PlanoAutorizacaoManualAmazon =
  /** The SAME token is stored, unparked, for the same seller: nothing to write. */
  | { readonly acao: 'ja-gravada' }
  | {
      readonly acao: 'gravar';
      /** Whether the seller id is written now, or already the conta's. */
      readonly vinculo: 'gravar' | 'mesmo-vendedor';
      /** What the write replaces. */
      readonly substitui: EstadoCredencialAmazon;
    };

/** Pure: what `--apply` would do for a state the guard accepts. */
export function planejarAutorizacaoManual(
  estado: EstadoContaAutorizacaoAmazon & { readonly decisao: 'gravar' | 'mesmo-vendedor' },
  impressaoDoToken: string,
): PlanoAutorizacaoManualAmazon {
  if (
    estado.decisao === 'mesmo-vendedor' &&
    estado.credencial === 'ativa' &&
    estado.impressaoGuardada === impressaoDoToken
  ) {
    return { acao: 'ja-gravada' };
  }
  return { acao: 'gravar', vinculo: estado.decisao, substitui: estado.credencial };
}

/* -------------------------------------------------------------------------- */
/*                               The orchestrator                             */
/* -------------------------------------------------------------------------- */

export interface EntradaAutorizacaoManualAmazon {
  readonly integracaoId: string;
  /** Exactly as typed — never trimmed or folded. */
  readonly sellingPartnerId: string;
  readonly sku: string | null;
  readonly apply: boolean;
}

export interface AutorizacaoManualDeps {
  /** The operator's shell: the read switch and the LWA pair. */
  readonly ambiente: AmbienteAmazon;
  /** Now, in MILLISECONDS. Read per decision, never captured. */
  readonly agora: () => number;
  readonly logger: LoggerAmazon;
  /**
   * The refresh token, asked for only once the state allows the run; the state
   * is handed over so the operator sees it BEFORE pasting. A rejection
   * propagates (the caller's prompt was cancelled: nothing written).
   */
  readonly lerRefreshToken: (estado: EstadoContaAutorizacaoAmazon) => Promise<string>;
  readonly fetch?: typeof globalThis.fetch;
  readonly gerarCorrelationId?: () => string;
}

export type ResultadoAutorizacaoManualAmazon =
  /** Refused before any read: the shell is not configured. Key NAMES only. */
  | {
      readonly tipo: 'configuracao';
      readonly motivo: 'chamadas-desligadas' | 'lwa-ausente' | 'lwa-invalida';
      readonly chaves: readonly string[];
    }
  /** Refused by the guard before the token was asked for. */
  | {
      readonly tipo: 'recusada';
      readonly motivo: RecusaDoEstadoAmazon;
      readonly estado: EstadoContaAutorizacaoAmazon;
    }
  /** The pasted value is empty or holds a character no LWA token carries: nothing sent. */
  | { readonly tipo: 'token-invalido'; readonly estado: EstadoContaAutorizacaoAmazon }
  | {
      readonly tipo: 'validacao-falhou';
      readonly falha: FalhaValidacaoAmazon;
      readonly detalhe: DetalheFalhaAmazon;
      readonly estado: EstadoContaAutorizacaoAmazon;
    }
  /** Proven, and already stored: nothing written, dry run or not. */
  | {
      readonly tipo: 'ja-gravada';
      readonly prova: ProvaAutorizacaoAmazon;
      readonly estado: EstadoContaAutorizacaoAmazon;
    }
  /** Proven; dry run: nothing written. */
  | {
      readonly tipo: 'simulada';
      readonly prova: ProvaAutorizacaoAmazon;
      readonly plano: Extract<PlanoAutorizacaoManualAmazon, { acao: 'gravar' }>;
      readonly estado: EstadoContaAutorizacaoAmazon;
    }
  /** Proven; `--apply` ran the shared writer, whatever it answered. */
  | {
      readonly tipo: 'aplicada';
      readonly prova: ProvaAutorizacaoAmazon;
      readonly plano: Extract<PlanoAutorizacaoManualAmazon, { acao: 'gravar' }>;
      readonly estado: EstadoContaAutorizacaoAmazon;
      readonly gravacao: ResultadoGravacaoAutorizacao;
    };

/** The whole run (module header). Firestore failures propagate. */
export async function executarAutorizacaoManualAmazon(
  db: Firestore,
  entrada: EntradaAutorizacaoManualAmazon,
  deps: AutorizacaoManualDeps,
): Promise<ResultadoAutorizacaoManualAmazon> {
  // 1. Configuration — no I/O.
  if (!lerChaveDeChamadasAmazon(deps.ambiente)) {
    return { tipo: 'configuracao', motivo: 'chamadas-desligadas', chaves: ['AMAZON_CHAMADAS'] };
  }
  const lwa = lerAplicacaoLwaAmazon(deps.ambiente);
  if (!lwa.completa) return { tipo: 'configuracao', motivo: 'lwa-ausente', chaves: lwa.faltando };
  const recusadas = chavesLwaRecusadas(lwa.aplicacao);
  if (recusadas.length > 0) {
    return { tipo: 'configuracao', motivo: 'lwa-invalida', chaves: recusadas };
  }

  // 2. The conta's state — a refusal stops before the prompt.
  const estado = await lerEstadoDaContaAmazon(db, entrada.integracaoId, entrada.sellingPartnerId);
  const recusa = recusaDoEstado(estado);
  if (recusa !== null) return { tipo: 'recusada', motivo: recusa, estado };
  const decisao = estado.decisao as 'gravar' | 'mesmo-vendedor';

  // 3. The token.
  const refreshToken = (await deps.lerRefreshToken(estado)).trim();
  if (refreshToken === '' || !credencialLwaValida(refreshToken)) {
    return { tipo: 'token-invalido', estado };
  }

  // 4. Validation at Amazon.
  const validacao = await validarAutorizacaoManualAmazon(
    entrada.integracaoId,
    { refreshToken, sellingPartnerId: entrada.sellingPartnerId, sku: entrada.sku },
    {
      ambiente: deps.ambiente,
      agora: deps.agora,
      logger: deps.logger,
      aplicacao: lwa.aplicacao,
      fetch: deps.fetch,
      gerarCorrelationId: deps.gerarCorrelationId,
    },
  );
  if (!validacao.ok) {
    return { tipo: 'validacao-falhou', falha: validacao.falha, detalhe: validacao.detalhe, estado };
  }

  // 5. The plan.
  const plano = planejarAutorizacaoManual(
    { ...estado, decisao },
    fingerprintDoRefreshToken(refreshToken),
  );
  if (plano.acao === 'ja-gravada') return { tipo: 'ja-gravada', prova: validacao.prova, estado };
  if (!entrada.apply) return { tipo: 'simulada', prova: validacao.prova, plano, estado };

  // 6. The write — the OAuth callback's own.
  const { token } = validacao;
  const gravacao = await gravarAutorizacaoAmazon(
    db,
    entrada.integracaoId,
    {
      sellingPartnerId: entrada.sellingPartnerId,
      refreshToken,
      accessToken: token.accessToken,
      obtidoEmMs: token.obtidoEmMs,
      expiraEmS: token.expiraEmS,
    },
    { agora: deps.agora, logger: deps.logger, origem: FLUXO_AUTORIZACAO_MANUAL_AMAZON },
  );
  return { tipo: 'aplicada', prova: validacao.prova, plano, estado, gravacao };
}

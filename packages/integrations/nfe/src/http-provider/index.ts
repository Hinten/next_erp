/**
 * HTTP client for `apps/nfe` — browser- and Node-callable.
 * The library's public entry for any caller that needs to issue
 * NF-es via the orchestrator host without importing the heavy
 * server-only modules (cert, sign, soap, …).
 */
export {
  createNFeHttpClient,
  isNFeEmitError,
  NFE_NIVEL_POR_OPERACAO,
  NFE_PRAZO_MS,
  type NFeBatchEmitResult,
  type NFeCartaCorrecaoResult,
  type NFeCertificadoMeta,
  type NFeConsultaCadastroInfCad,
  type NFeConsultaCadastroResult,
  type NFeConsultaResult,
  type NFeDanfeArtifact,
  type NFeDanfeFormat,
  type NFeDesvincularResult,
  type NFeEmitError,
  type NFeEmitResult,
  type NFeHttpClient,
  type NFeHttpClientConfig,
  type NFeInutilizarArgs,
  type NFeInutilizarResult,
  type NFeProcessarPendentesResult,
  type NFeStatusServicoResult,
  type NFeVerificarChaveResult,
  type NFeVerificarChaveStatus,
  type NFeVerificarResult,
} from './client';

/**
 * `<ICMSTot>` → modeled numbers. Lives here rather than under the kitchen-sink
 * root because `apps/web` needs it too, and this is the package's browser-safe
 * surface (see `CLAUDE.md` → "Adding a new browser-safe module").
 */
export { extrairTotaisNFe } from '../totals';

export {
  NFeAuthError,
  isRetryableNFeHttpError,
  NFeBadRequestError,
  NFeBlockedError,
  NFeCartaCorrecaoEmAndamentoError,
  NFeCartaCorrecaoSequenciaOcupadaError,
  NFeCertificateError,
  NFeDanfeUnavailableError,
  NFeDesvinculoRecusadoError,
  NFeHttpError,
  NFeInutilizacaoAbortedError,
  NFeInutilizacaoNaoSeAplicaError,
  NFeNetworkError,
  NFePedidoNotFoundError,
  NFeRejectedError,
  NFeRuntimeNotReadyError,
  NFeSchemaError,
  NFeServerError,
  NFeTimeoutError,
  NFeXsdValidationFailedError,
} from './errors';

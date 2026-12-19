/**
 * SOAP 1.2 transport for SEFAZ NF-e web services.
 *
 * **Server-only.** Uses the `soap` package's HttpClient (axios-backed) for
 * mTLS POSTing and hand-builds the SOAP 1.2 envelope. The envelope is hand-
 * built because:
 *
 *   1. Each SEFAZ operation uses a different `xmlns` on `<nfeDadosMsg>` and a
 *      matching SOAPAction header — the WSDL parser added little value here.
 *   2. SEFAZ rejects messages on subtle namespace-ordering differences
 *      (`cStat=215`/`225`). A template gives us byte-exact control.
 *   3. The signed `<NFe>` byte stream **must not be re-serialized** — any
 *      re-parsing in the SOAP layer would invalidate the digest.
 *
 * The body parameter inside the envelope is `<nfeDadosMsg>` (the SEFAZ v4.00
 * shape). `nfeCabecMsg` was retired by the v4.00 services and is not emitted
 * for them — EXCEPT **Consulta Cadastro**, whose message is still layout 2.00
 * and REQUIRES the `<nfeCabecMsg>` SOAP Header (`cUF` + `versaoDados=2.00`).
 * Omitting it is a `cStat=215` "Falha no schema XML" — see `buildEnvelope`.
 *
 * Ports `.old/packages/nfe_client/lib/src/client.dart` — call sites,
 * `https.Agent`, and the operation list match one-for-one.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import https from 'node:https';
import { rootCertificates } from 'node:tls';

import { HttpClient } from 'soap';

import type { NFeCertificate } from '../cert';
import { assertSafeEndpointForTransport, assertSafeTpAmbForTransport, type TpAmb } from '../safety';
import { validateRetEnviNFe, validateRetInutNFe, validateXsd, type XsdRootKey } from '../xsd';

const NFE_WSDL_BASE = 'http://www.portalfiscal.inf.br/nfe/wsdl';

/** WSDL namespace + SOAPAction header per SEFAZ web service. */
const SOAP_NS = {
  NFeAutorizacao: `${NFE_WSDL_BASE}/NFeAutorizacao4`,
  NFeRetAutorizacao: `${NFE_WSDL_BASE}/NFeRetAutorizacao4`,
  NFeConsultaProtocolo: `${NFE_WSDL_BASE}/NFeConsultaProtocolo4`,
  NFeStatusServico: `${NFE_WSDL_BASE}/NFeStatusServico4`,
  NFeInutilizacao: `${NFE_WSDL_BASE}/NFeInutilizacao4`,
  // SEFAZ's WSDL service name (and thus the nfeDadosMsg xmlns + SOAPAction)
  // for the event service is `NFeRecepcaoEvento4` — same `NFe<Service>4`
  // pattern as the others. Without the `NFe` prefix SEFAZ rejects the POST
  // with a SOAP Fault: "The action '…/RecepcaoEvento4' was not recognized."
  RecepcaoEvento: `${NFE_WSDL_BASE}/NFeRecepcaoEvento4`,
  // Consulta Cadastro — SP's service is `CadConsultaCadastro4` (the endpoint is
  // `cadconsultacadastro4.asmx`, NOT `nfeconsultacadastro4`). This value is the
  // `nfeDadosMsg` xmlns (the service namespace). Unlike the other v4 services,
  // its SOAPAction additionally carries the `/consultaCadastro` operation suffix
  // — see SOAP_ACTION_SUFFIX. SP rejected the bare/`NFe…` action with a SOAP
  // Fault "the action … was not recognized" (HTTP 500).
  NFeConsultaCadastro: `${NFE_WSDL_BASE}/CadConsultaCadastro4`,
} as const;

export type SoapOperation = keyof typeof SOAP_NS;

/**
 * SOAPAction = the service namespace for every v4 service EXCEPT Consulta
 * Cadastro. SP's `CadConsultaCadastro4` (a classic ASMX) expects the default
 * `{namespace}/{method}` action `…/CadConsultaCadastro4/consultaCadastro`, while
 * the `nfeDadosMsg` body wrapper stays in the bare `…/CadConsultaCadastro4`
 * namespace. So the action and the body xmlns diverge only for this op.
 */
const SOAP_ACTION_SUFFIX: Partial<Record<SoapOperation, string>> = {
  NFeConsultaCadastro: '/consultaCadastro',
};

/** The SOAPAction header / Content-Type `action` for an operation. */
function soapActionFor(operation: SoapOperation): string {
  return SOAP_NS[operation] + (SOAP_ACTION_SUFFIX[operation] ?? '');
}

export class NFeTransportError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly responseBody?: string,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'NFeTransportError';
  }
}

/** Options for `createSefazAgent`. */
export interface SefazAgentOptions {
  /**
   * Extra root / intermediate CAs to trust on top of Node's default
   * Mozilla bundle. SEFAZ endpoints chain through Brazilian CAs (the
   * ICP-Brasil hierarchy: AC Raiz → SERPRO / SAFEWEB / VALID → leaf)
   * which aren't all in Node's defaults; without them the TLS handshake
   * fails with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`.
   *
   * For Windows local dev, `NODE_OPTIONS=--use-system-ca` (Node 22+)
   * uses the OS trust store and avoids needing this option. For Linux
   * CI containers, vendor the chain and pass it here.
   */
  readonly ca?: string | Buffer | ReadonlyArray<string | Buffer>;
}

/**
 * Build the mTLS `https.Agent` for SEFAZ.
 *
 * Uses the PEM-encoded key + cert (already extracted from the PFX by
 * `node-forge` during `loadCertificate*`) rather than feeding the raw
 * `pfxBuffer` to OpenSSL. **Why**: Node 17+ ships with OpenSSL 3.0, which
 * deprecated the legacy PKCS#12 algorithms (`RC2-40-CBC` for cert bags,
 * `3DES-CBC` for the MAC). ICP-Brasil A1 certs exported from the Receita
 * Federal portal still use those legacy ciphers, so passing the PFX
 * directly trips `ERR_CRYPTO_UNSUPPORTED_OPERATION: Unsupported PKCS12
 * PFX data`. The PEM path bypasses OpenSSL's PFX parser entirely —
 * node-forge already did the parsing in pure JS.
 *
 * ICP-Brasil endpoints mandate TLS 1.2; some refuse TLS 1.3. Reuse one
 * agent per certificate to enable keep-alive between requests.
 */
export function createSefazAgent(
  cert: NFeCertificate,
  options: SefazAgentOptions = {},
): https.Agent {
  // Setting `ca` on https.Agent **replaces** Node's bundled Mozilla roots.
  // SEFAZ chains through Brazilian intermediates we vendor → the intermediate
  // would be trusted, but it must itself chain UP to a trusted root — and
  // dropping Mozilla's roots means losing the ICP-Brasil root that lives
  // there. Always merge: defaults + caller's extras.
  const extras: ReadonlyArray<string | Buffer> =
    options.ca === undefined ? [] : Array.isArray(options.ca) ? options.ca : [options.ca];
  return new https.Agent({
    key: cert.privateKeyPem,
    cert: cert.certificatePem,
    keepAlive: true,
    minVersion: 'TLSv1.2',
    ca: [...rootCertificates, ...extras],
  });
}

/**
 * How long one SEFAZ SOAP call waits for an answer when the caller passes no
 * `timeoutMs`. Was 60 s; raised to 240 s (Lucas, 2026-12-14) after SEFAZ-SP
 * produção left emissions unanswered at 60 s.
 *
 * ⚠️ Bounded by the `apps/nfe` App Hosting request ceiling (300 s, and the
 * service runs with CPU throttled outside a request): the wait must END with
 * room left for the run to record its outcome — the "Sem resposta da SEFAZ"
 * mark included — before the platform gives up on the request. A wait that
 * reaches the ceiling turns a clean `NFeTransportError` into a platform 504
 * with nothing recorded. The browser's `curto` deadline (`NFE_PRAZO_MS`) must
 * in turn outlast this wait. Both inequalities are pinned by
 * `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`.
 */
export const SEFAZ_SOAP_TIMEOUT_MS = 240_000;

/**
 * The epoch-ms instant by which every SEFAZ call of the current unit of work
 * must be done — one `apps/nfe` route request, set by `comPrazoSefaz`.
 */
const prazoSefaz = new AsyncLocalStorage<number>();

/**
 * Run `fn` with every SEFAZ SOAP call inside it sharing ONE deadline, `ateMs`
 * (epoch ms).
 *
 * **Why.** {@link SEFAZ_SOAP_TIMEOUT_MS} bounds ONE call, but one request can
 * make several in a row, each of which would otherwise get the full budget on
 * its own: the emit's inline duplicidade recovery (cStat 204/539 → a
 * `consSitNFe` read-back), a cancelamento or CC-e answered 573 that reads the
 * events back, the `verificar` loops. 180 s on the send plus 150 s on the
 * read-back runs past the 300 s App Hosting ceiling, where the platform cuts the
 * request and its outcome writes never land. Under a deadline each call waits
 * only for what is left of it (`timeoutDaChamadaSefaz`), and a call that would
 * start with nothing left is refused before anything goes on the wire.
 *
 * The `functions:nfe` reconciler and sweep run under the same deadline, inside a
 * 300 s function timeout. Code that runs outside any deadline — the live
 * homologação suites, the dev scripts — keeps the plain per-call timeout.
 */
export function comPrazoSefaz<T>(ateMs: number, fn: () => Promise<T>): Promise<T> {
  return prazoSefaz.run(ateMs, fn);
}

/**
 * The timeout to give the next SEFAZ call: its own budget `proprioMs`, capped
 * by what is left of the enclosing `comPrazoSefaz` deadline. `null` when that
 * deadline is already spent — the call must not be made at all.
 *
 * Outside any deadline (the live suites, the dev scripts) it is `proprioMs`
 * unchanged.
 */
export function timeoutDaChamadaSefaz(proprioMs: number, agoraMs = Date.now()): number | null {
  const ateMs = prazoSefaz.getStore();
  if (ateMs === undefined) return proprioMs;
  const restanteMs = ateMs - agoraMs;
  return restanteMs > 0 ? Math.min(proprioMs, restanteMs) : null;
}

interface PostInput {
  readonly url: string;
  readonly operation: SoapOperation;
  /** Inner payload XML — e.g. `<enviNFe ...>...</enviNFe>` from the serializer. */
  readonly dadosMsg: string;
  readonly agent: https.Agent;
  readonly timeoutMs?: number;
  /**
   * `<nfeCabecMsg>` SOAP-Header fields. Only Consulta Cadastro needs it (its
   * message is layout 2.00, which kept the header); the v4.00 services omit it.
   */
  readonly cabec?: { readonly cUF: string; readonly versaoDados: string };
}

export interface PostResult {
  /** Inner XML — the content of `<nfeResultMsg>`, ready to be `parse()`d. */
  readonly resultXml: string;
  /** Raw SOAP body for diagnostics. */
  readonly rawBody: string;
}

/**
 * Strip a leading `<?xml ... ?>` declaration. SEFAZ rejects (HTTP 400) any
 * payload that contains an XML declaration in the middle of the document —
 * a declaration is only valid at the very top. Our `serialize(...)` emits
 * a full document (with declaration); inside the SOAP envelope we need the
 * element only.
 */
function stripXmlDeclaration(xml: string): string {
  return xml.replace(/^\s*<\?xml[^?]*\?>\s*/, '');
}

/** SOAP 1.2 envelope template. Whitespace inside is irrelevant — only namespaces matter. */
function buildEnvelope(
  operation: SoapOperation,
  dadosMsg: string,
  cabec?: { readonly cUF: string; readonly versaoDados: string },
): string {
  // Consulta Cadastro (message layout 2.00) requires a `<nfeCabecMsg>` SOAP
  // Header with `cUF` + `versaoDados`, in the same service namespace as the body
  // wrapper. The v4.00 services pass no `cabec` and emit no header.
  const header = cabec
    ? `<soap12:Header>` +
      `<nfeCabecMsg xmlns="${SOAP_NS[operation]}">` +
      `<cUF>${cabec.cUF}</cUF><versaoDados>${cabec.versaoDados}</versaoDados>` +
      `</nfeCabecMsg>` +
      `</soap12:Header>`
    : '';
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    header +
    `<soap12:Body>` +
    `<nfeDadosMsg xmlns="${SOAP_NS[operation]}">${stripXmlDeclaration(dadosMsg)}</nfeDadosMsg>` +
    `</soap12:Body>` +
    `</soap12:Envelope>`
  );
}

// The standard v4.00 wrapper is `<nfeResultMsg>`, but the **Ambiente
// Nacional**'s NFeRecepcaoEvento4 (classic .NET ASMX) wraps the payload in
// the `{operation}Result` style instead — `<nfeRecepcaoEventoNFResult>`.
// Accept both: any `nfe…Result`/`nfe…ResultMsg` element, closed by the same
// tag (backreference), with the payload in group 2.
const RE_RESULT_MSG =
  /<((?:[A-Za-z0-9_]+:)?nfe[A-Za-z0-9_]*Result(?:Msg)?)\b[^>]*>([\s\S]*?)<\/\1>/i;
// Any-prefix Fault — classic ASMX answers `<soap:Fault>`/`<soap12:Fault>`,
// WCF-based services answer `<s:Fault>`.
const RE_SOAP_FAULT = /<(?:[A-Za-z0-9_]+:)?Fault\b[\s\S]*?<\/(?:[A-Za-z0-9_]+:)?Fault>/i;

/**
 * Project an axios / Node error onto a safe shape for use as
 * `NFeTransportError.cause`. The raw error embeds the full `httpsAgent`
 * options — which includes our PEM-encoded **private key** and the
 * cert. Without this sanitisation, a single failed POST dumps both into
 * stack traces, logs, and Vitest output.
 */
function sanitizeTransportError(err: unknown): {
  message?: string;
  code?: string;
  status?: number;
} {
  if (typeof err !== 'object' || err === null) {
    return { message: err instanceof Error ? err.message : String(err) };
  }
  const e = err as { message?: string; code?: string; response?: { status?: number } };
  return {
    message: e.message,
    code: e.code,
    status: e.response?.status,
  };
}

/**
 * POST a SOAP envelope and return the unwrapped `<nfeResultMsg>` payload.
 *
 * Why a regex instead of an XML parse? The result body is itself NF-e XML
 * (e.g. `<retEnviNFe>...`) and we want to hand it straight to the typed
 * parser. Parsing the SOAP envelope twice (once here, once in `xml.parse`)
 * would risk losing CDATA boundaries and is unnecessary.
 */
async function postSoap(input: PostInput): Promise<PostResult> {
  // Before anything is built or sent: a request whose SEFAZ deadline is spent
  // puts nothing on the wire (see `comPrazoSefaz`).
  const timeoutMs = timeoutDaChamadaSefaz(input.timeoutMs ?? SEFAZ_SOAP_TIMEOUT_MS);
  if (timeoutMs === null) {
    throw new NFeTransportError(
      `SOAP request to ${input.url} not sent: this request's SEFAZ deadline is spent`,
      0,
      '',
    );
  }
  const envelope = buildEnvelope(input.operation, input.dadosMsg, input.cabec);
  const client = new HttpClient();
  const action = soapActionFor(input.operation);

  const { statusCode, body } = await new Promise<{ statusCode: number; body: string }>(
    (resolve, reject) => {
      // Fire-and-forget: the callback resolves/rejects the surrounding Promise;
      // the request handle itself is intentionally not awaited.
      void client.request(
        input.url,
        envelope,
        (err: unknown, res: { status?: number } | undefined, responseBody: unknown) => {
          if (err) {
            const statusFromError =
              typeof err === 'object' && err !== null && 'response' in err
                ? ((err as { response?: { status?: number } }).response?.status ?? 0)
                : 0;
            const bodyFromError =
              typeof err === 'object' && err !== null && 'response' in err
                ? String((err as { response?: { data?: unknown } }).response?.data ?? '')
                : err instanceof Error
                  ? err.message
                  : String(err);
            // Pass a sanitized cause so the agent's PEM key + cert never
            // leak into stack traces / Vitest output. Also fold the
            // underlying error code + message into the wrapper's own
            // message — without it, the failure says only "SOAP request
            // to … failed", which is uselessly opaque for diagnosis.
            const sanitized = sanitizeTransportError(err);
            const detail = [
              sanitized.code,
              sanitized.status ? `HTTP ${sanitized.status}` : undefined,
              sanitized.message,
            ]
              .filter((s) => s != null && s !== '')
              .join(' — ');
            reject(
              new NFeTransportError(
                `SOAP request to ${input.url} failed${detail ? ': ' + detail : ''}`,
                statusFromError,
                bodyFromError,
                sanitized,
              ),
            );
            return;
          }
          resolve({
            statusCode: res?.status ?? 0,
            body: typeof responseBody === 'string' ? responseBody : String(responseBody ?? ''),
          });
        },
        {
          'Content-Type': `application/soap+xml; charset=utf-8; action="${action}"`,
          SOAPAction: action,
        },
        {
          httpsAgent: input.agent,
          timeout: timeoutMs,
          responseType: 'text',
          // Never follow redirects with a signed fiscal payload — SEFAZ
          // services don't redirect a valid POST, so a 3xx (observed from
          // the AN's fronting load balancer) must surface as a transport
          // error, not be silently re-POSTed somewhere else.
          maxRedirects: 0,
          // SEFAZ never returns 5xx in the SOAP body for app-level errors;
          // genuine 4xx/5xx mean transport/cert/firewall problems.
          validateStatus: (s: number) => s >= 200 && s < 300,
        },
      );
    },
  );

  if (RE_SOAP_FAULT.test(body)) {
    throw new NFeTransportError(
      `SEFAZ returned a SOAP Fault (HTTP ${statusCode})`,
      statusCode,
      body,
    );
  }
  const match = RE_RESULT_MSG.exec(body);
  if (!match || match[2] === undefined) {
    // Sanitized diagnosis hint: only the ROOT TAG of whatever came back (an
    // HTML error page, a load-balancer stub, …) — never the body itself,
    // which is redacted from logs because it can echo signed XML.
    const rootTag = /<\s*([A-Za-z!?][A-Za-z0-9:_-]*)/.exec(body)?.[1] ?? '(empty body)';
    throw new NFeTransportError(
      `SEFAZ response missing the result wrapper (<nfeResultMsg> or ASMX-style ` +
        `<nfe…Result>) — HTTP ${statusCode}; body root <${rootTag}>`,
      statusCode,
      body,
    );
  }
  return { resultXml: match[2].trim(), rawBody: body };
}

// ---------------------------------------------------------------------------
// Operation wrappers — one per SEFAZ method Phase A needs.
// ---------------------------------------------------------------------------

export interface SefazCall {
  readonly url: string;
  readonly cert: NFeCertificate;
  readonly agent: https.Agent;
  /**
   * SEFAZ ambiente literal — `'2'` homologação, `'1'` produção. Checked by
   * `assertSafeTpAmbForTransport` before every POST: `'1'` is rejected unless the
   * `NFE_ALLOW_PRODUCAO=true` env var is set. The call site must pass this
   * explicitly; relying on a regex over the body is a worse safety boundary.
   *
   * ⚠️ The transport variant, deliberately — it has no `NODE_ENV='test'`
   * passthrough. The live homologação suites ARE Vitest, so the generator-level
   * guard would be disabled in exactly the runs that reach SEFAZ.
   */
  readonly tpAmb: TpAmb;
  readonly timeoutMs?: number;
}

/**
 * Configuration for one SOAP roundtrip: request root + response root.
 *
 * Used by `postSoapValidated` to pick the right XSD on each side. Hard-coded
 * per operation wrapper because the operation already knows its contract;
 * exposing the root choice to callers would just be a footgun.
 */
interface OperationContract {
  readonly soapOp: SoapOperation;
  readonly requestRoot: XsdRootKey;
  readonly responseRoot: XsdRootKey;
  /**
   * Replaces the plain `validateXsd(responseRoot, …)` response check, for an
   * operation whose reply carries a documented, narrow SEFAZ deviation. Still
   * throws `NFeXsdValidationError` on anything outside it.
   */
  readonly validateResponse?: (xml: string) => Promise<void>;
}

const CONTRACTS: Record<string, OperationContract> = {
  nfeAutorizacaoLote: {
    soapOp: 'NFeAutorizacao',
    requestRoot: 'enviNFe',
    responseRoot: 'retEnviNFe',
    // A rejection's protNFe may arrive without chNFe (SEFAZ-SP, 2026-12-08).
    validateResponse: validateRetEnviNFe,
  },
  nfeRetAutorizacao: {
    soapOp: 'NFeRetAutorizacao',
    requestRoot: 'consReciNFe',
    responseRoot: 'retConsReciNFe',
  },
  nfeConsultaProtocolo: {
    soapOp: 'NFeConsultaProtocolo',
    requestRoot: 'consSitNFe',
    responseRoot: 'retConsSitNFe',
  },
  nfeStatusServico: {
    soapOp: 'NFeStatusServico',
    requestRoot: 'consStatServ',
    responseRoot: 'retConsStatServ',
  },
  nfeRecepcaoEvento: {
    soapOp: 'RecepcaoEvento',
    requestRoot: 'envEvento',
    responseRoot: 'retEnvEvento',
  },
  nfeInutilizacao: {
    soapOp: 'NFeInutilizacao',
    requestRoot: 'inutNFe',
    responseRoot: 'retInutNFe',
    // A rejection may carry an unfilled (`DateTime.MinValue`) dhRecbto — MOC 7.0 §5.3.2.
    validateResponse: validateRetInutNFe,
  },
};

/**
 * The full gated send: production-guard → XSD-validate request →
 * `postSoap` → XSD-validate response → return.
 *
 * Every public operation wrapper goes through here. There is no escape
 * hatch from public callers, on purpose — the XSD gate is what prevents
 * `cStat=656 Consumo Indevido` bans, and the safety guard is what stops
 * accidental produção traffic.
 */
async function postSoapValidated(
  contract: OperationContract,
  call: SefazCall,
  dadosMsg: string,
): Promise<PostResult> {
  assertSafeTpAmbForTransport(call.tpAmb);
  assertSafeEndpointForTransport(call.url, call.tpAmb);
  await validateXsd(contract.requestRoot, dadosMsg);
  const result = await postSoap({
    url: call.url,
    operation: contract.soapOp,
    dadosMsg,
    agent: call.agent,
    timeoutMs: call.timeoutMs,
  });
  if (contract.validateResponse) await contract.validateResponse(result.resultXml);
  else await validateXsd(contract.responseRoot, result.resultXml);
  return result;
}

/** `NFeAutorizacao4 / nfeAutorizacaoLote` — send an `<enviNFe>` lote. */
export async function nfeAutorizacaoLote(call: SefazCall, enviNFeXml: string): Promise<PostResult> {
  return postSoapValidated(CONTRACTS.nfeAutorizacaoLote!, call, enviNFeXml);
}

/** `NFeRetAutorizacao4 / nfeRetAutorizacao` — poll a lote by `nRec`. */
export async function nfeRetAutorizacao(
  call: SefazCall,
  consReciNFeXml: string,
): Promise<PostResult> {
  return postSoapValidated(CONTRACTS.nfeRetAutorizacao!, call, consReciNFeXml);
}

/** `NfeConsultaProtocolo4 / nfeConsultaNF` — query one NF-e by chave. */
export async function nfeConsultaProtocolo(
  call: SefazCall,
  consSitNFeXml: string,
): Promise<PostResult> {
  return postSoapValidated(CONTRACTS.nfeConsultaProtocolo!, call, consSitNFeXml);
}

/** `NFeStatusServico4 / nfeStatusServicoNF` — service availability. */
export async function nfeStatusServico(
  call: SefazCall,
  consStatServXml: string,
): Promise<PostResult> {
  return postSoapValidated(CONTRACTS.nfeStatusServico!, call, consStatServXml);
}

/** `RecepcaoEvento4 / nfeRecepcaoEvento` — send an `<envEvento>` lote (cancelamento, CC-e). */
export async function nfeRecepcaoEvento(
  call: SefazCall,
  envEventoXml: string,
): Promise<PostResult> {
  return postSoapValidated(CONTRACTS.nfeRecepcaoEvento!, call, envEventoXml);
}

/** `NFeInutilizacao4 / nfeInutilizacaoNF` — burn an unused número range. */
export async function nfeInutilizacao(call: SefazCall, inutNFeXml: string): Promise<PostResult> {
  return postSoapValidated(CONTRACTS.nfeInutilizacao!, call, inutNFeXml);
}

/** consCad / cabecMsg layout version for Consulta Cadastro (NOT 4.00). */
export const CONSCAD_VERSAO = '2.00';

/**
 * `CadConsultaCadastro4 / consultaCadastro` — query a taxpayer's IE
 * registry for a CNPJ in a UF.
 *
 * Both directions are XSD-validated by the caller (`consultarCadastro`): the
 * request with `validateConsCad` before this is invoked, the response with
 * `validateRetConsCad` before it is parsed (#1602). Layout 2.00 is not in the v4.00
 * `XSD_BY_ROOT` registry (it is its own pack, `generated/conscad/`), so this
 * wrapper doesn't go through `postSoapValidated` — it builds the SOAP envelope +
 * SOAPAction like the other operations, plus the **`<nfeCabecMsg>` SOAP Header**
 * (`cUF` + `versaoDados=2.00`) that the layout-2.00 message requires (omitting
 * it is a `cStat=215`). `assertSafeTpAmbForTransport` still guards produção before
 * the POST.
 *
 * `cUF` is the IBGE 2-digit code of the queried UF (e.g. `35` for SP).
 */
export async function nfeConsultaCadastro(
  call: SefazCall,
  consCadXml: string,
  cUF: string,
): Promise<PostResult> {
  assertSafeTpAmbForTransport(call.tpAmb);
  assertSafeEndpointForTransport(call.url, call.tpAmb);
  return postSoap({
    url: call.url,
    operation: 'NFeConsultaCadastro',
    dadosMsg: consCadXml,
    agent: call.agent,
    timeoutMs: call.timeoutMs,
    cabec: { cUF, versaoDados: CONSCAD_VERSAO },
  });
}

// Exposed for offline tests that exercise envelope shape / response unwrap.
export const __internal = { buildEnvelope, soapActionFor, RE_RESULT_MSG, RE_SOAP_FAULT };

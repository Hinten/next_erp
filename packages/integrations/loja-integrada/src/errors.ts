/**
 * Typed error hierarchy for the Loja Integrada REST v1 client, plus the two
 * readers a rate-limited answer needs (`extrairEscopoLimite`, `lerRetryAfter`).
 *
 * Every class roots at {@link LiError}, so a caller narrows with `instanceof`
 * (repo rule 6) and maps the class to an HTTP answer, a parking decision or a
 * retry. The HTTP subclasses root at {@link LiHttpError}; the 2xx-with-a-bad-body
 * class ({@link LiSchemaError}) and the transport classes do NOT, so an
 * `instanceof LiHttpError` arm can never swallow them.
 *
 * ## What an error may carry
 *
 * ⚠️ **No part of a response body, ever.** A Loja Integrada body can carry a
 * buyer's name, e-mail or CPF, and an error travels further than any log line:
 * into `err.message`, a route's 5xx answer, a durable failure doc. The body
 * reaches exactly one place, the `onChamada` observer (`client.ts`), already
 * scrubbed of the token, and the app's logger decides there what is kept.
 *
 * ⚠️ **Messages name the operation, the verb and the path, and nothing else.**
 * Never the token, never a query value, never a body value (a request's or a
 * response's), never the `message` of a caught platform error (an aborted
 * `fetch` can echo its URL). That is why every message is BUILT HERE from
 * structured fields rather than passed in by the caller: a call site cannot add
 * text to one.
 *
 * `refCredencial` is the opaque, non-secret label the caller handed in with the
 * token (`CredencialLi.ref`), echoed so the app can tell WHICH credential a 401
 * belonged to. It is `null` only when the error was raised before the
 * credential getter resolved, when echoing it is unsafe (a rejected token or
 * a rejected `ref`), or when the request carried no credential at all: the CDN
 * reader's (`cdn.ts`), which sends the token nowhere.
 */
import { resumirCampos } from '@delfrance/core/wire';

/* -------------------------------------------------------------------------- */
/*                                The 429 scope                               */
/* -------------------------------------------------------------------------- */

/** The three rate-limit codes Loja Integrada documents, one per bucket. */
export type CodigoLimiteLi = 633 | 533 | 133;

/** Which bucket a 429 came from; `'desconhecido'` when the body does not say. */
export type EscopoLimiteLi = 'loja' | 'aplicacao' | 'ip' | 'desconhecido';

const ESCOPO_POR_CODIGO = {
  633: 'loja',
  533: 'aplicacao',
  133: 'ip',
} as const satisfies Record<CodigoLimiteLi, EscopoLimiteLi>;

/** Text → code, so a match never needs a cast. */
const CODIGO_POR_TEXTO: Readonly<Record<string, CodigoLimiteLi>> = {
  '633': 633,
  '533': 533,
  '133': 133,
};

/**
 * One of the three codes, standing alone.
 *
 * ⚠️ The boundaries are ALPHANUMERIC, not digits only. Loja Integrada echoes
 * the request's correlation UUID in its error bodies, and a hex group such as
 * `a633f` must not read as a code. A digit-only boundary also covers `1633`,
 * `5330` and `133000`; the letters are what the UUID adds.
 */
const CODIGO_LIMITE = /(?<![0-9A-Za-z])(633|533|133)(?![0-9A-Za-z])/g;

export interface LeituraLimiteLi {
  readonly escopo: EscopoLimiteLi;
  /** The single code found, or `null` when there were zero or several distinct ones. */
  readonly codigo: CodigoLimiteLi | null;
  /** Every distinct code found, in order of first appearance. */
  readonly codigosEncontrados: readonly CodigoLimiteLi[];
}

/**
 * Read the bucket of a 429 from its raw body text.
 *
 * Exactly ONE distinct code maps to its scope (633 → `loja`, 533 →
 * `aplicacao`, 133 → `ip`). Zero codes, or two or more distinct ones, answer
 * `'desconhecido'`: a body naming two buckets does not say which one we hit,
 * and guessing would pace the wrong thing.
 *
 * ⚠️ Called on a **429 only**. A 400 whose text happens to contain `633` is not
 * a rate limit, and reading it as one would put a validation failure on the
 * throttle ladder. The scope only enriches logs and pacing; every 429 throws the
 * same class whatever it says.
 */
export function extrairEscopoLimite(texto: string): LeituraLimiteLi {
  const encontrados: CodigoLimiteLi[] = [];
  for (const m of texto.matchAll(CODIGO_LIMITE)) {
    const codigo = m[1] === undefined ? undefined : CODIGO_POR_TEXTO[m[1]];
    if (codigo !== undefined && !encontrados.includes(codigo)) encontrados.push(codigo);
  }
  const [unico] = encontrados;
  if (encontrados.length !== 1 || unico === undefined) {
    return { escopo: 'desconhecido', codigo: null, codigosEncontrados: encontrados };
  }
  return { escopo: ESCOPO_POR_CODIGO[unico], codigo: unico, codigosEncontrados: encontrados };
}

/**
 * `Retry-After` as whole seconds, or `null`.
 *
 * Only the delta-seconds form is read: `/^\d+$/` after a trim, and within the
 * safe-integer range. The HTTP-date form would need a clock and a date parse to
 * become a delay (and `Date.parse` is banned here, `no-lossy-date-parse`), so it
 * answers `null` and the caller falls back to its own pacing — strictly better
 * than a delay computed from a guess. Same rule as Shopee's `parseRetryAfter`.
 */
export function lerRetryAfter(valor: string | null | undefined): number | null {
  if (valor === null || valor === undefined) return null;
  const t = valor.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/* -------------------------------------------------------------------------- */
/*                                 The classes                                */
/* -------------------------------------------------------------------------- */

/** The HTTP verbs this package sends: the read client sends `GET` only. */
export type MetodoLi = 'GET' | 'PUT' | 'POST' | 'DELETE';

/** The verbs of the write client: every one but the `GET`. */
export type MetodoEscritaLi = Exclude<MetodoLi, 'GET'>;

/** What identifies one request on every error raised after it was built. */
export interface ContextoRequisicaoLi {
  /** The caller's label for the call (`'validarPersonalToken'`, …). */
  readonly operacao: string;
  /** The path only — never the query, which may carry filter values. */
  readonly caminho: string;
  readonly correlationId: string;
  /**
   * The `ref` of the credential the request carried; `null` on a request that
   * carried none (the CDN reader, `cdn.ts`).
   */
  readonly refCredencial: string | null;
  /**
   * The verb, printed in every message and kept as `metodo` on every error
   * built from this context. The package fills it on every request it builds;
   * ABSENT reads as `'GET'`.
   *
   * ⚠️ Optional on purpose: callers outside this package build this context by
   * hand for their own errors, and every one of those contexts describes a
   * read. A required field would break each of them for no gain.
   */
  readonly metodo?: MetodoLi;
}

/** The verb of the request `init` describes. An absent verb is a `GET`. */
function metodoDe(init: ContextoRequisicaoLi): MetodoLi {
  return init.metodo ?? 'GET';
}

/** `<verb> <path>`, as every message prints it. */
function verboECaminho(init: ContextoRequisicaoLi): string {
  return `${metodoDe(init)} ${init.caminho}`;
}

/** Base class for every error this package raises. */
export class LiError extends Error {
  /** The caller's opaque credential label, or `null` (see the module header). */
  readonly refCredencial: string | null;
  override readonly cause: unknown;

  constructor(
    message: string,
    init: { readonly refCredencial: string | null; readonly cause?: unknown },
  ) {
    super(message);
    this.name = 'LiError';
    this.refCredencial = init.refCredencial;
    this.cause = init.cause;
  }
}

/** Why a request was refused before anything was sent. */
export type MotivoConfigLi =
  | 'token'
  | 'ref'
  | 'caminho'
  | 'token-na-url'
  | 'maxPaginas'
  | 'limite'
  | 'ids'
  | 'offset'
  | 'prazo'
  | 'maxBytes'
  | 'forma'
  | 'corpo'
  | 'token-no-corpo'
  | 'codigo-nao-permitido'
  | 'rota-nao-permitida'
  | 'sku';

/**
 * OUR input was unusable, and **no request was made**.
 *
 * - `'token'` — empty, or a character outside visible ASCII (`\x21-\x7E`):
 *   whitespace, a line break, a control character, anything non-ASCII.
 * - `'ref'` — empty, longer than 64 characters, or containing the token.
 * - `'caminho'` — not under `/v1/`, carrying `?`, `#`, `://`, `..` or an encoded
 *   `.`, `/` or `\`, or rewritten by the URL parser (a tab, a `%2e%2e` segment).
 * - `'token-na-url'` — the token appears in the path or in a query key or value.
 *   It travels in `Authorization` only.
 * - `'maxPaginas'` — not a positive safe integer.
 * - `'limite'` — a page size asked of a list that is not a positive safe
 *   integer, or one above the list's own ceiling (the produto list's, 100), or
 *   a `limit` slipped into a one-page read's extra query. Refused rather than
 *   sent: Tastypie, the framework these lists page with, reads `limit=0` as
 *   "every row" (up to its own ceiling), which would turn a bounded read into
 *   one nobody sized.
 * - `'ids'` — a by-id read (`preco.ts`, the price `set/` read) asked for no id, for more ids
 *   than one call may name (`MAX_IDS_SET_PRECO_LI`), or for one id twice (`1001` and `'1001'`
 *   are one id). Not `'limite'`: that one is about a list's page size, and a by-id read has no
 *   page.
 * - `'offset'` — a one-page read's offset that is not a non-negative safe
 *   integer, or an `offset` slipped into its extra query (the page's offset is
 *   the caller's `offset` option, never a second value).
 * - `'prazo'` — the CDN reader's deadline (`cdn.ts`) is not a positive safe
 *   integer of milliseconds, or is above `PRAZO_CDN_LI_MS`, the bound of one
 *   download of one form.
 * - `'maxBytes'` — the CDN reader's byte cap is not a positive safe integer, or
 *   is above `MAX_BYTES_IMAGEM_LI`.
 * - `'forma'` — a photo asked for in a form that is neither the original nor
 *   `800x800`.
 * - `'rota-nao-permitida'` — a write's method and path are not one of the
 *   package's write routes (`rotasEscrita.ts`): another resource, another verb
 *   on a route's path, or a route's path in another form (a trailing slash, a
 *   non-canonical id). Raised BEFORE the credential is read.
 * - `'corpo'` — a write's body failed its ROUTE's schema (a missing, empty,
 *   malformed or extra field; a codigo outside the three on the situação
 *   route; a code that would clear or blank the tracking code; any body on a
 *   route that takes none). Raised BEFORE the credential is read, and by the
 *   product body builders (`produtosEscrita.ts`), which check with the same
 *   schemas.
 * - `'token-no-corpo'` — the token appears in a write's serialised body, as
 *   written or in its JSON-escaped form. It travels in `Authorization` only.
 * - `'codigo-nao-permitido'` — a situação write asked for a codigo outside the
 *   package's closed write-back set (`pedidosEscrita.ts`).
 * - `'sku'` — the SKU search (`produtosPublicacao.ts`) was asked for a value
 *   that is not a string, is blank, or holds a lone surrogate, which URL
 *   encoding would turn into another SKU.
 *
 * Every motivo is a fact about the input, never about the provider: the same
 * input is refused again, with no request.
 *
 * ⚠️ The message never echoes the offending value: a rejected token is still a
 * token, a rejected `ref` may contain one, a rejected path may carry a query,
 * and a rejected body, codigo or SKU is whatever the caller passed.
 */
export class LiConfigError extends LiError {
  readonly motivo: MotivoConfigLi;
  readonly operacao: string;

  constructor(
    motivo: MotivoConfigLi,
    init: { readonly operacao: string; readonly refCredencial: string | null },
  ) {
    super(mensagemDeConfig(motivo, init.operacao), { refCredencial: init.refCredencial });
    this.name = 'LiConfigError';
    this.motivo = motivo;
    this.operacao = init.operacao;
  }
}

function mensagemDeConfig(motivo: MotivoConfigLi, operacao: string): string {
  const prefixo = `Loja Integrada (${operacao}):`;
  switch (motivo) {
    case 'token':
      return `${prefixo} o token está vazio ou tem caractere fora do ASCII visível (espaço, quebra de linha, caractere de controle ou acento). Nada foi enviado.`;
    case 'ref':
      return `${prefixo} a referência da credencial está vazia, passa de 64 caracteres ou contém o token. Nada foi enviado.`;
    case 'caminho':
      return `${prefixo} o caminho precisa começar com /v1/, não pode conter ?, #, :// ou ".." (nem codificados) e precisa chegar ao servidor exatamente como foi escrito. Nada foi enviado.`;
    case 'token-na-url':
      return `${prefixo} o token aparece no caminho ou na query; ele só pode viajar no cabeçalho Authorization. Nada foi enviado.`;
    case 'maxPaginas':
      return `${prefixo} maxPaginas precisa ser um inteiro positivo.`;
    case 'limite':
      return `${prefixo} o limite de linhas por página precisa ser um inteiro positivo, dentro do teto da lista, e só pode vir na opção limite. Nada foi enviado.`;
    case 'ids':
      return `${prefixo} a leitura por ids precisa de 1 até o teto de ids por chamada, cada id uma única vez. Nada foi enviado.`;
    case 'offset':
      return `${prefixo} o offset da página precisa ser um inteiro não negativo e só pode vir na opção offset. Nada foi enviado.`;
    case 'prazo':
      return `${prefixo} o prazo da chamada precisa ser um número inteiro e positivo de milissegundos, até o teto do leitor. Nada foi enviado.`;
    case 'maxBytes':
      return `${prefixo} o limite de bytes precisa ser um número inteiro e positivo, até o teto do leitor. Nada foi enviado.`;
    case 'forma':
      return `${prefixo} a forma da imagem precisa ser a original ou a 800x800. Nada foi enviado.`;
    case 'corpo':
      return `${prefixo} o corpo da escrita não passou no seu schema (campo ausente, vazio, fora do formato ou a mais). Nada foi enviado.`;
    case 'token-no-corpo':
      return `${prefixo} o token aparece no corpo da escrita; ele só pode viajar no cabeçalho Authorization. Nada foi enviado.`;
    case 'codigo-nao-permitido':
      return `${prefixo} a situação pedida não está entre as três que a integração escreve (pedido_enviado, pedido_entregue, pronto_para_retirada). Nada foi enviado.`;
    case 'rota-nao-permitida':
      return `${prefixo} o caminho não é uma das rotas de escrita da integração. Nada foi enviado.`;
    case 'sku':
      return `${prefixo} o SKU da busca está vazio ou tem um caractere que não dá para enviar. Nada foi enviado.`;
  }
}

/** A non-2xx is transient when a later identical request can succeed. */
function ehTransitorio(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/**
 * A non-2xx that no subclass below claims — including a 3xx (redirects are
 * never followed, so a moved endpoint fails visibly) and a 400.
 *
 * `transitorio` is `true` for 5xx (Loja Integrada's non-standard 52x included)
 * and for 429, `false` otherwise.
 */
export class LiHttpError extends LiError {
  readonly status: number;
  readonly transitorio: boolean;
  readonly operacao: string;
  /** The verb of the request: a failed read and a failed write share a class. */
  readonly metodo: MetodoLi;
  readonly caminho: string;
  readonly correlationId: string;

  constructor(init: ContextoRequisicaoLi & { readonly status: number }, mensagem?: string) {
    super(
      mensagem ??
        `A Loja Integrada respondeu HTTP ${String(init.status)} em ${init.operacao} (${verboECaminho(init)}).`,
      { refCredencial: init.refCredencial },
    );
    this.name = 'LiHttpError';
    this.status = init.status;
    this.transitorio = ehTransitorio(init.status);
    this.operacao = init.operacao;
    this.metodo = metodoDe(init);
    this.caminho = init.caminho;
    this.correlationId = init.correlationId;
  }
}

/**
 * 401 or 403: the credential was refused. In the app this is the signal to park
 * the conta — compared against `refCredencial`, so a 401 that belonged to an
 * older token does not park a conta that has since been reconnected.
 */
export class LiAuthError extends LiHttpError {
  constructor(init: ContextoRequisicaoLi & { readonly status: number }) {
    super(
      init,
      `A Loja Integrada recusou a credencial (HTTP ${String(init.status)}) em ${init.operacao} (${verboECaminho(init)}).`,
    );
    this.name = 'LiAuthError';
  }
}

/** 404. */
export class LiNotFoundError extends LiHttpError {
  constructor(init: ContextoRequisicaoLi & { readonly status: number }) {
    super(
      init,
      `A Loja Integrada respondeu HTTP 404 (não encontrado) em ${init.operacao} (${verboECaminho(init)}).`,
    );
    this.name = 'LiNotFoundError';
  }
}

/**
 * 429. Always `transitorio: true`: a throttle is the textbook case for backing
 * off and retrying, and the app's task queue relies on it.
 */
export class LiThrottleError extends LiHttpError {
  readonly escopo: EscopoLimiteLi;
  readonly codigosEncontrados: readonly CodigoLimiteLi[];
  /** From the `Retry-After` header, when it was a whole number of seconds. */
  readonly retryAfterS: number | null;

  constructor(
    init: ContextoRequisicaoLi & {
      readonly status: number;
      readonly escopo: EscopoLimiteLi;
      readonly codigosEncontrados: readonly CodigoLimiteLi[];
      readonly retryAfterS: number | null;
    },
  ) {
    super(
      init,
      `A Loja Integrada limitou as requisições (HTTP ${String(init.status)}, escopo ${init.escopo}) em ${init.operacao} (${verboECaminho(init)}).`,
    );
    this.name = 'LiThrottleError';
    this.escopo = init.escopo;
    this.codigosEncontrados = init.codigosEncontrados;
    this.retryAfterS = init.retryAfterS;
  }
}

/** How a 2xx body (or a page's `meta.next`) failed to be what we expect. */
export type MotivoSchemaLi = 'vazio' | 'nao-json' | 'formato';

/**
 * A 2xx whose body is not what the schema says, or a page whose `meta.next`
 * cannot be followed.
 *
 * `campos` holds field PATHS only (`objects[].id`), never values — the same
 * rule as `lerRespostaJson`.
 */
export class LiSchemaError extends LiError {
  readonly status: number;
  readonly motivo: MotivoSchemaLi;
  readonly campos: readonly string[];
  readonly operacao: string;
  /** The verb of the request. */
  readonly metodo: MetodoLi;
  readonly caminho: string;
  readonly correlationId: string;

  constructor(
    init: ContextoRequisicaoLi & {
      readonly status: number;
      readonly motivo: MotivoSchemaLi;
      readonly campos: readonly string[];
    },
  ) {
    super(mensagemDeSchema(init), { refCredencial: init.refCredencial });
    this.name = 'LiSchemaError';
    this.status = init.status;
    this.motivo = init.motivo;
    this.campos = init.campos;
    this.operacao = init.operacao;
    this.metodo = metodoDe(init);
    this.caminho = init.caminho;
    this.correlationId = init.correlationId;
  }
}

function mensagemDeSchema(
  init: ContextoRequisicaoLi & {
    readonly status: number;
    readonly motivo: MotivoSchemaLi;
    readonly campos: readonly string[];
  },
): string {
  const onde = `em ${init.operacao} (${verboECaminho(init)})`;
  const http = `HTTP ${String(init.status)}`;
  switch (init.motivo) {
    case 'vazio':
      return `A Loja Integrada respondeu ${http} sem corpo ${onde}.`;
    case 'nao-json':
      return `A Loja Integrada respondeu ${http} com um corpo que não é JSON ${onde}.`;
    case 'formato':
      return `A Loja Integrada respondeu ${http} fora do formato esperado ${onde}. Campos inválidos: ${resumirCampos(init.campos)}.`;
  }
}

/** Why paging stopped. */
export type MotivoPaginacaoLi = 'limite-de-paginas' | 'offset-nao-avanca';

/**
 * Paging stopped because continuing was unsafe.
 *
 * - `'limite-de-paginas'` — `maxPaginas` pages were read and `meta.next` still
 *   pointed further. It throws rather than truncating: a reconcile that read a
 *   truncated catalogue would act on the missing half.
 * - `'offset-nao-avanca'` — `meta.next` did not move past the current page
 *   (its `meta.offset`, or the offset it was requested at), which would loop for
 *   ever.
 */
export class LiPaginacaoError extends LiError {
  readonly motivo: MotivoPaginacaoLi;
  /** How many pages were read before stopping. */
  readonly paginas: number;
  readonly operacao: string;
  /** The verb of the request. */
  readonly metodo: MetodoLi;
  readonly caminho: string;
  /** The correlation id of the last page read. */
  readonly correlationId: string;

  constructor(
    init: ContextoRequisicaoLi & {
      readonly motivo: MotivoPaginacaoLi;
      readonly paginas: number;
    },
  ) {
    super(mensagemDePaginacao(init), { refCredencial: init.refCredencial });
    this.name = 'LiPaginacaoError';
    this.motivo = init.motivo;
    this.paginas = init.paginas;
    this.operacao = init.operacao;
    this.metodo = metodoDe(init);
    this.caminho = init.caminho;
    this.correlationId = init.correlationId;
  }
}

function mensagemDePaginacao(
  init: ContextoRequisicaoLi & { readonly motivo: MotivoPaginacaoLi; readonly paginas: number },
): string {
  const onde = `${init.operacao} (${verboECaminho(init)})`;
  switch (init.motivo) {
    case 'limite-de-paginas':
      return `A paginação de ${onde} parou após ${String(init.paginas)} páginas: o limite foi atingido e ainda havia próxima página.`;
    case 'offset-nao-avanca':
      return `A paginação de ${onde} parou na página ${String(init.paginas)}: o offset da próxima página não avança.`;
  }
}

/**
 * The transport failed: `fetch` rejected with a `TypeError` (DNS, TLS, a reset
 * connection), or the connection dropped while the BODY streamed.
 *
 * The original `TypeError` rides as `cause`; its `message` is never copied into
 * this one.
 */
export class LiNetworkError extends LiError {
  readonly operacao: string;
  /** The verb of the request: a lost `GET` left nothing behind, a lost write may have landed. */
  readonly metodo: MetodoLi;
  readonly caminho: string;
  readonly correlationId: string;

  constructor(init: ContextoRequisicaoLi, cause: unknown, mensagem?: string) {
    super(
      mensagem ??
        `Falha de rede ao chamar a Loja Integrada em ${init.operacao} (${verboECaminho(init)}).`,
      { refCredencial: init.refCredencial, cause },
    );
    this.name = 'LiNetworkError';
    this.operacao = init.operacao;
    this.metodo = metodoDe(init);
    this.caminho = init.caminho;
    this.correlationId = init.correlationId;
  }
}

/**
 * The per-call deadline (`PRAZO_LI_MS`, or the CDN reader's `PRAZO_CDN_LI_MS`)
 * passed. The outcome is unknown — the request may have been served — which
 * for a GET only means "try again".
 * ⚠️ For a write it means the write MAY HAVE LANDED: the caller re-derives
 * from a fresh read before deciding anything, and never assumes either
 * outcome. Subclasses {@link LiNetworkError}, as `MelhorEnvioTimeoutError`
 * does, so a network arm keeps catching it.
 */
export class LiTimeoutError extends LiNetworkError {
  readonly prazoMs: number;

  constructor(init: ContextoRequisicaoLi & { readonly prazoMs: number }, cause: unknown) {
    super(
      init,
      cause,
      `A Loja Integrada não respondeu em ${String(init.prazoMs / 1000)} s em ${init.operacao} (${verboECaminho(init)}).`,
    );
    this.name = 'LiTimeoutError';
    this.prazoMs = init.prazoMs;
  }
}

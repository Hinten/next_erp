/**
 * The pure half of `scripts/capturar-auditoria-devolucao.ts` — the read-only
 * CAPTURE of every raw response the "Auditar devolução no marketplace" reader
 * reads for ONE real order, plus the verdict the audit WOULD store.
 *
 * The audit's readers were built from Shopee's documentation alone, over MOCK
 * fixtures: nobody has seen what the production BR shop really answers. This
 * module lets the operator (a human — root `CLAUDE.md` rule 8) record exactly
 * that, so the wire schemas and the verdict builder can later be compared with
 * reality and mock fixtures derived from it.
 *
 * ⚠️ It lives here rather than in the script because `scripts/` is outside this
 * app's vitest `include` (the `capturarPedidoCli.ts` precedent, whose guards,
 * tee, writer and client this module IMPORTS rather than copies). Nothing here
 * reads the environment, a file or a clock: the environment, the filesystem,
 * the writer, the clock (`agoraUs`) and the underlying `fetch` are parameters.
 *
 * ## Fidelity by construction
 *
 * This module does not RE-STATE the audit's requests — it runs the REAL reader
 * ({@link criarLeitorAuditoriaShopee}) with a fresh per-run metric cache, so
 * the requests that go out are the ones production makes, in its order, and
 * the verdict is the REAL pure builder's (`montarResultadoAuditoriaShopee`):
 *
 *  1. `get_escrow_detail(order_sn)`;
 *  2. `get_order_detail([order_sn])` — for `order_status`;
 *  3. `get_return_detail(return_sn)` for each `--return-sn` ∪ the escrow's
 *     `return_order_sn_list` (the reader's own union, sorted, capped);
 *  4. `get_metric_source_detail` for the six audited metrics, each paged.
 *
 * The reader's two production seams are the only substitutions: the client
 * (`carregarCliente`) is the package client over the capture's tee, and the
 * `return_sn`s the incidentes would have supplied (`returnSnsConhecidos`) are
 * the `--return-sn` list — so no Firestore is opened at all.
 *
 * ## What is saved: the bytes Shopee sent, one file per request
 *
 * The tee ({@link criarFetchEspelhoDaAuditoria}, over `capturarPedidoCli`'s
 * {@link criarFetchEspelho}) records every response's raw TEXT, and each one is
 * written verbatim — never re-serialised — through `gravarSemSobrescrever`
 * (exclusive `.parcial`, hard link to the final name, partial removed): a
 * failed write is REPORTED, never thrown past the report. A request that got
 * no response is reported and saves nothing. The names are unique and
 * deterministic ({@link nomeDoArquivo}): a three-digit sequence, what was read,
 * and — like `fixtureFileName` (`apps/mercado-livre`) — the HTTP status as a
 * suffix on anything but a 200, so a refusal never reads as the resource. The
 * verdict lands beside them as {@link ARQUIVO_DO_VEREDITO}.
 *
 * ## What is never printed
 *
 * The URL (its query carries `access_token` and `sign`), the token, the
 * partner key, the shop id, a body, a `return_sn`, or Shopee's `message`.
 * Every printed line is built BY NAME: a sequence number, an API path, a
 * metric id and page (our own request parameters), an HTTP status, a
 * token-shaped error code, a file name, a count, the verdict enums and the
 * fee totals in centavos. The package's console lines are swallowed and only
 * COUNTED while the reader runs. No error this module builds carries a body.
 *
 * ## What it never does
 *
 * It never writes to Firestore (it never calls `conferirAuditoriaDevolucao`,
 * `gravarConferenciaAuditoria` or an aviso writer), and it never renews the
 * token: the script's guard ({@link criarFetchGuardado} over
 * {@link CAMINHOS_DA_AUDITORIA}) lets only a `GET` on the four reader paths
 * reach the production host, with `redirect: 'error'`, so the token endpoints —
 * on that same host — are unreachable.
 */
import nodePath from 'node:path';
import {
  SHOPEE_GET_ESCROW_DETAIL_PATH,
  SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH,
  SHOPEE_GET_ORDER_DETAIL_PATH,
  SHOPEE_GET_RETURN_DETAIL_PATH,
  SHOPEE_RETURNS_ERROR_ALIASES,
  ShopeeApiError,
  ShopeeError,
  ShopeeHttpError,
  ShopeeNetworkError,
  ShopeeSchemaError,
} from '@delfrance/integrations-shopee';
import type { AlvoAuditoria } from '@delfrance/data/admin/auditoria-devolucao';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ehReturnSnShopee,
  somaCentavosAuditoria,
  type ResultadoConferenciaAuditoria,
} from '@delfrance/schemas';

import {
  ArgumentoInvalidoError,
  ArquivoRecusadoError,
  FORMA_NOME,
  FORMA_ORDER_SN,
  HOST_DA_CAPTURA,
  RequisicaoBloqueadaNaCapturaError,
  VARIAVEIS_DA_CAPTURA,
  codigoDeErroDeSistema,
  codigoDoEnvelope,
  comConsoleContido,
  criarFetchEspelho,
  criarFetchGuardado,
  descreverErroCaptura,
  ehErroDeParada,
  urlDaRequisicao,
  valorDe,
  type DepsDaPasta,
  type RespostaEspelhada,
  type ResultadoDaGravacao,
} from '../pedidos/capturarPedidoCli';
import { codigoSeguro } from '../nfe/redacaoNfe';
import { exigirForaDeCheckout } from '../pedidos/reproduzirPedidoCli';
import { FALHA_LEITURA_AUDITORIA } from './auditoria';
import {
  MAX_DEVOLUCOES_POR_AUDITORIA,
  classificarFalhaAuditoria,
  criarCacheMetricasShopee,
  criarLeitorAuditoriaShopee,
  type ClienteAuditoriaShopee,
} from './leitorAuditoria';

export { ArgumentoInvalidoError, ArquivoRecusadoError, criarFetchGuardado };

/* -------------------------------------------------------------------------- */
/*                                  arguments                                  */
/* -------------------------------------------------------------------------- */

/**
 * ⚠️ No `--` separator in the documented invocation: pnpm forwards that token
 * into the script (`packages/config-eslint/rules/pnpm-run-args.test.js`).
 */
export const USO_CAPTURAR_AUDITORIA = `
Captura, da loja BR de PRODUÇÃO, os corpos CRUS de cada leitura que a
"Auditar devolução no marketplace" faz para UMA order — escrow, status da
order, as devoluções e as páginas das seis métricas de account_health — e
mostra o veredito que a auditoria GRAVARIA. Somente leitura: não grava nada
no Firestore e nunca renova o token.

  pnpm --filter @delfrance/shopee-app capturar:auditoria-devolucao --order-sn <sn> --pasta <pasta> --nome <rótulo>

Obrigatório
  --order-sn <sn>     a order devolvida (letras MAIÚSCULAS e dígitos, 6 a 32)
  --pasta <pasta>     uma pasta que JÁ EXISTE, em caminho ABSOLUTO, fora de
                      qualquer checkout e fora do OneDrive
  --nome <rótulo>     a subpasta NOVA <pasta>/<rótulo> que recebe os arquivos
                      (a-z, 0-9 e hífen, até 40). Nunca reaproveita uma que
                      já existe: use um rótulo novo por captura.

Opcional
  --return-sn <sn>    uma devolução da order (letras e dígitos), repetível,
                      até ${String(MAX_DEVOLUCOES_POR_AUDITORIA)}. Sem ela, só as devoluções que o escrow
                      lista (return_order_sn_list) são lidas.
  --help, -h          mostra esta ajuda e sai com 0

Credenciais: SÓ estas quatro variáveis, definidas na janela do PowerShell
(apps/shopee/scripts/README.md §19.1 e §20). O script não lê arquivo .env.
  ${VARIAVEIS_DA_CAPTURA.partnerId}     ${VARIAVEIS_DA_CAPTURA.partnerKey}
  ${VARIAVEIS_DA_CAPTURA.shopId}        ${VARIAVEIS_DA_CAPTURA.accessToken}

Num erro de autorização, de assinatura ou de IP: PARE. Não renove o token e
não mude nada no Console da Shopee.
`.trim();

export interface ArgsCapturarAuditoria {
  readonly orderSn: string;
  /** As typed, distinct — the reader unions them with the escrow's list. */
  readonly returnSns: readonly string[];
  /** As typed — the path guard resolves it and refuses a relative one. */
  readonly pasta: string;
  readonly nome: string;
}

export type ComandoCapturarAuditoria =
  | { readonly kind: 'ajuda' }
  | { readonly kind: 'capturar'; readonly args: ArgsCapturarAuditoria };

/** What an unknown token must look like for the refusal to NAME it. */
const FORMA_DE_FLAG = /^--?[a-z][a-z-]*$/i;

/**
 * Parse the command line. Pure. `--help` wins before anything is validated.
 *
 * ⚠️ Flags are matched EXACTLY; `--order-sn`, `--pasta` and `--nome` at most
 * once, `--return-sn` up to {@link MAX_DEVOLUCOES_POR_AUDITORIA} distinct
 * times. No refusal repeats a VALUE.
 */
export function parseArgsCapturarAuditoria(argv: readonly string[]): ComandoCapturarAuditoria {
  if (argv.some((a) => a === '--help' || a === '-h')) return { kind: 'ajuda' };

  const valores = new Map<string, string>();
  const returnSns: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--') {
      throw new ArgumentoInvalidoError(
        'Separador "--" recebido como argumento: o pnpm repassa esse token para o script. ' +
          'Remova-o e passe as flags direto (veja --help).',
      );
    }
    const igual = arg.indexOf('=');
    const nome = igual === -1 ? arg : arg.slice(0, igual);
    const inline = igual === -1 ? undefined : arg.slice(igual + 1);
    switch (nome) {
      case '--order-sn':
      case '--pasta':
      case '--nome': {
        if (valores.has(nome)) throw new ArgumentoInvalidoError(`${nome} informado duas vezes.`);
        valores.set(nome, valorDe(nome, inline, argv[i + 1]));
        if (inline === undefined) i += 1;
        break;
      }
      case '--return-sn': {
        const sn = valorDe(nome, inline, argv[i + 1]);
        if (inline === undefined) i += 1;
        if (!ehReturnSnShopee(sn)) {
          throw new ArgumentoInvalidoError(
            '--return-sn tem de ser só letras e dígitos (o valor não é repetido aqui). Copie o ' +
              'número da devolução como a Shopee o mostra.',
          );
        }
        if (returnSns.includes(sn)) {
          throw new ArgumentoInvalidoError(
            '--return-sn informado duas vezes com o mesmo valor (o valor não é repetido aqui).',
          );
        }
        returnSns.push(sn);
        if (returnSns.length > MAX_DEVOLUCOES_POR_AUDITORIA) {
          throw new ArgumentoInvalidoError(
            `--return-sn aceita no máximo ${String(MAX_DEVOLUCOES_POR_AUDITORIA)} devoluções ` +
              '(o teto que a auditoria lê).',
          );
        }
        break;
      }
      default:
        throw new ArgumentoInvalidoError(
          FORMA_DE_FLAG.test(nome)
            ? `Opção desconhecida: ${nome}${inline === undefined ? '' : '=…'}`
            : 'Argumento solto, sem flag (o valor não é repetido aqui): passe cada valor logo ' +
                'depois da sua flag (veja --help).',
        );
    }
  }

  const orderSn = valores.get('--order-sn');
  const pasta = valores.get('--pasta');
  const nome = valores.get('--nome');
  if (orderSn === undefined) throw new ArgumentoInvalidoError('--order-sn <sn> é obrigatório.');
  if (pasta === undefined) throw new ArgumentoInvalidoError('--pasta <pasta> é obrigatório.');
  if (nome === undefined) throw new ArgumentoInvalidoError('--nome <rótulo> é obrigatório.');
  if (!FORMA_ORDER_SN.test(orderSn)) {
    throw new ArgumentoInvalidoError(
      '--order-sn tem de ser letras MAIÚSCULAS e dígitos, de 6 a 32 caracteres (o valor não é ' +
        'repetido aqui). Copie o número da order como a Shopee o mostra.',
    );
  }
  if (!FORMA_NOME.test(nome)) {
    throw new ArgumentoInvalidoError(
      '--nome tem de ser só letras minúsculas, dígitos e hífen, até 40 caracteres ' +
        '(ex.: devolucao-1) — é o nome da subpasta, nunca um caminho.',
    );
  }
  return { kind: 'capturar', args: { orderSn, returnSns, pasta, nome } };
}

/* -------------------------------------------------------------------------- */
/*                               the path guards                               */
/* -------------------------------------------------------------------------- */

export interface CaminhosDaCapturaAuditoria {
  /** `--pasta`, resolved — it already exists. */
  readonly pasta: string;
  /** `<pasta>/<nome>` — must NOT exist yet; the script creates it, exclusively. */
  readonly saida: string;
}

const PAPEL_SAIDA = '<pasta>/<nome>';

/**
 * Refuse the folder BEFORE any credential is read or any request leaves —
 * through the replay's own guard (imported, never copied): `--pasta` and
 * `<pasta>/<nome>` must sit outside every checkout, as typed AND behind any
 * junction (a `.git` file or folder, or a `pnpm-workspace.yaml`, in any
 * ancestor); `--pasta` must already exist and be a directory; `<pasta>/<nome>`
 * must NOT exist — a capture never writes into an older one.
 */
export function exigirCaminhosDaCapturaAuditoria(
  args: Pick<ArgsCapturarAuditoria, 'pasta' | 'nome'>,
  deps: DepsDaPasta,
): CaminhosDaCapturaAuditoria {
  const p = deps.caminhos ?? nodePath;
  const pasta = exigirForaDeCheckout('--pasta', args.pasta, deps);
  const tipo = deps.tipo(pasta);
  if (tipo === 'ausente') {
    throw new ArquivoRecusadoError(
      '--pasta não existe. Crie-a antes, num caminho ABSOLUTO fora de qualquer checkout e fora ' +
        'do OneDrive — a captura só cria a subpasta <nome> dentro dela.',
    );
  }
  if (tipo === 'outro') {
    throw new ArquivoRecusadoError('--pasta não é uma pasta (é um arquivo ou outra coisa).');
  }
  const saida = exigirForaDeCheckout(PAPEL_SAIDA, p.join(pasta, args.nome), deps);
  if (deps.existe(saida) || deps.tipo(saida) !== 'ausente') {
    throw new ArquivoRecusadoError(
      `${PAPEL_SAIDA} já existe; esta captura nunca escreve numa pasta existente. Use outro --nome.`,
    );
  }
  return { pasta, saida };
}

/**
 * Create `<pasta>/<nome>` — `mkdirSync(caminho)` in the script, NON-recursive,
 * so it fails rather than reuse a folder that appeared after the check. A
 * system error becomes a refusal naming the ROLE and the code; anything else is
 * rethrown.
 */
export function criarPastaDaCaptura(saida: string, criar: (caminho: string) => void): void {
  try {
    criar(saida);
  } catch (err) {
    const codigo = codigoDeErroDeSistema(err);
    if (codigo === null) throw err;
    throw new ArquivoRecusadoError(
      `${PAPEL_SAIDA} não pôde ser criada (${codigo}). ` +
        (codigo === 'EEXIST'
          ? 'Ela apareceu depois da checagem: use outro --nome.'
          : 'Confira a pasta e rode de novo.'),
    );
  }
}

/* -------------------------------------------------------------------------- */
/*                              the network guard                              */
/* -------------------------------------------------------------------------- */

/**
 * The four API paths the audit reader calls — and nothing else may leave. The
 * script passes this to {@link criarFetchGuardado}; the default allow-list
 * there stays `capturar:pedido`'s two.
 */
export const CAMINHOS_DA_AUDITORIA: readonly string[] = [
  SHOPEE_GET_ESCROW_DETAIL_PATH,
  SHOPEE_GET_ORDER_DETAIL_PATH,
  SHOPEE_GET_RETURN_DETAIL_PATH,
  SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH,
];

/* -------------------------------------------------------------------------- */
/*                                   the tee                                   */
/* -------------------------------------------------------------------------- */

/**
 * What one request read — from our OWN request parameters, never the body. A
 * `return_sn` is identified by its ordinal among the returns this run read,
 * never by its value.
 */
export type Discriminador =
  | { readonly tipo: 'escrow' }
  | { readonly tipo: 'pedido' }
  | { readonly tipo: 'devolucao'; readonly indice: number }
  | { readonly tipo: 'metrica'; readonly metricId: string; readonly pagina: string }
  | { readonly tipo: 'outro' };

/** One request the client made, as the tee saw it. Never the URL. */
export interface RequisicaoDaAuditoria {
  /** 1-based, in the order the reader asked. */
  readonly seq: number;
  /** The API path when it is one of {@link CAMINHOS_DA_AUDITORIA}, else a placeholder. */
  readonly path: string;
  readonly discriminador: Discriminador;
  /** What came back — `null` when no response arrived (network, guard). */
  readonly resposta: RespostaEspelhada | null;
  /** The guard's value-free target when the GUARD refused it, else `null`. */
  readonly bloqueada: string | null;
}

/** A small non-negative integer of OUR request, as a name segment. */
const FORMA_INTEIRO = /^[0-9]{1,9}$/;

function urlOuNull(url: string): URL | null {
  try {
    return new URL(url);
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

function discriminadorDe(url: URL, returnSnsLidos: string[]): Discriminador {
  switch (url.pathname) {
    case SHOPEE_GET_ESCROW_DETAIL_PATH:
      return { tipo: 'escrow' };
    case SHOPEE_GET_ORDER_DETAIL_PATH:
      return { tipo: 'pedido' };
    case SHOPEE_GET_RETURN_DETAIL_PATH: {
      const sn = url.searchParams.get('return_sn') ?? '';
      let i = returnSnsLidos.indexOf(sn);
      if (i === -1) i = returnSnsLidos.push(sn) - 1;
      return { tipo: 'devolucao', indice: i + 1 };
    }
    case SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH: {
      const id = url.searchParams.get('metric_id') ?? '';
      const pagina = url.searchParams.get('page_no') ?? '';
      return {
        tipo: 'metrica',
        metricId: FORMA_INTEIRO.test(id) ? id : 'x',
        pagina: FORMA_INTEIRO.test(pagina) ? pagina : 'x',
      };
    }
    default:
      return { tipo: 'outro' };
  }
}

/**
 * The client's `fetch` for this capture: `capturarPedidoCli`'s tee (the SAME
 * status and the SAME bytes, the original response handed back untouched),
 * plus one {@link RequisicaoDaAuditoria} per request — also for a request that
 * got no response, which is recorded and then rejects exactly as it would have.
 *
 * ⚠️ Sequential by contract: the reader awaits each read before the next, so
 * the tee's entries pair one to one with the requests.
 */
export function criarFetchEspelhoDaAuditoria(fetchReal: typeof globalThis.fetch): {
  readonly fetch: typeof globalThis.fetch;
  readonly requisicoes: readonly RequisicaoDaAuditoria[];
} {
  const base = criarFetchEspelho(fetchReal);
  const requisicoes: RequisicaoDaAuditoria[] = [];
  const returnSnsLidos: string[] = [];
  const espelho: typeof globalThis.fetch = async (input, init) => {
    const seq = requisicoes.length + 1;
    const url = urlOuNull(urlDaRequisicao(input));
    const path =
      url !== null && CAMINHOS_DA_AUDITORIA.includes(url.pathname)
        ? url.pathname
        : '(caminho fora da lista)';
    const discriminador: Discriminador =
      url === null ? { tipo: 'outro' } : discriminadorDe(url, returnSnsLidos);
    const antes = base.respostas.length;
    try {
      const res = await base.fetch(input, init);
      requisicoes.push({
        seq,
        path,
        discriminador,
        resposta: base.respostas[antes] ?? null,
        bloqueada: null,
      });
      return res;
    } catch (err) {
      // Record, then reject exactly as before — the client makes this its
      // ShopeeNetworkError, which the reader turns into data.
      requisicoes.push({
        seq,
        path,
        discriminador,
        resposta: null,
        bloqueada: err instanceof RequisicaoBloqueadaNaCapturaError ? err.alvo : null,
      });
      throw err;
    }
  };
  return { fetch: espelho, requisicoes };
}

/* -------------------------------------------------------------------------- */
/*                                 file names                                  */
/* -------------------------------------------------------------------------- */

/** The verdict file, beside the raw bodies. */
export const ARQUIVO_DO_VEREDITO = 'veredito.json';

function slugDe(d: Discriminador): string {
  switch (d.tipo) {
    case 'escrow':
      return 'escrow';
    case 'pedido':
      return 'pedido';
    case 'devolucao':
      return `devolucao-${String(d.indice)}`;
    case 'metrica':
      return `metrica-${d.metricId}-pagina-${d.pagina}`;
    case 'outro':
      return 'outro';
  }
}

/**
 * The file one response is saved under: `<seq>-<slug>.json` for a 200, and
 * `<seq>-<slug>.<status>.json` for anything else — the `fixtureFileName` rule:
 * only a 200 takes the bare name, so a refusal never reads as the resource.
 * Unique (the sequence), deterministic (the reader's order), and built from our
 * own request parameters only — never a `return_sn` or a body value.
 */
export function nomeDoArquivo(
  r: Pick<RequisicaoDaAuditoria, 'seq' | 'discriminador'>,
  status: number,
): string {
  const seq = String(r.seq).padStart(3, '0');
  const sufixo = status === 200 ? '' : `.${String(status)}`;
  return `${seq}-${slugDe(r.discriminador)}${sufixo}.json`;
}

/* -------------------------------------------------------------------------- */
/*                                 the capture                                 */
/* -------------------------------------------------------------------------- */

/** The fixed markers of the synthetic target — no ERP document stands behind them. */
export const MARCADOR_DA_CAPTURA = 'captura';

/** The target the reader is handed: the order typed, and nothing from Firestore. */
export function alvoDaCaptura(orderSn: string): AlvoAuditoria {
  return {
    canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
    integracaoId: MARCADOR_DA_CAPTURA,
    pedidoOrigemId: MARCADOR_DA_CAPTURA,
    entradaId: MARCADOR_DA_CAPTURA,
    origem: {},
    entrada: {},
    numeroPedido: orderSn,
  };
}

/**
 * The client the reader gets: the same four calls, each OBSERVED — a package
 * error is filed against the request(s) that call made (so the report can say
 * which response the client refused, and why, by class and field PATHS) and
 * rethrown unchanged for the reader to classify. The requests are untouched.
 */
function observarCliente(
  client: ClienteAuditoriaShopee,
  requisicoes: readonly RequisicaoDaAuditoria[],
  erros: Map<number, ShopeeError>,
): ClienteAuditoriaShopee {
  const observar =
    <A, R>(fn: (a: A) => Promise<R>) =>
    async (a: A): Promise<R> => {
      const antes = requisicoes.length;
      try {
        return await fn(a);
      } catch (err) {
        if (err instanceof ShopeeError) {
          for (const r of requisicoes.slice(antes)) erros.set(r.seq, err);
        }
        throw err;
      }
    };
  return {
    getEscrowDetail: observar((p: Parameters<ClienteAuditoriaShopee['getEscrowDetail']>[0]) =>
      client.getEscrowDetail(p),
    ),
    getOrderDetail: observar((p: Parameters<ClienteAuditoriaShopee['getOrderDetail']>[0]) =>
      client.getOrderDetail(p),
    ),
    getReturnDetail: observar((p: Parameters<ClienteAuditoriaShopee['getReturnDetail']>[0]) =>
      client.getReturnDetail(p),
    ),
    getMetricSourceDetail: observar(
      (p: Parameters<ClienteAuditoriaShopee['getMetricSourceDetail']>[0]) =>
        client.getMetricSourceDetail(p),
    ),
  };
}

export interface EntradaDaCapturaAuditoria {
  /** The package client, built over the tee whose `requisicoes` is below. */
  readonly client: ClienteAuditoriaShopee;
  readonly requisicoes: readonly RequisicaoDaAuditoria[];
  readonly orderSn: string;
  /** The `--return-sn` list — what the incidentes would have supplied. */
  readonly returnSns: readonly string[];
  /** Now, µs — the script's ONE clock read, through the app's ms → µs seam. */
  readonly agoraUs: number;
  /**
   * Writes ONE raw text under `nome` inside `<pasta>/<nome>` —
   * `gravarSemSobrescrever` over `node:fs` in the script — and REPORTS the
   * outcome; it throws only on a bug.
   */
  readonly gravar: (nome: string, texto: string) => ResultadoDaGravacao;
}

/** One request, with what the client made of it and what the writer did. */
export interface ChamadaDaAuditoria {
  readonly requisicao: RequisicaoDaAuditoria;
  /** The file name — `null` when no response arrived. */
  readonly arquivo: string | null;
  /** What the writer did — `null` when nothing was written. */
  readonly gravacao: ResultadoDaGravacao | null;
  /** What the client threw on this request — `null` when it parsed the response. */
  readonly erro: ShopeeError | null;
}

export interface ResultadoDaCapturaAuditoria {
  readonly chamadas: readonly ChamadaDaAuditoria[];
  /** The verdict the audit would store — `null` when the reader threw. */
  readonly resultado: ResultadoConferenciaAuditoria | null;
  /** A package error the reader did NOT absorb (e.g. `ShopeeConfigError`). */
  readonly erroDoLeitor: ShopeeError | null;
  /** The {@link ARQUIVO_DO_VEREDITO} write — `null` without a verdict. */
  readonly veredito: ResultadoDaGravacao | null;
  /** The package's console lines swallowed during the run — counted, never printed. */
  readonly linhasDeLogSuprimidas: number;
}

function gravarResposta(
  requisicao: RequisicaoDaAuditoria,
  erro: ShopeeError | null,
  gravar: EntradaDaCapturaAuditoria['gravar'],
): ChamadaDaAuditoria {
  if (requisicao.resposta === null) return { requisicao, arquivo: null, gravacao: null, erro };
  const arquivo = nomeDoArquivo(requisicao, requisicao.resposta.status);
  return { requisicao, arquivo, gravacao: gravar(arquivo, requisicao.resposta.texto), erro };
}

/**
 * The capture: the REAL reader, once, over the observed client; then every
 * response that arrived is written (in a `finally`, so a throw past the reader
 * still leaves the bodies on disk); then the verdict, as the builder returned
 * it. Nothing is retried, and the writer is called once per file.
 *
 * A package error the reader does not absorb is REPORTED
 * ({@link ResultadoDaCapturaAuditoria.erroDoLeitor}); anything else (a bug) is
 * rethrown after the bodies are written.
 */
export async function executarCapturaAuditoria(
  e: EntradaDaCapturaAuditoria,
): Promise<ResultadoDaCapturaAuditoria> {
  const erros = new Map<number, ShopeeError>();
  const client = observarCliente(e.client, e.requisicoes, erros);
  const ler = criarLeitorAuditoriaShopee({
    agoraUs: e.agoraUs,
    // A fresh cache: it dies with this run, like the route's.
    cacheMetricas: criarCacheMetricasShopee(),
    carregarCliente: () => Promise.resolve(client),
    returnSnsConhecidos: () => Promise.resolve([...e.returnSns]),
  });

  const contador = { n: 0 };
  const chamadas: ChamadaDaAuditoria[] = [];
  let resultado: ResultadoConferenciaAuditoria | null = null;
  let erroDoLeitor: ShopeeError | null = null;
  try {
    resultado = await comConsoleContido(contador, () => ler(alvoDaCaptura(e.orderSn)));
  } catch (err) {
    if (!(err instanceof ShopeeError)) throw err;
    erroDoLeitor = err;
  } finally {
    for (const r of e.requisicoes) {
      chamadas.push(gravarResposta(r, erros.get(r.seq) ?? null, e.gravar));
    }
  }

  const veredito =
    resultado === null
      ? null
      : e.gravar(ARQUIVO_DO_VEREDITO, `${JSON.stringify(resultado, null, 2)}\n`);
  return {
    chamadas,
    resultado,
    erroDoLeitor,
    veredito,
    linhasDeLogSuprimidas: contador.n,
  };
}

/* -------------------------------------------------------------------------- */
/*                                 the report                                  */
/* -------------------------------------------------------------------------- */

/** A verdict token as the report prints it: a closed-shape token, never free text. */
const FORMA_TOKEN = /^[a-z][a-zA-Z0-9-]{0,63}$/;

function token(v: string | null): string {
  if (v === null) return '(nenhum)';
  return FORMA_TOKEN.test(v) ? v : '(formato inesperado)';
}

/** What the client made of one response — a class, a code, field PATHS. Never a message. */
export function resumoDoErro(err: ShopeeError): string {
  if (err instanceof ShopeeSchemaError) {
    return `ShopeeSchemaError — campos: ${err.campos.length === 0 ? '(nenhum)' : err.campos.join(', ')}`;
  }
  if (err instanceof ShopeeApiError) {
    return `${err.name} (${err.kind}) code=${codigoSeguro(err.code) ?? '(formato inesperado)'}`;
  }
  if (err instanceof ShopeeHttpError) {
    return `ShopeeHttpError httpStatus=${String(err.httpStatus)} (corpo sem envelope)`;
  }
  if (err instanceof ShopeeNetworkError) {
    return err.cause instanceof RequisicaoBloqueadaNaCapturaError
      ? `ShopeeNetworkError — a guarda de rede bloqueou: ${err.cause.alvo}`
      : 'ShopeeNetworkError — sem resposta';
  }
  return err.name;
}

function rotuloDe(d: Discriminador): string {
  switch (d.tipo) {
    case 'devolucao':
      return ` [devolução #${String(d.indice)}]`;
    case 'metrica':
      return ` [métrica ${d.metricId} · página ${d.pagina}]`;
    case 'escrow':
    case 'pedido':
    case 'outro':
      return '';
  }
}

/**
 * Whether the client's refusal of one response means STOP — the token, the
 * signature or the IP — rather than data. `capturar:pedido`'s own decision
 * ({@link ehErroDeParada}, the table behind its `🛑 PARE` line), minus the
 * refusals the READER files as a missing permission
 * ({@link classificarFalhaAuditoria}): those come in an envelope, are what this
 * capture exists to record (`account_health` above all), and the verdict
 * already reports them. A 4xx with NO envelope still stops, although the reader
 * reads a bare 401/403 as permission: an envelope-less refusal is the edge's
 * IP allow-list, not the app's permission.
 */
export function ehParadaDaAuditoria(err: ShopeeError): boolean {
  if (!ehErroDeParada(err)) return false;
  return !(
    err instanceof ShopeeApiError &&
    classificarFalhaAuditoria(err) === FALHA_LEITURA_AUDITORIA.permissao
  );
}

/** The `v2.returns.*` family's own "no error" spellings — the package's list, never a body value. */
function aliasesVaziosDe(path: string): readonly string[] {
  return path === SHOPEE_GET_RETURN_DETAIL_PATH ? SHOPEE_RETURNS_ERROR_ALIASES : [];
}

function linhasDaChamada(c: ChamadaDaAuditoria): string[] {
  const r = c.requisicao;
  const cabeca = `  ${String(r.seq).padStart(3, '0')} · ${r.path}${rotuloDe(r.discriminador)}`;
  const linhas: string[] = [];
  if (r.resposta === null) {
    linhas.push(`${cabeca} · sem resposta — nada salvo`);
    if (r.bloqueada !== null) linhas.push(`      ↳ a guarda de rede bloqueou: ${r.bloqueada}`);
  } else {
    const g = c.gravacao;
    const arquivo =
      g?.salvo === true
        ? `${c.arquivo ?? '?'} SALVO`
        : `${c.arquivo ?? '?'} NÃO salvo — a gravação falhou (${g?.codigo ?? '?'})`;
    linhas.push(
      `${cabeca} · HTTP ${String(r.resposta.status)} · ` +
        `error=${codigoDoEnvelope(r.resposta.texto, aliasesVaziosDe(r.path))} · ${arquivo}`,
    );
    if (g?.parcialRestante != null) {
      linhas.push(
        `      ⚠️ sobrou o arquivo parcial ${g.parcialRestante} — tem dados reais: apague-o.`,
      );
    }
    if (c.erro !== null) {
      linhas.push(`      ↳ o cliente recusou: ${resumoDoErro(c.erro)}`);
      // The token, the signature or the IP: capturar:pedido's own STOP lines.
      if (ehParadaDaAuditoria(c.erro)) {
        linhas.push(...descreverErroCaptura(c.erro).map((l) => `      ${l}`));
      }
    }
  }
  return linhas;
}

export interface SaidaDaCapturaAuditoria {
  readonly linhas: readonly string[];
  /**
   * `0` when the verdict was built, every response that arrived is on disk and
   * no response was a STOP refusal ({@link ehParadaDaAuditoria}).
   */
  readonly codigo: 0 | 1;
}

/**
 * The report in pt-BR — built BY NAME from {@link ResultadoDaCapturaAuditoria}:
 * sequence numbers, API paths, our own metric id / page, statuses, token-shaped
 * codes, file names, counts, verdict enums and centavos. Never a body value, a
 * `return_sn`, a URL or a credential.
 */
export function montarSaidaDaCapturaAuditoria(
  r: ResultadoDaCapturaAuditoria,
  caminhos: Pick<CaminhosDaCapturaAuditoria, 'saida'>,
): SaidaDaCapturaAuditoria {
  const linhas: string[] = [
    `== capturar:auditoria-devolucao — loja BR de PRODUÇÃO (${HOST_DA_CAPTURA}), somente leitura ==`,
    '   Sem URL, token, chave, sign, shop_id, return_sn ou valor de corpo nas linhas abaixo.',
    `   pasta: ${caminhos.saida}`,
    '',
    `## Requisições (${String(r.chamadas.length)})`,
  ];
  for (const c of r.chamadas) linhas.push(...linhasDaChamada(c));
  if (r.linhasDeLogSuprimidas > 0) {
    linhas.push(
      `  linhas de log do pacote suprimidas: ${String(r.linhasDeLogSuprimidas)} (podem citar o corpo; nunca impressas)`,
    );
  }

  const v = r.resultado;
  linhas.push('', `## Veredito — o que a auditoria GRAVARIA (${ARQUIVO_DO_VEREDITO})`);
  if (v === null) {
    linhas.push('  nenhum — o leitor parou antes de montar o veredito:');
    if (r.erroDoLeitor !== null) {
      linhas.push(...descreverErroCaptura(r.erroDoLeitor).map((l) => `  ${l}`));
    }
  } else {
    const detalhes = v.reputacao.detalhes.map((d) => token(d.codigo));
    linhas.push(
      `  tarifas.veredito ........ ${token(v.tarifas.veredito)}`,
      `  tarifas.totalCentavos ... ${String(somaCentavosAuditoria(v.tarifas.itens))} (Σ de ${String(v.tarifas.itens.length)} item(ns), como o core grava)`,
      `  tarifas.estornadas ...... ${String(somaCentavosAuditoria(v.tarifas.estornadas))} (Σ de ${String(v.tarifas.estornadas.length)} item(ns))`,
      `  tarifas.motivo .......... ${token(v.tarifas.motivo)}`,
      `  reputacao.veredito ...... ${token(v.reputacao.veredito)}`,
      `  reputacao.motivo ........ ${token(v.reputacao.motivo)}`,
      `  reputacao.detalhes ...... ${detalhes.length === 0 ? '(nenhum)' : detalhes.join(', ')}`,
      `  devoluções lidas ........ ${String(v.referencias.returnSns.length)}`,
      `  motivoIndisponivel ...... ${token(v.motivoIndisponivel)}`,
    );
    const g = r.veredito;
    linhas.push(
      g?.salvo === true
        ? `  ${ARQUIVO_DO_VEREDITO} ............ SALVO`
        : `  ${ARQUIVO_DO_VEREDITO} ............ NÃO salvo — a gravação falhou (${g?.codigo ?? '?'})`,
    );

    if (v.reputacao.motivo === MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas) {
      linhas.push(
        '',
        '  ⚠️ account_health: sem permissão — o app ao vivo não pode ler as métricas da loja.',
        '     Confira no Console da Shopee se o app tem a permissão de Account Health — só',
        '     CONFIRA, não mude nada sem combinar conosco — e mande este relatório.',
      );
    }
    if (v.tarifas.motivo === MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento) {
      linhas.push(
        '',
        '  ⚠️ payment/returns: sem permissão — o app ao vivo não pode ler o escrow ou a devolução.',
        '     Confira a permissão no Console (sem mudar nada) e mande este relatório.',
      );
    }
  }

  const semResposta = r.chamadas.filter((c) => c.requisicao.resposta === null).length;
  const naoSalvas = r.chamadas.filter(
    (c) => c.requisicao.resposta !== null && c.gravacao?.salvo !== true,
  ).length;
  const paradas = r.chamadas.filter((c) => c.erro !== null && ehParadaDaAuditoria(c.erro));
  const completa =
    v !== null && r.veredito?.salvo === true && semResposta + naoSalvas + paradas.length === 0;

  linhas.push('', '## Resultado');
  const primeira = paradas[0]?.erro ?? null;
  if (primeira !== null) {
    // The bodies are on disk, but they are refusals of the token, the signature
    // or the IP — never "complete", and never a verdict to compare against.
    linhas.push(
      `  🛑 PARE — captura RECUSADA (código 1): ${String(paradas.length)} de ` +
        `${String(r.chamadas.length)} resposta(s) recusaram a autorização, a assinatura ou o IP.`,
      ...descreverErroCaptura(primeira).map((l) => `  ${l}`),
    );
  } else if (completa) {
    linhas.push(
      `  ✅ captura completa: ${String(r.chamadas.length)} corpo(s) + ${ARQUIVO_DO_VEREDITO}.`,
    );
  } else {
    linhas.push(
      `  ❌ captura INCOMPLETA (código 1): ${String(semResposta)} sem resposta, ` +
        `${String(naoSalvas)} não salva(s)${v === null ? ', sem veredito' : ''}. ` +
        'Rode de novo com OUTRO --nome quando a causa acima passar.',
    );
  }
  linhas.push(
    '  ⚠️ A pasta tem dados REAIS — corpos com dados do comprador, e as páginas de métrica listam',
    '     order_sn de OUTROS pedidos da loja. Não cole, não envie, não commite os arquivos.',
    '     Mande-nos só este relatório (stdout) e guarde a pasta até a comparação com os schemas.',
  );
  return { linhas, codigo: completa ? 0 : 1 };
}

/* -------------------------------------------------------------------------- */
/*                                   errors                                    */
/* -------------------------------------------------------------------------- */

/**
 * One failure that stopped the run before the report, described without a
 * payload — `capturar:pedido`'s describer (a class, a token-shaped code, an API
 * path, an HTTP status, field PATHS), with this command's usage on a refused
 * argument.
 */
export function descreverErroCapturaAuditoria(err: unknown): string[] {
  if (err instanceof ArgumentoInvalidoError) {
    return [`❌ ${err.message}`, '', USO_CAPTURAR_AUDITORIA];
  }
  return descreverErroCaptura(err);
}

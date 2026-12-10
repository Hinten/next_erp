/**
 * What an Amazon product type requires (master plan step 10): the service behind the two read
 * routes of the listing editor. {@link obterDefinicaoAmazon} answers one product type's JSON
 * schema for one conta and one parentage level; {@link buscarTiposDeProdutoAmazon} answers the
 * product types Amazon suggests for a text. Both answer a status and a body, built here; the
 * routes' body (`corpoDefinicao.ts`) only parses the query, checks the editor switch and, for
 * the definition, joins and caps the builds in flight and keeps a fresh answer for a minute.
 *
 * ## The editor switch is a parameter nobody can forget
 *
 * Both take an {@link AutorizacaoDefinicao}, REQUIRED, and the only way to get one is
 * {@link autorizarPeloEditor}, which answers `null` unless `AMAZON_EDITOR_ANUNCIOS` is exactly
 * `on`. A forged value is a `TypeError` before anything is read. So is a request outside the
 * route's strict query (`consultaDefinicaoAmazonSchema`, `consultaTiposAmazonSchema`): a caller
 * with no route (a later task) cannot spend a read or a token on a value the route refuses.
 *
 * ## The definition ladder
 *
 * 1. The stored copy (`armazemDefinicoes.ts`), read by id. Confirmed less than 24 h ago
 *    (`decisaoDefinicao.ts`): answered as is, with NO context and NO call, so it answers even
 *    with `AMAZON_CHAMADAS` off and even for a conta switched off since. A stamp in the future
 *    is not fresh.
 * 2. The context (`loadAmazonContext`, which checks `AMAZON_CHAMADAS` first), the conta's
 *    seller id, the clock, and then the definition request, under the forced-refresh-once
 *    rule. That clock, taken BEFORE the request, is the stamp of whatever this request
 *    stores: never the clock after a slow download.
 * 3. The same checksum as the stored copy (an exact comparison: Base64 is case-sensitive):
 *    no download. The stamp, version and label are written under the read's update time; the
 *    content is rewritten, with its checksum, only when Amazon's groups changed and fit.
 *    Answered with the stored schema and the new groups. A document another request replaced
 *    or deleted meanwhile is left as it is (`naoGuardada`), and the answer is still served.
 * 4. Another checksum, or no usable copy: one download place
 *    (`clienteDefinicoes.ts`), the download, then a full `set`. Over the stored size cap
 *    nothing is written and the old copy stays; the schema is still answered, and the line
 *    is a WARNING with both sizes.
 * 5. Amazon could not answer (throttled, a 5xx, the network, a deadline, an unreadable
 *    answer, a failed download, no free download place) or calls are off: a copy confirmed
 *    within 30 days answers `desatualizada: true`; otherwise a 503
 *    (`AMAZON_DEFINICAO_AMAZON_INDISPONIVEL` with its `motivo`, or the shared
 *    `AMAZON_CHAMADAS_DESLIGADAS`).
 * 6. A 404 (`AMAZON_DEFINICAO_TIPO_DESCONHECIDO`), an unusable conta or credential, a refusal
 *    after the forced refresh (`AMAZON_DEFINICAO_CONTA_INDISPONIVEL`), or another refusal of
 *    the request (`AMAZON_INDISPONIVEL`, `http`) is answered as it is, even when a copy
 *    exists: none of them heals alone, and a person must see it.
 *
 * ## What leaves as a 500
 *
 * A Firestore failure (a read, or a cache write on any rung: hiding a failed write would hide a
 * broken grant), the LWA pair missing from the deploy, and anything the class ladder does not
 * name. Every one leaves through ONE exit ({@link falhaQueSai}): ONE ERROR line (its class, or
 * `<outro>`, never its message), then `sanitizarFalhaDaTarefaAmazon`, so no package error's
 * message (which holds the request path) reaches the platform's own log.
 *
 * ## The key names the conta, not the seller
 *
 * A stored schema holds its seller's own values, and is read with no conta read (rung 1). So a
 * conta re-authorized to ANOTHER seller keeps the previous seller's copy until a definition
 * read checks it: up to 24 h fresh, and, while Amazon cannot be asked, up to 30 days
 * `desatualizada`. Accepted: a hash of the seller would need `node:crypto`, which the App
 * Hosting walk refuses, and storing the seller id itself would put it in one more document.
 *
 * ## The search
 *
 * The context, then one search under the forced-refresh-once rule. Nothing is stored and no
 * copy answers for it. `nome` is Amazon's label, or the product type when it has none. The
 * failures read as the definition's, except that no 404 means "unknown type" here. A row whose
 * product type is outside the grammar never reaches this module: the package drops it where
 * Amazon's answer is parsed (its search schema), with the grammar the route contract uses
 * (`paginaPreco.test.ts` pins the two equal). So every row answered is a `tipo` the definition
 * route accepts (`corpoDefinicao.test.ts`), and no second filter is kept here.
 *
 * ## Logs
 *
 * ONE `evento: 'definicao'` line per answer: `acao` (`definicao`, `busca`), `resultado`
 * (`guardada`: a fresh stored copy; `confirmada`: the checksum was the same; `baixada`: a
 * schema downloaded, or a search answered; `desatualizada`; `recusada`: an error answer;
 * `falhou`: what leaves as a 500), `codigo`, `motivo` (a slug of
 * `motivoErroDefinicaoAmazonSchema`; `chamadas-desligadas` on a stale answer; on `falhou`, the
 * failure's class), the product type and parentage, the byte counts, `naoGuardada` (the
 * document does not hold what was answered) and, for a search, the number of rows. NEVER the
 * search text, the schema's link, a checksum, a label or the seller id. The call lines are the
 * observer's. The routes write their own answers' lines through the same writer
 * ({@link registrarLinhaDefinicaoAmazon}): `recusada` for a refusal before this service, and
 * `memoria` for an answer given without calling it (a hit, or a join of a build in flight),
 * with the motivo `desatualizada` when the shared answer is a stale 200. The severity rule is
 * one for every line: ERROR for `falhou`; WARNING for a stale answer, `naoGuardada`, or Amazon
 * or the conta unavailable; INFO otherwise.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { AmazonError } from '@delfrance/integrations-amazon-sp-api';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_DEFINICAO_AMAZON as CODIGO,
  type CodigoErroDefinicaoAmazon,
  type ConteudoDefinicaoAmazon,
  type DefinicaoAmazonGuardada,
  type ErroDefinicaoAmazon,
  type GrupoDefinicaoAmazon,
  MOTIVO_ERRO_DEFINICAO_AMAZON as MOTIVO,
  type ParentescoDefinicaoAmazon,
  type RespostaDefinicaoAmazon,
  type RespostaTiposAmazon,
  consultaDefinicaoAmazonSchema,
  consultaTiposAmazonSchema,
  sellingPartnerIdValido,
} from '@delfrance/schemas';

import { type ContextoAmazon, loadAmazonContext } from '../core/contexto';
import { ConfigAmazonAusenteError } from '../core/erros';
import { type CampoLogAmazon, type LoggerAmazon, registrarEventoAmazon } from '../core/log';
import { lerEditorDeAnunciosAmazon } from '../core/valvulas';
import type { AmbienteAmazon } from '../env';
import { sanitizarFalhaDaTarefaAmazon } from '../notificacoes/notificacao';
import {
  type ChaveDefinicaoAmazon,
  type CopiaLidaDefinicao,
  type GravacaoDefinicao,
  abrirConteudoDefinicao,
  confirmarDefinicao,
  guardarDefinicao,
  lerDefinicaoGuardada,
} from './armazemDefinicoes';
import {
  DOWNLOADS_DEFINICAO_OCUPADOS,
  buscarTiposNaAmazon,
  comVagaDeDownloadDefinicao,
  lerDefinicaoNaAmazon,
} from './clienteDefinicoes';
import {
  ESTADO_COPIA_DEFINICAO,
  type FalhaDefinicao,
  classificarFalhaDefinicao,
  estadoDaCopiaDefinicao,
  gruposDaDefinicao,
  mesmosGrupos,
} from './decisaoDefinicao';

/* -------------------------------------------------------------------------- */
/*                                the authorization                           */
/* -------------------------------------------------------------------------- */

const MARCA_AUTORIZACAO: unique symbol = Symbol('autorizacao-definicao-amazon');

/** The proof that the editor switch was read and is on (module header). */
export interface AutorizacaoDefinicao {
  readonly [MARCA_AUTORIZACAO]: true;
  readonly origem: 'editor';
}

/** An authorization when `AMAZON_EDITOR_ANUNCIOS` is exactly `on`; `null` otherwise. */
export function autorizarPeloEditor(ambiente: AmbienteAmazon): AutorizacaoDefinicao | null {
  return lerEditorDeAnunciosAmazon(ambiente)
    ? { [MARCA_AUTORIZACAO]: true, origem: 'editor' }
    : null;
}

function exigirAutorizacao(autorizacao: AutorizacaoDefinicao): void {
  if ((autorizacao as Partial<AutorizacaoDefinicao> | null)?.[MARCA_AUTORIZACAO] !== true) {
    throw new TypeError('definicoes: sem autorização do editor; nada foi lido.');
  }
}

/** A request outside the route's strict query (module header). Never names the value. */
function foraDoContrato(): TypeError {
  return new TypeError('definicoes: pedido fora do contrato da rota; nada foi lido.');
}

/* -------------------------------------------------------------------------- */
/*                                 the contract                               */
/* -------------------------------------------------------------------------- */

/** What `jsonPayload.fluxo` filters on: each route's own name. */
export const FLUXO_DEFINICAO_AMAZON = 'definicao-produto';
export const FLUXO_TIPOS_AMAZON = 'tipos-de-produto';

export interface DepsDefinicaoAmazon {
  readonly ambiente: AmbienteAmazon;
  /** Now, in MILLISECONDS. Read per decision, never captured. */
  readonly agora: () => number;
  readonly logger: LoggerAmazon;
  /** Test seam, resolved ONCE and handed to both the context and the download. */
  readonly fetch?: typeof globalThis.fetch;
  readonly gerarCorrelationId?: () => string;
}

export interface PedidoDefinicaoAmazon {
  readonly integracaoId: string;
  readonly productType: string;
  readonly parentesco: ParentescoDefinicaoAmazon;
  readonly autorizacao: AutorizacaoDefinicao;
}

export interface PedidoTiposAmazon {
  readonly integracaoId: string;
  /** Held to the route's strict query (trimmed, then bounded), and checked again here. */
  readonly busca: string;
  readonly autorizacao: AutorizacaoDefinicao;
}

export type ResultadoDefinicaoAmazon =
  | { readonly status: 200; readonly corpo: RespostaDefinicaoAmazon }
  | { readonly status: 404 | 503; readonly corpo: ErroDefinicaoAmazon };

export type ResultadoTiposAmazon =
  | { readonly status: 200; readonly corpo: RespostaTiposAmazon }
  | { readonly status: 503; readonly corpo: ErroDefinicaoAmazon };

/** The codes this service answers (the routes answer the other two). */
type CodigoDoServico = Exclude<
  CodigoErroDefinicaoAmazon,
  typeof CODIGO.CONSULTA_INVALIDA | typeof CODIGO.EDITOR_DESLIGADO
>;

const STATUS_DO_SERVICO = {
  AMAZON_DEFINICAO_TIPO_DESCONHECIDO: 404,
  AMAZON_DEFINICAO_AMAZON_INDISPONIVEL: 503,
  AMAZON_DEFINICAO_CONTA_INDISPONIVEL: 503,
} as const satisfies Record<CodigoDoServico, 404 | 503>;

/**
 * One status per code: the routes answer the first two (and `AMAZON_INDISPONIVEL` + `ocupado`
 * when the instance is full), this service the last three.
 */
export const STATUS_DO_CODIGO_DEFINICAO_AMAZON: Readonly<
  Record<CodigoErroDefinicaoAmazon, 400 | 404 | 503>
> = {
  AMAZON_DEFINICAO_CONSULTA_INVALIDA: 400,
  AMAZON_DEFINICAO_EDITOR_DESLIGADO: 503,
  ...STATUS_DO_SERVICO,
};

/* -------------------------------------------------------------------------- */
/*                                   the lines                                */
/* -------------------------------------------------------------------------- */

type Acao = 'definicao' | 'busca';
/** `memoria`: a route answered from its read cache, with no call to this service (`corpoDefinicao.ts`). */
type ResultadoDaLinha =
  | 'guardada'
  | 'confirmada'
  | 'baixada'
  | 'desatualizada'
  | 'recusada'
  | 'falhou'
  | 'memoria';

interface Linha {
  readonly acao: Acao;
  /** `null` when the route refused a query it could not read. */
  readonly conta: string | null;
  readonly productType: string | null;
  readonly parentesco: ParentescoDefinicaoAmazon | null;
}

interface CamposDaLinha {
  readonly codigo?: string;
  readonly motivo?: string;
  readonly bytesRecebidos?: number;
  readonly bytesGuardados?: number;
  readonly naoGuardada?: boolean;
  readonly tipos?: number;
}

/** The `motivo` of a `memoria` line whose shared answer is a stale 200 (module header, "Logs"). */
export const MOTIVO_LINHA_COPIA_DESATUALIZADA = 'desatualizada';

/** The ONE `evento: 'definicao'` line of an answer (module header, "Logs"). */
function registrar(
  deps: Pick<DepsDefinicaoAmazon, 'logger'>,
  linha: Linha,
  resultado: ResultadoDaLinha,
  campos: CamposDaLinha = {},
): void {
  const indisponivel =
    campos.codigo === CODIGO.AMAZON_INDISPONIVEL || campos.codigo === CODIGO.CONTA_INDISPONIVEL;
  // A stale answer is a WARNING on every line that answers it: its own, and each `memoria`.
  const desatualizada =
    resultado === 'desatualizada' || campos.motivo === MOTIVO_LINHA_COPIA_DESATUALIZADA;
  const severidade =
    resultado === 'falhou'
      ? 'ERROR'
      : desatualizada || campos.naoGuardada === true || indisponivel
        ? 'WARNING'
        : 'INFO';
  const valores: Record<string, CampoLogAmazon> = {
    acao: linha.acao,
    resultado,
    codigo: campos.codigo ?? null,
    motivo: campos.motivo ?? null,
    productType: linha.productType,
    parentesco: linha.parentesco,
    bytesRecebidos: campos.bytesRecebidos ?? null,
    bytesGuardados: campos.bytesGuardados ?? null,
    naoGuardada: campos.naoGuardada ?? false,
  };
  if (campos.tipos !== undefined) valores.tipos = campos.tipos;
  registrarEventoAmazon(
    deps.logger,
    'definicao',
    severidade,
    `[amazon] ${linha.acao} ${resultado}`,
    valores,
    {
      conta: linha.conta,
      fluxo: linha.acao === 'definicao' ? FLUXO_DEFINICAO_AMAZON : FLUXO_TIPOS_AMAZON,
    },
  );
}

/**
 * The same writer, for the routes' own answers (`corpoDefinicao.ts`: a refusal before this
 * service, an answer from the read cache), so every line of this event has one shape.
 */
export const registrarLinhaDefinicaoAmazon: (
  deps: Pick<DepsDefinicaoAmazon, 'logger'>,
  linha: Linha,
  resultado: 'recusada' | 'memoria',
  campos?: CamposDaLinha,
) => void = registrar;
export type { Linha as LinhaDefinicaoAmazon, CamposDaLinha as CamposLinhaDefinicaoAmazon };

/* -------------------------------------------------------------------------- */
/*                                  the answers                               */
/* -------------------------------------------------------------------------- */

const FRASE_TIPO_DESCONHECIDO = 'A Amazon não conhece este tipo de produto.';

const FRASE_AMAZON_INDISPONIVEL: Readonly<Record<Acao, string>> = {
  definicao:
    'A Amazon não respondeu à leitura do tipo de produto (limite, falha ou tempo esgotado), e ' +
    'não há cópia recente guardada. Tente de novo.',
  busca:
    'A Amazon não respondeu à busca de tipos de produto (limite, falha ou tempo esgotado). ' +
    'Tente de novo.',
};

/**
 * Amazon answered, and refused (`amazon-definitiva`): no stored copy is served for it, and a
 * retry gets the same refusal, so this text never says "try again" or "no recent copy".
 */
const FRASE_AMAZON_RECUSOU: Readonly<Record<Acao, string>> = {
  definicao: 'A Amazon recusou a leitura deste tipo de produto. Tentar de novo não deve resolver.',
  busca: 'A Amazon recusou a busca de tipos de produto. Tentar de novo não deve resolver.',
};

const FRASE_CONTA_INDISPONIVEL =
  'A conta da Amazon não está conectada, a credencial dela não pode ser usada, ou a Amazon ' +
  'recusou a leitura (a conta pode não ter a permissão de anúncios).';

const FRASE_CHAMADAS_DESLIGADAS: Readonly<Record<Acao, string>> = {
  definicao:
    'As chamadas à Amazon estão desligadas neste backend, e não há cópia guardada recente ' +
    'deste tipo de produto.',
  busca: 'As chamadas à Amazon estão desligadas neste backend.',
};

/** An error answer: the envelope and its ONE line. */
function recusar(
  deps: DepsDefinicaoAmazon,
  linha: Linha,
  codigo: CodigoDoServico | typeof CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
  error: string,
  motivo: string | null,
): { readonly status: 404 | 503; readonly corpo: ErroDefinicaoAmazon } {
  // The shared switch code is a 503 in every route that answers it.
  const status =
    codigo === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS ? 503 : STATUS_DO_SERVICO[codigo];
  registrar(deps, linha, 'recusada', { codigo, ...(motivo === null ? {} : { motivo }) });
  return { status, corpo: { error, code: codigo, ...(motivo === null ? {} : { motivo }) } };
}

/** The `motivo` of a 500 this service does not name: neither its class nor its message is read. */
export const CLASSE_FALHA_NAO_NOMEADA = '<outro>';

/** A failure's CLASS for its line: the gRPC code, a named class, or `<outro>`. */
function classeDaFalha(err: unknown): string {
  if (isGrpcStatusError(err)) return `Firestore/${String(err.code)}`;
  if (err instanceof ConfigAmazonAusenteError || err instanceof AmazonError) return err.name;
  return CLASSE_FALHA_NAO_NOMEADA;
}

/** The ONE exit of a 500 (module header): ONE ERROR line, then the failure, sanitized. */
function falhaQueSai(deps: DepsDefinicaoAmazon, linha: Linha, err: unknown): unknown {
  registrar(deps, linha, 'falhou', { motivo: classeDaFalha(err) });
  return sanitizarFalhaDaTarefaAmazon(err);
}

/** A failure that is answered with no stored copy, or `null` for one that leaves as a 500. */
function respostaDaFalha(
  deps: DepsDefinicaoAmazon,
  linha: Linha,
  falha: FalhaDefinicao,
): { readonly status: 404 | 503; readonly corpo: ErroDefinicaoAmazon } | null {
  switch (falha.tipo) {
    case 'amazon':
      return recusar(
        deps,
        linha,
        CODIGO.AMAZON_INDISPONIVEL,
        FRASE_AMAZON_INDISPONIVEL[linha.acao],
        falha.motivo,
      );
    case 'amazon-definitiva':
      return recusar(
        deps,
        linha,
        CODIGO.AMAZON_INDISPONIVEL,
        FRASE_AMAZON_RECUSOU[linha.acao],
        falha.motivo,
      );
    case 'conta':
      return recusar(
        deps,
        linha,
        CODIGO.CONTA_INDISPONIVEL,
        FRASE_CONTA_INDISPONIVEL,
        falha.motivo,
      );
    case 'tipo-desconhecido':
      return recusar(deps, linha, CODIGO.TIPO_DESCONHECIDO, FRASE_TIPO_DESCONHECIDO, null);
    case 'chamadas-desligadas':
      return recusar(
        deps,
        linha,
        CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
        FRASE_CHAMADAS_DESLIGADAS[linha.acao],
        null,
      );
    case 'relancar':
      return null;
  }
}

/* -------------------------------------------------------------------------- */
/*                                  the context                               */
/* -------------------------------------------------------------------------- */

/** The context of one request, or the failure of its load. */
async function carregarContexto(
  db: Firestore,
  integracaoId: string,
  deps: DepsDefinicaoAmazon,
  buscar: typeof globalThis.fetch,
  fluxo: string,
): Promise<ContextoAmazon> {
  return loadAmazonContext(db, integracaoId, {
    ambiente: deps.ambiente,
    agora: deps.agora,
    logger: deps.logger,
    registro: { fluxo },
    fetch: buscar,
    ...(deps.gerarCorrelationId === undefined
      ? {}
      : { gerarCorrelationId: deps.gerarCorrelationId }),
  });
}

/* -------------------------------------------------------------------------- */
/*                                 the definition                             */
/* -------------------------------------------------------------------------- */

/** The stored copy as the ladder holds it: opened at most once, dropped when damaged. */
class CopiaGuardada {
  private aberto: ConteudoDefinicaoAmazon | null | undefined;

  constructor(public lida: CopiaLidaDefinicao | null) {}

  get doc(): DefinicaoAmazonGuardada | null {
    return this.lida?.doc ?? null;
  }

  /** Its content, or `null` (and the copy dropped) when there is none or it is damaged. */
  async abrir(): Promise<ConteudoDefinicaoAmazon | null> {
    if (this.lida === null) return null;
    this.aberto ??= await abrirConteudoDefinicao(this.lida.doc);
    if (this.aberto === null) this.lida = null;
    return this.aberto;
  }
}

function respostaDaCopia(
  doc: DefinicaoAmazonGuardada,
  conteudo: ConteudoDefinicaoAmazon,
  desatualizada: boolean,
): RespostaDefinicaoAmazon {
  return {
    productType: doc.productType,
    displayName: doc.displayName,
    parentesco: doc.parentesco,
    versao: doc.versao,
    checksum: doc.checksum,
    esquema: conteudo.esquema,
    grupos: conteudo.grupos,
    verificadoEmMs: doc.verificadoEmMs,
    desatualizada,
  };
}

/**
 * Rung 5 (module header): a copy confirmed within 30 days answers `desatualizada`; otherwise
 * the failure's own answer.
 */
async function copiaOuFalha(
  deps: DepsDefinicaoAmazon,
  linha: Linha,
  copia: CopiaGuardada,
  falha: FalhaDefinicao,
): Promise<ResultadoDefinicaoAmazon | null> {
  const curavel = falha.tipo === 'amazon' || falha.tipo === 'chamadas-desligadas';
  const doc = copia.doc;
  if (
    curavel &&
    doc !== null &&
    estadoDaCopiaDefinicao(doc.verificadoEmMs, deps.agora()) !== ESTADO_COPIA_DEFINICAO.vencida
  ) {
    const conteudo = await copia.abrir();
    if (conteudo !== null) {
      registrar(deps, linha, 'desatualizada', {
        motivo: falha.tipo === 'amazon' ? falha.motivo : 'chamadas-desligadas',
        bytesRecebidos: doc.bytesRecebidos,
        bytesGuardados: doc.bytesGuardados,
      });
      return { status: 200, corpo: respostaDaCopia(doc, conteudo, true) };
    }
  }
  return respostaDaFalha(deps, linha, falha);
}

/** What rung 4 holds once the download and the write are done. */
interface Baixado {
  readonly esquema: Record<string, unknown>;
  readonly bytes: number;
  readonly gravacao: GravacaoDefinicao;
}

/** One product type's schema for one conta and one parentage level (module header). */
export async function obterDefinicaoAmazon(
  db: Firestore,
  p: PedidoDefinicaoAmazon,
  deps: DepsDefinicaoAmazon,
): Promise<ResultadoDefinicaoAmazon> {
  exigirAutorizacao(p.autorizacao);
  const consulta = { integracaoId: p.integracaoId, tipo: p.productType, parentesco: p.parentesco };
  if (!consultaDefinicaoAmazonSchema.safeParse(consulta).success) throw foraDoContrato();
  const linha: Linha = {
    acao: 'definicao',
    conta: p.integracaoId,
    productType: p.productType,
    parentesco: p.parentesco,
  };
  try {
    return await escadaDaDefinicao(db, p, deps, linha);
  } catch (err) {
    throw falhaQueSai(deps, linha, err);
  }
}

/** The ladder (module header). What it throws leaves through {@link falhaQueSai}. */
async function escadaDaDefinicao(
  db: Firestore,
  p: PedidoDefinicaoAmazon,
  deps: DepsDefinicaoAmazon,
  linha: Linha,
): Promise<ResultadoDefinicaoAmazon> {
  const chave: ChaveDefinicaoAmazon = {
    contaId: p.integracaoId,
    productType: p.productType,
    parentesco: p.parentesco,
  };
  // Resolved ONCE: the context and the download must see the same object.
  const buscar = deps.fetch ?? globalThis.fetch;

  // ---- 1. The stored copy: fresh ⇒ answered with no context and no call. ----
  const copia = new CopiaGuardada(await lerDefinicaoGuardada(db, chave));
  const docInicial = copia.doc;

  /** The answer to `err` (a copy or an error), or `null` for a 500 (rethrown as itself). */
  const responder = (err: unknown): Promise<ResultadoDefinicaoAmazon | null> =>
    copiaOuFalha(deps, linha, copia, classificarFalhaDefinicao(err));
  if (
    docInicial !== null &&
    estadoDaCopiaDefinicao(docInicial.verificadoEmMs, deps.agora()) ===
      ESTADO_COPIA_DEFINICAO.fresca
  ) {
    const conteudo = await copia.abrir();
    if (conteudo !== null) {
      registrar(deps, linha, 'guardada', {
        bytesRecebidos: docInicial.bytesRecebidos,
        bytesGuardados: docInicial.bytesGuardados,
      });
      return { status: 200, corpo: respostaDaCopia(docInicial, conteudo, false) };
    }
  }

  // ---- 2. The context, the seller id, the stamp, the definition request. ----
  let contexto: ContextoAmazon;
  try {
    contexto = await carregarContexto(db, p.integracaoId, deps, buscar, FLUXO_DEFINICAO_AMAZON);
  } catch (err) {
    const r = await responder(err);
    if (r === null) throw err;
    return r;
  }
  const sellerId = contexto.conta.selling_partner_id;
  if (!sellingPartnerIdValido(sellerId)) {
    return recusar(
      deps,
      linha,
      CODIGO.CONTA_INDISPONIVEL,
      FRASE_CONTA_INDISPONIVEL,
      MOTIVO.contaIndisponivel,
    );
  }
  // The stamp of whatever this request stores: the clock BEFORE the request.
  const verificadoEmMs = deps.agora();
  let leitura: Awaited<ReturnType<typeof lerDefinicaoNaAmazon>>;
  try {
    leitura = await lerDefinicaoNaAmazon(contexto, {
      tipoProduto: p.productType,
      parentesco: p.parentesco,
      sellerId,
    });
  } catch (err) {
    const r = await responder(err);
    if (r === null) throw err;
    return r;
  }
  // The definition WITHOUT its pre-signed link (`clienteDefinicoes.ts`).
  const { definicao } = leitura;
  const grupos: GrupoDefinicaoAmazon[] = gruposDaDefinicao(definicao.propertyGroups);
  const versao = definicao.productTypeVersion?.version ?? null;
  const checksum = definicao.schema.checksum;

  // ---- 3. The same checksum: no download. ----
  const lidaGuardada = copia.lida;
  if (lidaGuardada !== null && lidaGuardada.doc.checksum === checksum) {
    const conteudo = await copia.abrir();
    if (conteudo !== null) {
      const gravacao = await confirmarDefinicao(db, chave, lidaGuardada, conteudo.esquema, {
        verificadoEmMs,
        versao,
        displayName: definicao.displayName,
        gruposNovos: mesmosGrupos(conteudo.grupos, grupos) ? null : grupos,
      });
      registrar(deps, linha, 'confirmada', {
        bytesRecebidos: lidaGuardada.doc.bytesRecebidos,
        bytesGuardados: gravacao.bytesGuardados,
        naoGuardada: !gravacao.guardada,
      });
      return {
        status: 200,
        corpo: {
          productType: definicao.productType,
          displayName: definicao.displayName,
          parentesco: p.parentesco,
          versao,
          checksum,
          esquema: conteudo.esquema,
          grupos,
          verificadoEmMs,
          desatualizada: false,
        },
      };
    }
  }

  // ---- 4. Another checksum, or no usable copy: download, then store. ----
  let baixado: Baixado | typeof DOWNLOADS_DEFINICAO_OCUPADOS;
  try {
    baixado = await comVagaDeDownloadDefinicao(async () => {
      const { esquema, bytes } = await leitura.baixarEsquema({ fetch: buscar });
      const gravacao = await guardarDefinicao(db, chave, {
        checksum,
        versao,
        displayName: definicao.displayName,
        conteudo: { esquema, grupos },
        bytesRecebidos: bytes,
        buscadoEmMs: deps.agora(),
        verificadoEmMs,
      });
      return { esquema, bytes, gravacao };
    });
  } catch (err) {
    const r = await responder(err);
    if (r === null) throw err;
    return r;
  }
  if (baixado === DOWNLOADS_DEFINICAO_OCUPADOS) {
    // `amazon` is always answered (a copy, or the 503), so `null` cannot come back.
    const r = await copiaOuFalha(deps, linha, copia, { tipo: 'amazon', motivo: MOTIVO.ocupado });
    if (r === null) throw new TypeError('definicoes: falha curável sem resposta.');
    return r;
  }
  registrar(deps, linha, 'baixada', {
    bytesRecebidos: baixado.bytes,
    bytesGuardados: baixado.gravacao.bytesGuardados,
    naoGuardada: !baixado.gravacao.guardada,
  });
  return {
    status: 200,
    corpo: {
      productType: definicao.productType,
      displayName: definicao.displayName,
      parentesco: p.parentesco,
      versao,
      checksum,
      esquema: baixado.esquema,
      grupos,
      verificadoEmMs,
      desatualizada: false,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                   the search                               */
/* -------------------------------------------------------------------------- */

/** The product types Amazon suggests for a text (module header, "The search"). */
export async function buscarTiposDeProdutoAmazon(
  db: Firestore,
  p: PedidoTiposAmazon,
  deps: DepsDefinicaoAmazon,
): Promise<ResultadoTiposAmazon> {
  exigirAutorizacao(p.autorizacao);
  const consulta = consultaTiposAmazonSchema.safeParse({
    integracaoId: p.integracaoId,
    busca: p.busca,
  });
  if (!consulta.success) throw foraDoContrato();
  const linha: Linha = {
    acao: 'busca',
    conta: p.integracaoId,
    productType: null,
    parentesco: null,
  };
  try {
    return await buscarNaAmazon(db, p.integracaoId, consulta.data.busca, deps, linha);
  } catch (err) {
    throw falhaQueSai(deps, linha, err);
  }
}

/** The search itself. What it throws leaves through {@link falhaQueSai}. */
async function buscarNaAmazon(
  db: Firestore,
  integracaoId: string,
  busca: string,
  deps: DepsDefinicaoAmazon,
  linha: Linha,
): Promise<ResultadoTiposAmazon> {
  const buscar = deps.fetch ?? globalThis.fetch;

  /** The 503 answering `err`, or `null` for a 500 (rethrown as itself). */
  const responder = (err: unknown): ResultadoTiposAmazon | null => {
    const falha = classificarFalhaDefinicao(err);
    // Only a definition read answers "unknown type"; nothing else is answered as a 404.
    const r = falha.tipo === 'tipo-desconhecido' ? null : respostaDaFalha(deps, linha, falha);
    return r === null ? null : { status: 503, corpo: r.corpo };
  };

  let contexto: ContextoAmazon;
  try {
    contexto = await carregarContexto(db, integracaoId, deps, buscar, FLUXO_TIPOS_AMAZON);
  } catch (err) {
    const r = responder(err);
    if (r === null) throw err;
    return r;
  }
  let resposta: Awaited<ReturnType<typeof buscarTiposNaAmazon>>;
  try {
    resposta = await buscarTiposNaAmazon(contexto, busca);
  } catch (err) {
    const r = responder(err);
    if (r === null) throw err;
    return r;
  }
  const tipos = resposta.productTypes.map((t) => ({
    productType: t.name,
    nome: t.displayName !== null && t.displayName.trim() !== '' ? t.displayName : t.name,
  }));
  registrar(deps, linha, 'baixada', { tipos: tipos.length });
  return { status: 200, corpo: { tipos } };
}

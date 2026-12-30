/**
 * The body of `POST /api/marketplace/amazon/anuncios-ao-vivo` (master plan step 11): what Amazon
 * has NOW for 1 to 20 SKUs of one conta, for the listing editor. The route checks the caller
 * FIRST, binds the deps and answers what this module returns. The answer's fields, codes and
 * reasons are the contract's (`packages/schemas/src/anunciosAoVivoAmazon.ts`); what one listing
 * says is `listings/anuncioAoVivo.ts`'s; the calls and their pace, `listings/leituraLoteListings.ts`'s.
 *
 * ⚠️ A SKU nobody could read is `nao-lido`, with why. Never `ausente`: the editor would open a
 * live listing as if it were new.
 *
 * ## The order, after the route's permission check
 *
 * 1. The strict body ({@link MAX_CORPO_AO_VIVO_BYTES}) ⇒ 400 `CORPO_INVALIDO`, field paths.
 * 2. The editor switch, exactly `on` ⇒ else 503 `EDITOR_DESLIGADO`.
 * 3. A place, then the turn (`vezAoVivo.ts`: one read at a time) ⇒ else 503
 *    `AMAZON_INDISPONIVEL`, `ocupado`. Up to here, ZERO Firestore reads and ZERO calls. A client
 *    that goes away while it waits leaves the line; that answer reaches nobody.
 * 4. The clock of the read, {@link PRAZO_LEITURA_AO_VIVO_MS} from the turn, then the context: the
 *    read switch, the conta, its credential ⇒ the coded 503s.
 * 5. The conta's seller id. It is the context's, cached for up to 15 min: for that long after a
 *    conta is authorized again for ANOTHER seller, `ausente` may speak of the old one. No write
 *    follows this answer, and the send reads the listing again.
 * 6. The batched read, into this module's own map.
 * 7. One row per SKU, in the order asked ⇒ 200.
 *
 * ## A read that stops early
 *
 * A failed call, or the deadline: with at least one SKU read (`listado`, `incompleto` or
 * `ausente`) the answer is a 200. A SKU already decided keeps its own row; an undecided one is
 * `sem-caminho` when no call can carry it, else `nao-lido` with the reason of the stop. With none
 * read, the coded 503 of that reason. A read that FINISHED is a 200 whatever its rows.
 *
 * The class ladder is the shared one (`classificarFalhaDeLeituraAmazon`). What it does not name (a
 * Firestore failure, the LWA pair missing from the deploy, a bug of the read) is never hidden in a
 * row, also when some rows were read: ONE ERROR line, then it leaves sanitized, as a 500.
 *
 * ## The worst case
 *
 * 20 s of wait + 45 s in which a call may start + one call under the forced-refresh-once rule,
 * under App Hosting's 300 s (`prazos.test.ts`). It does not depend on the other requests.
 *
 * ## Logs
 *
 * ONE `evento: 'anuncios-ao-vivo'` line per answer, `fase: 'resposta'` (the read's own search
 * lines are `fase: 'busca'`): `resultado` (`lida`: the read finished; `parcial`: a 200 after a
 * read that stopped; `recusada`; `abandonada`: the client went away before its turn; `falhou`),
 * the code, the reason, the counts, the wait and the duration. NEVER a SKU, a title, a value or
 * the seller id. ERROR for `falhou`; WARNING for `parcial`, and for a refusal because Amazon or
 * the conta is unavailable; INFO otherwise.
 *
 * This module writes nothing. The context may store a refreshed token, and close the aviso of a
 * refused secret, as in every route that calls Amazon.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import {
  AmazonError,
  skuBuscavelAmazon,
  skuTemCaminhoAmazon,
} from '@delfrance/integrations-amazon-sp-api';
import {
  type AnuncioAoVivoAmazonEnviado,
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON as CODIGO,
  type CodigoErroAnunciosAoVivoAmazon,
  type CorpoAnunciosAoVivoAmazon,
  ESTADO_ANUNCIO_AO_VIVO_AMAZON as ESTADO,
  type ErroAnunciosAoVivoAmazon,
  MOTIVO_ANUNCIOS_AO_VIVO_AMAZON as MOTIVO,
  type MotivoAnunciosAoVivoAmazon,
  type RespostaAnunciosAoVivoAmazonEnviada,
  corpoAnunciosAoVivoAmazonSchema,
  sellingPartnerIdValido,
} from '@delfrance/schemas';

import { loadAmazonContext } from '../core/contexto';
import { lerCorpoEstrito } from '../core/corpoEstrito';
import { ConfigAmazonAusenteError } from '../core/erros';
import { type CampoLogAmazon, type LoggerAmazon, registrarEventoAmazon } from '../core/log';
import { lerEditorDeAnunciosAmazon } from '../core/valvulas';
import type { AmbienteAmazon } from '../env';
import {
  DADOS_ANUNCIO_AO_VIVO_AMAZON,
  lerAnuncioAoVivoAmazon,
  semDadosAoVivoAmazon,
} from '../listings/anuncioAoVivo';
import {
  type ChamadasLeituraLoteListingsAmazon,
  DESFECHO_LEITURA_LOTE_LISTINGS_AMAZON,
  DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON,
  FLUXO_ANUNCIOS_AO_VIVO_AMAZON as FLUXO,
  type LeituraSkuListingsAmazon,
  lerListingsEmLoteAmazon,
} from '../listings/leituraLoteListings';
import { sanitizarFalhaDaTarefaAmazon } from '../notificacoes/notificacao';
import {
  FALHA_LEITURA_AMAZON,
  type FalhaLeituraAmazon,
  classificarFalhaDeLeituraAmazon,
} from '../pedidos/falhaLeituraAmazon';
import { VEZ_AO_VIVO_OCUPADA, comVezAoVivo } from './vezAoVivo';

/* -------------------------------------------------------------------------- */
/*                                  contract                                  */
/* -------------------------------------------------------------------------- */

/** The largest body read: 16 KiB, above 20 SKUs of 80 units with every one escaped. */
export const MAX_CORPO_AO_VIVO_BYTES = 16 * 1024;

/** How long after its turn a request may still START a call, in ms. */
export const PRAZO_LEITURA_AO_VIVO_MS = 45_000;

/** The `fase` of an answer's line. */
export const FASE_RESPOSTA_AO_VIVO = 'resposta';

export interface DepsAnunciosAoVivoAmazon {
  readonly ambiente: AmbienteAmazon;
  /** Resolved LAZILY: a request refused before its turn never builds the handle. */
  readonly db: () => Firestore;
  /** Now, in MILLISECONDS. Read per decision, never captured. */
  readonly agora: () => number;
  /** A sleep of `ms` milliseconds: the pace between two calls. */
  readonly esperar: (ms: number) => Promise<void>;
  /** A sleep of `ms` milliseconds, which never rejects: the limit of the wait for the turn. */
  readonly esperarVez: (ms: number) => Promise<void>;
  readonly logger: LoggerAmazon;
  /** Test seams, forwarded to the context as they are. */
  readonly fetch?: typeof globalThis.fetch;
  readonly gerarCorrelationId?: () => string;
}

export type ResultadoAnunciosAoVivoAmazon =
  | { readonly status: 200; readonly corpo: RespostaAnunciosAoVivoAmazonEnviada }
  | { readonly status: 400 | 503; readonly corpo: ErroAnunciosAoVivoAmazon };

/** One status per code. */
export const STATUS_DO_CODIGO_AO_VIVO_AMAZON = {
  AMAZON_AO_VIVO_CORPO_INVALIDO: 400,
  AMAZON_AO_VIVO_EDITOR_DESLIGADO: 503,
  AMAZON_AO_VIVO_AMAZON_INDISPONIVEL: 503,
  AMAZON_AO_VIVO_CONTA_INDISPONIVEL: 503,
} as const satisfies Record<CodigoErroAnunciosAoVivoAmazon, 400 | 503>;

/* -------------------------------------------------------------------------- */
/*                         why a read stopped, or never ran                   */
/* -------------------------------------------------------------------------- */

/** A stop: the code and the text of its 503. Its `motivo` is the key it is kept under. */
interface Parada {
  readonly codigo: typeof CODIGO.AMAZON_INDISPONIVEL | typeof CODIGO.CONTA_INDISPONIVEL;
  readonly frase: string;
}

const NAO_RESPONDEU: Parada = {
  codigo: CODIGO.AMAZON_INDISPONIVEL,
  frase:
    'A Amazon não respondeu à leitura dos anúncios (limite, falha ou tempo esgotado). Tente de ' +
    'novo.',
};

const RECUSOU: Parada = {
  codigo: CODIGO.AMAZON_INDISPONIVEL,
  frase:
    'A Amazon recusou a leitura destes anúncios, ou respondeu algo que o ERP não entende. ' +
    'Tentar de novo não deve resolver.',
};

const CONTA_INDISPONIVEL: Parada = {
  codigo: CODIGO.CONTA_INDISPONIVEL,
  frase:
    'A conta da Amazon não está conectada, a credencial dela não pode ser usada, ou a Amazon ' +
    'recusou a leitura (a conta pode não ter a permissão de anúncios).',
};

/** The reasons of a stop: every one but the two that are about a SKU. */
type MotivoDaParada = Exclude<
  MotivoAnunciosAoVivoAmazon,
  typeof MOTIVO.semCaminho | typeof MOTIVO.naoConfirmado
>;

const PARADAS: Readonly<Record<MotivoDaParada, Parada>> = {
  limite: NAO_RESPONDEU,
  transitorio: NAO_RESPONDEU,
  prazo: NAO_RESPONDEU,
  http: RECUSOU,
  'resposta-ilegivel': RECUSOU,
  ocupado: {
    codigo: CODIGO.AMAZON_INDISPONIVEL,
    frase:
      'Há outras leituras de anúncios da Amazon na fila. Nada foi lido. Tente de novo em ' +
      'instantes.',
  },
  'conta-indisponivel': CONTA_INDISPONIVEL,
  'conta-inativa': CONTA_INDISPONIVEL,
  'auth-lwa': CONTA_INDISPONIVEL,
  'auth-sp-api': CONTA_INDISPONIVEL,
};

/** The shared ladder's tokens as this route's reasons; the other two are answered apart. */
const MOTIVO_DA_FALHA: Readonly<
  Record<
    Exclude<
      FalhaLeituraAmazon,
      typeof FALHA_LEITURA_AMAZON.relancar | typeof FALHA_LEITURA_AMAZON.chamadasDesligadas
    >,
    MotivoDaParada
  >
> = {
  pausa: MOTIVO.limite,
  transitorio: MOTIVO.transitorio,
  'nao-encontrado': MOTIVO.http,
  'http-definitivo': MOTIVO.http,
  esquema: MOTIVO.respostaIlegivel,
  ilegivel: MOTIVO.respostaIlegivel,
  'auth-lwa': MOTIVO.authLwa,
  'auth-sp-api': MOTIVO.authSpApi,
  'conta-inativa': MOTIVO.contaInativa,
  'conta-indisponivel': MOTIVO.contaIndisponivel,
};

const FRASE_CORPO_INVALIDO =
  'Pedido inválido: envie a conta e de 1 a 20 SKUs diferentes. Nada foi lido.';

const FRASE_EDITOR_DESLIGADO =
  'O editor de anúncios da Amazon está desligado neste backend. Nada foi lido nem pedido à ' +
  'Amazon.';

const FRASE_CHAMADAS_DESLIGADAS =
  'As chamadas à Amazon estão desligadas neste backend. Nada foi lido.';

/* -------------------------------------------------------------------------- */
/*                                  the line                                  */
/* -------------------------------------------------------------------------- */

type ResultadoDaLinha = 'lida' | 'parcial' | 'recusada' | 'abandonada' | 'falhou';

/** What the line knows of the request so far. */
interface Linha {
  readonly inicioMs: number;
  conta: string | null;
  pedidos: number | null;
  esperaMs: number | null;
}

interface CamposDaLinha {
  readonly codigo?: string;
  readonly motivo?: string;
  readonly anuncios?: readonly AnuncioAoVivoAmazonEnviado[];
  readonly chamadas?: ChamadasLeituraLoteListingsAmazon | null;
}

/** The ONE line of an answer (module header, "Logs"). */
function registrar(
  deps: DepsAnunciosAoVivoAmazon,
  linha: Linha,
  resultado: ResultadoDaLinha,
  { codigo, motivo, anuncios, chamadas }: CamposDaLinha,
): void {
  const indisponivel =
    resultado === 'recusada' &&
    (codigo === CODIGO.AMAZON_INDISPONIVEL || codigo === CODIGO.CONTA_INDISPONIVEL);
  const severidade =
    resultado === 'falhou' ? 'ERROR' : resultado === 'parcial' || indisponivel ? 'WARNING' : 'INFO';
  const contar = (estado: string): CampoLogAmazon =>
    anuncios === undefined ? null : anuncios.filter((a) => a.estado === estado).length;
  registrarEventoAmazon(
    deps.logger,
    FLUXO,
    severidade,
    `[amazon] anuncios-ao-vivo ${resultado}`,
    {
      fase: FASE_RESPOSTA_AO_VIVO,
      resultado,
      codigo: codigo ?? null,
      motivo: motivo ?? null,
      pedidos: linha.pedidos,
      listados: contar(ESTADO.listado),
      incompletos: contar(ESTADO.incompleto),
      ausentes: contar(ESTADO.ausente),
      naoLidos: contar(ESTADO.naoLido),
      buscas: chamadas?.buscas ?? null,
      rebuscas: chamadas?.rebuscas ?? null,
      gets: chamadas?.gets ?? null,
      esperaMs: linha.esperaMs,
      duracaoMs: deps.agora() - linha.inicioMs,
    },
    { conta: linha.conta, fluxo: FLUXO },
  );
}

/** An error answer: its line, then the envelope. */
function recusar(
  deps: DepsAnunciosAoVivoAmazon,
  linha: Linha,
  code: CodigoErroAnunciosAoVivoAmazon | typeof CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
  error: string,
  extra: { readonly motivo?: MotivoDaParada; readonly issues?: string[] } = {},
  resultado: 'recusada' | 'abandonada' = 'recusada',
): ResultadoAnunciosAoVivoAmazon {
  registrar(deps, linha, resultado, {
    codigo: code,
    ...(extra.motivo === undefined ? {} : { motivo: extra.motivo }),
  });
  // The shared switch code is a 503 in every route that answers it.
  const status =
    code === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS ? 503 : STATUS_DO_CODIGO_AO_VIVO_AMAZON[code];
  return { status, corpo: { error, code, ...extra } };
}

/** The 503 of a stop with nothing read. */
function parar(
  deps: DepsAnunciosAoVivoAmazon,
  linha: Linha,
  motivo: MotivoDaParada,
  resultado?: 'recusada' | 'abandonada',
): ResultadoAnunciosAoVivoAmazon {
  const { codigo, frase } = PARADAS[motivo];
  return recusar(deps, linha, codigo, frase, { motivo }, resultado);
}

/** A 500's class for its line: the gRPC code, a named class, or `<outro>`. Never its message. */
function classeDaFalha(err: unknown): string {
  if (isGrpcStatusError(err)) return `Firestore/${String(err.code)}`;
  if (err instanceof ConfigAmazonAusenteError || err instanceof AmazonError) return err.name;
  return '<outro>';
}

/* -------------------------------------------------------------------------- */
/*                                  the rows                                  */
/* -------------------------------------------------------------------------- */

function linhaNaoLida(sku: string, motivo: MotivoAnunciosAoVivoAmazon): AnuncioAoVivoAmazonEnviado {
  return { sku, estado: ESTADO.naoLido, motivo, ...semDadosAoVivoAmazon() };
}

/**
 * One SKU's row. `motivo` is the reason of the stop, for a SKU the read did not decide. A read
 * that finished decides every SKU (its contract), so there it is only a safe answer.
 */
function linhaDoSku(
  sku: string,
  decidido: LeituraSkuListingsAmazon | undefined,
  motivo: MotivoAnunciosAoVivoAmazon,
): AnuncioAoVivoAmazonEnviado {
  if (decidido === undefined) {
    const temChamada = skuBuscavelAmazon(sku) || skuTemCaminhoAmazon(sku);
    return linhaNaoLida(sku, temChamada ? motivo : MOTIVO.semCaminho);
  }
  switch (decidido.tipo) {
    case DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.lido:
      return { sku, motivo: null, ...lerAnuncioAoVivoAmazon(decidido.leitura) };
    case DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.semCaminho:
      return linhaNaoLida(sku, MOTIVO.semCaminho);
    case DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.naoConfirmado:
      return linhaNaoLida(sku, MOTIVO.naoConfirmado);
  }
}

/* -------------------------------------------------------------------------- */
/*                                  the read                                  */
/* -------------------------------------------------------------------------- */

/** Steps 4 to 7, with the turn in hand. */
async function lerComAVez(
  deps: DepsAnunciosAoVivoAmazon,
  linha: Linha,
  { integracaoId, skus }: CorpoAnunciosAoVivoAmazon,
): Promise<ResultadoAnunciosAoVivoAmazon> {
  const prazoMs = deps.agora() + PRAZO_LEITURA_AO_VIVO_MS;
  /** Filled by the read as each SKU is decided: what is left when a later call fails. */
  const decididos = new Map<string, LeituraSkuListingsAmazon>();
  let lidoEmMs = deps.agora();
  let chamadas: ChamadasLeituraLoteListingsAmazon | null = null;
  let parada: MotivoDaParada | null = null;

  try {
    const contexto = await loadAmazonContext(deps.db(), integracaoId, {
      ambiente: deps.ambiente,
      agora: deps.agora,
      logger: deps.logger,
      registro: { fluxo: FLUXO },
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      ...(deps.gerarCorrelationId === undefined
        ? {}
        : { gerarCorrelationId: deps.gerarCorrelationId }),
    });
    const sellerId = contexto.conta.selling_partner_id;
    if (!sellingPartnerIdValido(sellerId)) return parar(deps, linha, MOTIVO.contaIndisponivel);
    lidoEmMs = deps.agora();
    const leitura = await lerListingsEmLoteAmazon(
      { contexto, logger: deps.logger, agora: deps.agora, sellerId, esperar: deps.esperar },
      skus,
      { fluxo: FLUXO, incluir: DADOS_ANUNCIO_AO_VIVO_AMAZON, prazoMs, maxGets: null, decididos },
    );
    chamadas = leitura.chamadas;
    if (leitura.tipo === DESFECHO_LEITURA_LOTE_LISTINGS_AMAZON.prazo) parada = MOTIVO.prazo;
  } catch (err) {
    const falha = classificarFalhaDeLeituraAmazon(err);
    if (falha === FALHA_LEITURA_AMAZON.relancar) {
      registrar(deps, linha, 'falhou', { motivo: classeDaFalha(err) });
      throw sanitizarFalhaDaTarefaAmazon(err);
    }
    if (falha === FALHA_LEITURA_AMAZON.chamadasDesligadas) {
      // Only the context's load says so: nothing was read.
      return recusar(
        deps,
        linha,
        CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
        FRASE_CHAMADAS_DESLIGADAS,
      );
    }
    parada = MOTIVO_DA_FALHA[falha];
  }

  const algumLido = [...decididos.values()].some(
    (d) => d.tipo === DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.lido,
  );
  if (parada !== null && !algumLido) return parar(deps, linha, parada);

  const anuncios = skus.map((sku) =>
    linhaDoSku(sku, decididos.get(sku), parada ?? MOTIVO.naoConfirmado),
  );
  registrar(deps, linha, parada === null ? 'lida' : 'parcial', {
    anuncios,
    chamadas,
    ...(parada === null ? {} : { motivo: parada }),
  });
  return { status: 200, corpo: { lidoEmMs, anuncios } };
}

/**
 * The route's answer (module header). It throws only what must be a 500, after its one line; a
 * body whose stream breaks (the client went away) throws with none.
 */
export async function responderAnunciosAoVivoAmazon(
  req: Request,
  deps: DepsAnunciosAoVivoAmazon,
): Promise<ResultadoAnunciosAoVivoAmazon> {
  const linha: Linha = { inicioMs: deps.agora(), conta: null, pedidos: null, esperaMs: null };

  // ---- 1. the strict body. ----
  const lido = await lerCorpoEstrito(req, corpoAnunciosAoVivoAmazonSchema, MAX_CORPO_AO_VIVO_BYTES);
  if (!lido.ok) {
    return recusar(deps, linha, CODIGO.CORPO_INVALIDO, FRASE_CORPO_INVALIDO, {
      issues: lido.issues,
    });
  }
  linha.conta = lido.corpo.integracaoId;
  linha.pedidos = lido.corpo.skus.length;

  // ---- 2. the editor switch. ----
  if (!lerEditorDeAnunciosAmazon(deps.ambiente)) {
    return recusar(deps, linha, CODIGO.EDITOR_DESLIGADO, FRASE_EDITOR_DESLIGADO);
  }

  // ---- 3. a place, then the turn; 4 to 7 with it in hand. ----
  const chegadaMs = deps.agora();
  const r = await comVezAoVivo(deps.esperarVez, req.signal, () => {
    linha.esperaMs = deps.agora() - chegadaMs;
    return lerComAVez(deps, linha, lido.corpo);
  });
  if (r !== VEZ_AO_VIVO_OCUPADA) return r;
  linha.esperaMs = deps.agora() - chegadaMs;
  return parar(deps, linha, MOTIVO.ocupado, req.signal.aborted ? 'abandonada' : 'recusada');
}

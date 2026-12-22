/**
 * The body of the listing editor's two read routes (master plan step 10, PR 10-c2):
 * `GET /api/marketplace/amazon/definicao-produto?integracaoId&tipo&parentesco` (one product
 * type's schema) and `GET /api/marketplace/amazon/tipos-de-produto?integracaoId&busca` (the
 * product types Amazon suggests for a text). The route files check the caller FIRST (BOTH
 * `PERM.produto.read` and `PERM.integracao.read`: a stored schema holds the seller's own
 * values), bind the deps and answer what this module returns. The work is the service's
 * (`obterDefinicao.ts`).
 *
 * ## The order, in both, after the route's permission check
 *
 * 1. The query, STRICTLY (`consultaDefinicaoAmazonSchema`, `consultaTiposAmazonSchema`): an
 *    unknown key, a key given twice, a missing key or a value outside its rule ⇒ 400
 *    `AMAZON_DEFINICAO_CONSULTA_INVALIDA` with the field PATHS, never a value. An unknown key
 *    is named only when it reads as a key name ({@link NOME_DE_CHAVE_RECUSADA}); any other is
 *    {@link CHAVE_SEM_NOME}, so a piece of a search text a client did not encode (`&` in the
 *    text) never comes back. Nothing is read. The service refuses such a request with a
 *    `TypeError` (a 500), so it is answered here.
 * 2. The editor switch, through `autorizarPeloEditor` only. Off ⇒ 503
 *    `AMAZON_DEFINICAO_EDITOR_DESLIGADO`, with ZERO Firestore operations and ZERO fetches.
 * 3. The service. The read switch (`AMAZON_CHAMADAS`) is NOT read here: the context loader
 *    reads it right before the first call, so a fresh stored schema still answers with calls
 *    off.
 *
 * ## Memory (definition route only)
 *
 * An App Hosting instance has 512 MiB for up to 80 requests, and the same instance receives
 * the order pushes. One schema can be several MiB once parsed. So, per instance:
 *
 * - at most {@link MAX_DEFINICOES_EM_MEMORIA} answers are BUILT at once: service calls in
 *   flight, one per key. A request for another key past that answers 503
 *   `AMAZON_DEFINICAO_AMAZON_INDISPONIVEL`, motivo `ocupado`, with nothing read; the editor
 *   asks again. A request EQUAL to one in flight joins it (one service call, so one download)
 *   through this module's own map of the builds in flight. The join never depends on the
 *   cache below: its LRU counts entries still in flight, and can evict one;
 * - at most {@link MAX_DEFINICOES_EM_MEMORIA} FRESH 200s are kept (`createReadCache`, key
 *   (conta, product type, parentage)), for `READ_CACHE_TTL.volatile` (60 s) and never past
 *   the stored copy's own 24 h (`isFresh`, the ladder's `estadoDaCopiaDefinicao`): memory never
 *   serves, as fresh, a copy the service would now call old. A `desatualizada` 200, a 404 or a
 *   503 is shared by the requests already waiting, then dropped (`isNegative` with
 *   `negativeTtlMs: 0`). A rejection (a 500) is never kept;
 * - the kept answer is SHARED by reference. Nothing here or in the route changes or copies
 *   it. Each request still serializes its own answer (`respostaJson`): the cache saves the
 *   read, the inflate and the parse, not the serialization, so N requests for one kept schema
 *   hold N serialized copies until each is sent;
 * - the editor switch is read BEFORE the cache, so switching it off closes kept answers too.
 *
 * With `DATA_READ_CACHE_DISABLED=1` nothing is kept; builds are still joined and capped.
 *
 * Why caching is safe here (the `firestore-read-cache` skill): the value is not a
 * transactional read, nothing writes it back, and it holds no credential. The service's own
 * write (the stored copy) belongs to the call that built the kept answer, so there is nothing
 * to invalidate.
 *
 * The search is NOT cached: each press of the button is one search.
 *
 * ## Logs
 *
 * ONE `evento: 'definicao'` line per answer. The service writes the line of every answer it
 * builds. This module writes, through the same writer:
 *
 * - `recusada` for the 400, the switch's 503 and the full instance's `ocupado` 503: the code
 *   (and `ocupado`) only, no value of the query, and no conta on the 400;
 * - `memoria` for an answer given without calling the service: a hit, or a request that
 *   joined a build in flight. It carries the shared answer's code and motivo, or the motivo
 *   `desatualizada` for a shared stale 200, and takes that answer's severity (WARNING for a
 *   stale 200, or for Amazon or the conta unavailable; INFO otherwise). It never repeats
 *   `naoGuardada` or a byte count: those belong to the build, logged once.
 *
 * A request that joined a REJECTION writes no line of its own: the build's one ERROR line is
 * that failure's line.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { ZodError } from 'zod';
import { READ_CACHE_TTL, cacheKeyOf, createReadCache } from '@delfrance/data/admin/cache';
import {
  CODIGO_ERRO_DEFINICAO_AMAZON as CODIGO,
  type ErroDefinicaoAmazon,
  MOTIVO_ERRO_DEFINICAO_AMAZON as MOTIVO,
  type ParentescoDefinicaoAmazon,
  consultaDefinicaoAmazonSchema,
  consultaTiposAmazonSchema,
} from '@delfrance/schemas';

import { ESTADO_COPIA_DEFINICAO, estadoDaCopiaDefinicao } from './decisaoDefinicao';
import {
  type CamposLinhaDefinicaoAmazon,
  type DepsDefinicaoAmazon,
  type LinhaDefinicaoAmazon,
  MOTIVO_LINHA_COPIA_DESATUALIZADA,
  type ResultadoDefinicaoAmazon,
  type ResultadoTiposAmazon,
  STATUS_DO_CODIGO_DEFINICAO_AMAZON,
  autorizarPeloEditor,
  buscarTiposDeProdutoAmazon,
  obterDefinicaoAmazon,
  registrarLinhaDefinicaoAmazon,
} from './obterDefinicao';

/** What both routes need: the service's deps, and the database handle. */
export interface DepsRotaDefinicaoAmazon extends DepsDefinicaoAmazon {
  /**
   * Resolved LAZILY, only by a request that calls the service: a refusal, a full instance, a
   * hit and a join never build the handle.
   */
  readonly db: () => Firestore;
}

/** A refusal this module answers itself, before the service. */
interface RecusaDaRota {
  readonly status: 400 | 404 | 503;
  readonly corpo: ErroDefinicaoAmazon;
}

export type ResultadoRotaDefinicaoAmazon = ResultadoDefinicaoAmazon | RecusaDaRota;
export type ResultadoRotaTiposAmazon = ResultadoTiposAmazon | RecusaDaRota;

/* -------------------------------------------------------------------------- */
/*                                 the query                                  */
/* -------------------------------------------------------------------------- */

/**
 * The query as an object. A key given twice becomes a list, which the strict schema refuses.
 * `Object.fromEntries` defines each key as an own property, so even `__proto__` is a key the
 * schema sees (and refuses), never a prototype.
 */
function consultaDaUrl(req: Request): Record<string, unknown> {
  const parametros = new URL(req.url).searchParams;
  return Object.fromEntries(
    [...new Set(parametros.keys())].map((chave) => {
      const valores = parametros.getAll(chave);
      return [chave, valores.length === 1 ? valores[0] : valores];
    }),
  );
}

/** An unknown key the 400 may name: ASCII letters and `_`, 1 to 32 of them. */
export const NOME_DE_CHAVE_RECUSADA = /^[A-Za-z_]{1,32}$/;

/** What the 400 names in place of any other unknown key (module header, step 1). */
export const CHAVE_SEM_NOME = '<chave>';

/** The field PATHS a refusal names (an unknown KEY is a path too), sorted. Never a value. */
function caminhosDosProblemas(err: ZodError): string[] {
  const caminhos = new Set<string>();
  for (const issue of err.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const chave of issue.keys) {
        caminhos.add(NOME_DE_CHAVE_RECUSADA.test(chave) ? chave : CHAVE_SEM_NOME);
      }
    } else {
      caminhos.add(issue.path.map(String).join('.'));
    }
  }
  return [...caminhos].sort();
}

const FRASE_CONSULTA_DEFINICAO =
  'Consulta inválida: envie apenas ?integracaoId=<id da conta da Amazon no ERP>' +
  '&tipo=<tipo de produto da Amazon, em maiúsculas>&parentesco=<NONE, PARENT ou CHILD>, ' +
  'cada um uma vez. Nada foi lido.';

// "caracteres" is the person's word for the bound, which the schema counts in UTF-16 units
// (the same for every letter of Portuguese; an emoji counts two).
const FRASE_CONSULTA_TIPOS =
  'Consulta inválida: envie apenas ?integracaoId=<id da conta da Amazon no ERP>' +
  '&busca=<texto de 2 a 200 caracteres>, cada um uma vez. Nada foi lido.';

const FRASE_EDITOR_DESLIGADO =
  'O editor de anúncios da Amazon está desligado neste backend. Nada foi lido nem pedido à ' +
  'Amazon.';

const FRASE_INSTANCIA_OCUPADA =
  'Este backend já está montando outras definições de tipo de produto. Nada foi lido nem ' +
  'pedido à Amazon. Tente de novo em instantes.';

/** Step 1's 400: its line (no conta: the query was not read), then the envelope. */
function consultaInvalida(
  deps: DepsRotaDefinicaoAmazon,
  acao: LinhaDefinicaoAmazon['acao'],
  err: ZodError,
): RecusaDaRota {
  const codigo = CODIGO.CONSULTA_INVALIDA;
  registrarLinhaDefinicaoAmazon(
    deps,
    { acao, conta: null, productType: null, parentesco: null },
    'recusada',
    { codigo },
  );
  return {
    status: STATUS_DO_CODIGO_DEFINICAO_AMAZON[codigo],
    corpo: {
      error: acao === 'definicao' ? FRASE_CONSULTA_DEFINICAO : FRASE_CONSULTA_TIPOS,
      code: codigo,
      issues: caminhosDosProblemas(err),
    },
  };
}

/** Step 2's 503: its line, then the envelope. Nothing was read. */
function editorDesligado(deps: DepsRotaDefinicaoAmazon, linha: LinhaDefinicaoAmazon): RecusaDaRota {
  const codigo = CODIGO.EDITOR_DESLIGADO;
  registrarLinhaDefinicaoAmazon(deps, linha, 'recusada', { codigo });
  return {
    status: STATUS_DO_CODIGO_DEFINICAO_AMAZON[codigo],
    corpo: { error: FRASE_EDITOR_DESLIGADO, code: codigo },
  };
}

/* -------------------------------------------------------------------------- */
/*                                  memory                                    */
/* -------------------------------------------------------------------------- */

/** How many answers one instance builds at once, and how many fresh ones it keeps (module header). */
export const MAX_DEFINICOES_EM_MEMORIA = 4;

/** The cache key: every value the service's answer depends on. */
type ChaveDefinicao = readonly [conta: string, tipo: string, parentesco: ParentescoDefinicaoAmazon];

/** The builds in flight, by encoded key: the join and the cap (module header, "Memory"). */
const construcoesEmCurso = new Map<string, Promise<ResultadoRotaDefinicaoAmazon>>();

/** A kept answer is still fresh: its stored copy is younger than 24 h NOW (module header). */
function aindaFresca(r: ResultadoRotaDefinicaoAmazon): boolean {
  return (
    r.status === 200 &&
    estadoDaCopiaDefinicao(r.corpo.verificadoEmMs, Date.now()) === ESTADO_COPIA_DEFINICAO.fresca
  );
}

const cacheDefinicoes = createReadCache<ChaveDefinicao, ResultadoRotaDefinicaoAmazon>({
  name: 'amazon:definicao-produto',
  ttlMs: READ_CACHE_TTL.volatile,
  maxEntries: MAX_DEFINICOES_EM_MEMORIA,
  // Only a fresh 200 is kept; everything else is shared in flight, then dropped.
  isNegative: (r) => r.status !== 200 || r.corpo.desatualizada,
  negativeTtlMs: 0,
  isFresh: aindaFresca,
  // Read per call, so a test that moves `Date.now` moves the TTL too.
  now: () => Date.now(),
  // The built-in sampler writes through `console.warn`, outside the app's one logger.
  sampleEvery: 0,
});

/** The full instance's 503 (module header, "Memory"). Nothing was read. */
function instanciaOcupada(): RecusaDaRota {
  const codigo = CODIGO.AMAZON_INDISPONIVEL;
  return {
    status: STATUS_DO_CODIGO_DEFINICAO_AMAZON[codigo],
    corpo: { error: FRASE_INSTANCIA_OCUPADA, code: codigo, motivo: MOTIVO.ocupado },
  };
}

/** The code and motivo a line names for a shared or refused answer (module header, "Logs"). */
function camposDaResposta(r: ResultadoRotaDefinicaoAmazon): CamposLinhaDefinicaoAmazon {
  if (r.status === 200) {
    return r.corpo.desatualizada ? { motivo: MOTIVO_LINHA_COPIA_DESATUALIZADA } : {};
  }
  const { code, motivo } = r.corpo;
  return typeof motivo === 'string' ? { codigo: code, motivo } : { codigo: code };
}

/* -------------------------------------------------------------------------- */
/*                                 the routes                                 */
/* -------------------------------------------------------------------------- */

/**
 * `GET definicao-produto` (module header). Throws what the service throws, or the Admin
 * handle's own failure (a 500; only the first writes a line).
 */
export async function responderDefinicaoAmazon(
  req: Request,
  deps: DepsRotaDefinicaoAmazon,
): Promise<ResultadoRotaDefinicaoAmazon> {
  // ---- 1. the query, strictly. ----
  const consulta = consultaDefinicaoAmazonSchema.safeParse(consultaDaUrl(req));
  if (!consulta.success) return consultaInvalida(deps, 'definicao', consulta.error);
  const { integracaoId, tipo, parentesco } = consulta.data;
  const linha: LinhaDefinicaoAmazon = {
    acao: 'definicao',
    conta: integracaoId,
    productType: tipo,
    parentesco,
  };

  // ---- 2. the editor switch: nothing read before it answers, the cache included. ----
  const autorizacao = autorizarPeloEditor(deps.ambiente);
  if (autorizacao === null) return editorDesligado(deps, linha);

  // ---- 3. the service, through the cache and the builds in flight. ----
  const chave: ChaveDefinicao = [integracaoId, tipo, parentesco];
  // An object, so the loader's assignment is seen after the `await`.
  const pedido: { origem: 'memoria' | 'servico' | 'ocupado' } = { origem: 'memoria' };
  const r = await cacheDefinicoes.get(chave, () => {
    const codificada = cacheKeyOf(chave);
    const emCurso = construcoesEmCurso.get(codificada);
    if (emCurso !== undefined) return emCurso;
    if (construcoesEmCurso.size >= MAX_DEFINICOES_EM_MEMORIA) {
      pedido.origem = 'ocupado';
      return Promise.resolve(instanciaOcupada());
    }
    pedido.origem = 'servico';
    // `async`: a synchronous throw (the handle) leaves as a rejection, never kept.
    const construir = async (): Promise<ResultadoRotaDefinicaoAmazon> =>
      obterDefinicaoAmazon(
        deps.db(),
        { integracaoId, productType: tipo, parentesco, autorizacao },
        deps,
      );
    const construcao = construir().finally(() => construcoesEmCurso.delete(codificada));
    construcoesEmCurso.set(codificada, construcao);
    return construcao;
  });
  if (pedido.origem === 'ocupado') {
    registrarLinhaDefinicaoAmazon(deps, linha, 'recusada', camposDaResposta(r));
  } else if (pedido.origem === 'memoria') {
    registrarLinhaDefinicaoAmazon(deps, linha, 'memoria', camposDaResposta(r));
  }
  return r;
}

/**
 * `GET tipos-de-produto` (module header). Throws what the service throws, or the Admin
 * handle's own failure (a 500; only the first writes a line).
 */
export async function responderTiposAmazon(
  req: Request,
  deps: DepsRotaDefinicaoAmazon,
): Promise<ResultadoRotaTiposAmazon> {
  // ---- 1. the query, strictly (the text trimmed, then bounded). ----
  const consulta = consultaTiposAmazonSchema.safeParse(consultaDaUrl(req));
  if (!consulta.success) return consultaInvalida(deps, 'busca', consulta.error);
  const { integracaoId, busca } = consulta.data;

  // ---- 2. the editor switch. ----
  const autorizacao = autorizarPeloEditor(deps.ambiente);
  if (autorizacao === null) {
    return editorDesligado(deps, {
      acao: 'busca',
      conta: integracaoId,
      productType: null,
      parentesco: null,
    });
  }

  // ---- 3. the service. Never cached (module header). ----
  return buscarTiposDeProdutoAmazon(deps.db(), { integracaoId, busca, autorizacao }, deps);
}

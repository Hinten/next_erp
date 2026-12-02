/**
 * A DYNAMIC invented store for the daily reconcile's by-id price read (master plan step 13, PR
 * 13-f2), **for tests only** (`estrutura.test.ts`: nothing outside a test imports `testing/`).
 *
 * It answers ONLY `GET` on the client's origin at the exact no-slash by-id path
 * `/v1/produto_preco/set/<id;id;…>` — no query, no body. Anything else (the slash form, a query,
 * another path, another method) is recorded, answered 500 and counted in `recusadas()`, so a test
 * can assert it never happened. Each answer is built from the rows it holds, in the shape
 * `testing/precoLi.ts` documents (its builders, imported, never edited): `objects` in request
 * order, and a root `not_found` of id STRINGS only when an asked id has no row.
 *
 * Scriptable per id (`nao-encontrado`, `sem-resposta`, `ilegivel`, `repetido`), per call (a queue
 * consumed in order: a status, a dropped connection, or an answer that accounts for no id) and by
 * PREDICATE ("fail whenever the batch holds id X"). It records every request's ids in order.
 *
 * Every id and price is INVENTED (`testing/precoLi.ts` conventions: ids from 1000, repeated-digit
 * prices). Ids are parsed with the path regex and `Number` only.
 */
import { URL_BASE_LI } from '@delfrance/integrations-loja-integrada';

import { type LinhaPrecoInventadaLi, linhaPrecoLi, respostaSetPrecoLi } from './precoLi';

/** The exact by-id path, ids captured (`;`-joined positive integers, no slash, no query). */
const CAMINHO_SET_PRECO_RECONCILE = /^\/v1\/produto_preco\/set\/([1-9][0-9]*(?:;[1-9][0-9]*)*)$/;

/** How one id is answered when it is not a plain row. */
export type RespostaDoIdPrecoLi = 'nao-encontrado' | 'sem-resposta' | 'ilegivel' | 'repetido';

/** One scripted call outcome: a status (no body for 404/3xx), a dropped connection, or no id. */
export type FalhaDaChamadaPrecoLi =
  | 301
  | 400
  | 401
  | 403
  | 404
  | 429
  | 500
  | 503
  | 'rede'
  | 'vazia';

/** One request the store received. */
export interface RequisicaoPrecoReconcileLi {
  readonly metodo: string | undefined;
  readonly caminho: string;
  readonly consulta: string;
  /** The ids asked, in order; `null` when the request was refused (not the exact path). */
  readonly ids: readonly number[] | null;
}

/** What the store answers, and what it saw. */
export interface LojaPrecoReconcileLi {
  readonly fetch: typeof globalThis.fetch;
  /** Every request, in order. */
  readonly requisicoes: RequisicaoPrecoReconcileLi[];
  /** The ids of every ANSWERED-path request (the exact by-id path), in order. */
  readonly pedidos: () => number[][];
  /** Requests refused for their shape (not the exact by-id path). */
  readonly recusadas: () => number;
  /** The rows the store holds, by produto id: change one to model a store edit. */
  readonly linhas: Map<number, LinhaPrecoInventadaLi>;
  /** Per-id scripts, by produto id. */
  readonly porId: Map<number, RespostaDoIdPrecoLi>;
  /** The next calls' outcomes, consumed in order (an empty queue answers normally). */
  readonly proximas: FalhaDaChamadaPrecoLi[];
  /** Fail EVERY call whose batch holds one of these ids, with the given outcome. */
  readonly falharCom: Map<number, FalhaDaChamadaPrecoLi>;
}

function json(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** The response for a scripted failure (never a body that could be read as an answer). */
function falha(f: FalhaDaChamadaPrecoLi): Promise<Response> {
  if (f === 'rede') return Promise.reject(new TypeError('rede inventada caiu'));
  if (f === 'vazia') return Promise.resolve(json(respostaSetPrecoLi([])));
  if (f === 404 || f === 301) return Promise.resolve(new Response(null, { status: f }));
  return Promise.resolve(json({}, f));
}

/** A row the wire refuses (an unreadable full price), still naming its produto. */
function linhaIlegivel(id: number): LinhaPrecoInventadaLi {
  return linhaPrecoLi(id, { cheio: 'abc' });
}

/**
 * The store (module header): `linhas` its rows by produto id; an id with no row is answered in
 * `not_found`.
 */
export function lojaPrecoReconcileLi(
  o: { readonly linhas?: Iterable<readonly [number, LinhaPrecoInventadaLi]> } = {},
): LojaPrecoReconcileLi {
  const linhas = new Map<number, LinhaPrecoInventadaLi>(o.linhas ?? []);
  const porId = new Map<number, RespostaDoIdPrecoLi>();
  const proximas: FalhaDaChamadaPrecoLi[] = [];
  const falharCom = new Map<number, FalhaDaChamadaPrecoLi>();
  const requisicoes: RequisicaoPrecoReconcileLi[] = [];
  const base = new URL(URL_BASE_LI);
  let recusadas = 0;

  const fetch: typeof globalThis.fetch = (entrada, init) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    const url = new URL(texto);
    const casado = CAMINHO_SET_PRECO_RECONCILE.exec(url.pathname);
    const exata =
      url.origin === base.origin &&
      init?.method === 'GET' &&
      init.body == null &&
      url.search === '' &&
      casado !== null;
    const ids = exata && casado !== null ? (casado[1] ?? '').split(';').map(Number) : null;
    requisicoes.push({ metodo: init?.method, caminho: url.pathname, consulta: url.search, ids });
    if (ids === null) {
      recusadas += 1;
      return Promise.resolve(new Response('{}', { status: 500 }));
    }
    const roteirizada = proximas.shift();
    if (roteirizada !== undefined) return falha(roteirizada);
    for (const id of ids) {
      const f = falharCom.get(id);
      if (f !== undefined) return falha(f);
    }
    const objects: LinhaPrecoInventadaLi[] = [];
    const naoEncontrados: string[] = [];
    for (const id of ids) {
      const script = porId.get(id);
      const linha = linhas.get(id);
      if (script === 'sem-resposta') continue;
      if (script === 'nao-encontrado' || (script === undefined && linha === undefined)) {
        naoEncontrados.push(String(id));
        continue;
      }
      if (script === 'ilegivel') {
        objects.push(linhaIlegivel(id));
        continue;
      }
      const propria = linha ?? linhaPrecoLi(id);
      objects.push(propria);
      if (script === 'repetido') objects.push(propria);
    }
    return Promise.resolve(
      json(respostaSetPrecoLi(objects, naoEncontrados.length === 0 ? undefined : naoEncontrados)),
    );
  };

  return {
    fetch,
    requisicoes,
    pedidos: () => requisicoes.flatMap((r) => (r.ids === null ? [] : [[...r.ids]])),
    recusadas: () => recusadas,
    linhas,
    porId,
    proximas,
    falharCom,
  };
}

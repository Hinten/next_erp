/**
 * `testing/lojaPrecoReconcileLi.ts` (master plan step 13, PR 13-f2): the dynamic invented store of
 * the reconcile's by-id price read answers ONLY the exact no-slash `set/` path, refuses and counts
 * every other shape, and plays its per-id, per-call and predicate scripts — through the package's
 * own by-id reader and client. Invented ids and prices only; the global `fetch` throws.
 */
import {
  LiAuthError,
  LiHttpError,
  LiNetworkError,
  LiNotFoundError,
  LiSchemaError,
  LiThrottleError,
  URL_BASE_LI,
  criarClienteLeituraLi,
  lerPrecosPorIdLi,
} from '@delfrance/integrations-loja-integrada';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type LojaPrecoReconcileLi, lojaPrecoReconcileLi } from './lojaPrecoReconcileLi';
import { linhaPrecoLi } from './precoLi';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('lojaPrecoReconcileLi.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const CREDENCIAL_DE_TESTE = { token: 'token-de-teste-preco', ref: 'conta-de-teste' } as const;

const cliente = (loja: LojaPrecoReconcileLi) =>
  criarClienteLeituraLi({ obterCredencial: () => CREDENCIAL_DE_TESTE, fetch: loja.fetch });

/** A promise's rejection, or `null` when it resolved — never a catch clause. */
function rejeicaoDe(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (err: unknown) => err,
  );
}

const get = (loja: LojaPrecoReconcileLi, caminho: string, init: RequestInit = { method: 'GET' }) =>
  loja.fetch(`${URL_BASE_LI}${caminho}`, init);

describe('the exact by-id path only', () => {
  it('answers the no-slash set/ path through the package: rows in order, not_found for the unknown ids', async () => {
    const loja = lojaPrecoReconcileLi({
      linhas: [
        [1001, linhaPrecoLi(1001, { cheio: '11.1100' })],
        [1003, linhaPrecoLi(1003, { cheio: '22.2200', promocional: '0.0000' })],
      ],
    });
    const r = await lerPrecosPorIdLi(cliente(loja), [1003, 1001, 1002]);
    expect(r.dados.resultados.map((x) => [x.id, x.resultado.tipo])).toEqual([
      ['1003', 'linha'],
      ['1001', 'linha'],
      ['1002', 'nao-encontrado'],
    ]);
    expect(loja.pedidos()).toEqual([[1003, 1001, 1002]]);
    expect(loja.recusadas()).toBe(0);
  });

  it('refuses and COUNTS the slash form, a query, the list path and another method', async () => {
    const loja = lojaPrecoReconcileLi({ linhas: [[1001, linhaPrecoLi(1001)]] });
    expect((await get(loja, '/v1/produto_preco/set/1001;1002/')).status).toBe(500);
    expect((await get(loja, '/v1/produto_preco/set/1001?limit=1')).status).toBe(500);
    expect((await get(loja, '/v1/produto_preco?limit=100')).status).toBe(500);
    expect((await get(loja, '/v1/produto_preco/set/01')).status).toBe(500);
    expect(
      (await get(loja, '/v1/produto_preco/set/1001', { method: 'PUT', body: '{}' })).status,
    ).toBe(500);
    expect(loja.recusadas()).toBe(5);
    expect(loja.pedidos()).toEqual([]);
    // ⚠️ NEAR-MISS: the exact form is answered.
    expect((await get(loja, '/v1/produto_preco/set/1001')).status).toBe(200);
    expect(loja.recusadas()).toBe(5);
  });
});

describe('the scripts', () => {
  it('per id: not found, unanswered, unreadable, answered twice', async () => {
    const loja = lojaPrecoReconcileLi({
      linhas: [1001, 1002, 1003, 1004, 1005].map((id) => [id, linhaPrecoLi(id)] as const),
    });
    loja.porId.set(1001, 'nao-encontrado');
    loja.porId.set(1002, 'sem-resposta');
    loja.porId.set(1003, 'ilegivel');
    loja.porId.set(1004, 'repetido');
    const r = await lerPrecosPorIdLi(cliente(loja), [1001, 1002, 1003, 1004, 1005]);
    expect(r.dados.resultados.map((x) => x.resultado.tipo)).toEqual([
      'nao-encontrado',
      'sem-resposta',
      'ilegivel',
      'repetido',
      'linha',
    ]);
  });

  it('per call, consumed in order: each class the package throws, then a normal answer', async () => {
    const loja = lojaPrecoReconcileLi({ linhas: [[1001, linhaPrecoLi(1001)]] });
    loja.proximas.push(404, 500, 429, 401, 403, 301, 'rede', 'vazia');
    const c = cliente(loja);
    const ler = () => rejeicaoDe(lerPrecosPorIdLi(c, [1001]));
    expect(await ler()).toBeInstanceOf(LiNotFoundError);
    const e500 = await ler();
    expect(e500).toBeInstanceOf(LiHttpError);
    expect((e500 as LiHttpError).transitorio).toBe(true);
    expect(await ler()).toBeInstanceOf(LiThrottleError);
    expect(await ler()).toBeInstanceOf(LiAuthError);
    expect(await ler()).toBeInstanceOf(LiAuthError);
    const e301 = await ler();
    expect(e301).toBeInstanceOf(LiHttpError);
    expect((e301 as LiHttpError).transitorio).toBe(false);
    expect(await ler()).toBeInstanceOf(LiNetworkError);
    expect(await ler()).toBeInstanceOf(LiSchemaError);
    expect(await ler()).toBeNull();
    expect(loja.pedidos()).toHaveLength(9);
  });

  it('by predicate: EVERY call whose batch holds the id fails; ⚠️ NEAR-MISS one without it is answered', async () => {
    const loja = lojaPrecoReconcileLi({
      linhas: [1001, 1002, 1003].map((id) => [id, linhaPrecoLi(id)] as const),
    });
    loja.falharCom.set(1002, 404);
    const c = cliente(loja);
    expect(await rejeicaoDe(lerPrecosPorIdLi(c, [1001, 1002, 1003]))).toBeInstanceOf(
      LiNotFoundError,
    );
    expect(await rejeicaoDe(lerPrecosPorIdLi(c, [1002]))).toBeInstanceOf(LiNotFoundError);
    expect(await rejeicaoDe(lerPrecosPorIdLi(c, [1001, 1003]))).toBeNull();
    expect(loja.pedidos()).toEqual([[1001, 1002, 1003], [1002], [1001, 1003]]);
  });

  it('a row changed in the store is answered as changed', async () => {
    const loja = lojaPrecoReconcileLi({ linhas: [[1001, linhaPrecoLi(1001)]] });
    loja.linhas.set(1001, linhaPrecoLi(1001, { cheio: '33.3300' }));
    const r = await lerPrecosPorIdLi(cliente(loja), [1001]);
    const [primeiro] = r.dados.resultados;
    expect(primeiro?.resultado.tipo === 'linha' ? primeiro.resultado.linha.cheio : null).toBe(
      '33.3300',
    );
  });
});

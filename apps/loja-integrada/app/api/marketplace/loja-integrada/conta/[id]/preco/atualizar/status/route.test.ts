/**
 * `GET …/conta/[id]/preco/atualizar/status`, through the real reader against the fake Firestore. It
 * only reads: no write, no `fetch`, and no valve or read switch — both unset here on purpose, since
 * a valve closed after a request must not hide what became of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_LI,
  erroContaLojaIntegradaSchema,
  expiraEmApos,
  respostaAndamentoAtualizacaoPrecoLiSchema,
} from '@delfrance/schemas';

import { idExecucaoPrecoLi } from '@/lib/lojaIntegrada/preco/atualizacaoPrecoLi';
import { FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { ESCRITOR, LEITOR, contexto } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({ verifyIdToken: vi.fn(), db: undefined as unknown }));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
}));

const { GET } = await import('./route');

const CONTA = 'conta-li-andamento';
const AGORA = Date.now();
const ID = idExecucaoPrecoLi({ contaId: CONTA, permitirBaixar: true, agoraMs: AGORA });

function get(o: { id?: string; busca?: string; semAuth?: boolean } = {}): Promise<Response> {
  const id = o.id ?? CONTA;
  return GET(
    new Request(
      `http://localhost:3010/api/marketplace/loja-integrada/conta/${encodeURIComponent(id)}/preco/atualizar/status${o.busca ?? ''}`,
      { headers: o.semAuth === true ? {} : { authorization: 'Bearer id-token-de-teste' } },
    ),
    contexto(id),
  );
}

let db: FakeDb;
const fetchFalso = vi.fn();

beforeEach(() => {
  db = new FakeDb();
  h.db = asDb(db);
  h.verifyIdToken.mockResolvedValue(ESCRITOR);
  vi.stubGlobal('fetch', fetchFalso);
  vi.stubEnv('LOJA_INTEGRADA_MODO_PRECO', undefined);
  vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', undefined);
});
afterEach(() => {
  expect(fetchFalso).not.toHaveBeenCalled();
  expect(db.escritas).toEqual([]);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the refusals read nothing', () => {
  afterEach(() => {
    expect(db.leituras).toEqual([]);
    expect(db.consultas).toEqual([]);
  });

  it('401 without a token, 403 without integracao.write', async () => {
    expect((await get({ semAuth: true })).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(LEITOR);
    expect((await get()).status).toBe(403);
  });

  it.each([
    ['a conta id off its shape', { id: 'a.b' }],
    ['an empty execucaoId', { busca: '?execucaoId=' }],
    ['the nightly run’s id', { busca: '?execucaoId=estoque-reconcile-20270115' }],
    ['a path in it', { busca: '?execucaoId=..%2Fintegracao%2FC1' }],
  ])('400 LI_ID_INVALIDO for %s', async (_c, o) => {
    const res = await get(o);
    expect(res.status).toBe(400);
    expect(erroContaLojaIntegradaSchema.parse(await res.json()).code).toBe(
      CODIGO_ERRO_LI.idInvalido,
    );
  });
});

it('200 with the request — by its id, and as the conta’s newest — never cached', async () => {
  db.seed(`atualizacoesPrecoLojaIntegrada/${ID}`, {
    contaId: CONTA,
    permitirBaixar: true,
    pedidoEmMs: AGORA,
    expiraEm: expiraEmApos(AGORA, 30),
  });
  for (const busca of [`?execucaoId=${ID}`, '']) {
    const res = await get({ busca });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { atualizacao } = respostaAndamentoAtualizacaoPrecoLiSchema.parse(await res.json());
    expect(atualizacao).toMatchObject({
      execucaoId: ID,
      situacao: 'aguardando',
      permitirBaixar: true,
      envios: null,
    });
  }
});

it('200 `atualizacao: null` when nothing is recorded, and for another conta’s request', async () => {
  const nada = async (o: Parameters<typeof get>[0]) =>
    respostaAndamentoAtualizacaoPrecoLiSchema.parse(await (await get(o)).json());
  expect(await nada({})).toEqual({ atualizacao: null });
  db.seed(`atualizacoesPrecoLojaIntegrada/${ID}`, {
    contaId: CONTA,
    pedidoEmMs: AGORA,
    expiraEm: expiraEmApos(AGORA, 30),
  });
  expect(await nada({ id: 'outra-conta', busca: `?execucaoId=${ID}` })).toEqual({
    atualizacao: null,
  });
});

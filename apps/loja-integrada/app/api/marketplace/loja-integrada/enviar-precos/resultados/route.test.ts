/**
 * `POST …/enviar-precos/resultados`, through the real reader against the fake Firestore. It reads
 * and nothing else: no write, no query, no `fetch`, and no valve or read switch — both are unset
 * here on purpose, since a valve closed after a push must not hide what its sends did.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  erroContaLojaIntegradaSchema,
  respostaResultadosPrecoLiSchema,
} from '@delfrance/schemas';

import { salvarResultadoPrecoLi } from '@/lib/lojaIntegrada/preco/resultadosPrecoLi';
import { FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { ESCRITOR, LEITOR } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({ verifyIdToken: vi.fn(), db: undefined as unknown }));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
}));

const { POST } = await import('./route');

const chave = (n: number) => `preco-${n.toString(16).padStart(64, '0')}`;

function post(corpo: unknown, semAuth = false): Promise<Response> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (!semAuth) headers.authorization = 'Bearer id-token-de-teste';
  return POST(
    new Request('http://localhost:3010/api/marketplace/loja-integrada/enviar-precos/resultados', {
      method: 'POST',
      headers,
      body: JSON.stringify(corpo),
    }),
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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the refusals read nothing', () => {
  it('401 without a token, 403 without integracao.write', async () => {
    expect((await post({ chaves: [chave(1)] }, true)).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(LEITOR);
    expect((await post({ chaves: [chave(1)] })).status).toBe(403);
    expect(db.leituras).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['no keys', { chaves: [] }],
    ['31 keys', { chaves: Array.from({ length: 31 }, (_, n) => chave(n)) }],
    ['a key that is not a price task’s id', { chaves: ['../integracao/C1'] }],
    ['an extra field', { chaves: [chave(1)], contaId: 'C1' }],
  ])('400 for %s', async (_caso, corpo) => {
    const res = await post(corpo);
    expect(res.status).toBe(400);
    expect(erroContaLojaIntegradaSchema.parse(await res.json()).code).toBe(
      CODIGO_ERRO_LI.corpoInvalido,
    );
    expect(db.leituras).toEqual([]);
  });
});

it('200 with the results found, a key with none left out, never cached, nothing written', async () => {
  await salvarResultadoPrecoLi(
    asDb(db),
    chave(1),
    {
      contaId: 'C1',
      produtoId: 'p1',
      situacao: SITUACAO_RESULTADO_PRECO_LI.enviado,
      codigo: 'escrito',
      motivo: 'nenhum',
      mensagem: 'Enviado e conferido na loja.',
      antes: { cheioCentavos: 1000, promocionalCentavos: null },
      alvo: { cheioCentavos: 1200, promocionalCentavos: null },
      tentativa: 0,
    },
    Date.now(),
  );
  const escritas = db.escritas.length;

  const res = await post({ chaves: [chave(1), chave(2)] });

  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(respostaResultadosPrecoLiSchema.parse(await res.json())).toEqual({
    resultados: [
      {
        chave: chave(1),
        situacao: 'enviado',
        motivo: 'nenhum',
        mensagem: 'Enviado e conferido na loja.',
        precoAnterior: 10,
        preco: 12,
      },
    ],
  });
  expect(db.escritas).toHaveLength(escritas);
  expect(db.consultas).toEqual([]);
});

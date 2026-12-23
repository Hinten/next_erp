/**
 * `GET …/conta/[id]/anuncio/[produtoId]` — the listing card (master plan step 11), through the real
 * core against the fake. Mocked: the Admin singleton only. The global `fetch` THROWS for the whole
 * file: the route reads the ERP and nothing else. Every value is invented.
 */
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  respostaAnuncioLiSchema,
} from '@delfrance/schemas';

import { CANARIO_ENV_LI, CHAMADAS_ENV_LI, VALVULA_ENV_LI } from '@/lib/lojaIntegrada/core/valvulas';
import { FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { caminhoConta } from '@/lib/lojaIntegrada/testing/fixtures';
import {
  CONTA_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  seedFamiliaEnviarLi,
} from '@/lib/lojaIntegrada/testing/rigEnviarLi';
import { ESTRANHO, LEITOR, espiarConsole, requisicao } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({ verifyIdToken: vi.fn(), db: undefined as unknown }));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
}));

const { GET, dynamic } = await import('./route');

let db: FakeDb;
let fetchFalso: Mock<typeof globalThis.fetch>;

function get(id = CONTA_ENVIAR_LI, produtoId = RAIZ_ENVIAR_LI, semAuth = false) {
  const sufixo = `${encodeURIComponent(id)}/anuncio/${encodeURIComponent(produtoId)}`;
  return GET(requisicao('GET', sufixo, { semAuth }), {
    params: Promise.resolve({ id, produtoId }),
  });
}

/** What the answer says: its status and its whole body. */
const lida = async (res: Response) => ({
  status: res.status,
  corpo: (await res.json()) as unknown,
});

beforeEach(() => {
  vi.clearAllMocks();
  db = new FakeDb();
  h.db = asDb(db);
  seedFamiliaEnviarLi(db);
  h.verifyIdToken.mockResolvedValue(LEITOR);
  fetchFalso = vi.fn<typeof globalThis.fetch>(() => {
    throw new Error('a rota do cartão não chama a Loja Integrada');
  });
  vi.stubGlobal('fetch', fetchFalso);
  // Nothing open, as in every environment until the window: the card answers anyway.
  for (const nome of [CHAMADAS_ENV_LI, VALVULA_ENV_LI.anuncio, CANARIO_ENV_LI.anuncio]) {
    vi.stubEnv(nome, undefined);
  }
});

afterEach(() => {
  expect(fetchFalso).not.toHaveBeenCalled();
  expect(db.escritas).toEqual([]);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('GET …/anuncio/[produtoId]', () => {
  it('401 without a bearer token, 403 without integracao.read, both before the ids; nothing read', async () => {
    expect((await get('a.b', 'a/b', true)).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(ESTRANHO);
    expect((await get('a.b', 'a/b')).status).toBe(403);
    expect(db.leituras).toEqual([]);
  });

  it.each([
    ['a.b', RAIZ_ENVIAR_LI, 'Id de conta inválido.'],
    [CONTA_ENVIAR_LI, 'a/b', 'Id de produto inválido.'],
    [CONTA_ENVIAR_LI, '', 'Id de produto inválido.'],
  ])('400 for the ids %j and %j, nothing read', async (id, produtoId, error) => {
    expect(await lida(await get(id, produtoId))).toEqual({
      status: 400,
      corpo: { error, code: CODIGO_ERRO_LI.idInvalido },
    });
    expect(db.leituras).toEqual([]);
  });

  it('is never built ahead of the request', () => {
    expect(dynamic).toBe('force-dynamic');
  });

  it.each([
    ['unset', undefined],
    ['not recognised', 'ON'],
  ])(
    '⚠️ a reader, the valve %s, the switch unset and the conta inactive ⇒ 200, never cached, no line',
    async (_caso, valvula) => {
      vi.stubEnv(VALVULA_ENV_LI.anuncio, valvula);
      const conta = caminhoConta(CONTA_ENVIAR_LI);
      db.seed(conta, { ...db.ler(conta), ativo: false });
      const linhas = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      const noConsole = espiarConsole();
      const res = await get();
      const escritas = linhas.mock.calls.length;
      linhas.mockRestore();
      expect(noConsole.argumentos()).toEqual([]);
      noConsole.restaurar();
      expect(escritas).toBe(0);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const { status, corpo } = await lida(res);
      expect(status).toBe(200);
      expect(respostaAnuncioLiSchema.parse(corpo)).toEqual(corpo);
      expect(corpo).toMatchObject({
        modo: 'off',
        chaveCanario: null,
        descricaoErp: '<p>texto</p>',
      });
    },
  );

  it.each([
    ['of now is running', 0, true],
    ['of a day ago is not', 86_400_000, false],
  ])('the mode and the clock are the process’s: a job %s', async (_nome, haMs, emAndamento) => {
    vi.stubEnv(VALVULA_ENV_LI.anuncio, 'dry-run');
    db.seed(`anunciosLojaIntegrada/${CONTA_ENVIAR_LI}:${RAIZ_ENVIAR_LI}`, {
      contaId: CONTA_ENVIAR_LI,
      produtoId: RAIZ_ENVIAR_LI,
      acao: 'enviar',
      estado: 'executando',
      atualizadoEm: Date.now() - haMs,
    });
    expect((await lida(await get())).corpo).toMatchObject({ modo: 'dry-run', emAndamento });
  });

  it('404 for a conta that is not there; 404 for a produto that is not there', async () => {
    expect(await lida(await get('conta-9'))).toMatchObject({
      status: 404,
      corpo: { code: CODIGO_ERRO_LI.contaNaoEncontrada },
    });
    expect(await lida(await get(CONTA_ENVIAR_LI, 'prod-ausente'))).toEqual({
      status: 404,
      corpo: {
        error: 'Produto não encontrado. Ele pode ter sido excluído: atualize a página.',
        code: CODIGO_ERRO_LI.produtoNaoEncontrado,
      },
    });
  });

  it('422 for a variation, naming it; no `fichaEm`: nothing was saved', async () => {
    const mensagem = 'Esta é uma variação. Abra o produto principal e faça isso por lá.';
    expect(await lida(await get(CONTA_ENVIAR_LI, FILHO_ENVIAR_LI))).toEqual({
      status: 422,
      corpo: {
        error: mensagem,
        code: CODIGO_ERRO_LI.anuncioRecusado,
        recusas: [
          { codigo: CODIGO_RECUSA_ANUNCIO_LI.naoERaiz, produtoId: FILHO_ENVIAR_LI, mensagem },
        ],
      },
    });
  });

  it('a failure of the reads is a 500 (rethrown), never a 404', async () => {
    db.falharLeitura(`produtos/${RAIZ_ENVIAR_LI}`, new Error('indisponível'));
    await expect(get()).rejects.toThrow('indisponível');
  });
});

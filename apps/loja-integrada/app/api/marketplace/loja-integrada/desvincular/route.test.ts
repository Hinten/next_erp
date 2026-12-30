/**
 * `POST /api/marketplace/loja-integrada/desvincular` — an unlink (master plan step 11), through the
 * real core against the fake. Mocked: the Admin singleton only. The global `fetch` THROWS for the
 * whole file: the store is never told. Every value is invented.
 */
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { avisoCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  INTEGRACAO_TIPO,
  MENSAGEM_INICIO_ANUNCIO_LI,
  erroContaLojaIntegradaSchema,
  respostaDesvincularLiSchema,
} from '@delfrance/schemas';

import { PERM } from '@/lib/auth/verifyCaller';
import {
  chaveDoAvisoAnuncioLi,
  chaveDoAvisoStatusAnuncioLi,
} from '@/lib/lojaIntegrada/anuncio/avisosAnuncio';
import { MAX_TENTATIVAS_INICIO_LI } from '@/lib/lojaIntegrada/anuncio/estadoAnuncio';
import { CHAMADAS_ENV_LI, VALVULA_ENV_LI } from '@/lib/lojaIntegrada/core/valvulas';
import { type DocData, FakeDb, asDb, grpc } from '@/lib/lojaIntegrada/testing/fakeDb';
import { caminhoAviso, caminhoConta, seedConta } from '@/lib/lojaIntegrada/testing/fixtures';
import { seedLinkFilho, seedProduto } from '@/lib/lojaIntegrada/testing/reconcileEstoqueLi';
import { levantarAvisosDoAnuncioLi } from '@/lib/lojaIntegrada/testing/rigStatusLi';
import { espiarConsole } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({ verifyIdToken: vi.fn(), db: undefined as unknown }));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
}));

const { POST, dynamic, runtime } = await import('./route');

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const FILHO_A = 'prod-filho-1';
const FILHO_B = 'prod-filho-2';
const linksDe = (produtoId: string) => `produtos/${produtoId}/produtolojaintegrada`;
const LINK_DA_RAIZ = `${linksDe(RAIZ)}/500`;
const LINK_A = `${linksDe(FILHO_A)}/501`;
const LINK_B = `${linksDe(FILHO_B)}/502`;
const DOC = `anunciosLojaIntegrada/${CONTA}:${RAIZ}`;
const AVISO = caminhoAviso(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
const AVISO_STATUS = caminhoAviso(chaveDoAvisoStatusAnuncioLi(CONTA, RAIZ));

/** The one permission the route asks for, and every other one near it. */
const EXCLUIDOR = { uid: 'u-excluidor', permissions: PERM.produto.delete.toString() };
const SEM_EXCLUIR = {
  uid: 'u-sem-excluir',
  permissions: (
    PERM.integracao.read |
    PERM.integracao.write |
    PERM.integracao.delete |
    PERM.produto.read |
    PERM.produto.write
  ).toString(),
};

const corpo = (over: Record<string, unknown> = {}) => ({
  contaId: CONTA,
  produtoId: RAIZ,
  alvo: 'familia',
  ...over,
});

function post(c: unknown, o: { readonly semAuth?: boolean; readonly bruto?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.semAuth !== true) headers.authorization = 'Bearer id-token-de-teste';
  return POST(
    new Request('http://localhost:3010/api/marketplace/loja-integrada/desvincular', {
      method: 'POST',
      headers,
      body: o.bruto ?? JSON.stringify(c),
    }),
  );
}

/** The answer read whole, and every line written to stdout while it was built, parsed. */
async function pedir(c: unknown, bruto?: string) {
  const linhas: unknown[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((t) => {
    linhas.push(JSON.parse(String(t)));
    return true;
  });
  try {
    const res = await post(c, { bruto });
    const lido: unknown = await res.json();
    return { status: res.status, corpo: lido, cache: res.headers.get('cache-control'), linhas };
  } finally {
    stdout.mockRestore();
  }
}

/** The one line of an answer of the core. */
const linha = (kind: string, over: DocData = {}) => ({
  severity: 'INFO',
  message: `[loja-integrada/desvincular] ${kind}`,
  integracaoId: CONTA,
  produtoId: RAIZ,
  alvo: 'familia',
  ...over,
});

/** A refusal, whole. */
const recusa = (status: number, code: string, error: string, over: DocData = {}) => ({
  status,
  corpo: { error, code, ...over },
});

let db: FakeDb;
let fetchFalso: Mock<typeof globalThis.fetch>;
let console_: ReturnType<typeof espiarConsole>;

const apagados = () => db.escritas.filter((w) => w.verbo === 'delete').map((w) => w.caminho);
const mexer = (caminho: string, over: DocData) => {
  db.seed(caminho, { ...db.ler(caminho), ...over });
};

/** Another writer changes this document right before each of the next `n` writes on it. */
const disputar = (caminho: string, n: number) => {
  for (let i = 0; i < n; i += 1) {
    db.antesDaProximaEscrita(caminho, () => {
      mexer(caminho, { ativo: i % 2 === 0 });
    });
  }
};

/** Both alerts of the family, open since a minute ago. */
const avisar = () =>
  levantarAvisosDoAnuncioLi(db, {
    contaId: CONTA,
    produtoId: RAIZ,
    agoraMs: Date.now() - 60_000,
  });

beforeEach(() => {
  vi.clearAllMocks();
  db = new FakeDb();
  h.db = asDb(db);
  h.verifyIdToken.mockResolvedValue(EXCLUIDOR);
  fetchFalso = vi.fn<typeof globalThis.fetch>(() => {
    throw new Error('a rota de desvincular não chama a Loja Integrada');
  });
  vi.stubGlobal('fetch', fetchFalso);
  console_ = espiarConsole();
  // Nothing open, as in every environment until the window: an unlink works anyway.
  for (const nome of [
    CHAMADAS_ENV_LI,
    VALVULA_ENV_LI.anuncio,
    'LOJA_INTEGRADA_TASKS_DISABLED',
    'LOJA_INTEGRADA_TASKS_REGION',
    'FUNCTIONS_REGION',
  ]) {
    vi.stubEnv(nome, undefined);
  }
  seedConta(db, CONTA, { nome: 'Loja 1' });
  seedProduto(db, RAIZ, { paiId: null });
  seedProduto(db, FILHO_A, { paiId: RAIZ, ordem: 1 });
  seedProduto(db, FILHO_B, { paiId: RAIZ, ordem: 2 });
  seedLinkFilho(db, RAIZ, '500', CONTA, 500, { paiProdutoIntegradaId: null });
  seedLinkFilho(db, FILHO_A, '501', CONTA, 501, { paiProdutoIntegradaId: 500 });
  seedLinkFilho(db, FILHO_B, '502', CONTA, 502, { paiProdutoIntegradaId: 500 });
});

afterEach(() => {
  expect(fetchFalso).not.toHaveBeenCalled();
  expect(console_.argumentos()).toEqual([]);
  console_.restaurar();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST …/desvincular — before the core', () => {
  it('401 without a bearer token; 403 for a caller that may do everything but delete a produto; both before the body', async () => {
    expect((await post(null, { semAuth: true, bruto: 'x' })).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(SEM_EXCLUIR);
    expect((await post(null, { bruto: 'x' })).status).toBe(403);
    expect((await post(corpo())).status).toBe(403);
    expect(db.leituras).toEqual([]);
    expect(db.escritas).toEqual([]);
  });

  it.each<[string, unknown, string | undefined, string[] | undefined]>([
    ['not JSON', undefined, 'não é json', undefined],
    ['no target', corpo({ alvo: undefined }), undefined, ['alvo']],
    ['no variation in the list', corpo({ alvo: [] }), undefined, ['alvo']],
    ['a path-shaped produto id', corpo({ produtoId: 'a/b' }), undefined, ['produtoId']],
    ['a conta id that is none', corpo({ contaId: 'a:b' }), undefined, ['contaId']],
    ['an extra key', corpo({ apagarNaLoja: true }), undefined, undefined],
  ])('400 for %s, nothing read, no line', async (_caso, c, bruto, issues) => {
    const r = await pedir(c, bruto);
    expect(r.status).toBe(400);
    const envelope = erroContaLojaIntegradaSchema.parse(r.corpo);
    expect(envelope.code).toBe(CODIGO_ERRO_LI.corpoInvalido);
    if (issues !== undefined) expect(envelope.issues).toEqual(issues);
    expect([db.leituras, db.consultas, db.escritas, r.linhas]).toEqual([[], [], [], []]);
  });

  it.each<[string, string, DocData | null]>([
    ['missing', 'conta-ausente', null],
    ['of another channel', CONTA, { tipo: INTEGRACAO_TIPO.mercadoLivre }],
  ])('404 for a conta %s: one read, nothing deleted, no line', async (_caso, contaId, over) => {
    if (over !== null) mexer(caminhoConta(CONTA), over);
    const r = await pedir(corpo({ contaId }));
    expect(r.status).toBe(404);
    expect(erroContaLojaIntegradaSchema.parse(r.corpo).code).toBe(
      CODIGO_ERRO_LI.contaNaoEncontrada,
    );
    expect(db.leituras).toEqual([caminhoConta(contaId)]);
    expect([db.consultas, db.escritas, r.linhas]).toEqual([[], [], []]);
  });

  it('is never built ahead of the request, and runs on Node', () => {
    expect([dynamic, runtime]).toEqual(['force-dynamic', 'nodejs']);
  });
});

describe('POST …/desvincular — the unlink', () => {
  it.each<[string, Record<string, string>, DocData]>([
    ['no environment set', {}, {}],
    [
      'the valve and the switch off, the tasks stopped',
      {
        LOJA_INTEGRADA_MODO_ANUNCIO: 'off',
        LOJA_INTEGRADA_CHAMADAS: 'off',
        LOJA_INTEGRADA_TASKS_DISABLED: '1',
      },
      {},
    ],
    ['an inactive conta', {}, { ativo: false }],
  ])('⚠️ %s ⇒ 200, never cached, the whole family unlinked, one line', async (_c, env, conta) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    mexer(caminhoConta(CONTA), conta);
    const r = await pedir(corpo());
    expect(r).toEqual({
      status: 200,
      corpo: { apagados: 3 },
      cache: 'no-store',
      linhas: [
        linha('desvinculado', {
          apagados: 3,
          mantidos: 0,
          fichaSalva: true,
          textosPerdidos: 0,
          avisosFechados: 0,
        }),
      ],
    });
    expect(respostaDesvincularLiSchema.parse(r.corpo)).toEqual(r.corpo);
    expect(apagados().sort()).toEqual([LINK_A, LINK_B, LINK_DA_RAIZ].sort());
  });

  it('only the variations named ⇒ theirs alone; the line does not list them', async () => {
    expect(await pedir(corpo({ alvo: [FILHO_A] }))).toEqual({
      status: 200,
      corpo: { apagados: 1 },
      cache: 'no-store',
      linhas: [
        linha('desvinculado', {
          alvo: 'variacoes',
          apagados: 1,
          mantidos: 0,
          fichaSalva: false,
          textosPerdidos: 0,
          avisosFechados: 0,
        }),
      ],
    });
    expect(apagados()).toEqual([LINK_A]);
  });

  it('⚠️ a typed text kept and another lost ⇒ the line counts the lost one; no text in the line or in the answer', async () => {
    mexer(LINK_DA_RAIZ, { descricao_html: '<p>texto guardado</p>' });
    seedLinkFilho(db, RAIZ, '600', CONTA, 600, {
      paiProdutoIntegradaId: null,
      descricao_html: '<p>texto perdido</p>',
    });
    const r = await pedir(corpo());
    expect(r).toEqual({
      status: 200,
      corpo: { apagados: 4 },
      cache: 'no-store',
      linhas: [
        linha('desvinculado', {
          apagados: 4,
          mantidos: 0,
          fichaSalva: true,
          textosPerdidos: 1,
          avisosFechados: 0,
        }),
      ],
    });
    expect(JSON.stringify(r)).not.toMatch(/texto (guardado|perdido)/);
    expect(db.ler(DOC)?.ficha).toMatchObject({ descricao: '<p>texto guardado</p>' });
  });

  it('what a whole unlink reads and writes: every produto’s links once, one write per link, the card and each open alert', async () => {
    await avisar();
    const { leituras, consultas, escritas } = db;
    [leituras, consultas, escritas].forEach((l) => (l.length = 0));
    expect((await pedir(corpo())).corpo).toEqual({ apagados: 3 });
    expect(leituras).toEqual([
      caminhoConta(CONTA),
      `produtos/${RAIZ}`,
      DOC,
      // Each alert: is it open, then the read its close decides on.
      AVISO,
      AVISO,
      AVISO_STATUS,
      AVISO_STATUS,
    ]);
    expect(consultas.map((c) => c.colecao).sort()).toEqual(
      ['produtos', linksDe(RAIZ), linksDe(FILHO_A), linksDe(FILHO_B)].sort(),
    );
    expect(escritas.map((w) => `${w.verbo} ${w.caminho}`)).toEqual([
      `create ${DOC}`,
      `delete ${LINK_A}`,
      `delete ${LINK_B}`,
      `delete ${LINK_DA_RAIZ}`,
      `update ${AVISO}`,
      `update ${AVISO_STATUS}`,
    ]);
  });

  it('⚠️ alerts raised while the links went ⇒ closed: the process’s clock is read again for them', async () => {
    const inicio = Date.now();
    vi.setSystemTime(inicio);
    db.antesDaProximaEscrita(LINK_DA_RAIZ, async () => {
      vi.setSystemTime(inicio + 120_000);
      await avisar();
    });
    const r = await pedir(corpo());
    expect(r.linhas).toEqual([
      linha('desvinculado', {
        apagados: 3,
        mantidos: 0,
        fichaSalva: true,
        textosPerdidos: 0,
        avisosFechados: 2,
      }),
    ]);
  });

  it.each([
    ['its name of now', 'Loja 2', 'Loja 2'],
    ['its id when the name is blank', ' ', CONTA],
  ])(
    'an alert swept while it was closed is stored closed, the conta by %s',
    async (_c, nome, loja) => {
      mexer(caminhoConta(CONTA), { nome });
      await avisar();
      // The sweep lands between "is it open" and the read the close decides on.
      db.antesDaProximaLeitura(AVISO, () => undefined);
      db.antesDaProximaLeitura(AVISO, async () => {
        await avisoCollection.docRef(asDb(db), {}, chaveDoAvisoAnuncioLi(CONTA, RAIZ)).delete();
      });
      expect((await pedir(corpo())).status).toBe(200);
      expect(db.ler(AVISO)).toMatchObject({
        params: { loja, produto: RAIZ, acao: ACAO_ANUNCIO_LI.enviar },
        resolvidoEm: expect.any(Number) as number,
      });
    },
  );
});

describe('POST …/desvincular — the refusals, each whole, with nothing deleted', () => {
  it.each<[string, () => void, Record<string, unknown>, ReturnType<typeof recusa>, DocData]>([
    [
      'a produto that is not there',
      () => undefined,
      { produtoId: 'prod-ausente' },
      recusa(
        404,
        CODIGO_ERRO_LI.produtoNaoEncontrado,
        'Produto não encontrado. Ele pode ter sido excluído: atualize a página.',
      ),
      linha('produto-ausente', { produtoId: 'prod-ausente' }),
    ],
    [
      'a variation where the main product was meant',
      () => undefined,
      { produtoId: FILHO_A },
      recusa(
        422,
        CODIGO_ERRO_LI.anuncioRecusado,
        'Esta é uma variação. Abra o produto principal e faça isso por lá.',
        {
          recusas: [
            {
              codigo: CODIGO_RECUSA_ANUNCIO_LI.naoERaiz,
              produtoId: FILHO_A,
              mensagem: 'Esta é uma variação. Abra o produto principal e faça isso por lá.',
            },
          ],
        },
      ),
      linha('nao-e-raiz', { produtoId: FILHO_A }),
    ],
    [
      'a variation of another produto beside one of its own',
      () => undefined,
      { alvo: [FILHO_A, 'prod-b-1'] },
      recusa(
        400,
        CODIGO_ERRO_LI.corpoInvalido,
        'Uma das variações escolhidas não é deste produto. Nada foi desvinculado: recarregue a página e escolha de novo.',
        { issues: ['alvo'] },
      ),
      linha('alvo-invalido', { alvo: 'variacoes' }),
    ],
    [
      'a listing document that does not read',
      () => db.seed(DOC, { contaId: CONTA, produtoId: RAIZ, estado: 'estado-futuro' }),
      {},
      recusa(500, CODIGO_ERRO_LI.anuncioIlegivel, MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel),
      linha('documento-ilegivel', { severity: 'ERROR' }),
    ],
    [
      'a job that runs',
      () => rodando(0),
      {},
      recusa(409, CODIGO_ERRO_LI.anuncioEmAndamento, MENSAGEM_INICIO_ANUNCIO_LI.emAndamento),
      linha('em-andamento'),
    ],
  ])('%s', async (_caso, preparar, over, esperado, linhaEsperada) => {
    preparar();
    expect(await pedir(corpo(over))).toEqual({
      ...esperado,
      cache: null,
      linhas: [linhaEsperada],
    });
    expect(db.escritas).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a job of a day ago is not running by the process’s clock ⇒ unlinked', async () => {
    rodando(86_400_000);
    expect((await pedir(corpo())).corpo).toEqual({ apagados: 3 });
  });

  function rodando(haMs: number) {
    db.seed(DOC, {
      contaId: CONTA,
      produtoId: RAIZ,
      acao: ACAO_ANUNCIO_LI.enviar,
      estado: ESTADO_ANUNCIO_LI.executando,
      atualizadoEm: Date.now() - haMs,
    });
  }
});

describe('POST …/desvincular — another writer, and a failure', () => {
  it('503 with nothing deleted: the plain sentence', async () => {
    disputar(LINK_A, MAX_TENTATIVAS_INICIO_LI);
    expect(await pedir(corpo({ alvo: [FILHO_A] }))).toEqual({
      ...recusa(503, CODIGO_ERRO_LI.anuncioEmConflito, MENSAGEM_INICIO_ANUNCIO_LI.emConflito),
      cache: null,
      linhas: [linha('em-conflito', { alvo: 'variacoes', apagados: 0 })],
    });
    expect(apagados()).toEqual([]);
  });

  it('⚠️ 503 with one link already gone: the sentence says so; the same request finishes', async () => {
    disputar(LINK_A, MAX_TENTATIVAS_INICIO_LI);
    expect(await pedir(corpo())).toEqual({
      ...recusa(
        503,
        CODIGO_ERRO_LI.anuncioEmConflito,
        MENSAGEM_INICIO_ANUNCIO_LI.desvinculoParcial,
      ),
      cache: null,
      linhas: [linha('em-conflito', { apagados: 1 })],
    });
    expect(apagados()).toEqual([LINK_B]);
    expect((await pedir(corpo())).corpo).toEqual({ apagados: 2 });
  });

  it('a failure of the database is rethrown, a 500 with no line; the same request finishes', async () => {
    db.falharEscrita(LINK_DA_RAIZ, grpc(14, 'UNAVAILABLE'));
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await expect(post(corpo())).rejects.toMatchObject({ code: 14 });
    expect(stdout).not.toHaveBeenCalled();
    stdout.mockRestore();
    db.falharEscrita(LINK_DA_RAIZ, null);
    expect((await pedir(corpo())).corpo).toEqual({ apagados: 1 });
  });
});

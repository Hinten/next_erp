/**
 * `POST /api/marketplace/loja-integrada/anuncio-status` — a Pausar or a Reativar of many products
 * (master plan step 11), through the real core (`lib/lojaIntegrada/anuncio/statusManualAnuncio.ts`)
 * and the real App Hosting root (`lib/firebase/filasLi.ts`) against the fake. The ORDER of the
 * refusals is the contract: each one is tested with the next one's condition also true.
 *
 * It mocks the Admin singleton and the Admin SDK's `getFunctions` (a recording Cloud Tasks), and
 * stubs the global `fetch` to THROW for the whole file. Every client factory of the Loja Integrada
 * package is a tripwire, and so is every module that would let the route's graph reach the store or
 * run the job itself. Every value is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRegionError } from '@delfrance/core/region';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  COLECAO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  INTEGRACAO_TIPO,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MENSAGEM_INICIO_ANUNCIO_LI,
  erroContaLojaIntegradaSchema,
  idAnuncioLi,
  respostaAnuncioStatusLiSchema,
} from '@delfrance/schemas';

import { type DocData, FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { falhaDoFunctions } from '@/lib/lojaIntegrada/testing/falhaDeEnfileiramento';
import { seedConta } from '@/lib/lojaIntegrada/testing/fixtures';
import { seedLinkFilho, seedProduto } from '@/lib/lojaIntegrada/testing/reconcileEstoqueLi';
import { ESCRITOR, LEITOR, espiarConsole } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  db: undefined as unknown,
  carregados: [] as string[],
  clientes: [] as string[],
  caminhos: [] as string[],
  tarefas: [] as unknown[],
  falha: null as Error | null,
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db,
  getAdminApp: () => ({ name: 'app-de-teste' }),
}));
vi.mock('firebase-admin/functions', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-admin/functions')>();
  return {
    ...original,
    getFunctions: () => ({
      taskQueue: (caminho: string) => {
        h.caminhos.push(caminho);
        return {
          enqueue: async (tarefa: unknown) => {
            await Promise.resolve();
            if (h.falha !== null) throw h.falha;
            h.tarefas.push(tarefa);
          },
        };
      },
    }),
  };
});
vi.mock('@delfrance/integrations-loja-integrada', async (importOriginal) => {
  const original = await importOriginal<typeof import('@delfrance/integrations-loja-integrada')>();
  const armadilha = (nome: string) => () => {
    h.clientes.push(nome);
    throw new Error(`a rota de status não constrói ${nome}`);
  };
  return {
    ...original,
    criarClienteLeituraLi: armadilha('criarClienteLeituraLi'),
    criarClienteEscritaLi: armadilha('criarClienteEscritaLi'),
    validarPersonalToken: armadilha('validarPersonalToken'),
    criarLeitorCdnLi: armadilha('criarLeitorCdnLi'),
  };
});
/** What would let the route call the store, or run a job in the request. */
const ARMADILHAS = [
  'core/contexto',
  'core/contextoEscrita',
  'core/escrita',
  'core/estacionamento',
  'core/ritmo',
  'core/credentialStore',
  'core/credencial',
  'core/contas',
  'anuncio/despachoAnuncio',
  'anuncio/passosStatus',
  'anuncio/passosEnviar',
  'anuncio/criacaoAnuncio',
  'preco/processarPreco',
  'estoque/processarEstoque',
  'rastreio/notificacaoEscrita',
].map((m) => `@/lib/lojaIntegrada/${m}`);
for (const modulo of ARMADILHAS) {
  vi.doMock(modulo, () => {
    h.carregados.push(modulo);
    return {};
  });
}

const { POST } = await import('./route');

const URL_ROTA = 'http://localhost:3010/api/marketplace/loja-integrada/anuncio-status';
const REGIAO = 'southamerica-east1';
const FILA = `locations/${REGIAO}/functions/filaEscritaLojaIntegrada`;
const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const FILHO = 'prod-filho-1';
const OUTRA = 'prod-b';
const docDe = (raiz: string) => `${COLECAO_ANUNCIO_LI}/${idAnuncioLi(CONTA, raiz)}`;
/** 2027-01-15T15:00:10Z. */
const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);
const { pausar, reativar, enviar } = ACAO_ANUNCIO_LI;

function post(corpo: unknown, o: { readonly semAuth?: boolean; readonly bruto?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.semAuth !== true) headers.authorization = 'Bearer id-token-de-teste';
  return POST(
    new Request(URL_ROTA, { method: 'POST', headers, body: o.bruto ?? JSON.stringify(corpo) }),
  );
}

const corpo = (over: Record<string, unknown> = {}) => ({
  contaId: CONTA,
  acao: pausar,
  produtoIds: [FILHO, OUTRA],
  ...over,
});

function ambiente(over: Record<string, string | undefined> = {}): void {
  const base: Record<string, string | undefined> = {
    LOJA_INTEGRADA_MODO_ANUNCIO: 'on',
    LOJA_INTEGRADA_CANARIO_ANUNCIO: '*',
    LOJA_INTEGRADA_CHAMADAS: 'on',
    LOJA_INTEGRADA_TASKS_DISABLED: undefined,
    LOJA_INTEGRADA_TASKS_REGION: REGIAO,
    FUNCTIONS_REGION: undefined,
    ...over,
  };
  for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v);
}

/** A handle that fails the test on ANY use: the refusals before the conta read touch none of it. */
const DB_PROIBIDO = new Proxy(
  {},
  {
    get: (_alvo, chave) => {
      throw new Error(`leitura antes da conta: db.${String(chave)}`);
    },
  },
);

async function corpoDe(res: Response): Promise<unknown> {
  return (await res.json()) as unknown;
}

async function recusa(res: Response): Promise<[number, string]> {
  return [res.status, erroContaLojaIntegradaSchema.parse(await corpoDe(res)).code];
}

/** The answer, and every line written to stdout while it was built, parsed. */
async function comSaida(
  acao: () => Promise<Response>,
): Promise<{ res: Response; saida: unknown[] }> {
  const saida: unknown[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((t) => {
    saida.push(JSON.parse(String(t)));
    return true;
  });
  try {
    return { res: await acao(), saida };
  } finally {
    stdout.mockRestore();
  }
}

let db: FakeDb;
let fetchFalso: ReturnType<typeof vi.fn>;
let console_: ReturnType<typeof espiarConsole>;

const seedOver = (caminho: string, over: DocData) => {
  db.seed(caminho, { ...db.ler(caminho), ...over });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(AGORA);
  db = new FakeDb();
  h.db = asDb(db);
  h.caminhos.length = 0;
  h.tarefas.length = 0;
  h.falha = null;
  h.verifyIdToken.mockResolvedValue(ESCRITOR);
  fetchFalso = vi.fn(() => {
    throw new Error('a rota de status não chama nada fora do ERP');
  });
  vi.stubGlobal('fetch', fetchFalso);
  console_ = espiarConsole();
  ambiente();
  seedConta(db, CONTA);
  seedProduto(db, RAIZ, { nome: 'Produto A' });
  seedProduto(db, FILHO, { nome: 'Produto A 1', paiId: RAIZ });
  seedProduto(db, OUTRA, { nome: 'Produto B' });
  seedLinkFilho(db, RAIZ, 'link-500', CONTA, 500, { paiProdutoIntegradaId: null });
  seedLinkFilho(db, OUTRA, 'link-600', CONTA, 600, { paiProdutoIntegradaId: null });
});

afterEach(() => {
  expect(console_.argumentos()).toEqual([]);
  console_.restaurar();
  expect(fetchFalso).not.toHaveBeenCalled();
  expect(h.carregados).toEqual([]);
  expect(h.clientes).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST …/anuncio-status — the refusal ladder (each before any read, nothing enqueued)', () => {
  it('401 without a bearer token; 403 for integracao.read only — before a bad body is looked at', async () => {
    h.db = DB_PROIBIDO;
    expect((await post(null, { semAuth: true, bruto: 'x' })).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(LEITOR);
    expect((await post(null, { bruto: 'x' })).status).toBe(403);
    expect(h.caminhos).toEqual([]);
  });

  const muitos = (n: number) => Array.from({ length: n }, (_, i) => `prod-n-${String(i)}`);
  it.each<[string, unknown, string | undefined]>([
    ['not JSON', undefined, 'não é json'],
    ['an action that is no pause and no resume', corpo({ acao: enviar }), undefined],
    ['no product', corpo({ produtoIds: [] }), undefined],
    [
      'one product too many',
      corpo({ produtoIds: muitos(MAX_PRODUTOS_ANUNCIO_STATUS_LI + 1) }),
      undefined,
    ],
    ['a path-shaped produto id', corpo({ produtoIds: [RAIZ, 'a/b'] }), undefined],
    ['a conta id that is none', corpo({ contaId: 'a:b' }), undefined],
    ['an extra key', corpo({ baixarPreco: true }), undefined],
  ])('400 LI_CORPO_INVALIDO for %s — before the valves', async (_caso, c, bruto) => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_MODO_ANUNCIO: undefined });
    expect(await recusa(await post(c, bruto === undefined ? {} : { bruto }))).toEqual([
      400,
      CODIGO_ERRO_LI.corpoInvalido,
    ]);
  });

  it('⚠️ NEAR-MISS: as many products as the limit pass the body', async () => {
    const produtoIds = muitos(MAX_PRODUTOS_ANUNCIO_STATUS_LI);
    const { res } = await comSaida(() => post(corpo({ produtoIds })));
    expect(res.status).toBe(200);
  });

  it.each([
    [undefined, 0],
    ['', 0],
    ['off', 0],
    ['ON', 1],
    ['true', 1],
  ])(
    '503 LI_ANUNCIO_DESLIGADO with the listing valve %j — zero reads, zero enqueues, %i line(s); before the read switch',
    async (valvula, linhas) => {
      h.db = DB_PROIBIDO;
      ambiente({ LOJA_INTEGRADA_MODO_ANUNCIO: valvula, LOJA_INTEGRADA_CHAMADAS: undefined });
      const { res, saida } = await comSaida(() => post(corpo()));
      expect(await recusa(res)).toEqual([503, CODIGO_ERRO_LI.anuncioDesligado]);
      expect(saida).toHaveLength(linhas);
      expect(saida).toMatchObject(
        Array.from({ length: linhas }, () => ({ evento: 'valvula', conta: CONTA })),
      );
      expect(h.caminhos).toEqual([]);
    },
  );

  it.each([[undefined], ['off'], ['ON'], [' on']])(
    '503 LI_CHAMADAS_DESLIGADAS with the read switch %j — one chamada-bloqueada line, zero reads; before the tasks valve',
    async (chave) => {
      h.db = DB_PROIBIDO;
      ambiente({ LOJA_INTEGRADA_CHAMADAS: chave, LOJA_INTEGRADA_TASKS_DISABLED: '1' });
      const { res, saida } = await comSaida(() => post(corpo()));
      expect(await recusa(res)).toEqual([503, CODIGO_ERRO_LI.chamadasDesligadas]);
      expect(saida).toHaveLength(1);
      expect(saida[0]).toMatchObject({
        evento: 'chamada-bloqueada',
        operacao: 'anuncioStatus',
        conta: CONTA,
      });
    },
  );

  it("503 LI_TAREFAS_DESLIGADAS with TASKS_DISABLED exactly '1' — before the region; ⚠️ NEAR-MISS: 'true' leaves it open", async () => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_TASKS_DISABLED: '1', LOJA_INTEGRADA_TASKS_REGION: undefined });
    expect(await recusa(await post(corpo()))).toEqual([503, CODIGO_ERRO_LI.tarefasDesligadas]);
    h.db = asDb(db);
    ambiente({ LOJA_INTEGRADA_TASKS_DISABLED: 'true' });
    expect((await comSaida(() => post(corpo()))).res.status).toBe(200);
  });

  it('a missing region is a 500 (MissingRegionError) BEFORE any read — never a guessed queue', async () => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_TASKS_REGION: undefined });
    await expect(post(corpo())).rejects.toBeInstanceOf(MissingRegionError);
    expect(h.caminhos).toEqual([]);
  });

  it.each<[string, string, DocData | null, string, number, string]>([
    ['missing', 'conta-ausente', null, pausar, 404, CODIGO_ERRO_LI.contaNaoEncontrada],
    [
      'of another channel',
      CONTA,
      { tipo: INTEGRACAO_TIPO.mercadoLivre },
      pausar,
      404,
      CODIGO_ERRO_LI.contaNaoEncontrada,
    ],
    ['inactive, a Pausar', CONTA, { ativo: false }, pausar, 409, CODIGO_ERRO_LI.contaInativa],
    ['inactive, a Reativar', CONTA, { ativo: false }, reativar, 409, CODIGO_ERRO_LI.contaInativa],
  ])(
    'a conta %s: one read, nothing written or enqueued',
    async (_caso, contaId, over, acao, status, codigo) => {
      if (over !== null) seedOver(`integracao/${CONTA}`, over);
      const { res, saida } = await comSaida(() => post(corpo({ contaId, acao })));
      expect(await recusa(res)).toEqual([status, codigo]);
      expect(db.leituras).toEqual([`integracao/${contaId}`]);
      expect([db.consultas, db.escritas, h.tarefas, saida]).toEqual([[], [], [], []]);
    },
  );
});

describe('POST …/anuncio-status — the starts', () => {
  const linhaDe = (over: DocData) => ({
    idLi: null,
    resultado: 'enfileirado',
    motivo: null,
    mensagem: MENSAGEM_INICIO_ANUNCIO_LI.pausaNaFila,
    ...over,
  });
  const doPai = { produtoId: RAIZ, solicitadoId: FILHO, produtoNome: 'Produto A' };
  const daOutra = { produtoId: OUTRA, solicitadoId: OUTRA, produtoNome: 'Produto B' };
  const linhaDeLog = (over: DocData = {}) => ({
    severity: 'INFO',
    message: '[loja-integrada/anuncio-status] respondido',
    integracaoId: CONTA,
    acao: pausar,
    modo: 'on',
    solicitados: 2,
    familias: 2,
    enfileirados: 2,
    pulados: 0,
    falhas: 0,
    ...over,
  });

  it('200, whole: a row and a run per main product, ONE task each on the WRITES queue, ONE line of counts', async () => {
    const { res, saida } = await comSaida(() => post(corpo()));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const resposta = await corpoDe(res);
    expect(resposta).toStrictEqual({
      contaId: CONTA,
      acao: pausar,
      modo: 'on',
      listings: [linhaDe(doPai), linhaDe(daOutra)],
      produtosSemEnvio: [],
    });
    expect(respostaAnuncioStatusLiSchema.parse(resposta)).toEqual(resposta);
    const execucoes = [RAIZ, OUTRA].map((raiz) => {
      const doc = db.ler(docDe(raiz));
      expect(doc).toMatchObject({
        acao: pausar,
        estado: ESTADO_ANUNCIO_LI.executando,
        seq: 0,
        atualizadoEm: AGORA,
      });
      expect(doc?.execucao).toMatch(/^[0-9a-f-]{36}$/);
      return { produtoId: raiz, execucao: doc?.execucao };
    });
    expect(execucoes[0]?.execucao).not.toBe(execucoes[1]?.execucao);
    expect(new Set(h.caminhos)).toEqual(new Set([FILA]));
    expect(h.tarefas).toHaveLength(2);
    expect(h.tarefas).toEqual(
      expect.arrayContaining(
        execucoes.map((e) => ({ tipo: 'anuncio', contaId: CONTA, ...e, seq: 0 })),
      ),
    );
    expect(saida).toStrictEqual([linhaDeLog()]);
  });

  it('a Reativar with the valve in test ⇒ the same rows, the test’s sentence and mode', async () => {
    ambiente({ LOJA_INTEGRADA_MODO_ANUNCIO: 'dry-run' });
    const { res, saida } = await comSaida(() => post(corpo({ acao: reativar })));
    const mensagem = MENSAGEM_INICIO_ANUNCIO_LI.simulacaoNaFila;
    expect(await corpoDe(res)).toStrictEqual({
      contaId: CONTA,
      acao: reativar,
      modo: 'dry-run',
      listings: [linhaDe({ ...doPai, mensagem }), linhaDe({ ...daOutra, mensagem })],
      produtosSemEnvio: [],
    });
    expect(saida).toStrictEqual([linhaDeLog({ acao: reativar, modo: 'dry-run' })]);
    expect(h.tarefas).toHaveLength(2);
  });

  it('a skipped and an unreadable product ⇒ still 200, the counts, and ONE error line naming the document’s product', async () => {
    db.seed(docDe(OUTRA), { contaId: CONTA, produtoId: OUTRA, estado: 'estado-futuro' });
    const produtoIds = ['prod-sumido', OUTRA, RAIZ];
    const { res, saida } = await comSaida(() => post(corpo({ produtoIds })));
    expect(res.status).toBe(200);
    const { listings } = respostaAnuncioStatusLiSchema.parse(await corpoDe(res));
    expect(listings.map((l) => [l.produtoId, l.resultado, l.motivo])).toEqual([
      ['prod-sumido', 'pulado', 'produto-ausente'],
      [OUTRA, 'falha', 'documento-ilegivel'],
      [RAIZ, 'enfileirado', null],
    ]);
    expect(saida).toStrictEqual([
      linhaDeLog({ solicitados: 3, familias: 3, enfileirados: 1, pulados: 1, falhas: 1 }),
      {
        severity: 'ERROR',
        message: '[loja-integrada/anuncio-status] documento-ilegivel',
        integracaoId: CONTA,
        produtoId: OUTRA,
        acao: pausar,
      },
    ]);
  });

  it('an unreadable document reached through a variation ⇒ the error line names the document’s product', async () => {
    db.seed(docDe(RAIZ), { contaId: CONTA, produtoId: RAIZ, estado: 'estado-futuro' });
    const { saida } = await comSaida(() => post(corpo({ produtoIds: [FILHO] })));
    expect(saida[1]).toMatchObject({ severity: 'ERROR', produtoId: RAIZ });
  });

  it('the queue does not answer ⇒ 200 with failed rows; the same request again ⇒ queued', async () => {
    h.falha = falhaDoFunctions('unknown-error', 503);
    const { saida } = await comSaida(() => post(corpo()));
    expect(saida).toStrictEqual([linhaDeLog({ enfileirados: 0, falhas: 2 })]);
    h.falha = null;
    vi.setSystemTime(AGORA + 1000);
    const { saida: depois } = await comSaida(() => post(corpo()));
    expect(depois).toStrictEqual([linhaDeLog()]);
    expect(h.tarefas).toHaveLength(2);
  });

  it('a queue refusal that is not temporary is rethrown, and no document is left running', async () => {
    h.falha = falhaDoFunctions('permission-denied', 403);
    const { saida } = await comSaida(async () => {
      await expect(post(corpo())).rejects.toMatchObject({ code: 'functions/permission-denied' });
      return new Response();
    });
    expect(saida).toEqual([]);
    for (const raiz of [RAIZ, OUTRA]) {
      expect(db.ler(docDe(raiz))).toMatchObject({
        estado: ESTADO_ANUNCIO_LI.erro,
        codigo: 'fila',
      });
    }
  });
});

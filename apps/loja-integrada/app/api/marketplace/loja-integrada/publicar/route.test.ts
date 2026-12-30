/**
 * `POST /api/marketplace/loja-integrada/publicar` — an Enviar (master plan step 11), through the
 * real start core (`lib/lojaIntegrada/anuncio/inicioEnviar.ts`) and the real App Hosting root
 * (`lib/firebase/filasLi.ts`) against the fake. The ORDER of the refusals is the contract: each one
 * is tested with the next one's condition also true.
 *
 * It mocks the Admin singleton and the Admin SDK's `getFunctions` (a recording Cloud Tasks), and
 * stubs the global `fetch` to THROW for the whole file. Every client factory of the Loja Integrada
 * package is a tripwire, and so is every module that would let the route's graph reach the store or
 * run the job itself. Every value is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRegionError } from '@delfrance/core/region';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  CODIGO_ERRO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  COLECAO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  INTEGRACAO_TIPO,
  MENSAGEM_INICIO_ANUNCIO_LI,
  erroContaLojaIntegradaSchema,
  idAnuncioLi,
  respostaPublicarLiSchema,
} from '@delfrance/schemas';

import { type DocData, FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { falhaDoFunctions } from '@/lib/lojaIntegrada/testing/falhaDeEnfileiramento';
import { seedLinkFilho } from '@/lib/lojaIntegrada/testing/reconcileEstoqueLi';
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
    throw new Error(`a rota de anúncio não constrói ${nome}`);
  };
  return {
    ...original,
    criarClienteLeituraLi: armadilha('criarClienteLeituraLi'),
    criarClienteEscritaLi: armadilha('criarClienteEscritaLi'),
    validarPersonalToken: armadilha('validarPersonalToken'),
    criarLeitorCdnLi: armadilha('criarLeitorCdnLi'),
  };
});
/** What would let the route call the store, or run the job in the request. */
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

// The family's seed lives beside a rig that runs the job: loaded once the route's graph has been.
for (const modulo of ARMADILHAS) vi.doUnmock(modulo);
const {
  CONTA_ENVIAR_LI: CONTA,
  FICHA_ENVIAR_LI: FICHA,
  FILHO_2_ENVIAR_LI: FILHO_2,
  FILHO_ENVIAR_LI: FILHO,
  ID_FILHO_2_ENVIAR_LI: ID_FILHO_2,
  RAIZ_ENVIAR_LI: RAIZ,
  seedFamiliaEnviarLi,
} = await import('@/lib/lojaIntegrada/testing/rigEnviarLi');
const { PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS } =
  await import('@/lib/lojaIntegrada/anuncio/estadoAnuncio');

const URL_ROTA = 'http://localhost:3010/api/marketplace/loja-integrada/publicar';
const REGIAO = 'southamerica-east1';
const FILA = `locations/${REGIAO}/functions/filaEscritaLojaIntegrada`;
const DOC = `${COLECAO_ANUNCIO_LI}/${idAnuncioLi(CONTA, RAIZ)}`;
/** 2027-01-15T15:00:10Z. */
const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);
const DESCRICAO_DIGITADA = 'descricao digitada pelo operador';
const FICHA_DIGITADA = { ...FICHA, descricao: DESCRICAO_DIGITADA };

function post(corpo: unknown, o: { readonly semAuth?: boolean; readonly bruto?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.semAuth !== true) headers.authorization = 'Bearer id-token-de-teste';
  return POST(
    new Request(URL_ROTA, { method: 'POST', headers, body: o.bruto ?? JSON.stringify(corpo) }),
  );
}

const corpo = (over: Record<string, unknown> = {}) => ({
  contaId: CONTA,
  produtoId: RAIZ,
  ficha: FICHA_DIGITADA,
  fichaVistaEm: null,
  opcoes: { mostrar: false, baixarPreco: false },
  ...over,
});

function ambiente(over: Record<string, string | undefined> = {}): void {
  const base: Record<string, string | undefined> = {
    LOJA_INTEGRADA_MODO_ANUNCIO: 'on',
    LOJA_INTEGRADA_CANARIO_ANUNCIO: `${CONTA}:erp:${RAIZ}`,
    // Not gates of this route.
    LOJA_INTEGRADA_MODO_PRECO: undefined,
    LOJA_INTEGRADA_MODO_ESTOQUE: undefined,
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

/** The answer, and every line written to stdout while it was built. */
async function comSaida(
  acao: () => Promise<Response>,
): Promise<{ res: Response; saida: string[] }> {
  const saida: string[] = [];
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((t) => {
    saida.push(String(t));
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
const tirarNomeDoFilho = () => {
  seedOver(`produtos/${FILHO}`, { nome: '' });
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
    throw new Error('a rota de anúncio não chama nada fora do ERP');
  });
  vi.stubGlobal('fetch', fetchFalso);
  console_ = espiarConsole();
  ambiente();
  seedFamiliaEnviarLi(db);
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

describe('POST …/publicar — the refusal ladder (each before any read, nothing enqueued)', () => {
  it('401 without a bearer token; 403 for integracao.read only — before a bad body is looked at', async () => {
    h.db = DB_PROIBIDO;
    expect((await post(null, { semAuth: true, bruto: 'x' })).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(LEITOR);
    expect((await post(null, { bruto: 'x' })).status).toBe(403);
    expect(h.caminhos).toEqual([]);
  });

  const { descricao: _descricao, ...FICHA_SEM_DESCRICAO } = FICHA_DIGITADA;
  it.each<[string, unknown, string | undefined]>([
    ['not JSON', undefined, 'não é json'],
    ['a card with a missing field', corpo({ ficha: FICHA_SEM_DESCRICAO }), undefined],
    ['an extra key (a price)', corpo({ preco: 1111 }), undefined],
    ['a conta id that is none', corpo({ contaId: 'a:b' }), undefined],
    ['a path-shaped produto id', corpo({ produtoId: 'a/b' }), undefined],
    ['no choices', corpo({ opcoes: {} }), undefined],
  ])('400 LI_CORPO_INVALIDO for %s — before the valves', async (_caso, c, bruto) => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_MODO_ANUNCIO: undefined });
    expect(await recusa(await post(c, bruto === undefined ? {} : { bruto }))).toEqual([
      400,
      CODIGO_ERRO_LI.corpoInvalido,
    ]);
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
      const daValvula = saida.map((l) => JSON.parse(l) as unknown);
      expect(daValvula).toMatchObject(
        Array.from({ length: linhas }, () => ({ evento: 'valvula', conta: CONTA })),
      );
      expect(saida).toHaveLength(linhas);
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
      expect(JSON.parse(saida[0] ?? '')).toMatchObject({
        evento: 'chamada-bloqueada',
        operacao: 'publicarAnuncio',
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
    expect((await post(corpo())).status).toBe(202);
  });

  it('a missing region is a 500 (MissingRegionError) BEFORE any read — never a guessed queue', async () => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_TASKS_REGION: undefined });
    await expect(post(corpo())).rejects.toBeInstanceOf(MissingRegionError);
    expect(h.caminhos).toEqual([]);
  });

  it.each<[string, string, DocData | null, number, string]>([
    ['missing', 'conta-ausente', null, 404, CODIGO_ERRO_LI.contaNaoEncontrada],
    [
      'of another channel',
      CONTA,
      { tipo: INTEGRACAO_TIPO.mercadoLivre },
      404,
      CODIGO_ERRO_LI.contaNaoEncontrada,
    ],
    ['inactive', CONTA, { ativo: false }, 409, CODIGO_ERRO_LI.contaInativa],
  ])(
    'a conta %s: one read, nothing written or enqueued',
    async (_caso, contaId, over, status, codigo) => {
      if (over !== null) seedOver(`integracao/${CONTA}`, over);
      const { res, saida } = await comSaida(() => post(corpo({ contaId })));
      expect(await recusa(res)).toEqual([status, codigo]);
      expect(db.leituras).toEqual([`integracao/${contaId}`]);
      expect([db.consultas, db.escritas, h.tarefas, saida]).toEqual([[], [], [], []]);
    },
  );
});

describe('POST …/publicar — the start', () => {
  it('202 with the run, the mode and the card’s stamp; the document stored; ONE task on the WRITES queue', async () => {
    const opcoes = { mostrar: true, baixarPreco: true };
    const { res, saida } = await comSaida(() =>
      post(corpo({ opcoes, confirmouAusencia: 'SKU-A' })),
    );
    expect(res.status).toBe(202);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const resposta = await corpoDe(res);
    expect(respostaPublicarLiSchema.parse(resposta)).toEqual(resposta);
    const doc = db.ler(DOC);
    expect(doc).toMatchObject({
      estado: ESTADO_ANUNCIO_LI.executando,
      seq: 0,
      ficha: FICHA_DIGITADA,
      fichaEm: AGORA,
      opcoes,
      ausenciaConfirmada: 'SKU-A',
    });
    const execucao = doc?.execucao;
    expect(execucao).toMatch(/^[0-9a-f-]{36}$/);
    expect(resposta).toEqual({ execucao, modo: 'on', fichaEm: AGORA });
    expect(h.caminhos).toEqual([FILA]);
    expect(h.tarefas).toEqual([
      { tipo: 'anuncio', contaId: CONTA, produtoId: RAIZ, execucao, seq: 0 },
    ]);
    // ONE line, whole: ids and the mode, nothing typed.
    expect(saida.map((l) => JSON.parse(l) as unknown)).toEqual([
      {
        severity: 'INFO',
        message: '[loja-integrada/publicar] iniciado',
        integracaoId: CONTA,
        produtoId: RAIZ,
        modo: 'on',
        execucao,
      },
    ]);
  });

  it('⚠️ NEAR-MISS: no confirmed absence ⇒ none stored', async () => {
    expect((await post(corpo())).status).toBe(202);
    expect(db.ler(DOC)).toMatchObject({
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
    });
  });

  it.each([
    { mostrar: true, baixarPreco: false },
    { mostrar: false, baixarPreco: true },
  ])('one choice never stands for the other: %j', async (opcoes) => {
    expect((await post(corpo({ opcoes }))).status).toBe(202);
    expect(db.ler(DOC)?.opcoes).toEqual(opcoes);
  });

  it.each<[string, number, () => unknown]>([
    ['a start', 202, () => undefined],
    ['a refused click', 422, tirarNomeDoFilho],
    [
      'a click whose job could not be queued',
      503,
      () => {
        h.falha = falhaDoFunctions('unknown-error', 503);
      },
    ],
  ])(
    '%s, the clock moving during its write ⇒ the stamp answered is the stored one',
    async (_caso, status, preparar) => {
      preparar();
      db.antesDaProximaEscrita(DOC, () => {
        vi.setSystemTime(AGORA + 5);
      });
      const res = await post(corpo());
      expect(res.status).toBe(status);
      expect(db.ler(DOC)?.fichaEm).toBe(AGORA);
      expect(await corpoDe(res)).toMatchObject({ fichaEm: AGORA });
    },
  );

  it.each<[string, Record<string, string>, readonly string[]]>([
    ['on ⇒ `fluxo-fechado`', {}, [CODIGO_RECUSA_ANUNCIO_LI.fluxoFechado]],
    ['at dry-run ⇒ not refused for them', { LOJA_INTEGRADA_MODO_ANUNCIO: 'dry-run' }, []],
  ])(
    'a variation new to the store, the price and stock flows closed, the valve %s',
    async (_caso, over, esperadas) => {
      ambiente(over);
      seedFamiliaEnviarLi(db, { segundoFilho: {} });
      await produtoLojaIntegradaLinkCollection
        .docRef(asDb(db), { produtoId: FILHO_2 }, 'link-502')
        .delete();
      const { recusas } = erroContaLojaIntegradaSchema.parse(await corpoDe(await post(corpo())));
      const codigos = (recusas ?? []).map((r) => r.codigo);
      expect(codigos).not.toEqual([]);
      expect(codigos.filter((c) => c === CODIGO_RECUSA_ANUNCIO_LI.fluxoFechado)).toEqual(esperadas);
    },
  );

  it.each([
    ['a family off the canary list', { LOJA_INTEGRADA_CANARIO_ANUNCIO: `${CONTA}:erp:outro` }],
    ['an unset canary list', { LOJA_INTEGRADA_CANARIO_ANUNCIO: undefined }],
    ['the valve at dry-run', { LOJA_INTEGRADA_MODO_ANUNCIO: 'dry-run' }],
  ])('%s ⇒ 202 too, and the answer says dry-run', async (_caso, over) => {
    ambiente(over);
    const res = await post(corpo());
    expect([res.status, await corpoDe(res)]).toEqual([
      202,
      { execucao: db.ler(DOC)?.execucao, modo: 'dry-run', fichaEm: AGORA },
    ]);
    expect(h.tarefas).toHaveLength(1);
  });

  it('one more variation costs the three reads `prazos.test.ts` budgets: its links, its store id’s owners, the other owner', async () => {
    const leituras = async () => {
      const antes = db.leituras.length + db.consultas.length;
      await post(corpo());
      return db.leituras.length + db.consultas.length - antes;
    };
    const deUma = await leituras();
    // Its rounds outside the variations, for a root with no other owner and no size chart, and this
    // variation’s two.
    expect(deUma).toBe(9 + 2);
    db = new FakeDb();
    h.db = asDb(db);
    seedFamiliaEnviarLi(db, { segundoFilho: {} });
    seedLinkFilho(db, 'outro-produto', 'link-outro', CONTA, ID_FILHO_2);
    expect((await leituras()) - deUma).toBe(3);
  });

  it('a double click ⇒ one 202, one 409, ONE document, ONE task', async () => {
    const respostas = await Promise.all([post(corpo()), post(corpo())]);
    expect(respostas.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(db.caminhos().filter((c) => c.startsWith(COLECAO_ANUNCIO_LI))).toEqual([DOC]);
    expect(h.tarefas).toHaveLength(1);
  });

  it('a queue failure ⇒ 503 with the card’s stamp; the same click again ⇒ 202', async () => {
    h.falha = falhaDoFunctions('unknown-error', 503);
    expect(await recusa(await post(corpo()))).toEqual([503, CODIGO_ERRO_LI.anuncioNaoIniciado]);
    expect(db.ler(DOC)).toMatchObject({ estado: ESTADO_ANUNCIO_LI.erro, codigo: 'fila' });
    h.falha = null;
    vi.setSystemTime(AGORA + 1000);
    expect((await post(corpo())).status).toBe(202);
    expect(db.ler(DOC)).toMatchObject({ estado: ESTADO_ANUNCIO_LI.executando });
    expect(h.tarefas).toHaveLength(1);
  });

  it('a queue refusal that is not temporary is rethrown, and no document is left running', async () => {
    h.falha = falhaDoFunctions('permission-denied', 403);
    const { saida } = await comSaida(async () => {
      await expect(post(corpo())).rejects.toMatchObject({ code: 'functions/permission-denied' });
      return new Response();
    });
    expect(saida).toEqual([]);
    expect(db.ler(DOC)).toMatchObject({ estado: ESTADO_ANUNCIO_LI.erro, codigo: 'fila' });
  });
});

describe('POST …/publicar — each answer of the core, whole, with its one line', () => {
  const SEM_NOME = {
    codigo: CODIGO_RECUSA_ANUNCIO_LI.nomeVazio,
    produtoId: FILHO,
    mensagem: expect.any(String) as unknown,
  };
  /** The same click, sent before and finished. */
  const jaEnviado = async () => {
    await post(corpo());
    seedOver(DOC, { estado: ESTADO_ANUNCIO_LI.concluido });
  };
  const erro = (code: string, error: unknown, over: DocData = {}) => ({ error, code, ...over });

  it.each<{
    kind: string;
    caso: string;
    preparar: () => unknown;
    clique?: Record<string, unknown>;
    status: number;
    resposta: DocData;
    linha?: DocData;
    severity?: string;
  }>([
    {
      kind: 'em-andamento',
      caso: 'a running job',
      preparar: () => post(corpo()),
      status: 409,
      resposta: erro(CODIGO_ERRO_LI.anuncioEmAndamento, MENSAGEM_INICIO_ANUNCIO_LI.emAndamento),
    },
    {
      kind: 'ficha-desatualizada',
      caso: 'a page opened on an older card, the stored stamp in the answer',
      preparar: jaEnviado,
      clique: { ficha: FICHA, fichaVistaEm: AGORA - 1 },
      status: 409,
      resposta: erro(
        CODIGO_ERRO_LI.fichaDesatualizada,
        MENSAGEM_INICIO_ANUNCIO_LI.fichaDesatualizada,
        { fichaEm: AGORA },
      ),
    },
    {
      kind: 'ficha-desatualizada',
      caso: 'a page showing a card the ERP no longer holds: the stamp is null, and sent',
      preparar: () => undefined,
      clique: { fichaVistaEm: AGORA - 1 },
      status: 409,
      resposta: erro(
        CODIGO_ERRO_LI.fichaDesatualizada,
        MENSAGEM_INICIO_ANUNCIO_LI.fichaDesatualizada,
        { fichaEm: null },
      ),
    },
    {
      kind: 'recusado',
      caso: 'a variation with no name: the refusal without its params, the saved card’s stamp',
      preparar: tirarNomeDoFilho,
      status: 422,
      resposta: erro(CODIGO_ERRO_LI.anuncioRecusado, expect.any(String), {
        recusas: [SEM_NOME],
        fichaEm: AGORA,
      }),
      linha: { recusas: 1, codigos: 'nome-vazio' },
    },
    {
      kind: 'recusado',
      caso: 'two refusals of one code and one of another: each code once in the line, in order',
      preparar: () => {
        seedOver(`produtos/${RAIZ}`, { nome: '', sku: '' });
        tirarNomeDoFilho();
      },
      status: 422,
      resposta: erro(CODIGO_ERRO_LI.anuncioRecusado, expect.any(String), {
        recusas: expect.arrayContaining([SEM_NOME]) as unknown,
        fichaEm: AGORA,
      }),
      linha: { recusas: 3, codigos: 'nome-vazio,sku-vazio' },
    },
    {
      kind: 'recusado',
      caso: 'a variation as the product: nothing saved, so no stamp at all',
      preparar: () => undefined,
      clique: { produtoId: FILHO },
      status: 422,
      resposta: erro(CODIGO_ERRO_LI.anuncioRecusado, expect.any(String), {
        recusas: [{ ...SEM_NOME, codigo: CODIGO_RECUSA_ANUNCIO_LI.naoERaiz }],
      }),
      // Its own family, which the canary list does not name.
      linha: { produtoId: FILHO, modo: 'dry-run', recusas: 1, codigos: 'nao-e-raiz' },
    },
    {
      kind: 'recusado',
      caso: 'a job past its running window, not ended: nothing saved, so no stamp at all',
      preparar: async () => {
        await post(corpo());
        seedOver(DOC, { atualizadoEm: AGORA - PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS });
        tirarNomeDoFilho();
      },
      status: 422,
      resposta: erro(CODIGO_ERRO_LI.anuncioRecusado, expect.any(String), { recusas: [SEM_NOME] }),
      linha: { recusas: 1, codigos: 'nome-vazio' },
    },
    {
      kind: 'fila',
      caso: 'the queue does not answer: the saved card’s stamp',
      preparar: () => {
        h.falha = falhaDoFunctions('unknown-error', 503);
      },
      status: 503,
      resposta: erro(
        CODIGO_ERRO_LI.anuncioNaoIniciado,
        'Não foi possível começar. Tente de novo.',
        {
          fichaEm: AGORA,
        },
      ),
    },
    {
      kind: 'em-conflito',
      caso: 'a write that keeps losing',
      preparar: async () => {
        await jaEnviado();
        for (let i = 0; i < 3; i += 1) {
          db.antesDaProximaEscrita(DOC, () => {
            seedOver(DOC, { toque: i });
          });
        }
      },
      status: 503,
      resposta: erro(CODIGO_ERRO_LI.anuncioEmConflito, MENSAGEM_INICIO_ANUNCIO_LI.emConflito),
    },
    {
      kind: 'documento-ilegivel',
      caso: 'a stored state nobody knows',
      preparar: async () => {
        await post(corpo());
        seedOver(DOC, { estado: 'estado-futuro' });
      },
      status: 500,
      resposta: erro(CODIGO_ERRO_LI.anuncioIlegivel, MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel),
      severity: 'ERROR',
    },
  ])(
    '$kind — $caso',
    async ({ kind, preparar, clique, status, resposta, linha, severity = 'INFO' }) => {
      await comSaida(async () => {
        await preparar();
        return new Response();
      });
      const { res, saida } = await comSaida(() => post(corpo(clique)));
      const dado = await corpoDe(res);
      expect(res.status).toBe(status);
      expect(dado).toStrictEqual(resposta);
      expect(erroContaLojaIntegradaSchema.parse(dado)).toEqual(dado);
      expect(saida.map((l) => JSON.parse(l) as unknown)).toStrictEqual([
        {
          severity,
          message: `[loja-integrada/publicar] ${kind}`,
          integracaoId: CONTA,
          produtoId: RAIZ,
          modo: 'on',
          ...linha,
        },
      ]);
      expect(saida.join('')).not.toMatch(/SKU-A|descricao digitada/);
    },
  );
});

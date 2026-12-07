/**
 * `POST /api/marketplace/loja-integrada/enviar-precos` — the manual price push (master plan step
 * 13, PR 13-g), through the real core (`lib/lojaIntegrada/preco/envioManualPrecoLi.ts`) and the
 * real App Hosting root (`lib/firebase/filasLi.ts`) against the fake. The ORDER of the refusals is
 * the contract: each one is tested with the next one's condition also true.
 *
 * It mocks the Admin singleton (`verifyIdToken`, the Firestore handle, the app) and the Admin SDK's
 * `getFunctions` (a recording Cloud Tasks that answers a repeated name with the SDK's own
 * already-exists), and stubs the global `fetch` to THROW for the whole file. The Loja Integrada
 * package is the REAL one with every client factory replaced by a tripwire, and the context
 * loaders, the park, the pacer, the credential modules and the price send run are tripwires that
 * flag themselves if anything in the route's graph loads them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRegionError } from '@delfrance/core/region';
import {
  CODIGO_ERRO_LI,
  ORIGEM_TAREFA_PRECO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  TIPO_TAREFA_PRECO_LI,
  erroContaLojaIntegradaSchema,
  respostaEnvioPrecoLiSchema,
} from '@delfrance/schemas';

import { type DocData, FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { falhaDoFunctions } from '@/lib/lojaIntegrada/testing/falhaDeEnfileiramento';
import {
  seedContaComDeposito,
  seedLinkFilho,
} from '@/lib/lojaIntegrada/testing/reconcileEstoqueLi';
import { ESCRITOR, LEITOR, espiarConsole } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  db: undefined as unknown,
  carregados: [] as string[],
  clientes: [] as string[],
  caminhos: [] as string[],
  tarefas: [] as { tarefa: { produtoId: string }; opcoes: { id: string; scheduleTime?: Date } }[],
  nomes: new Set<string>(),
  falhar: null as ((produtoId: string) => Error | null) | null,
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
          enqueue: async (
            tarefa: { produtoId: string },
            opcoes: { id: string; scheduleTime?: Date },
          ) => {
            await Promise.resolve();
            const falha = h.falhar?.(tarefa.produtoId) ?? null;
            if (falha !== null) throw falha;
            if (h.nomes.has(opcoes.id)) throw falhaDoFunctions('task-already-exists', 409);
            h.nomes.add(opcoes.id);
            h.tarefas.push({ tarefa, opcoes });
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
    throw new Error(`a rota de preço não constrói ${nome}`);
  };
  return {
    ...original,
    criarClienteLeituraLi: armadilha('criarClienteLeituraLi'),
    criarClienteEscritaLi: armadilha('criarClienteEscritaLi'),
    validarPersonalToken: armadilha('validarPersonalToken'),
    criarLeitorCdnLi: armadilha('criarLeitorCdnLi'),
  };
});
for (const modulo of [
  'contexto',
  'contextoEscrita',
  'estacionamento',
  'ritmo',
  'credentialStore',
  'credencial',
  'contas',
]) {
  vi.doMock(`@/lib/lojaIntegrada/core/${modulo}`, () => {
    h.carregados.push(`core/${modulo}`);
    return {};
  });
}
for (const modulo of ['processarPreco', 'planoPrecoLi']) {
  vi.doMock(`@/lib/lojaIntegrada/preco/${modulo}`, () => {
    h.carregados.push(`preco/${modulo}`);
    return {};
  });
}

const { POST } = await import('./route');

const URL_ROTA = 'http://localhost:3010/api/marketplace/loja-integrada/enviar-precos';
const CONTA = 'conta-li-precos';
const REGIAO = 'southamerica-east1';
const TABELA = { tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n' };
/** 2027-01-15T15:00:10Z. */
const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);

function post(corpo: unknown, o: { readonly semAuth?: boolean; readonly bruto?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.semAuth !== true) headers.authorization = 'Bearer id-token-de-teste';
  return POST(
    new Request(URL_ROTA, { method: 'POST', headers, body: o.bruto ?? JSON.stringify(corpo) }),
  );
}

const corpo = (over: Record<string, unknown> = {}) => ({
  contaId: CONTA,
  produtoIds: ['pai-1'],
  ...over,
});

function seedFamilia(db: FakeDb, filhos = 2): void {
  db.seed('produtos/pai-1', { nome: 'Pai', paiId: null, integracoesComProduto: [CONTA] });
  for (let n = 1; n <= filhos; n += 1) {
    const id = `f${String(n)}`;
    db.seed(`produtos/${id}`, {
      nome: `Filho ${id}`,
      paiId: 'pai-1',
      integracoesComProduto: [CONTA],
    });
    seedLinkFilho(db, id, `l-${id}`, CONTA, 100 + n);
  }
}

function ambiente(over: Record<string, string | undefined> = {}): void {
  const base: Record<string, string | undefined> = {
    LOJA_INTEGRADA_MODO_PRECO: 'on',
    // The stock valve is not a gate of this route.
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(AGORA);
  db = new FakeDb();
  h.db = asDb(db);
  h.caminhos.length = 0;
  h.tarefas.length = 0;
  h.nomes.clear();
  h.falhar = null;
  h.verifyIdToken.mockResolvedValue(ESCRITOR);
  fetchFalso = vi.fn(() => {
    throw new Error('a rota de envio de preço não chama nada fora do ERP');
  });
  vi.stubGlobal('fetch', fetchFalso);
  console_ = espiarConsole();
  ambiente();
  // ⚠️ No depósito: a price send needs none.
  seedContaComDeposito(db, CONTA, null, TABELA);
});

afterEach(() => {
  console_.restaurar();
  expect(fetchFalso).not.toHaveBeenCalled();
  expect(h.carregados).toEqual([]);
  expect(h.clientes).toEqual([]);
  expect(db.escritas).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST …/enviar-precos — the refusal ladder (each before any read, nothing enqueued)', () => {
  it('401 without a bearer token; 403 for integracao.read only — before a bad body is looked at', async () => {
    h.db = DB_PROIBIDO;
    expect((await post(null, { semAuth: true, bruto: 'x' })).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(LEITOR);
    expect((await post(null, { bruto: 'x' })).status).toBe(403);
    expect(h.caminhos).toEqual([]);
  });

  it.each<[string, unknown, string | undefined]>([
    ['not JSON', undefined, 'não é json'],
    ['an extra key (a price)', corpo({ preco: 1111 }), undefined],
    ['no ids', corpo({ produtoIds: [] }), undefined],
    [
      '201 ids',
      corpo({ produtoIds: Array.from({ length: 201 }, (_, i) => `p${String(i)}`) }),
      undefined,
    ],
    ["baixarPreco as the text 'true'", corpo({ baixarPreco: 'true' }), undefined],
    ['a path-shaped id', corpo({ produtoIds: ['a/b'] }), undefined],
  ])('400 LI_CORPO_INVALIDO for %s — before the valves', async (_caso, c, bruto) => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_MODO_PRECO: undefined });
    expect(await recusa(await post(c, bruto === undefined ? {} : { bruto }))).toEqual([
      400,
      CODIGO_ERRO_LI.corpoInvalido,
    ]);
  });

  it.each([
    [undefined, 0],
    ['', 0],
    ['off', 0],
    ['ON ', 1],
    [' on', 1],
    ['true', 1],
  ])(
    '503 LI_PRECO_DESLIGADO with the price valve %j — zero reads, zero enqueues, %i valve line(s); before the read switch (no chamada-bloqueada line)',
    async (valvula, linhasDaValvula) => {
      h.db = DB_PROIBIDO;
      ambiente({ LOJA_INTEGRADA_MODO_PRECO: valvula, LOJA_INTEGRADA_CHAMADAS: undefined });
      const { res, saida } = await comSaida(() => post(corpo()));
      expect(await recusa(res)).toEqual([503, CODIGO_ERRO_LI.precoDesligado]);
      expect(saida.filter((l) => l.includes('"evento":"valvula"'))).toHaveLength(linhasDaValvula);
      expect(saida.filter((l) => l.includes('chamada-bloqueada'))).toEqual([]);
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
      const bloqueadas = saida.filter((l) => l.includes('chamada-bloqueada'));
      expect(bloqueadas).toHaveLength(1);
      expect(bloqueadas[0]).toContain('enviarPrecoManual');
    },
  );

  it("503 LI_TAREFAS_DESLIGADAS with TASKS_DISABLED exactly '1' — before the region; ⚠️ NEAR-MISS: ' 1' leaves it open", async () => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_TASKS_DISABLED: '1', LOJA_INTEGRADA_TASKS_REGION: undefined });
    expect(await recusa(await post(corpo()))).toEqual([503, CODIGO_ERRO_LI.tarefasDesligadas]);
    h.db = asDb(db);
    seedFamilia(db);
    ambiente({ LOJA_INTEGRADA_TASKS_DISABLED: ' 1' });
    expect((await post(corpo())).status).toBe(200);
  });

  it('a missing region is a 500 (MissingRegionError) BEFORE any read — never a guessed queue', async () => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_TASKS_REGION: undefined });
    await expect(post(corpo())).rejects.toBeInstanceOf(MissingRegionError);
    expect(h.caminhos).toEqual([]);
  });
});

describe('POST …/enviar-precos — the conta (ONE uncached read)', () => {
  it.each<[string, DocData | null, number, string]>([
    ['missing', null, 404, CODIGO_ERRO_LI.contaNaoEncontrada],
    ['of another channel', { ...TABELA, tipo: 99 }, 404, CODIGO_ERRO_LI.contaNaoEncontrada],
    ['inactive', { ...TABELA, ativo: false }, 409, CODIGO_ERRO_LI.contaInativa],
    ['with no normal tabela', {}, 409, CODIGO_ERRO_LI.contaSemTabelaNormal],
  ])('a conta %s: one read, nothing enqueued', async (_caso, over, status, codigo) => {
    seedFamilia(db);
    const contaId = over === null ? 'conta-ausente' : CONTA;
    if (over !== null) seedContaComDeposito(db, CONTA, 'documents/depositos/dep-1', over);
    expect(await recusa(await post(corpo({ contaId })))).toEqual([status, codigo]);
    expect(db.leituras).toEqual([`integracao/${contaId}`]);
    expect(db.consultas).toEqual([]);
    expect(h.tarefas).toEqual([]);
  });

  it('a conta with no DEPÓSITO is pushed, with the stock valve unset', async () => {
    seedFamilia(db);
    expect((await post(corpo())).status).toBe(200);
    expect(h.tarefas).toHaveLength(2);
  });
});

describe('POST …/enviar-precos — the push', () => {
  it.each<[string, Record<string, unknown>, boolean]>([
    ['absent', {}, false],
    ['false', { baixarPreco: false }, false],
    ['true', { baixarPreco: true }, true],
  ])(
    '200 with baixarPreco %s: one manual task per child on the PRICE queue, whole; the rows say enfileirado',
    async (_caso, over, baixar) => {
      seedFamilia(db);
      const res = await post(corpo(over));
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      const resposta = respostaEnvioPrecoLiSchema.parse(await corpoDe(res));
      expect(resposta).toMatchObject({ contaId: CONTA, modo: 'on', baixarPreco: baixar });
      expect(resposta.listings.map((l) => [l.produtoId, l.resultado])).toEqual([
        ['f1', RESULTADO_ENVIO_PRECO_LI.enfileirado],
        ['f2', RESULTADO_ENVIO_PRECO_LI.enfileirado],
      ]);
      const fila = `locations/${REGIAO}/functions/filaPrecoLojaIntegrada`;
      expect(h.caminhos).toEqual([fila, fila]);
      expect(h.tarefas.map((t) => t.tarefa)).toEqual(
        ['f1', 'f2'].map((produtoId) => ({
          tipo: TIPO_TAREFA_PRECO_LI,
          contaId: CONTA,
          produtoId,
          origem: ORIGEM_TAREFA_PRECO_LI.manual,
          janela: Math.floor(AGORA / 60_000),
          geracao: 0,
          baixar,
        })),
      );
      expect(db.leituras).toEqual([`integracao/${CONTA}`, 'produtos/pai-1']);
    },
  );

  it('a repeat in the same minute: the same 200, no second task', async () => {
    seedFamilia(db);
    const a = await corpoDe(await post(corpo()));
    vi.setSystemTime(AGORA + 30_000);
    const b = await corpoDe(await post(corpo()));
    expect(b).toEqual(a);
    expect(h.tarefas).toHaveLength(2);
  });

  it('dry-run is accepted: it enqueues, and the answer says modo dry-run', async () => {
    ambiente({ LOJA_INTEGRADA_MODO_PRECO: 'dry-run' });
    seedFamilia(db);
    const resposta = respostaEnvioPrecoLiSchema.parse(await corpoDe(await post(corpo())));
    expect(resposta.modo).toBe('dry-run');
    expect(resposta.listings[0]?.mensagem).toContain('modo de teste');
    expect(h.tarefas).toHaveLength(2);
  });

  it('a transient failure on ONE child is that row’s falha (200); a permission failure is a 500', async () => {
    seedFamilia(db);
    h.falhar = (id) => (id === 'f1' ? falhaDoFunctions('unknown-error', 503) : null);
    const resposta = respostaEnvioPrecoLiSchema.parse(await corpoDe(await post(corpo())));
    expect(resposta.listings.map((l) => l.resultado)).toEqual([
      RESULTADO_ENVIO_PRECO_LI.falha,
      RESULTADO_ENVIO_PRECO_LI.enfileirado,
    ]);
    h.falhar = () => falhaDoFunctions('permission-denied', 403);
    await expect(post(corpo())).rejects.toMatchObject({ code: 'functions/permission-denied' });
  });

  it('30 children ⇒ 200; ⚠️ NEAR-MISS: 31 ⇒ 400 LI_SELECAO_EXCEDE_LIMITE naming the PRICE, zero listings, zero tasks', async () => {
    seedFamilia(db, 30);
    expect((await post(corpo())).status).toBe(200);
    expect(h.tarefas).toHaveLength(30);

    db = new FakeDb();
    h.db = asDb(db);
    h.tarefas.length = 0;
    seedContaComDeposito(db, CONTA, null, TABELA);
    seedFamilia(db, 31);
    const res = await post(corpo());
    expect(res.status).toBe(400);
    const envelope = erroContaLojaIntegradaSchema.parse(await corpoDe(res));
    expect(envelope).toMatchObject({
      code: CODIGO_ERRO_LI.selecaoExcedeLimite,
      limite: 30,
      encontrados: 31,
    });
    expect(envelope.error).toContain('para enviar o preço');
    expect(db.consultas.filter((c) => c.colecao.endsWith('/produtolojaintegrada'))).toEqual([]);
    expect(h.tarefas).toEqual([]);
  });

  it('ONE structured INFO line per answer: the conta, the valve, the choice and the counts — no produto id', async () => {
    seedFamilia(db);
    const { saida } = await comSaida(() => post(corpo({ baixarPreco: true })));
    const linhas = saida
      .filter((l) => l.includes('[loja-integrada/enviar-precos]'))
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(linhas).toEqual([
      {
        severity: 'INFO',
        message: '[loja-integrada/enviar-precos] respondido',
        integracaoId: CONTA,
        modo: 'on',
        baixarPreco: true,
        solicitados: 1,
        consultas: 1,
        alvos: 2,
        listagens: 2,
        enfileirados: 2,
        pulados: 0,
        falhas: 0,
      },
    ]);
    expect(console_.argumentos()).toEqual([]);
  });
});

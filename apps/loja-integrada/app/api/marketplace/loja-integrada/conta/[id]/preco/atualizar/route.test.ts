/**
 * `POST …/conta/[id]/preco/atualizar` — "Atualizar preços" (master plan step 13, PR 13-g), through
 * the real core (`lib/lojaIntegrada/preco/atualizacaoPrecoLi.ts`) and the real App Hosting root
 * against the fake. The ORDER of the refusals is the contract: each one is tested with the next
 * one's condition also true, and every one before the conta read runs over a handle that throws on
 * any use.
 *
 * The Admin singleton and `getFunctions` are mocked (a recording Cloud Tasks that answers a repeated
 * name with the SDK's own already-exists); `fetch` throws for the whole file; the context loaders,
 * the park, the pacer, the credential modules, the price send run and the package's client
 * factories are tripwires. The ONLY write is the progress record of an accepted request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRegionError } from '@delfrance/core/region';
import {
  CODIGO_ERRO_LI,
  TIPO_AVISO,
  chaveDeAviso,
  erroContaLojaIntegradaSchema,
  respostaAtualizacaoPrecoLiSchema,
} from '@delfrance/schemas';

import { type DocData, FakeDb, asDb, grpc } from '@/lib/lojaIntegrada/testing/fakeDb';
import { falhaDoFunctions } from '@/lib/lojaIntegrada/testing/falhaDeEnfileiramento';
import { seedContaComDeposito } from '@/lib/lojaIntegrada/testing/reconcileEstoqueLi';
import { ESCRITOR, LEITOR, contexto, espiarConsole } from '@/lib/lojaIntegrada/testing/rotas';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  db: undefined as unknown,
  carregados: [] as string[],
  clientes: [] as string[],
  caminhos: [] as string[],
  tarefas: [] as { tarefa: unknown; opcoes: unknown }[],
  nomes: new Set<string>(),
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
          enqueue: async (tarefa: unknown, opcoes: { id: string }) => {
            await Promise.resolve();
            if (h.falha !== null) throw h.falha;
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
// ⚠️ Never a static import: it would load the core's closure BEFORE the tripwires above.
const { idExecucaoPrecoLi } = await import('@/lib/lojaIntegrada/preco/atualizacaoPrecoLi');

const CONTA = 'conta-li-atualizar';
const REGIAO = 'southamerica-east1';
const RUN = 'reconcileEstoqueLojaIntegrada/atual';
const SLOT = 'reconcileEstoqueLojaIntegrada/slot-preco';
const TABELA = { tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n' };
/** 2027-01-15T15:00:10Z. */
const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);
const DIVERGENCIA = `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: CONTA, entidade: 'divergencia-em-massa' })}`;

const idDe = (permitirBaixar: boolean) =>
  idExecucaoPrecoLi({ contaId: CONTA, permitirBaixar, agoraMs: AGORA });

function post(
  corpo: unknown = { permitirBaixar: false },
  o: { readonly id?: string; readonly semAuth?: boolean; readonly bruto?: string } = {},
) {
  const id = o.id ?? CONTA;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.semAuth !== true) headers.authorization = 'Bearer id-token-de-teste';
  return POST(
    new Request(
      `http://localhost:3010/api/marketplace/loja-integrada/conta/${encodeURIComponent(id)}/preco/atualizar`,
      { method: 'POST', headers, body: o.bruto ?? JSON.stringify(corpo) },
    ),
    contexto(id),
  );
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

async function aceita(res: Response) {
  expect(res.status).toBe(202);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  return respostaAtualizacaoPrecoLiSchema.parse(await corpoDe(res));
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
  h.falha = null;
  h.verifyIdToken.mockResolvedValue(ESCRITOR);
  fetchFalso = vi.fn(() => {
    throw new Error('a rota de atualizar preços não chama nada fora do ERP');
  });
  vi.stubGlobal('fetch', fetchFalso);
  console_ = espiarConsole();
  ambiente();
  seedContaComDeposito(db, CONTA, 'documents/depositos/dep-1', TABELA);
});

afterEach(() => {
  console_.restaurar();
  expect(fetchFalso).not.toHaveBeenCalled();
  expect(h.carregados).toEqual([]);
  expect(h.clientes).toEqual([]);
  // No other document is ever written, and none for a request that queued nothing.
  expect(db.escritas.map((e) => e.caminho)).toEqual(
    db.escritas.map(() => expect.stringMatching(/^atualizacoesPrecoLojaIntegrada\//)),
  );
  if (h.tarefas.length === 0) expect(db.escritas).toEqual([]);
  expect(db.consultas).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST …/preco/atualizar — the refusal ladder (each before any read, nothing enqueued)', () => {
  it('401 without a bearer token; 403 for integracao.read only — before a bad id is looked at; 400 LI_ID_INVALIDO before a bad body', async () => {
    h.db = DB_PROIBIDO;
    expect((await post(null, { id: 'a.b', semAuth: true })).status).toBe(401);
    h.verifyIdToken.mockResolvedValue(LEITOR);
    expect((await post(null, { id: 'a.b' })).status).toBe(403);
    h.verifyIdToken.mockResolvedValue(ESCRITOR);
    for (const id of ['a.b', 'a b', '']) {
      expect(await recusa(await post(null, { id, bruto: 'x' })), id).toEqual([
        400,
        CODIGO_ERRO_LI.idInvalido,
      ]);
    }
    expect(h.caminhos).toEqual([]);
  });

  it.each<[string, unknown, string | undefined]>([
    ['an empty body', undefined, ''],
    ['not JSON', undefined, 'não é json'],
    ['an extra key', { permitirBaixar: false, contaId: 'outra' }, undefined],
    ["permitirBaixar as the text 'true'", { permitirBaixar: 'true' }, undefined],
    ['permitirBaixar null', { permitirBaixar: null }, undefined],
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
    ['true', 1],
  ])(
    '503 LI_PRECO_DESLIGADO with the price valve %j — zero reads, %i valve line(s); before the tasks valve; the stock valve `on` opens nothing',
    async (valvula, linhasDaValvula) => {
      h.db = DB_PROIBIDO;
      ambiente({
        LOJA_INTEGRADA_MODO_PRECO: valvula,
        LOJA_INTEGRADA_MODO_ESTOQUE: 'on',
        LOJA_INTEGRADA_TASKS_DISABLED: '1',
      });
      const { res, saida } = await comSaida(() => post());
      expect(await recusa(res)).toEqual([503, CODIGO_ERRO_LI.precoDesligado]);
      expect(saida.filter((l) => l.includes('"evento":"valvula"'))).toHaveLength(linhasDaValvula);
      expect(h.caminhos).toEqual([]);
    },
  );

  it("503 LI_TAREFAS_DESLIGADAS with TASKS_DISABLED '1' — before the region; a missing region is a 500 before any read", async () => {
    h.db = DB_PROIBIDO;
    ambiente({ LOJA_INTEGRADA_TASKS_DISABLED: '1', LOJA_INTEGRADA_TASKS_REGION: undefined });
    expect(await recusa(await post())).toEqual([503, CODIGO_ERRO_LI.tarefasDesligadas]);
    ambiente({ LOJA_INTEGRADA_TASKS_REGION: undefined });
    await expect(post()).rejects.toBeInstanceOf(MissingRegionError);
    expect(h.caminhos).toEqual([]);
  });
});

describe('POST …/preco/atualizar — the conta (ONE uncached read)', () => {
  const SEM_DEPOSITO = { depositoOuterRef: null };
  it.each<[string, string, DocData, number, string]>([
    ['missing', 'conta-ausente', TABELA, 404, CODIGO_ERRO_LI.contaNaoEncontrada],
    ['of another channel', CONTA, { tipo: 99 }, 404, CODIGO_ERRO_LI.contaNaoEncontrada],
    ['inactive', CONTA, { ativo: false, ...SEM_DEPOSITO }, 409, CODIGO_ERRO_LI.contaInativa],
    [
      'with no normal tabela (and no depósito)',
      CONTA,
      SEM_DEPOSITO,
      409,
      CODIGO_ERRO_LI.contaSemTabelaNormal,
    ],
    [
      'with no depósito',
      CONTA,
      { ...TABELA, ...SEM_DEPOSITO },
      409,
      CODIGO_ERRO_LI.contaSemDeposito,
    ],
  ])('a conta %s: one read, nothing enqueued', async (_caso, id, over, status, codigo) => {
    seedContaComDeposito(db, CONTA, 'documents/depositos/dep-1', over);
    expect(await recusa(await post({ permitirBaixar: true }, { id }))).toEqual([status, codigo]);
    expect(db.leituras).toEqual([`integracao/${id}`]);
    expect(h.tarefas).toEqual([]);
  });
});

describe('POST …/preco/atualizar — 409 or 202', () => {
  function seedRun(): void {
    db.seed(RUN, {
      execucaoId: 'estoque-reconcile-20270115',
      seq: 3,
      iniciadoEmMs: AGORA - 3_600_000,
      emExecucaoAteMs: AGORA + 3_600_000,
    });
  }

  it('a run HOLDING the lease ⇒ 409 LI_RECONCILE_EM_ANDAMENTO with ITS execucaoId, before the drain: two reads', async () => {
    seedRun();
    db.seed(SLOT, { proximoSlotMs: AGORA + 3_600_000 });
    const res = await post();
    expect(res.status).toBe(409);
    expect(erroContaLojaIntegradaSchema.parse(await corpoDe(res))).toMatchObject({
      code: CODIGO_ERRO_LI.reconcileEmAndamento,
      execucaoId: 'estoque-reconcile-20270115',
      // Never the stock button's sentence: the running chain may not be doing what was asked.
      error: expect.stringContaining(
        'Nada novo foi enfileirado: quando ela terminar, se os preços não mudarem na loja, peça de novo.',
      ),
    });
    expect(db.leituras).toEqual([`integracao/${CONTA}`, RUN]);
    expect(h.tarefas).toEqual([]);
  });

  it('bulk sends still queued ⇒ 409 LI_PRECO_DRENANDO with the Brasília time; with this conta’s divergence row open ⇒ 202 behind the queue, five reads at most', async () => {
    db.seed(SLOT, { proximoSlotMs: Date.UTC(2027, 0, 16, 1, 30) });
    const res = await post();
    expect(res.status).toBe(409);
    const erro = erroContaLojaIntegradaSchema.parse(await corpoDe(res));
    expect(erro.code).toBe(CODIGO_ERRO_LI.precoDrenando);
    expect(erro.error).toContain('desta ou de outra conta da Loja Integrada');
    expect(erro.error).toContain('15/01 às 22:30 (horário de Brasília)');
    expect(h.tarefas).toEqual([]);

    db.seed(DIVERGENCIA, { resolvidoEm: null });
    db.leituras.length = 0;
    const { mensagem } = await aceita(await post({ permitirBaixar: true }));
    expect(mensagem).toContain('O que for enviado sai depois dos envios que já estão na fila.');
    expect(db.leituras).toHaveLength(5);
    expect(h.tarefas).toHaveLength(1);
  });

  it.each([
    [false, 'Esta atualização não permite baixar preços.'],
    [true, 'Esta atualização permite enviar também preços menores.'],
  ])(
    'permitirBaixar %s ⇒ 202: the EXACT task on the reads queue, and its lowering sentence whole — about this request alone',
    async (permitirBaixar, frase) => {
      const resposta = await aceita(await post({ permitirBaixar }));
      const execucaoId = idDe(permitirBaixar);
      expect(resposta).toMatchObject({ execucaoId, modo: 'on', permitirBaixar, chamadas: true });
      expect(h.caminhos).toEqual([`locations/${REGIAO}/functions/filaLeituraLojaIntegrada`]);
      expect(h.tarefas).toEqual([
        {
          tarefa: {
            tipo: 'estoque-reconcile',
            execucaoId,
            seq: 0,
            precoSolicitado: { contaId: CONTA, permitirBaixar },
          },
          opcoes: { id: `li-${execucaoId}-0` },
        },
      ]);
      expect(db.leituras).toEqual([`integracao/${CONTA}`, RUN, SLOT]);
      expect(resposta.mensagem).toContain(
        `um preço de cada vez. ${frase} Se outra conferência começar antes, `,
      );
      expect(resposta.mensagem).not.toContain('será baixado');
      expect(resposta.mensagem).not.toContain('depois dos envios');
      expect(resposta.mensagem).not.toContain('modo de teste');
    },
  );

  it('⭐ the 202 leaves the request recorded, so a reloaded page finds it; a repeat of the minute rewrites the same record', async () => {
    const { execucaoId } = await aceita(await post({ permitirBaixar: true }));
    const caminho = `atualizacoesPrecoLojaIntegrada/${execucaoId}`;
    const gravado = db.ler(caminho);
    expect(gravado).toEqual({
      contaId: CONTA,
      permitirBaixar: true,
      pedidoEmMs: Date.UTC(2027, 0, 15, 15, 0),
      expiraEm: expect.anything(),
    });
    await aceita(await post({ permitirBaixar: true }));
    expect(db.ler(caminho)).toEqual(gravado);
    expect(db.escritas.map((e) => e.caminho)).toEqual([caminho, caminho]);
  });

  it('⚠️ a record that cannot be written is ONE WARNING: the run is queued, so the answer is still the 202', async () => {
    db.falharEscrita(`atualizacoesPrecoLojaIntegrada/${idDe(false)}`, grpc(14, 'UNAVAILABLE'));
    const { res, saida } = await comSaida(() => post());
    await aceita(res);
    expect(h.tarefas).toHaveLength(1);
    expect(saida.filter((l) => l.includes('"severity":"WARNING"'))).toHaveLength(1);
  });

  it('`{}` is an unticked request', async () => {
    expect(await aceita(await post({}))).toMatchObject({
      permitirBaixar: false,
      execucaoId: idDe(false),
    });
  });

  it('⚠️ the read switch is NOT a gate: off ⇒ 202 with `chamadas: false`; `dry-run` is accepted and said', async () => {
    for (const chave of [undefined, 'off', 'ON']) {
      ambiente({ LOJA_INTEGRADA_CHAMADAS: chave, LOJA_INTEGRADA_MODO_PRECO: 'dry-run' });
      const resposta = await aceita(await post());
      expect(resposta).toMatchObject({ chamadas: false, modo: 'dry-run' });
      expect(resposta.mensagem).toContain('Este backend está com o preço em modo de teste.');
      expect(resposta.mensagem).toContain('estão desligadas neste backend.');
    }
    // Three clicks of one minute: one task.
    expect(h.tarefas).toHaveLength(1);
  });

  it.each<[string | undefined, string, boolean, string]>([
    ['on', 'dry-run', true, 'dry-run'],
    [undefined, 'on', false, 'on'],
  ])(
    'the read switch %j beside the price valve %s: `chamadas` and `modo` each report their own',
    async (chave, valvula, chamadas, modo) => {
      ambiente({ LOJA_INTEGRADA_CHAMADAS: chave, LOJA_INTEGRADA_MODO_PRECO: valvula });
      expect(await aceita(await post())).toMatchObject({ chamadas, modo });
    },
  );

  it('the tasks valve closing UNDER the check (after the conta read) ⇒ 503 LI_TAREFAS_DESLIGADAS, nothing enqueued', async () => {
    const original = db.getAll.bind(db);
    vi.spyOn(db, 'getAll').mockImplementation((...args) => {
      vi.stubEnv('LOJA_INTEGRADA_TASKS_DISABLED', '1');
      return original(...args);
    });
    expect(await recusa(await post())).toEqual([503, CODIGO_ERRO_LI.tarefasDesligadas]);
    expect(h.tarefas).toEqual([]);
  });

  it('a Cloud Tasks failure and a Firestore failure are a 500: the outcome is unknown', async () => {
    h.falha = falhaDoFunctions('permission-denied', 403);
    await expect(post()).rejects.toBe(h.falha);
    h.falha = null;
    db.falharLeitura(SLOT, grpc(14, 'indisponível (inventado)'));
    await expect(post()).rejects.toThrow('indisponível');
    expect(h.tarefas).toEqual([]);
  });

  it('ONE structured INFO line per answer the core gave, ids only — nothing on the console', async () => {
    const linhasDe = (saida: readonly string[]) =>
      saida
        .filter((l) => l.includes('[loja-integrada/preco] atualizar'))
        .map((l) => JSON.parse(l) as Record<string, unknown>);

    const aceito = linhasDe((await comSaida(() => post())).saida);
    expect(aceito).toHaveLength(1);
    // Whole: a key beyond these (a name, the conta document) is a failure.
    expect(aceito[0]).toEqual({
      severity: 'INFO',
      message: '[loja-integrada/preco] atualizar enfileirado',
      integracaoId: CONTA,
      execucaoId: idDe(false),
      modo: 'on',
      permitirBaixar: false,
      atrasDaFila: false,
    });

    db.seed(SLOT, { proximoSlotMs: AGORA + 1 });
    const drenando = linhasDe((await comSaida(() => post())).saida);
    expect(drenando).toHaveLength(1);
    expect(drenando[0]).toEqual({
      severity: 'INFO',
      message: '[loja-integrada/preco] atualizar drenando',
      integracaoId: CONTA,
      ateMs: AGORA + 1,
      modo: 'on',
      permitirBaixar: false,
    });

    seedRun();
    const emAndamento = linhasDe((await comSaida(() => post())).saida);
    expect(emAndamento).toHaveLength(1);
    expect(emAndamento[0]).toEqual({
      severity: 'INFO',
      message: '[loja-integrada/preco] atualizar em-andamento',
      integracaoId: CONTA,
      execucaoId: 'estoque-reconcile-20270115',
      modo: 'on',
      permitirBaixar: false,
    });
    expect(console_.argumentos()).toEqual([]);
  });
});

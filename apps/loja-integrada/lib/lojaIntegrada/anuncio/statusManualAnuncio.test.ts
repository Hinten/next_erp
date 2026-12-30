/**
 * A Pausar or a Reativar of many products (master plan step 11), against the fake Firestore and the
 * real producer over the rig's recording queue: one job and one row per main product, each answer of
 * a start as its row, and the failures judged only after every start settled. Every value is
 * invented; nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  type LinhaAnuncioStatusLi,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MENSAGEM_INICIO_ANUNCIO_LI,
  RESULTADO_ENVIO_PRECO_LI as R,
  mensagemRecusaAnuncioLi,
  respostaAnuncioStatusLiSchema,
} from '@delfrance/schemas';

import { FLUXO_LI, lerValvula } from '../core/valvulas';
import { type FakeDb, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS, seedConta } from '../testing/fixtures';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import { type OpcoesRigStatusLi, montarStatusLi } from '../testing/rigStatusLi';
import type { AgendadorAnuncioLi } from './agendadorAnuncio';
import { CONCORRENCIA_ANUNCIO_STATUS_LI, statusManualAnuncioLi } from './statusManualAnuncio';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('statusManualAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const CONTA = 'conta-1';
const { pausar, reativar } = ACAO_ANUNCIO_LI;
type AcaoDeStatus = typeof pausar | typeof reativar;
const M = MENSAGEM_INICIO_ANUNCIO_LI;
const docDe = (raiz: string) => `anunciosLojaIntegrada/${CONTA}:${raiz}`;

/** Another main product, linked to its own store id. */
function semearRaiz(db: FakeDb, id: string, idLi: number) {
  db.seed(`produtos/${id}`, { sku: `SKU-${id}`, nome: `Nome de ${id}` });
  seedLinkFilho(db, id, `link-${id}`, CONTA, idLi, { paiProdutoIntegradaId: null });
}

/** `prod-pai` with `prod-filho-1` and `prod-filho-2`, and the main products `prod-b` and `prod-c`. */
function montar(o: OpcoesRigStatusLi = {}) {
  const rig = montarStatusLi(o);
  const { db } = rig;
  db.seed('produtos/prod-filho-2', { sku: 'SKU-A-2', nome: 'Produto A 2', paiId: 'prod-pai' });
  semearRaiz(db, 'prod-b', 600);
  semearRaiz(db, 'prod-c', 700);
  const getAll = vi.spyOn(db, 'getAll');
  let ids = 0;
  const clicar = (
    produtoIds: readonly string[],
    acao: AcaoDeStatus = pausar,
    agendador: AgendadorAnuncioLi = rig.agendador,
  ) =>
    statusManualAnuncioLi(
      asDb(db),
      {
        contaId: CONTA,
        acao,
        produtoIds,
        modo: lerValvula(FLUXO_LI.anuncio, rig.ambiente).modo,
      },
      {
        agoraMs: () => AGORA_MS,
        novoId: () => `exec-novo-${String(++ids)}`,
        agendador,
        ambiente: rig.ambiente,
      },
    );
  /** The main products whose job was queued, in the queue's order. */
  const naFila = () => rig.fila.chamadas.map((c) => (c.payload as { produtoId: string }).produtoId);
  /** A job already running for `raiz`. */
  const emAndamento = (raiz: string) =>
    db.seed(docDe(raiz), {
      contaId: CONTA,
      produtoId: raiz,
      acao: 'enviar',
      estado: 'executando',
      execucao: 'exec-antiga',
      seq: 1,
      atualizadoEm: AGORA_MS - 60_000,
    });
  return { ...rig, getAll, clicar, naFila, emAndamento };
}

type RigDoClique = ReturnType<typeof montar>;

/** The whole row of a job queued for `prod-pai`, over it. */
const linha = (over: Partial<LinhaAnuncioStatusLi> = {}): LinhaAnuncioStatusLi => ({
  produtoId: 'prod-pai',
  solicitadoId: 'prod-pai',
  produtoNome: 'Produto A',
  idLi: null,
  resultado: R.enfileirado,
  motivo: null,
  mensagem: M.pausaNaFila,
  ...over,
});
const linhaDe = (raiz: string, over: Partial<LinhaAnuncioStatusLi> = {}) =>
  linha({ produtoId: raiz, solicitadoId: raiz, produtoNome: `Nome de ${raiz}`, ...over });

const resumo = (listings: readonly LinhaAnuncioStatusLi[]) =>
  listings.map((l) => [l.produtoId, l.resultado, l.motivo]);

describe('one job and one row per main product', () => {
  it('a main product ⇒ its job queued, the whole answer', async () => {
    const m = montar();
    const r = await m.clicar(['prod-pai']);
    expect(r).toEqual({
      resposta: {
        contaId: CONTA,
        acao: 'pausar',
        modo: 'on',
        listings: [linha()],
        produtosSemEnvio: [],
      },
      contagens: { solicitados: 1, familias: 1, enfileirados: 1, pulados: 0, falhas: 0 },
    });
    expect(respostaAnuncioStatusLiSchema.parse(r.resposta)).toEqual(r.resposta);
    expect(m.naFila()).toEqual(['prod-pai']);
    expect(m.db.ler(docDe('prod-pai'))).toMatchObject({ acao: 'pausar', estado: 'executando' });
  });

  it('a variation ⇒ its main product’s job, and one row under the main product’s own name', async () => {
    const m = montar();
    const { resposta } = await m.clicar(['prod-filho-1']);
    expect(resposta.listings).toEqual([linha({ solicitadoId: 'prod-filho-1' })]);
    expect(m.naFila()).toEqual(['prod-pai']);
    expect(m.db.ler(docDe('prod-filho-1'))).toBeUndefined();
  });

  it('two variations and their main product, one of them twice ⇒ ONE job, ONE row, the first clicked', async () => {
    const m = montar();
    const r = await m.clicar(['prod-filho-2', 'prod-pai', 'prod-filho-1', 'prod-filho-2']);
    expect(r.resposta.listings).toEqual([linha({ solicitadoId: 'prod-filho-2' })]);
    expect(r.contagens).toEqual({
      solicitados: 3,
      familias: 1,
      enfileirados: 1,
      pulados: 0,
      falhas: 0,
    });
    expect(m.naFila()).toEqual(['prod-pai']);
    expect(m.fila.chamadas).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: products of different families ⇒ a job and a row each, in the order of the request', async () => {
    const m = montar();
    const { resposta } = await m.clicar(['prod-c', 'prod-filho-1', 'prod-b']);
    expect(resposta.listings).toEqual([
      linhaDe('prod-c'),
      linha({ solicitadoId: 'prod-filho-1' }),
      linhaDe('prod-b'),
    ]);
    expect(m.naFila().sort()).toEqual(['prod-b', 'prod-c', 'prod-pai']);
  });

  it('a variation of a variation ⇒ refused, and the main product above it is left alone', async () => {
    const m = montar();
    m.db.seed('produtos/prod-neto', { sku: 'SKU-N', nome: 'Produto N', paiId: 'prod-filho-1' });
    const { resposta } = await m.clicar(['prod-neto']);
    expect(resposta.listings).toEqual([
      linha({
        produtoId: 'prod-filho-1',
        solicitadoId: 'prod-neto',
        produtoNome: 'Produto A 1',
        resultado: R.pulado,
        motivo: 'nao-e-raiz',
        mensagem: mensagemRecusaAnuncioLi('nao-e-raiz', {}),
      }),
    ]);
    expect(m.db.ler(docDe('prod-pai'))).toBeUndefined();
    expect(m.naFila()).toEqual([]);
  });

  it('a product that is gone ⇒ its own row, with no name, beside a good one', async () => {
    const m = montar();
    const r = await m.clicar(['prod-sumido', 'prod-b']);
    expect(resumo(r.resposta.listings)).toEqual([
      ['prod-sumido', 'pulado', 'produto-ausente'],
      ['prod-b', 'enfileirado', null],
    ]);
    expect(r.resposta.listings[0]?.produtoNome).toBeNull();
    // Clicked and absent: read already, never asked for again.
    expect(m.getAll).toHaveBeenCalledTimes(1);
    expect(r.contagens).toEqual({
      solicitados: 2,
      familias: 2,
      enfileirados: 1,
      pulados: 1,
      falhas: 0,
    });
  });

  it('a `paiId` that names no document ⇒ its own row, refused, and no parent read', async () => {
    const m = montar();
    m.db.seed('produtos/prod-solto', { sku: 'SKU-S', nome: 'Produto S', paiId: 'a/b' });
    const { resposta } = await m.clicar(['prod-solto']);
    expect(resumo(resposta.listings)).toEqual([['prod-solto', 'pulado', 'nao-e-raiz']]);
    expect(m.getAll).toHaveBeenCalledTimes(1);
  });

  it.each([
    [' ', null],
    [' Produto A ', ' Produto A '],
  ])(
    'a main product named %j, clicked through its variation ⇒ the name %j, never the variation’s',
    async (nome, produtoNome) => {
      const m = montar();
      m.db.seed('produtos/prod-pai', { ...m.db.ler('produtos/prod-pai'), nome });
      const { resposta } = await m.clicar(['prod-filho-1']);
      expect(resposta.listings).toEqual([linha({ solicitadoId: 'prod-filho-1', produtoNome })]);
    },
  );

  it('every main product clicked ⇒ one read of them all; a variation alone ⇒ a second, of its main product', async () => {
    const caminhos = (m: RigDoClique) =>
      m.getAll.mock.calls.map((refs) => refs.map((ref) => (ref as { path?: string }).path ?? ref));
    const todos = montar();
    await todos.clicar(['prod-pai', 'prod-b', 'prod-filho-1']);
    expect(caminhos(todos)).toEqual([
      [
        'produtos/prod-pai',
        'produtos/prod-b',
        'produtos/prod-filho-1',
        { fieldMask: ['paiId', 'nome'] },
      ],
    ]);

    const so = montar();
    await so.clicar(['prod-filho-1', 'prod-b']);
    expect(caminhos(so)).toEqual([
      ['produtos/prod-filho-1', 'produtos/prod-b', { fieldMask: ['paiId', 'nome'] }],
      ['produtos/prod-pai', { fieldMask: ['nome'] }],
    ]);
  });
});

/** What `prazos.test.ts` budgets for one request, measured on its worst product. */
it('a variation of a product whose store id another one names ⇒ two reads of the selection, seven of the start', async () => {
  const m = montar();
  m.db.seed('produtos/prod-outro', { sku: 'SKU-X', nome: 'Produto X' });
  seedLinkFilho(m.db, 'prod-outro', 'link-outro', CONTA, 500);
  await m.clicar(['prod-filho-1']);
  expect(m.db.leituras).toEqual([
    // The selection, its main product.
    'produtos/prod-filho-1',
    'produtos/prod-pai',
    // The start.
    'integracao/conta-1',
    'produtos/prod-filho-1',
    'produtos/prod-pai',
    'produtos/prod-outro',
    docDe('prod-pai'),
  ]);
  // The links, then the store id's owners.
  expect(m.db.consultas).toHaveLength(2);
});

describe('each answer of a start, as its row', () => {
  it('a Reativar ⇒ queued, its own sentence', async () => {
    const m = montar({ pai: { ativo: false } });
    const { resposta } = await m.clicar(['prod-pai'], reativar);
    expect(resposta).toMatchObject({ acao: 'reativar', modo: 'on' });
    expect(resposta.listings).toEqual([linha({ mensagem: M.reativacaoNaFila })]);
  });

  it('a Pausar over a running job takes it over ⇒ queued', async () => {
    const m = montar();
    m.emAndamento('prod-pai');
    const { resposta } = await m.clicar(['prod-pai']);
    expect(resposta.listings).toEqual([linha()]);
    expect(m.db.ler(docDe('prod-pai'))?.execucao).toBe('exec-novo-1');
  });

  it('⚠️ NEAR-MISS: a Reativar over a running job ⇒ skipped, the job left alone', async () => {
    const m = montar();
    m.emAndamento('prod-pai');
    const { resposta } = await m.clicar(['prod-pai'], reativar);
    expect(resposta.listings).toEqual([
      linha({ resultado: R.pulado, motivo: 'em-andamento', mensagem: M.emAndamento }),
    ]);
    expect(m.db.ler(docDe('prod-pai'))?.execucao).toBe('exec-antiga');
    expect(m.naFila()).toEqual([]);
  });

  it('refused for two reasons ⇒ skipped, the first one told', async () => {
    const m = montar();
    seedConta(m.db, CONTA, { ativo: false });
    const { resposta } = await m.clicar(['prod-sumido']);
    expect(resumo(resposta.listings)).toEqual([['prod-sumido', 'pulado', 'conta-inativa']]);
    // That refusal’s own sentence, whole: nothing of the second one's.
    expect(resposta.listings[0]?.mensagem).toBe(mensagemRecusaAnuncioLi('conta-inativa', {}));
  });

  it.each([
    [pausar, true, 'Não foi possível começar. Tente de novo. O produto ainda pode estar à venda.'],
    [reativar, false, 'Não foi possível começar. Tente de novo.'],
  ])(
    '%s: a first task that could not be queued ⇒ failed, its own sentence',
    async (acao, ativo, mensagem) => {
      const m = montar({ pai: { ativo } });
      m.fila.desligado = true;
      const { resposta, contagens } = await m.clicar(['prod-pai'], acao);
      expect(resposta.listings).toEqual([linha({ resultado: R.falha, motivo: 'fila', mensagem })]);
      expect(contagens).toEqual({
        solicitados: 1,
        familias: 1,
        enfileirados: 0,
        pulados: 0,
        falhas: 1,
      });
      expect(m.db.ler(docDe('prod-pai'))).toMatchObject({ estado: 'erro', codigo: 'fila' });
    },
  );

  it('a start write beaten every time ⇒ failed, em-conflito', async () => {
    const m = montar();
    m.emAndamento('prod-pai');
    const doc = docDe('prod-pai');
    for (let n = 1; n <= 3; n++) {
      m.db.antesDaProximaEscrita(doc, () => {
        m.db.seed(doc, { ...m.db.ler(doc), execucao: `exec-outro-${String(n)}` });
      });
    }
    const { resposta } = await m.clicar(['prod-pai']);
    expect(resposta.listings).toEqual([
      linha({ resultado: R.falha, motivo: 'em-conflito', mensagem: M.emConflito }),
    ]);
  });

  it('an unreadable document between two good ones ⇒ its own failed row, and the two jobs queued', async () => {
    const m = montar();
    m.emAndamento('prod-b');
    m.db.seed(docDe('prod-b'), { ...m.db.ler(docDe('prod-b')), estado: 'estado-futuro' });
    const antes = m.db.ler(docDe('prod-b'));
    const { resposta } = await m.clicar(['prod-pai', 'prod-b', 'prod-c']);
    expect(resposta.listings).toEqual([
      linha(),
      linhaDe('prod-b', {
        resultado: R.falha,
        motivo: 'documento-ilegivel',
        mensagem: M.documentoIlegivel,
      }),
      linhaDe('prod-c'),
    ]);
    expect(m.naFila().sort()).toEqual(['prod-c', 'prod-pai']);
    expect(m.db.ler(docDe('prod-b'))).toEqual(antes);
  });

  it('a start that fails transiently ⇒ failed, not confirmed, and the other one queued', async () => {
    const m = montar();
    m.db.falharLeitura(docDe('prod-pai'), grpc(14, 'UNAVAILABLE'));
    const r = await m.clicar(['prod-pai', 'prod-b']);
    expect(r.resposta.listings).toEqual([
      linha({ resultado: R.falha, motivo: 'sem-confirmacao', mensagem: M.semConfirmacao }),
      linhaDe('prod-b'),
    ]);
    expect(r.contagens).toEqual({
      solicitados: 2,
      familias: 2,
      enfileirados: 1,
      pulados: 0,
      falhas: 1,
    });
    expect(m.naFila()).toEqual(['prod-b']);
  });
});

describe('a send in test says so', () => {
  it.each([pausar, reativar])('%s with the valve in test ⇒ the test’s sentence', async (acao) => {
    const m = montar({ valvula: 'dry-run' });
    const { resposta } = await m.clicar(['prod-pai'], acao);
    expect(resposta.modo).toBe('dry-run');
    expect(resposta.listings).toEqual([linha({ mensagem: M.simulacaoNaFila })]);
  });

  it('only one product in the test list ⇒ the sentence is each product’s own', async () => {
    const m = montar({ canario: `${CONTA}:erp:prod-pai` });
    // Through its variation: the list names the main product.
    const { resposta } = await m.clicar(['prod-b', 'prod-filho-1']);
    expect(resposta.modo).toBe('on');
    expect(resposta.listings).toEqual([
      linhaDe('prod-b', { mensagem: M.simulacaoNaFila }),
      linha({ solicitadoId: 'prod-filho-1' }),
    ]);
  });
});

/** Every pending microtask and immediate of the fakes, run. */
async function assentar() {
  for (let n = 0; n < 20; n++) await new Promise((r) => setImmediate(r));
}

/** The rig's producer, each enqueue `segura` names held until `abrir`. */
function comPortao(agendador: AgendadorAnuncioLi, segura: (produtoId: string) => boolean) {
  let abrir = () => undefined as void;
  const portao = new Promise<void>((r) => {
    abrir = r;
  });
  const esperando: string[] = [];
  return {
    esperando,
    abrir: () => abrir(),
    agendador: {
      enfileirar: async (tarefa, pedido) => {
        if (segura(tarefa.produtoId)) {
          esperando.push(tarefa.produtoId);
          await portao;
        }
        await agendador.enfileirar(tarefa, pedido);
      },
    } satisfies AgendadorAnuncioLi,
  };
}

describe('the starts together', () => {
  it('a failure that is no transient one ends the click only after every other job is queued', async () => {
    const m = montar();
    const erro = new TypeError('erro de programa');
    m.db.falharLeitura(docDe('prod-pai'), erro);
    const portao = comPortao(m.agendador, (id) => id === 'prod-b');
    const terminou = vi.fn();
    const clique = m.clicar(['prod-pai', 'prod-b'], pausar, portao.agendador);
    clique.then(terminou, terminou);
    await assentar();
    // `prod-b` is between its start write and its enqueue.
    expect(portao.esperando).toEqual(['prod-b']);
    expect(m.db.ler(docDe('prod-b'))).toMatchObject({ estado: 'executando' });
    expect(terminou).not.toHaveBeenCalled();

    portao.abrir();
    await expect(clique).rejects.toBe(erro);
    expect(m.naFila()).toEqual(['prod-b']);
  });

  it('⚠️ NEAR-MISS: a Firestore refusal that repeats is no transient failure ⇒ thrown, the other one queued', async () => {
    const m = montar();
    const erro = grpc(7, 'PERMISSION_DENIED');
    m.db.falharLeitura(docDe('prod-pai'), erro);
    await expect(m.clicar(['prod-pai', 'prod-b'])).rejects.toBe(erro);
    expect(m.naFila()).toEqual(['prod-b']);
  });

  it('two such failures ⇒ the first in the order of the request, though the second came first', async () => {
    const m = montar();
    const doPai = new TypeError('do primeiro');
    const doB = new TypeError('do segundo');
    m.db.antesDaProximaLeitura(docDe('prod-pai'), async () => {
      await assentar();
      throw doPai;
    });
    m.db.falharLeitura(docDe('prod-b'), doB);
    await expect(m.clicar(['prod-pai', 'prod-b'])).rejects.toBe(doPai);
  });

  it('as many products as one request takes ⇒ a job each, never more than ten started at once', async () => {
    const m = montar();
    const ids = Array.from(
      { length: MAX_PRODUTOS_ANUNCIO_STATUS_LI },
      (_, n) => `prod-n-${String(n + 1)}`,
    );
    for (const [n, id] of ids.entries()) semearRaiz(m.db, id, 1_000 + n);
    const portao = comPortao(m.agendador, () => true);
    const clique = m.clicar(ids, pausar, portao.agendador);
    await assentar();
    expect(portao.esperando).toEqual(ids.slice(0, 10));
    expect(CONCORRENCIA_ANUNCIO_STATUS_LI).toBe(10);
    expect(m.db.ler(docDe('prod-n-11'))).toBeUndefined();

    portao.abrir();
    const { resposta, contagens } = await clique;
    expect(resposta.listings.map((l) => l.solicitadoId)).toEqual(ids);
    expect(contagens).toEqual({
      solicitados: 50,
      familias: 50,
      enfileirados: 50,
      pulados: 0,
      falhas: 0,
    });
    expect(new Set(m.naFila())).toEqual(new Set(ids));
  });
});

/**
 * An Enviar and an unlink (master plan step 11), IN PROCESS against the real emulators
 * (`ci-loja-integrada.yml`): the real start core and the real dispatch, step by step, over a real
 * Firestore and a SCRIPTED store (`deps.fetch`, `testing/plataformaEscritaLi.ts`).
 *
 * What this proves that the offline suites cannot: the server takes every write of a start and of a
 * whole job as the fake models them (the create, the `lastUpdateTime` preconditions, the maps' field
 * paths, the link's mirror), it lets ONE of two clicks at once win, the App Hosting root's producer
 * reaches a queue the deployed artifact registers, an unlink takes the conta off both produtos (the
 * anchor trigger's own work), and the server refuses a delete judged on an older version.
 *
 * ⚠️ The listing valve, its canary and the read switch are ON as a PARAMETER (`ambiente`) only: the
 * setup refuses them in `process.env`, which the functions emulator inherits. That is why the job is
 * driven here with an in-memory queue: a DISPATCHED listing task finds its valve unset. The one task
 * this suite really queues names no listing document, so its dispatch writes nothing.
 *
 * Isolation: `vitest.tasks.config.ts`, "step 11". Every value is invented.
 */
import { randomUUID } from 'node:crypto';
import {
  DocumentReference,
  FieldValue,
  type Firestore,
  type Precondition,
} from 'firebase-admin/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { URL_BASE_LI } from '@delfrance/integrations-loja-integrada';
import {
  CODIGO_RECUSA_ANUNCIO_LI,
  COLECAO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  idAnuncioLi,
} from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';
import { agendadorAnuncioLiDoAppHosting } from '@/lib/firebase/filasLi';

import { CANARIO_ENV_LI, CHAMADAS_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { criarAgendadorEstoqueLi } from '../estoque/agendadorEstoque';
import { criarAgendadorPrecoLi } from '../preco/agendadorPreco';
import { aguardarAncoraLi, comConta, semConta } from '../testing/ancoraLi';
import { type DocData, FakeDb } from '../testing/fakeDb';
import { AGORA_MS, credencialDoc, gravadorDeLog } from '../testing/fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  criarLojaAnuncioLi,
  filhoNaLojaLi,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import { type PlataformaEscritaLi, criarPlataformaEscritaLi } from '../testing/plataformaEscritaLi';
import {
  CONTA_ENVIAR_LI,
  FICHA_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  GRUPO_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  seedFamiliaEnviarLi,
} from '../testing/rigEnviarLi';
import { criarAgendadorAnuncioLi } from './agendadorAnuncio';
import { type DepsAnuncioLi, despacharAnuncioLi } from './despachoAnuncio';
import { type EntradaDesvincularLi, desvincularAnuncioLi } from './desvincularAnuncio';
import { iniciarEnviarAnuncioLi } from './inicioEnviar';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
/** The last case enqueues for real: gate on the tasks emulator too. */
const TASKS = Boolean(process.env.CLOUD_TASKS_EMULATOR_HOST);

/** Obviously fake ids, distinct from every other emulator suite's, for the shared seed's own. */
const CONTA = 'conta-li-anuncio-ci';
const RAIZ = 'p-li-anuncio-ci-pai';
const FILHO = 'p-li-anuncio-ci-filho';
const GRUPO = 'grupo-li-anuncio-ci';
const TROCAS = [
  [CONTA_ENVIAR_LI, CONTA],
  [RAIZ_ENVIAR_LI, RAIZ],
  [FILHO_ENVIAR_LI, FILHO],
  [GRUPO_ENVIAR_LI, GRUPO],
] as const;
const trocarIds = (texto: string) =>
  TROCAS.reduce((t, [doSeed, daqui]) => t.replaceAll(doSeed, daqui), texto);

/** The root's name in the ERP; the store holds another, so an Enviar has ONE thing to send. */
const NOME_NO_ERP = 'Produto novo';
const OUTRA_FICHA: FichaAnuncioLi = { ...FICHA_ENVIAR_LI, destaque: true };

const AMBIENTE = {
  [CHAMADAS_ENV_LI]: MODO_LI.on,
  [VALVULA_ENV_LI.anuncio]: MODO_LI.on,
  [CANARIO_ENV_LI.anuncio]: '*',
};

const db = (): Firestore => getAdminFirestore();
const doc = () => db().collection(COLECAO_ANUNCIO_LI).doc(idAnuncioLi(CONTA, RAIZ));

/** The links go first, then the anchor's last write is awaited, then the produto. */
async function limparProduto(produtoId: string): Promise<void> {
  const ref = db().collection('produtos').doc(produtoId);
  const links = await ref.collection('produtolojaintegrada').get();
  for (const link of links.docs) await link.ref.delete();
  if (!links.empty && (await ref.get()).exists) {
    await aguardarAncoraLi(db(), produtoId, semConta(CONTA), `sem a conta (${produtoId})`);
  }
  await db().recursiveDelete(ref);
}

async function limpar(): Promise<void> {
  for (const produtoId of [RAIZ, FILHO]) await limparProduto(produtoId);
  await doc().delete();
  await db().collection('grupoDeVariacoes').doc(GRUPO).delete();
  await db().recursiveDelete(db().collection('integracao').doc(CONTA));
}

/**
 * The offline suites' family under this suite's ids, each document by a CREATE, a produto before its
 * links. The anchor field is the trigger's to write: awaited here, never seeded.
 */
async function semear(): Promise<void> {
  const modelo = new FakeDb();
  seedFamiliaEnviarLi(modelo, { raiz: { nome: NOME_NO_ERP } });
  const niveis = (caminho: string) => caminho.split('/').length;
  for (const caminho of modelo.caminhos().sort((a, b) => niveis(a) - niveis(b))) {
    const lidos = JSON.parse(trocarIds(JSON.stringify(modelo.ler(caminho)))) as DocData;
    const { integracoesComProduto: _doGatilho, ...dados } = lidos;
    await db().doc(trocarIds(caminho)).create(dados);
  }
  const conta = db().collection('integracao').doc(CONTA);
  await conta.collection('credenciaisLojaIntegrada').doc('current').set(credencialDoc());
  for (const produtoId of [RAIZ, FILHO]) {
    await aguardarAncoraLi(db(), produtoId, comConta(CONTA), `com a conta (${produtoId})`);
  }
}

/** The listing queue in memory, through the real producer. */
function filaEmMemoria() {
  const tarefas: { readonly payload: unknown; readonly id: string; readonly atrasoMs: number }[] =
    [];
  const agendador = criarAgendadorAnuncioLi({
    fila: () => ({
      enqueue: (payload, { id, scheduleDelaySeconds }) => {
        tarefas.push({ payload, id, atrasoMs: (scheduleDelaySeconds ?? 0) * 1000 });
        return Promise.resolve();
      },
    }),
    desligado: false,
  });
  return { tarefas, agendador };
}
type FilaEmMemoria = ReturnType<typeof filaEmMemoria>;

/** A click on Enviar. */
const clicar = (fila: FilaEmMemoria, ficha: FichaAnuncioLi, fichaVistaEm: number | null = null) =>
  iniciarEnviarAnuncioLi(
    db(),
    {
      contaId: CONTA,
      produtoId: RAIZ,
      ficha,
      fichaVistaEm,
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
    },
    {
      agoraMs: () => AGORA_MS,
      novoId: () => randomUUID(),
      agendador: fila.agendador,
      ambiente: AMBIENTE,
    },
  );

const filaProibida = (): never => {
  throw new Error('inicioAnuncio.tasks.test: nenhum preço ou estoque é enfileirado aqui');
};

function depsDaTarefa(
  p: PlataformaEscritaLi,
  fila: FilaEmMemoria,
  idTarefa: string,
  agoraMs: number,
): DepsAnuncioLi {
  const base = {
    ambiente: AMBIENTE,
    esperar: p.esperar,
    inicioDaTarefaMs: agoraMs,
    registro: { escrever: gravadorDeLog().escrever, tentativa: 0, idTarefa },
    logger: { warn: () => undefined, error: () => undefined },
    fetch: p.fetch,
    agoraMs: () => agoraMs,
    increment: (by: number) => FieldValue.increment(by),
    tentativa: 0,
  };
  const agendadorPreco = criarAgendadorPrecoLi({ fila: filaProibida, desligado: false });
  const agendadorEstoque = criarAgendadorEstoqueLi({ fila: filaProibida, desligado: false });
  return {
    ...base,
    agendador: fila.agendador,
    agendadorPreco,
    agendadorEstoque,
    publicacao: {
      preco: { ...base, agendador: agendadorPreco },
      estoque: { ...base, agendador: agendadorEstoque },
    },
    novoId: () => randomUUID(),
  };
}

/** Every task until the queue is empty, each at its own time. More than 40 is a loop. */
async function rodarTudo(p: PlataformaEscritaLi, fila: FilaEmMemoria): Promise<void> {
  let agoraMs = AGORA_MS;
  for (let n = 0; ; n += 1) {
    const tarefa = fila.tarefas.shift();
    if (tarefa === undefined) return;
    if (n >= 40) throw new Error('inicioAnuncio.tasks.test: despachos demais');
    agoraMs += tarefa.atrasoMs + 1_000;
    await despacharAnuncioLi(db(), tarefa.payload, depsDaTarefa(p, fila, tarefa.id, agoraMs));
  }
}

const desvincular = (alvo: EntradaDesvincularLi['alvo']) =>
  desvincularAnuncioLi(
    db(),
    { contaId: CONTA, loja: 'Loja 1', produtoId: RAIZ, alvo },
    { agoraMs: () => AGORA_MS },
  );

const link = async (produtoId: string) => {
  const links = await db()
    .collection('produtos')
    .doc(produtoId)
    .collection('produtolojaintegrada')
    .get();
  return links.docs.map((d) => d.data());
};

describe.skipIf(!EMULATED || !TASKS)('an Enviar and an unlink over the real Firestore', () => {
  /** Every request that reached the GLOBAL fetch: the scripted store is `deps.fetch`. */
  const redeGlobal: string[] = [];

  beforeAll(() => {
    // The admin app first, with the project the setup pinned: the producer root reuses it.
    db();
  });

  beforeEach(async () => {
    __resetAllReadCaches();
    await limpar();
    await semear();
    const anterior = globalThis.fetch;
    vi.stubGlobal('fetch', (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      redeGlobal.push(url);
      return anterior(input, init);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    __resetAllReadCaches();
    const daLoja = redeGlobal.filter((u) => new URL(u).hostname === new URL(URL_BASE_LI).hostname);
    redeGlobal.length = 0;
    expect(daLoja).toEqual([]);
  });

  afterAll(async () => {
    await limpar();
  });

  // Every dispatch of a whole job, each with its own round trips: slow on a CI runner.
  it(
    'a start, then its whole job ⇒ `concluido`: ONE PUT, on the main product, read back; the links mirror the store',
    { timeout: 120_000 },
    async () => {
      // On as a parameter only: the emulator process must see neither.
      expect(process.env[CHAMADAS_ENV_LI]).not.toBe('on');
      expect(process.env[VALVULA_ENV_LI.anuncio]).not.toBe('on');
      const p = criarPlataformaEscritaLi({
        produtos: [paiNaLojaLi(), filhoNaLojaLi({ preco_cheio: '10.00' })],
        anuncio: criarLojaAnuncioLi(),
      });
      const fila = filaEmMemoria();

      const r = await clicar(fila, FICHA_ENVIAR_LI);
      expect(r).toMatchObject({ kind: 'iniciado', produtoId: RAIZ, fichaEm: AGORA_MS });
      await rodarTudo(p, fila);

      const fim = (await doc().get()).data();
      expect(fim).toMatchObject({
        estado: ESTADO_ANUNCIO_LI.concluido,
        execucao: r.kind === 'iniciado' ? r.execucao : null,
        problemas: [],
      });
      // On its own: inside `toMatchObject`, `{}` matches any map.
      expect(fim?.emEscrita).toEqual({});
      const pai = `/v1/produto/${String(ID_PAI_ANUNCIO_LI)}`;
      expect(p.chamadas()).toEqual([
        `GET ${pai}/`,
        `PUT ${pai}`,
        `GET ${pai}/`,
        `GET /v1/produto/${String(ID_FILHO_ANUNCIO_LI)}/`,
      ]);
      expect(p.estado.produtos.get(ID_PAI_ANUNCIO_LI)).toMatchObject({ nome: NOME_NO_ERP });
      expect(await link(RAIZ)).toMatchObject([{ id: ID_PAI_ANUNCIO_LI, nome: NOME_NO_ERP }]);
      expect(await link(FILHO)).toMatchObject([{ id: ID_FILHO_ANUNCIO_LI, sku: 'SKU-A-1' }]);
    },
  );

  it('two clicks at once ⇒ one `iniciado`, one `em-andamento`; the document holds the winner’s run, ONE task', async () => {
    const fila = filaEmMemoria();
    const respostas = await Promise.all([
      clicar(fila, FICHA_ENVIAR_LI),
      clicar(fila, FICHA_ENVIAR_LI),
    ]);
    expect(respostas.map((r) => r.kind).sort()).toEqual(['em-andamento', 'iniciado']);
    const [vencedora] = respostas.flatMap((r) => (r.kind === 'iniciado' ? [r.execucao] : []));
    expect((await doc().get()).data()).toMatchObject({
      estado: ESTADO_ANUNCIO_LI.executando,
      execucao: vencedora,
    });
    expect(fila.tarefas).toMatchObject([{ payload: { execucao: vencedora, seq: 0 } }]);
  });

  it('a refused click over a finished job ⇒ the stored card and its stamp move, and nothing else', async () => {
    const fila = filaEmMemoria();
    expect((await clicar(fila, FICHA_ENVIAR_LI)).kind).toBe('iniciado');
    await doc().update({ estado: ESTADO_ANUNCIO_LI.concluido, fichaEm: AGORA_MS - 1 });
    const antes = (await doc().get()).data();
    await db().collection('produtos').doc(FILHO).update({ nome: '' });

    const r = await clicar(fila, OUTRA_FICHA, AGORA_MS - 1);

    expect(r).toMatchObject({
      kind: 'recusado',
      recusas: [{ codigo: CODIGO_RECUSA_ANUNCIO_LI.nomeVazio }],
      fichaEm: AGORA_MS,
    });
    expect((await doc().get()).data()).toEqual({ ...antes, ficha: OUTRA_FICHA, fichaEm: AGORA_MS });
    expect(fila.tarefas).toHaveLength(1);
  });

  it('a whole unlink ⇒ no link left, what the main product’s held kept as the card, and the conta leaves both produtos', async () => {
    const daRaiz = db().collection('produtos').doc(RAIZ).collection('produtolojaintegrada');
    await daRaiz.doc('link-500').update({ destaque: true });
    expect(await desvincular('familia')).toEqual({
      kind: 'desvinculado',
      apagados: 2,
      mantidos: 0,
      fichaSalva: true,
      textosPerdidos: 0,
      avisosFechados: 0,
    });
    expect([await link(RAIZ), await link(FILHO)]).toEqual([[], []]);
    expect((await doc().get()).data()).toMatchObject({
      estado: ESTADO_ANUNCIO_LI.rascunho,
      ficha: { categorias: null, marca: null, destaque: true, usado: null, descricao: null },
      fichaEm: null,
    });
    for (const produtoId of [RAIZ, FILHO]) {
      await aguardarAncoraLi(db(), produtoId, semConta(CONTA), `sem a conta (${produtoId})`);
    }
  });

  it('a link changed after it was read ⇒ the server refuses the first delete, the second deletes', async () => {
    const original = DocumentReference.prototype.delete;
    const apagar = vi.spyOn(DocumentReference.prototype, 'delete');
    apagar.mockImplementationOnce(async function (this: DocumentReference, lida?: Precondition) {
      await this.update({ nome: 'Outro nome' });
      return original.call(this, lida);
    });
    expect(await desvincular([FILHO])).toMatchObject({ kind: 'desvinculado', apagados: 1 });
    expect(apagar.mock.settledResults).toMatchObject([
      { type: 'rejected', value: { code: 9 } },
      { type: 'fulfilled' },
    ]);
    expect(await link(FILHO)).toEqual([]);
    expect(await link(RAIZ)).toHaveLength(1);
    await aguardarAncoraLi(db(), FILHO, semConta(CONTA), `sem a conta (${FILHO})`);
  });

  it('the App Hosting root’s producer reaches a queue the deployed artifact registers', async () => {
    await expect(
      agendadorAnuncioLiDoAppHosting().enfileirar(
        {
          tipo: 'anuncio',
          contaId: CONTA,
          produtoId: 'p-li-anuncio-ci-sem-documento',
          execucao: randomUUID(),
          seq: 0,
        },
        { atrasoS: 0 },
      ),
    ).resolves.toBeUndefined();
  });
});

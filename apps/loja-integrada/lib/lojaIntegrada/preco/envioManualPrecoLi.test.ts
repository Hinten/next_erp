/**
 * `envioManualPrecoLi.ts` (master plan step 13, PR 13-g): the manual price push's reads, counted
 * against `testing/fakeDb.ts`; its tasks, whole, through the REAL price producer over a recording
 * transport that answers a repeated name with the SDK's own already-exists
 * (`testing/filaPrecoReconcileLi.ts`'s `filaPrecoGravadora`); its expansion query pinned against
 * `firestore.indexes.json`. Nothing reaches a network: the global `fetch` throws. The steps it
 * shares with the stock push are proven here for the price's own masks and verdict.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MissingRegionError } from '@delfrance/core/region';
import {
  MODO_PRECO_LI,
  MOTIVO_ENVIO_PRECO_LI,
  type ModoPrecoLi,
  ORIGEM_TAREFA_PRECO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  TIPO_TAREFA_PRECO_LI,
  motivoEnvioPrecoLiSchema,
  respostaEnvioPrecoLiSchema,
} from '@delfrance/schemas';

import { CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI } from '../produtos/envioManualLi';
import { type DocData, FakeDb, asDb } from '../testing/fakeDb';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { filaPrecoGravadora } from '../testing/filaPrecoReconcileLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  LiTarefasDesligadasError,
  agendamentoPrecoLi,
  idDaTarefaPrecoLi,
  janelaPrecoLi,
} from './agendadorPreco';
import {
  CAMPOS_FILHO_ENVIO_PRECO_LI,
  CAMPOS_PRODUTO_ENVIO_PRECO_LI,
  MAX_ALVOS_ENVIO_PRECO_LI,
  MENSAGEM_MOTIVO_ENVIO_PRECO_LI,
  type ResultadoEnvioManualPrecoLi,
  enviarPrecoManualLi,
  mensagemEnfileiradoPrecoLi,
} from './envioManualPrecoLi';

let fetchFalso: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchFalso = vi.fn(() => {
    throw new Error('envioManualPrecoLi.test: o fetch global não pode ser chamado');
  });
  vi.stubGlobal('fetch', fetchFalso);
});
afterEach(() => {
  expect(fetchFalso).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

const CONTA = 'C1';
const SLOT = 'reconcileEstoqueLojaIntegrada/slot-preco';
/** 2027-01-15T15:00:10Z: a minute window the tests can stay inside. */
const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);

function seedPai(db: FakeDb, id: string): void {
  db.seed(`produtos/${id}`, {
    nome: `Pai ${id}`,
    paiId: null,
    integracoesComProduto: [CONTA],
    // Never read here: outside every mask.
    precos: { 'tab-n': 1111 },
    custo: 999,
  });
  // The parent's own link: a root WITH grades (a parent's price is never sent).
  db.seed(`produtos/${id}/produtolojaintegrada/l-${id}`, {
    contaLojaIntegrada: `documents/integracao/${CONTA}`,
    id: 900,
    paiProdutoIntegradaId: null,
    grades: [1],
    removido: false,
  });
}

function seedFilho(
  db: FakeDb,
  id: string,
  paiId: string | null,
  idLi: number | null,
  over: DocData = {},
): void {
  db.seed(`produtos/${id}`, {
    nome: `Filho ${id}`,
    paiId,
    integracoesComProduto: [CONTA],
    ...over,
  });
  if (idLi !== null) seedLinkFilho(db, id, `l-${id}`, CONTA, idLi);
}

async function enviar(
  db: FakeDb,
  produtoIds: readonly string[],
  o: {
    readonly fila?: ReturnType<typeof filaPrecoGravadora>;
    readonly agoraMs?: number;
    readonly modo?: ModoPrecoLi;
    readonly baixarPreco?: boolean;
  } = {},
) {
  const fila = o.fila ?? filaPrecoGravadora();
  const r = await enviarPrecoManualLi(
    {
      contaId: CONTA,
      produtoIds,
      modo: o.modo ?? MODO_PRECO_LI.on,
      baixarPreco: o.baixarPreco ?? false,
    },
    { db: asDb(db), agendador: fila.agendador, agoraMs: () => o.agoraMs ?? AGORA },
  );
  return { r, fila };
}

function respondido(r: ResultadoEnvioManualPrecoLi) {
  if (r.tipo !== 'respondido') throw new Error(`esperado respondido, veio ${r.tipo}`);
  return r.resposta;
}

const listagens = (db: FakeDb): string[] =>
  db.consultas
    .filter((c) => c.colecao.endsWith('/produtolojaintegrada'))
    .map((c) => c.colecao.split('/')[1] ?? '');
const expansoes = (db: FakeDb) => db.consultas.filter((c) => c.colecao === 'produtos');

/** The exact task of a child. */
const tarefa = (produtoId: string, baixar: boolean, agoraMs = AGORA) => ({
  tipo: TIPO_TAREFA_PRECO_LI,
  contaId: CONTA,
  produtoId,
  origem: ORIGEM_TAREFA_PRECO_LI.manual,
  janela: janelaPrecoLi(agoraMs),
  geracao: 0,
  baixar,
});

describe('the tasks, whole', () => {
  it.each([[false], [true]])(
    'a root with two linked children, baixarPreco %s: one manual task per child with that choice, no tabela id; the producer’s own id and schedule, whatever the price slot holds — and the slot is never read',
    async (baixarPreco) => {
      const db = new FakeDb();
      seedPai(db, 'pai-1');
      seedFilho(db, 'f1', 'pai-1', 101);
      seedFilho(db, 'f2', 'pai-1', 102);
      // A bulk drain far in the future: a manual task never waits behind its slot.
      db.seed(SLOT, { proximoSlotMs: AGORA + 10 * 3_600_000 });

      const { r, fila } = await enviar(db, ['pai-1'], { baixarPreco });

      expect(fila.enviadas).toEqual(
        ['f1', 'f2'].map((produtoId) => ({
          tarefa: tarefa(produtoId, baixarPreco),
          id: idDaTarefaPrecoLi(tarefa(produtoId, baixarPreco)),
          scheduleTime: new Date(agendamentoPrecoLi(janelaPrecoLi(AGORA), produtoId)),
        })),
      );
      const resposta = respondido(r);
      expect(resposta).toMatchObject({
        contaId: CONTA,
        modo: MODO_PRECO_LI.on,
        baixarPreco,
        solicitados: 1,
        produtosSemEnvio: [],
      });
      expect(resposta.listings.map((l) => [l.produtoId, l.solicitadoId, l.idLi])).toEqual([
        ['f1', 'pai-1', '101'],
        ['f2', 'pai-1', '102'],
      ]);
      // Each row carries its own task's id: where that send's result will be.
      expect(resposta.listings.map((l) => l.chaveResultado)).toEqual(
        fila.enviadas.map((e) => e.id),
      );
      expect(db.leituras).toEqual(['produtos/pai-1']);
      expect(db.leituras).not.toContain(SLOT);
      expect(db.escritas).toEqual([]);
      expect(r.contagens).toEqual({
        solicitados: 1,
        consultas: 1,
        alvos: 2,
        listagens: 2,
        enfileirados: 2,
        pulados: 0,
        falhas: 0,
      });
      expect(respostaEnvioPrecoLiSchema.parse(resposta)).toEqual(resposta);
    },
  );

  it('one minute, one child: baixarPreco false then true ⇒ TWO tasks; true twice ⇒ one (the second meets it and still answers enfileirado)', async () => {
    const db = new FakeDb();
    seedFilho(db, 'f1', null, 101);
    const fila = filaPrecoGravadora();
    await enviar(db, ['f1'], { fila, baixarPreco: false });
    await enviar(db, ['f1'], { fila, baixarPreco: true, agoraMs: AGORA + 20_000 });
    expect(fila.enviadas.map((e) => e.tarefa.baixar)).toEqual([false, true]);
    const { r } = await enviar(db, ['f1'], { fila, baixarPreco: true, agoraMs: AGORA + 40_000 });
    expect(fila.enviadas).toHaveLength(2);
    expect(fila.tentativas).toHaveLength(3);
    expect(respondido(r).listings[0]).toMatchObject({
      resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
      chaveResultado: fila.enviadas[1]?.id,
    });
    // The next minute is a new task.
    await enviar(db, ['f1'], { fila, baixarPreco: true, agoraMs: AGORA + 60_000 });
    expect(fila.enviadas).toHaveLength(3);
  });

  it('the minute that names a task is read right before its enqueue, after the reads', async () => {
    const db = new FakeDb();
    seedFilho(db, 'f1', null, 101);
    const fila = filaPrecoGravadora();
    // The clock passes a minute while the links are being listed.
    const agoraMs = () => AGORA + (listagens(db).length > 0 ? 60_000 : 0);
    await enviarPrecoManualLi(
      { contaId: CONTA, produtoIds: ['f1'], modo: MODO_PRECO_LI.on, baixarPreco: false },
      { db: asDb(db), agendador: fila.agendador, agoraMs },
    );
    expect(fila.enviadas.map((e) => e.tarefa)).toEqual([tarefa('f1', false, AGORA + 60_000)]);
  });

  it('a transient Cloud Tasks failure on ONE child is that row’s falha; the others are queued', async () => {
    const db = new FakeDb();
    seedPai(db, 'pai-1');
    for (const [id, idLi] of [
      ['f1', 101],
      ['f2', 102],
      ['f3', 103],
    ] as const) {
      seedFilho(db, id, 'pai-1', idLi);
    }
    const fila = filaPrecoGravadora({
      falhar: (t) => (t.produtoId === 'f2' ? falhaDoFunctions('unknown-error', 503) : null),
    });
    const { r } = await enviar(db, ['pai-1'], { fila });
    expect(respondido(r).listings.map((l) => [l.produtoId, l.resultado, l.motivo])).toEqual([
      ['f1', RESULTADO_ENVIO_PRECO_LI.enfileirado, null],
      ['f2', RESULTADO_ENVIO_PRECO_LI.falha, MOTIVO_ENVIO_PRECO_LI.filaIndisponivel],
      ['f3', RESULTADO_ENVIO_PRECO_LI.enfileirado, null],
    ]);
    expect(respondido(r).listings[1]?.mensagem).toBe(
      MENSAGEM_MOTIVO_ENVIO_PRECO_LI['fila-indisponivel'],
    );
    expect(r.contagens).toMatchObject({ enfileirados: 2, falhas: 1 });
  });

  it('⚠️ anything else REJECTS the whole call, never a row: a permission failure, the region guard, the closed valve', async () => {
    const db = new FakeDb();
    seedFilho(db, 'f1', null, 101);
    const semPermissao = filaPrecoGravadora({
      falhar: () => falhaDoFunctions('permission-denied', 403),
    });
    await expect(enviar(db, ['f1'], { fila: semPermissao })).rejects.toMatchObject({
      code: 'functions/permission-denied',
    });
    const semRegiao = filaPrecoGravadora({
      falhar: () =>
        new MissingRegionError('sem região', ['LOJA_INTEGRADA_TASKS_REGION', 'FUNCTIONS_REGION']),
    });
    await expect(enviar(db, ['f1'], { fila: semRegiao })).rejects.toBeInstanceOf(
      MissingRegionError,
    );
    await expect(
      enviar(db, ['f1'], { fila: filaPrecoGravadora({ desligado: true }) }),
    ).rejects.toBeInstanceOf(LiTarefasDesligadasError);
  });
});

describe('the reads', () => {
  it('the masks are pinned LITERALLY: no price, no custo, no stock parity', async () => {
    expect(CAMPOS_PRODUTO_ENVIO_PRECO_LI).toEqual(['paiId', 'integracoesComProduto', 'nome']);
    expect(CAMPOS_FILHO_ENVIO_PRECO_LI).toEqual(['nome']);
    const db = new FakeDb();
    seedPai(db, 'pai-1');
    seedFilho(db, 'f1', 'pai-1', 101);
    const getAll = vi.spyOn(db, 'getAll');
    await enviar(db, ['pai-1']);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]?.at(-1)).toEqual({ fieldMask: [...CAMPOS_PRODUTO_ENVIO_PRECO_LI] });
    expect(expansoes(db)).toEqual([
      {
        colecao: 'produtos',
        filtros: [
          ['paiId', '==', 'pai-1'],
          ['integracoesComProduto', 'array-contains', CONTA],
        ],
        ordens: [],
        limite: MAX_ALVOS_ENVIO_PRECO_LI + 1,
        apos: null,
        selecao: [...CAMPOS_FILHO_ENVIO_PRECO_LI],
      },
    ]);
  });

  it('⚠️ INDEX PIN: the expansion rides the declared COLLECTION index produtos (paiId, integracoesComProduto, __name__)', () => {
    let dir = dirname(fileURLToPath(import.meta.url));
    while (!existsSync(resolve(dir, 'pnpm-workspace.yaml'))) dir = dirname(dir);
    const { indexes } = JSON.parse(
      readFileSync(resolve(dir, 'firestore.indexes.json'), 'utf8'),
    ) as {
      indexes: {
        collectionGroup: string;
        queryScope: string;
        fields: { fieldPath: string; order?: string; arrayConfig?: string }[];
      }[];
    };
    const declarados = indexes.filter(
      (i) =>
        i.collectionGroup === 'produtos' &&
        i.queryScope === 'COLLECTION' &&
        JSON.stringify(i.fields.map((f) => f.fieldPath)) ===
          JSON.stringify([...CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI, '__name__']),
    );
    // Two entries share these field paths since 2026-12-30: the all-ASC one and
    // its CONTAINS twin, declared for the price jobs' anchors page. Either serves
    // this expansion. The pin: the ASC one is there, exactly once, and anything
    // else on these paths is that twin.
    const ascendentes = declarados.filter((i) => i.fields.every((f) => f.order === 'ASCENDING'));
    expect(ascendentes).toHaveLength(1);
    const outros = declarados.filter((i) => !ascendentes.includes(i));
    expect(outros.length).toBeLessThanOrEqual(1);
    for (const gemeo of outros) {
      expect(gemeo.fields).toEqual([
        { fieldPath: 'paiId', order: 'ASCENDING' },
        { fieldPath: 'integracoesComProduto', arrayConfig: 'CONTAINS' },
        { fieldPath: '__name__', order: 'ASCENDING' },
      ]);
    }
  });

  it('a selected CHILD is its own target: no expansion, its siblings untouched; a root and its child both selected ⇒ one task for that child', async () => {
    const db = new FakeDb();
    seedPai(db, 'pai-1');
    seedFilho(db, 'f1', 'pai-1', 101);
    seedFilho(db, 'f2', 'pai-1', 102);
    const so = await enviar(db, ['f2']);
    expect(expansoes(db)).toEqual([]);
    expect(so.fila.enviadas.map((e) => e.tarefa.produtoId)).toEqual(['f2']);
    const ambos = await enviar(db, ['f1', 'pai-1']);
    expect(ambos.fila.enviadas.map((e) => e.tarefa.produtoId).sort()).toEqual(['f1', 'f2']);
    expect(respondido(ambos.r).listings.map((l) => [l.produtoId, l.solicitadoId])).toEqual([
      ['f1', 'f1'],
      ['f2', 'pai-1'],
    ]);
  });

  it('an anchor that does not name the conta ⇒ ONE sem-vinculo entry, zero queries; a missing produto ⇒ produto-ausente', async () => {
    const db = new FakeDb();
    seedFilho(db, 'outra', null, 5, { integracoesComProduto: ['C2'] });
    const { r, fila } = await enviar(db, ['outra', 'nao-existe']);
    expect(respondido(r).produtosSemEnvio).toEqual([
      {
        produtoId: 'outra',
        produtoNome: 'Filho outra',
        motivo: MOTIVO_ENVIO_PRECO_LI.semVinculo,
        mensagem: MENSAGEM_MOTIVO_ENVIO_PRECO_LI['sem-vinculo'],
      },
      {
        produtoId: 'nao-existe',
        produtoNome: null,
        motivo: MOTIVO_ENVIO_PRECO_LI.produtoAusente,
        mensagem: MENSAGEM_MOTIVO_ENVIO_PRECO_LI['produto-ausente'],
      },
    ]);
    expect(db.consultas).toEqual([]);
    expect(fila.tentativas).toEqual([]);
  });
});

describe('the verdict on the links: the send run’s own', () => {
  it('pai / nao-suportado / vinculo-ambiguo ⇒ pulado with that motivo and NO task', async () => {
    const db = new FakeDb();
    seedPai(db, 'so-pai');
    seedFilho(db, 'simples', null, null);
    db.seed('produtos/simples/produtolojaintegrada/l', {
      contaLojaIntegrada: `documents/integracao/${CONTA}`,
      id: 5,
      paiProdutoIntegradaId: null,
      removido: false,
    });
    seedFilho(db, 'ambiguo', null, 6);
    seedLinkFilho(db, 'ambiguo', 'l2', CONTA, 7);
    const { r, fila } = await enviar(db, ['so-pai', 'simples', 'ambiguo']);
    expect(respondido(r).listings.map((l) => [l.produtoId, l.resultado, l.motivo, l.idLi])).toEqual(
      [
        ['so-pai', RESULTADO_ENVIO_PRECO_LI.pulado, MOTIVO_ENVIO_PRECO_LI.pai, null],
        ['simples', RESULTADO_ENVIO_PRECO_LI.pulado, MOTIVO_ENVIO_PRECO_LI.naoSuportado, null],
        ['ambiguo', RESULTADO_ENVIO_PRECO_LI.pulado, MOTIVO_ENVIO_PRECO_LI.vinculoAmbiguo, null],
      ],
    );
    expect(fila.tentativas).toEqual([]);
    // Each skipped row says why, never that it is on the queue.
    expect(respondido(r).listings.map((l) => l.mensagem)).toEqual([
      MENSAGEM_MOTIVO_ENVIO_PRECO_LI.pai,
      MENSAGEM_MOTIVO_ENVIO_PRECO_LI['nao-suportado'],
      MENSAGEM_MOTIVO_ENVIO_PRECO_LI['vinculo-ambiguo'],
    ]);
  });

  it('an anchor that names the conta over NO counting link (none, removed, another conta’s) ⇒ one sem-vinculo entry each, no row and NO task', async () => {
    const db = new FakeDb();
    seedFilho(db, 'sem-link', null, null);
    seedFilho(db, 'removido', null, null);
    seedLinkFilho(db, 'removido', 'l', CONTA, 8, { removido: true });
    seedFilho(db, 'de-outra', null, null);
    seedLinkFilho(db, 'de-outra', 'l', 'C2', 9);
    const ids = ['sem-link', 'removido', 'de-outra'];
    const { r, fila } = await enviar(db, ids);
    expect(respondido(r).listings).toEqual([]);
    expect(respondido(r).produtosSemEnvio.map((p) => [p.produtoId, p.motivo])).toEqual(
      ids.map((id) => [id, MOTIVO_ENVIO_PRECO_LI.semVinculo]),
    );
    expect(listagens(db)).toEqual(ids);
    expect(fila.tentativas).toEqual([]);
  });

  it('a root whose children hold only removed links is ONE sem-vinculo entry, never one row per child; ⚠️ NEAR-MISS: one live child gives its row and no entry', async () => {
    const mundo = () => {
      const db = new FakeDb();
      seedPai(db, 'pai-1');
      for (const [id, idLi] of [
        ['f1', 101],
        ['f2', 102],
      ] as const) {
        seedFilho(db, id, 'pai-1', null);
        seedLinkFilho(db, id, 'l', CONTA, idLi, { removido: true });
      }
      return db;
    };
    const morta = mundo();
    const semVida = await enviar(morta, ['pai-1']);
    expect(respondido(semVida.r).listings).toEqual([]);
    expect(respondido(semVida.r).produtosSemEnvio.map((p) => [p.produtoId, p.motivo])).toEqual([
      ['pai-1', MOTIVO_ENVIO_PRECO_LI.semVinculo],
    ]);
    expect(listagens(morta)).toEqual(['f1', 'f2']);
    expect(semVida.fila.tentativas).toEqual([]);

    const viva = mundo();
    seedLinkFilho(viva, 'f2', 'l', CONTA, 102, { removido: false });
    const comVida = await enviar(viva, ['pai-1']);
    expect(respondido(comVida.r).listings.map((l) => [l.produtoId, l.resultado])).toEqual([
      ['f2', RESULTADO_ENVIO_PRECO_LI.enfileirado],
    ]);
    expect(respondido(comVida.r).produtosSemEnvio).toEqual([]);
  });

  it('⚠️ NEAR-MISS of the stock push: a listing with stock sending switched OFF still gets its price, selected or expanded', async () => {
    const db = new FakeDb();
    seedPai(db, 'pai-1');
    for (const [id, idLi] of [
      ['f1', 101],
      ['f2', 102],
    ] as const) {
      seedFilho(db, id, 'pai-1', idLi, {
        statusProdutosMarketplace: { [`${CONTA}_${String(idLi)}`]: { enviarEstoque: false } },
      });
    }
    const { fila } = await enviar(db, ['f1']);
    expect(fila.enviadas).toHaveLength(1);
    const { fila: outra } = await enviar(db, ['pai-1']);
    expect(outra.enviadas).toHaveLength(2);
  });
});

describe('the bound', () => {
  function familia(filhos: number): FakeDb {
    const db = new FakeDb();
    seedPai(db, 'pai');
    for (let i = 0; i < filhos; i += 1) seedFilho(db, `f${String(i)}`, 'pai', 1000 + i);
    return db;
  }

  it('exactly 30 targets are queued', async () => {
    expect(MAX_ALVOS_ENVIO_PRECO_LI).toBe(30);
    const { fila } = await enviar(familia(30), ['pai']);
    expect(fila.enviadas).toHaveLength(30);
  });

  it('⚠️ NEAR-MISS: 31 ⇒ excede-limite, refused WHOLE — zero listings, zero tasks, never truncated', async () => {
    const db = familia(31);
    const { r, fila } = await enviar(db, ['pai']);
    expect(r).toMatchObject({ tipo: 'excede-limite', limite: 30, alvos: 31 });
    expect(listagens(db)).toEqual([]);
    expect(fila.tentativas).toEqual([]);
  });
});

describe('the copy', () => {
  const NA_FILA =
    'Na fila: o resultado costuma sair em cerca de 2 minutos, e cada variação a mais leva alguns segundos. A fila de preço relê o ERP e a loja e decide se envia; pode demorar mais quando há muitos envios de preço na fila.';
  const NAO_BAIXA = ' Este envio não baixa preço: um preço menor no ERP não é enviado por ele.';
  const TESTE = ' Este backend está com o preço em modo de teste.';

  it.each<[ModoPrecoLi, boolean, string]>([
    ['on', true, NA_FILA],
    ['on', false, NA_FILA + NAO_BAIXA],
    ['dry-run', true, NA_FILA + TESTE],
    ['dry-run', false, NA_FILA + NAO_BAIXA + TESTE],
  ])('the queued row under %s, baixarPreco %s', async (modo, baixarPreco, esperada) => {
    expect(mensagemEnfileiradoPrecoLi(modo, baixarPreco)).toBe(esperada);
    const db = new FakeDb();
    seedFilho(db, 'f1', null, 101);
    const { r, fila } = await enviar(db, ['f1'], { modo, baixarPreco });
    expect(respondido(r)).toMatchObject({ modo, listings: [{ mensagem: esperada }] });
    expect(fila.enviadas).toHaveLength(1);
  });

  it('⚠️ no queued sentence says the price WAS or WILL BE sent: the one "enviado" is the refusal to lower', () => {
    for (const modo of [MODO_PRECO_LI.on, MODO_PRECO_LI.dryRun]) {
      expect(mensagemEnfileiradoPrecoLi(modo, true)).not.toContain('enviado');
      expect(mensagemEnfileiradoPrecoLi(modo, false).replace(NAO_BAIXA, '')).not.toContain(
        'enviado',
      );
    }
  });

  it('every motivo has a sentence, and none is the stock push’s parity one', () => {
    expect(Object.keys(MENSAGEM_MOTIVO_ENVIO_PRECO_LI).sort()).toEqual(
      [...motivoEnvioPrecoLiSchema.options].sort(),
    );
    for (const frase of Object.values(MENSAGEM_MOTIVO_ENVIO_PRECO_LI)) {
      expect(frase).toMatch(/\S/);
      expect(frase).not.toContain('estoque');
    }
  });
});

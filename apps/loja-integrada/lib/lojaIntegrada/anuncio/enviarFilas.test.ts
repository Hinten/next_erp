/**
 * The price and stock tasks of the variations an Enviar edited: through the start write and the REAL
 * dispatch over the fake Firestore, the fake listing store and the real price and stock producers
 * over recording queues. Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { estoqueCollection, produtoCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  makeEstoqueUid,
  mensagemNotaAnuncioLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { CANARIO_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { grpc, asDb } from '../testing/fakeDb';
import { AGORA_MS, caminhoConta } from '../testing/fixtures';
import { ID_FILHO_ANUNCIO_LI, gravarProdutoApagandoLi } from '../testing/lojaAnuncioLi';
import { seedRegistro } from '../testing/reconcileEstoqueLi';
import {
  CONTA_ENVIAR_LI,
  DEPOSITO_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  ID_FILHO_2_ENVIAR_LI,
  NOTAS_FLUXOS_FECHADOS_LI,
  PASSOS_COM_FOTOS_LI,
  RAIZ_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { type RodadaStatusLi, desfechoStatusLi } from '../testing/rigStatusLi';
import type { NotaAnuncioLi } from './estadoAnuncio';
import { PIOR_PASSO_ANUNCIO_LI_MS } from './passosStatus';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enviarFilas.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;
const SKU_1 = 'SKU-A-1';
const SKU_2 = 'SKU-A-2';
const GET_FILHO = 'GET /v1/produto/501/';
const PUT_FILHO = 'PUT /v1/produto/501';
const LINK_PAI = 'produtos/prod-pai/produtolojaintegrada/link-500';

/** The family with the photo steps stubbed and both flows open. */
const abertas = (o: OpcoesRigEnviarLi = {}): RigEnviarLi =>
  montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI, filas: 'abertas', ...o });

type Clique = Parameters<RigEnviarLi['iniciarEnviar']>[0];

/** A click on Enviar and every task it queues; every edit's and every task's invariants hold. */
async function enviarTudo(rig: RigEnviarLi, c?: Clique): Promise<RodadaStatusLi[]> {
  await rig.iniciarEnviar(c);
  const rodadas = await rig.rodarTudo();
  expect(rig.invariantesEnviar()).toEqual([]);
  expect(rig.invariantesFilas()).toEqual([]);
  return rodadas;
}

/** The produto each recorded task of a queue names (`null`: a task that names none). */
const produtosNaFila = (fila: RigEnviarLi['filaPreco'] | RigEnviarLi['filaEstoque']) =>
  fila.chamadas.map((c) => ('produtoId' in c.payload ? c.payload.produtoId : null));

const naFilaPreco = (skus: readonly string[], baixar = false): NotaAnuncioLi => ({
  codigo: N.naFila,
  caso: 'preco',
  mensagem: mensagemNotaAnuncioLi(N.naFila, { fluxo: 'preco', n: skus.length, baixar }),
  itens: [...skus],
});
const naFilaEstoque = (skus: readonly string[]): NotaAnuncioLi => ({
  codigo: N.naFila,
  caso: 'estoque',
  mensagem: mensagemNotaAnuncioLi(N.naFila, { fluxo: 'estoque', n: skus.length }),
  itens: [...skus],
});
const naoEnviado = (
  fluxo: 'preco' | 'estoque',
  motivo: 'desligado' | 'sem-tabela' | 'sem-deposito',
  skus: readonly string[],
): NotaAnuncioLi => ({
  codigo: N.fluxoNaoEnviado,
  caso: `${fluxo}:${motivo}`,
  mensagem: mensagemNotaAnuncioLi(N.fluxoNaoEnviado, { fluxo, motivo }),
  itens: [...skus],
});
const recusou = (fluxo: 'preco' | 'estoque', skus: readonly string[]): NotaAnuncioLi => ({
  codigo: N.filaRecusou,
  caso: fluxo,
  mensagem: mensagemNotaAnuncioLi(N.filaRecusou, { fluxo, skus }),
  itens: [...skus],
});
const semEstoque = (skus: readonly string[]): NotaAnuncioLi => ({
  codigo: N.semEstoqueNoErp,
  caso: null,
  mensagem: mensagemNotaAnuncioLi(N.semEstoqueNoErp, { skus }),
  itens: [...skus],
});

/** The conta document, with `campos` over it. */
function mudarConta(rig: RigEnviarLi, campos: Record<string, unknown>): void {
  const caminho = caminhoConta(CONTA_ENVIAR_LI);
  rig.db.seed(caminho, { ...rig.db.ler(caminho), ...campos });
}

/** The variation's stock record at the conta's depósito, deleted. */
async function semRegistro(rig: RigEnviarLi, produtoId = FILHO_ENVIAR_LI): Promise<void> {
  await estoqueCollection
    .docRef(asDb(rig.db), { produtoId }, makeEstoqueUid(produtoId, DEPOSITO_ENVIAR_LI))
    .delete();
}

describe('Enviar — the price and stock of an edited variation', () => {
  it('an untouched family ⇒ zero PUT, ONE price task (`manual`, no lowering) and ONE stock task (`publicacao`) for the variation, none for the root', async () => {
    const rig = abertas();
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(0);
    expect(rig.filaPreco.chamadas.map((c) => c.payload)).toMatchObject([
      {
        tipo: 'preco',
        contaId: CONTA_ENVIAR_LI,
        produtoId: FILHO_ENVIAR_LI,
        origem: 'manual',
        geracao: 0,
        baixar: false,
      },
    ]);
    expect(rig.filaEstoque.chamadas.map((c) => c.payload)).toMatchObject([
      {
        tipo: 'estoque',
        contaId: CONTA_ENVIAR_LI,
        produtoId: FILHO_ENVIAR_LI,
        origem: 'publicacao',
        estoqueId: null,
        apagado: false,
        estoqueIds: null,
        geracao: 0,
      },
    ]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: [naFilaPreco([SKU_1]), naFilaEstoque([SKU_1])],
    });
  });

  it('an edited variation ⇒ its two tasks queued after its PUT and its read-back', async () => {
    const rig = abertas({ familia: { filho: { nome: 'Produto 501 novo' } } });
    await enviarTudo(rig);
    const chamadas = rig.p.chamadas();
    expect(chamadas.slice(-3)).toEqual([GET_FILHO, PUT_FILHO, GET_FILHO]);
    for (const fila of [rig.filaPreco, rig.filaEstoque]) {
      expect(fila.chamadas.map((c) => c.depoisDe)).toEqual([chamadas.length]);
    }
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: [naFilaPreco([SKU_1]), naFilaEstoque([SKU_1])],
    });
  });

  it('the variation’s read-back fails once ⇒ the look settles it; ONE task of each flow', async () => {
    const rig = abertas({ familia: { filho: { nome: 'Produto 501 novo' } } });
    rig.depoisDoPut(503);
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });

  it('the store applies the PUT only after its read-back ⇒ no task until the look settles it; then ONE of each flow', async () => {
    const rig = abertas({
      familia: { filho: { nome: 'Produto 501 novo' } },
      loja: { gravacaoProduto: () => undefined },
    });
    await rig.iniciarEnviar();
    while (rig.puts().length === 0) await rig.rodarProxima();
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    Object.assign(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI) ?? {}, {
      nome: 'Produto 501 novo',
    });
    await rig.rodarTudo();
    expect(rig.invariantesFilas()).toEqual([]);
    expect(rig.puts()).toHaveLength(1);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });

  it.each([
    [true, 'pode baixar preço'],
    [false, 'não baixa preço'],
  ])(
    '“Permitir baixar preços” %s ⇒ the price task carries it, and the note says “%s”',
    async (baixar, texto) => {
      const rig = abertas();
      await enviarTudo(rig, { baixarPreco: baixar });
      expect(rig.filaPreco.chamadas.map((c) => c.payload.baixar)).toEqual([baixar]);
      const [nota] = rig.lido().avisos;
      expect(nota).toEqual(naFilaPreco([SKU_1], baixar));
      expect(nota?.mensagem).toContain(texto);
    },
  );

  it('two variations ⇒ one task of each flow per variation; ONE note per flow naming both', async () => {
    const rig = abertas({ familia: { segundoFilho: {} } });
    await enviarTudo(rig);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI, FILHO_2_ENVIAR_LI]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI, FILHO_2_ENVIAR_LI]);
    expect(rig.lido().avisos).toEqual([naFilaPreco([SKU_1, SKU_2]), naFilaEstoque([SKU_1, SKU_2])]);
  });

  it.each([
    ['a dry run', { valvula: MODO_LI.dryRun }],
    ['outside its canary', { canario: `${CONTA_ENVIAR_LI}:999` }],
  ])('the Enviar under %s ⇒ zero tasks and no note of the flows', async (_c, o) => {
    const rig = abertas(o);
    await enviarTudo(rig);
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(rig.lido().avisos).toEqual([]);
  });

  it.each([
    [`${CONTA_ENVIAR_LI}:erp:${RAIZ_ENVIAR_LI}`, [FILHO_ENVIAR_LI], 1],
    [`${CONTA_ENVIAR_LI}:erp:prod-outro`, [], 0],
  ])(
    'the listing canary `%s` ⇒ the tasks of %j, %i write of the main product’s link',
    async (canario, fila, escritas) => {
      const rig = abertas({ canario });
      await enviarTudo(rig);
      expect(produtosNaFila(rig.filaPreco)).toEqual(fila);
      expect(produtosNaFila(rig.filaEstoque)).toEqual(fila);
      expect(rig.db.escritasEm(LINK_PAI)).toHaveLength(escritas);
    },
  );

  it('the rig’s default (both flows unset) ⇒ zero tasks; one `fluxo-nao-enviado` per flow', async () => {
    const rig = montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI });
    await enviarTudo(rig);
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    expect(NOTAS_FLUXOS_FECHADOS_LI).toEqual([
      naoEnviado('preco', 'desligado', [SKU_1]),
      naoEnviado('estoque', 'desligado', [SKU_1]),
    ]);
  });

  it('the price flow at `dry-run` ⇒ no price task, `desligado`; the stock task still queued', async () => {
    const rig = abertas({ ambiente: { [VALVULA_ENV_LI.preco]: MODO_LI.dryRun } });
    await enviarTudo(rig);
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido().avisos).toEqual([
      naoEnviado('preco', 'desligado', [SKU_1]),
      naFilaEstoque([SKU_1]),
    ]);
  });

  it.each([
    [`${CONTA_ENVIAR_LI}:${String(ID_FILHO_ANUNCIO_LI)}`, [FILHO_ENVIAR_LI]],
    [`${CONTA_ENVIAR_LI}:500`, []],
  ])('the price canary `%s` ⇒ the variation’s store id is the key', async (canario, fila) => {
    const rig = abertas({ ambiente: { [CANARIO_ENV_LI.preco]: canario } });
    await enviarTudo(rig);
    expect(produtosNaFila(rig.filaPreco)).toEqual(fila);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
  });

  it('two variations, one outside the price canary, a conta with no normal tabela ⇒ TWO price notes, never one merged', async () => {
    const rig = abertas({
      familia: { segundoFilho: {} },
      ambiente: { [CANARIO_ENV_LI.preco]: `${CONTA_ENVIAR_LI}:${String(ID_FILHO_ANUNCIO_LI)}` },
    });
    mudarConta(rig, { tabelaNormalOuterRef: null });
    await enviarTudo(rig);
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(rig.lido().avisos).toEqual([
      naoEnviado('preco', 'sem-tabela', [SKU_1]),
      naFilaEstoque([SKU_1, SKU_2]),
      naoEnviado('preco', 'desligado', [SKU_2]),
    ]);
  });

  it('the price canary naming only the second variation ⇒ its price note counts ONE, the stock note two: each flow keeps its own', async () => {
    const rig = abertas({
      familia: { segundoFilho: {} },
      ambiente: { [CANARIO_ENV_LI.preco]: `${CONTA_ENVIAR_LI}:${String(ID_FILHO_2_ENVIAR_LI)}` },
    });
    await enviarTudo(rig);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_2_ENVIAR_LI]);
    expect(rig.lido().avisos).toEqual([
      naoEnviado('preco', 'desligado', [SKU_1]),
      naFilaEstoque([SKU_1, SKU_2]),
      naFilaPreco([SKU_2]),
    ]);
  });

  it.each([
    [
      'only a promotional tabela',
      { tabelaNormalOuterRef: null, tabelaPromocionalOuterRef: 'documents/listaDePrecos/tab-2' },
      [],
    ],
    [
      'a normal tabela',
      { tabelaPromocionalOuterRef: 'documents/listaDePrecos/tab-2' },
      [FILHO_ENVIAR_LI],
    ],
  ])('a conta with %s ⇒ the price task as it says', async (_c, conta, fila) => {
    const rig = abertas();
    mudarConta(rig, conta);
    await enviarTudo(rig);
    expect(produtosNaFila(rig.filaPreco)).toEqual(fila);
    const precos = rig.lido().avisos.filter((n) => n.caso?.startsWith('preco') === true);
    expect(precos).toEqual([
      fila.length === 0 ? naoEnviado('preco', 'sem-tabela', [SKU_1]) : naFilaPreco([SKU_1]),
    ]);
  });

  it('a conta with no depósito ⇒ `sem-deposito`, no stock task; the price task still queued', async () => {
    const rig = abertas();
    mudarConta(rig, { depositoOuterRef: null });
    await enviarTudo(rig);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(rig.lido().avisos).toEqual([
      naFilaPreco([SKU_1]),
      naoEnviado('estoque', 'sem-deposito', [SKU_1]),
    ]);
  });

  it('a variation the ERP never stocked ⇒ no stock task, `sem-estoque-no-erp`; the price task still queued', async () => {
    const rig = abertas();
    await semRegistro(rig);
    await enviarTudo(rig);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido().avisos).toEqual([naFilaPreco([SKU_1]), semEstoque([SKU_1])]);
  });

  it('two variations the ERP never stocked ⇒ ONE `sem-estoque-no-erp` whose sentence names both', async () => {
    const rig = abertas({ familia: { segundoFilho: {} } });
    await semRegistro(rig, FILHO_ENVIAR_LI);
    await semRegistro(rig, FILHO_2_ENVIAR_LI);
    await enviarTudo(rig);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(rig.lido().avisos.filter((n) => n.codigo === N.semEstoqueNoErp)).toEqual([
      semEstoque([SKU_1, SKU_2]),
    ]);
  });

  it('the variation deleted from the ERP while its price was queued ⇒ no stock task and no stock note; the job ends `concluido` with no problem', async () => {
    const rig = abertas();
    rig.filaPreco.antes = () =>
      produtoCollection.docRef(asDb(rig.db), {}, FILHO_ENVIAR_LI).delete();
    await enviarTudo(rig);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(rig.lido().avisos).toEqual([naFilaPreco([SKU_1])]);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.lido().problemas).toEqual([]);
  });

  it('neighbour: a stock record at ANOTHER depósito ⇒ the stock task queued', async () => {
    const rig = abertas();
    await semRegistro(rig);
    seedRegistro(rig.db, FILHO_ENVIAR_LI, 'dep-2', 0);
    await enviarTudo(rig);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido().avisos).toEqual([naFilaPreco([SKU_1]), naFilaEstoque([SKU_1])]);
  });

  const componente = { quantidade: 2, limitarEstoque: true, timestamp: null };
  const CAIXA_DO_COMPONENTE = { alturaCm: 10, larguraCm: 12, profundidadeCm: 7 };
  it.each([
    ['a kit its components count', { blank: componente }, [FILHO_ENVIAR_LI]],
    ['a kit no component constrains', { blank: { ...componente, limitarEstoque: false } }, []],
    ['a kit with no component', {}, []],
  ])(
    '%s, with no record of its own ⇒ the stock task as the rule says',
    async (_c, componentesKit, fila) => {
      const rig = abertas({ familia: { filho: { ehKit: true, componentesKit } } });
      // A kit's measures are its components' (#2358): one with a box, so none is left empty.
      rig.db.seed('produtos/blank', { sku: 'BLANK', pesoBrutoKg: 0.1, ...CAIXA_DO_COMPONENTE });
      await semRegistro(rig);
      await enviarTudo(rig);
      expect(produtosNaFila(rig.filaEstoque)).toEqual(fila);
      expect(rig.lido().avisos).toEqual([
        naFilaPreco([SKU_1]),
        fila.length === 0 ? semEstoque([SKU_1]) : naFilaEstoque([SKU_1]),
      ]);
    },
  );

  it('only the price and stock producers closed ⇒ `fila-recusou` for both flows; the PUT landed and the job ends `concluido`', async () => {
    const rig = abertas({
      tarefasDesligadas: true,
      familia: { filho: { nome: 'Produto 501 novo' } },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(rig.filaEstoque.chamadas).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      codigo: null,
      avisos: [recusou('preco', [SKU_1]), recusou('estoque', [SKU_1])],
    });
  });

  it('the listing producer closed too, as one valve closes all three, before the variation’s step ⇒ its notes stay, its next enqueue is refused and the job ends `erro` on the last attempt', async () => {
    const rig = abertas({
      tarefasDesligadas: true,
      // A photo to send, so a step follows the variation's.
      familia: { filho: { nome: 'Produto 501 novo' }, fotos: { raiz: ['arq-1'] } },
    });
    await rig.iniciarEnviar();
    while (
      rig.lido().passo?.produtoId !== FILHO_ENVIAR_LI ||
      rig.lido().passo?.etapa !== ETAPA_ANUNCIO_LI.corpo
    ) {
      await rig.rodarProxima();
    }
    rig.fila.desligado = true;
    const rodadas = await rig.rodarTudo();
    expect(rodadas.map(desfechoStatusLi)).toEqual(['lancou', 'lancou', 'parado']);
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      avisos: [recusou('preco', [SKU_1]), recusou('estoque', [SKU_1])],
    });
  });

  it('two variations, the price and stock producers closed ⇒ ONE `fila-recusou` per flow whose sentence names both', async () => {
    const rig = abertas({ tarefasDesligadas: true, familia: { segundoFilho: {} } });
    await enviarTudo(rig);
    expect(rig.lido().avisos).toEqual([
      recusou('preco', [SKU_1, SKU_2]),
      recusou('estoque', [SKU_1, SKU_2]),
    ]);
  });

  it('the price enqueue fails transiently ⇒ `fila-recusou` for the price; the stock task queued; `concluido`', async () => {
    const rig = abertas();
    rig.filaPreco.falha = falhaDoFunctions('unknown-error', 503);
    await enviarTudo(rig);
    expect(rig.filaPreco.chamadas).toEqual([]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: [recusou('preco', [SKU_1]), naFilaEstoque([SKU_1])],
    });
  });

  it('any other failure of the stock queue fails the step; its retry queues the stock task once', async () => {
    const rig = abertas();
    rig.filaEstoque.falha = new TypeError('fila de estoque quebrada');
    const rodadas = await enviarTudo(rig);
    const falhas = rodadas.filter((r) => 'erro' in r);
    expect(falhas).toHaveLength(1);
    expect(falhas[0]).toMatchObject({ erro: expect.any(TypeError) });
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    // The retry runs minutes later: its price task has another name, a second harmless send run.
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI, FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: [naFilaPreco([SKU_1]), naFilaEstoque([SKU_1])],
    });
  });

  it.each([
    ['in the same minute', 1, 0],
    ['in a later minute', 2, 300_000],
  ])(
    'the step retried %s after its tasks were queued ⇒ the queue keeps %i task of each flow per name',
    async (_c, n, backoffMs) => {
      const rig = abertas({ backoffMs });
      await rig.iniciarEnviar();
      while (rig.lido().passo?.produtoId !== FILHO_ENVIAR_LI) await rig.rodarProxima();
      rig.db.falharEscrita(rig.caminhos.doc, grpc(14, 'indisponível'));
      const r = await rig.rodarProxima();
      rig.db.falharEscrita(rig.caminhos.doc, null);
      expect(desfechoStatusLi(r)).toBe('lancou');
      await rig.rodarTudo();
      expect(rig.invariantesFilas()).toEqual([]);
      expect(rig.filaPreco.chamadas).toHaveLength(n);
      expect(rig.filaEstoque.chamadas).toHaveLength(n);
      expect(rig.lido()).toMatchObject({
        estado: E.concluido,
        avisos: [naFilaPreco([SKU_1]), naFilaEstoque([SKU_1])],
      });
    },
  );

  it.each([
    ['blocked', { bloqueado: true }, CODIGO_ANUNCIO_LI.produtoBloqueado],
    ['in the trash', { removido: true }, CODIGO_ANUNCIO_LI.produtoRemovido],
  ])(
    'a variation %s in the store ⇒ a problem and no task for it; the other variation’s tasks go',
    async (_c, naLoja, codigo) => {
      const rig = abertas({ familia: { segundoFilho: {} } });
      Object.assign(rig.p.estado.produtos.get(ID_FILHO_2_ENVIAR_LI) ?? {}, naLoja);
      await enviarTudo(rig);
      expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
        [FILHO_2_ENVIAR_LI, codigo],
      ]);
      expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
      expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
      expect(rig.lido().avisos).toEqual([naFilaPreco([SKU_1]), naFilaEstoque([SKU_1])]);
    },
  );

  it('a store that wipes the variation’s price and stock flag on the PUT ⇒ `concluido`, ONE PUT, and the two tasks that send them again', async () => {
    const rig = abertas({
      familia: { filho: { nome: 'Produto 501 novo' } },
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['preco_cheio', 'estoque_gerenciado']) },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, codigo: null });
  });

  it('managed stock ON in the store, turned off by the PUT ⇒ `concluido`, ONE PUT, and the stock task that turns it on again', async () => {
    const rig = abertas({
      familia: { filho: { nome: 'Produto 501 novo' } },
      filho: { estoque_gerenciado: true },
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['estoque_gerenciado']) },
    });
    const naLoja = () => rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI)?.estoque_gerenciado;
    expect(naLoja()).toBe(true);
    await enviarTudo(rig);
    expect(naLoja()).toBe(false);
    expect(rig.puts()).toHaveLength(1);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, codigo: null });
  });

  it('a Pausar takes the job over after the variation’s tasks were queued ⇒ the Enviar stops, the tasks stay queued once, the Pausar hides the product', async () => {
    const rig = abertas();
    await rig.iniciarEnviar();
    while (
      rig.lido().passo?.produtoId !== FILHO_ENVIAR_LI ||
      rig.lido().passo?.etapa !== ETAPA_ANUNCIO_LI.corpo
    ) {
      await rig.rodarProxima();
    }
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      expect((await rig.iniciar(ACAO_ANUNCIO_LI.pausar)).kind).toBe('iniciado');
    });
    const velha = await rig.rodarProxima();
    expect(desfechoStatusLi(velha)).toBe('parado');
    await rig.rodarTudo();
    expect(produtosNaFila(rig.filaPreco)).toEqual([FILHO_ENVIAR_LI]);
    expect(produtosNaFila(rig.filaEstoque)).toEqual([FILHO_ENVIAR_LI]);
    expect(rig.lido()).toMatchObject({
      acao: ACAO_ANUNCIO_LI.pausar,
      estado: E.concluido,
      pausado: true,
    });
    expect(rig.paiNaLoja()).toMatchObject({ ativo: false });
    expect(rig.invariantes()).toEqual([]);
    for (const corpo of rig.corpoDosPuts()) {
      expect(Object.keys(corpo).filter((k) => /^(preco|estoque)/.test(k))).toEqual([]);
    }
  });
});

describe('Enviar — the step with the tasks, measured', () => {
  /** Each dispatch that queued a task: how long it took. */
  const comTarefas = (rig: RigEnviarLi, rodadas: readonly RodadaStatusLi[], antes: number[]) =>
    rodadas.filter((_r, i) => antes[i + 1] !== antes[i]).map((r) => r.decorridoMs);

  async function medir(rig: RigEnviarLi): Promise<number[]> {
    await rig.iniciarEnviar();
    const rodadas: RodadaStatusLi[] = [];
    const antes = [rig.filaPreco.chamadas.length + rig.filaEstoque.chamadas.length];
    while (rig.pendentes() > 0) {
      rodadas.push(await rig.rodarProxima());
      antes.push(rig.filaPreco.chamadas.length + rig.filaEstoque.chamadas.length);
    }
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    return comTarefas(rig, rodadas, antes);
  }

  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it(
    'a variation sent, read back and queued takes exactly PIOR_PASSO_ANUNCIO_LI_MS, its tasks in that dispatch',
    { timeout: 30_000 },
    async () => {
      const rig = abertas({ cronometrado: true, familia: { filho: { nome: 'Produto 501 novo' } } });
      expect(await medir(rig)).toEqual([PIOR_PASSO_ANUNCIO_LI_MS]);
      expect(rig.filaPreco.chamadas).toHaveLength(1);
      expect(rig.filaEstoque.chamadas).toHaveLength(1);
    },
  );

  it(
    'neighbour: an untouched variation’s dispatch, its tasks queued, takes 24 s',
    { timeout: 30_000 },
    async () => {
      const rig = abertas({ cronometrado: true });
      expect(await medir(rig)).toEqual([24_000]);
    },
  );
});

/**
 * An Enviar over a family the store does not have yet (master plan step 11): the `criar` step,
 * through the start write, then the REAL dispatch over the fake Firestore and the fake listing
 * store. Every run ends by checking what every create and every edit keeps
 * (`invariantesPublicacao`): above all, never two POSTs for one SKU. Invented
 * values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CAMPO_PRODUTO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  apelidoLi,
  medidasDoMembroLi,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
  varianteFakePath,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI } from '../core/valvulas';
import { categoriaLi } from '../testing/catalogoLi';
import { type DocData, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS, caminhoCredencial } from '../testing/fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  type RespostaRoteirizadaLi,
  detalheFilhoDaLojaLi,
  detalhePaiDaLojaLi,
} from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { uriOpcaoLi, uriProdutoLi } from '../testing/produtosLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  CONTA_ENVIAR_LI,
  FICHA_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  GRUPO_ENVIAR_LI,
  ID_FILHO_2_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  PASSOS_COM_FOTOS_LI,
  PASSOS_SO_CRIACAO_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { type RodadaStatusLi, desfechoStatusLi } from '../testing/rigStatusLi';
import { PIOR_PASSO_CRIAR_ANUNCIO_LI_MS } from './criacaoAnuncio';
import { PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS, mensagemDoErroLi } from './estadoAnuncio';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('criacaoAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const C = CODIGO_ANUNCIO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;
/** The ids the store gives the main product and the first variation it creates. */
const ID_RAIZ = 70_001;
const ID_FILHO = 70_002;
const BUSCA = 'GET /v1/produto/';
const POST = 'POST /v1/produto';
const GET_RAIZ = `GET /v1/produto/${String(ID_RAIZ)}/`;
const GET_FILHO = `GET /v1/produto/${String(ID_FILHO)}/`;

/** Every variation takes the main product's price, so the start's price check passes. */
const COM_PRECO = { precos: { 'tab-1': { valor: 50 } }, propagatePriceToChildren: true };

/** A family the store does not have: the main product and two variations, the queues open. */
function novaFamilia(o: OpcoesRigEnviarLi = {}): RigEnviarLi {
  return montarEnviarLi({
    passos: PASSOS_SO_CRIACAO_LI,
    ...o,
    filas: 'abertas',
    familia: {
      semVinculos: true,
      segundoFilho: {},
      ...o.familia,
      raiz: { ...COM_PRECO, ...o.familia?.raiz },
    },
  });
}

/** What every create and every edit keeps, after any run (the edit-only check refuses any POST). */
function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
}

/** A click on Enviar and every task it queues. */
async function enviar(rig: RigEnviarLi): Promise<RodadaStatusLi[]> {
  await rig.iniciarEnviar();
  const rodadas = await rig.rodarTudo();
  conferir(rig);
  return rodadas;
}

/** Run until the job waits at `produtoId`'s `criar` (its task not yet run). */
async function ateCriar(rig: RigEnviarLi, produtoId: string = RAIZ_ENVIAR_LI): Promise<void> {
  const esperando = () => {
    const d = rig.lido();
    return d.passo?.produtoId === produtoId && d.passo.etapa === ETAPA.criar && d.seq > 0;
  };
  while (!esperando()) {
    if (rig.pendentes() === 0) throw new Error(`a fila acabou antes do criar de ${produtoId}`);
    await rig.rodarProxima();
  }
}

/** The SKU of each POST, in order. */
const skusDosPosts = (rig: RigEnviarLi) => rig.registroDosPosts.map((p) => p.corpo.sku);

/**
 * Where the run stops under the create-stage table (`PASSOS_SO_CRIACAO_LI`): the first variation’s
 * `preco` has no executor (`passo-nao-construido`), and the job ends `falha-interna` there.
 */
const NO_PRECO = {
  estado: E.erro,
  codigo: C.falhaInterna,
  passo: { produtoId: FILHO_ENVIAR_LI, etapa: ETAPA.preco },
};

const vinculoEm = (rig: RigEnviarLi, produtoId: string, id: number) =>
  rig.db.ler(`produtos/${produtoId}/produtolojaintegrada/${String(id)}`);
const vinculosDe = (rig: RigEnviarLi, produtoId: string) =>
  rig.db.idsEm(`produtos/${produtoId}/produtolojaintegrada`);

/** A link document of this conta with no store id yet: a draft. */
const RASCUNHO = { contaLojaIntegrada: `documents/integracao/${CONTA_ENVIAR_LI}`, id: null };
const RASCUNHO_RAIZ = `produtos/${RAIZ_ENVIAR_LI}/produtolojaintegrada/rascunho`;
const RASCUNHO_FILHO = `produtos/${FILHO_ENVIAR_LI}/produtolojaintegrada/rascunho`;

/** An intent another run left: `em` long before this run started, unless said otherwise. */
function intencaoAntiga(
  rig: RigEnviarLi,
  over: Partial<{ produtoId: string; sku: string; execucao: string; em: number }> = {},
) {
  return {
    produtoId: RAIZ_ENVIAR_LI,
    sku: 'SKU-A',
    execucao: 'exec-anterior',
    despacho: 'despacho-anterior',
    em: rig.relogio.agoraMs - PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS - 1,
    ...over,
  };
}

/** Over the job document as it stands (a fact another run left, a person's confirmation). */
function sobreODoc(rig: RigEnviarLi, over: DocData): void {
  rig.db.seed(rig.caminhos.doc, { ...rig.db.ler(rig.caminhos.doc), ...over });
}

/** Over an ERP produto as it stands (an edit made after the start). */
function sobreOProduto(rig: RigEnviarLi, produtoId: string, over: DocData): void {
  rig.db.seed(`produtos/${produtoId}`, { ...rig.db.ler(`produtos/${produtoId}`), ...over });
}

/** The id at the end of a resource URI. */
const idDaUri = (u: unknown) => Number(/(\d+)\/?$/.exec(String(u))?.[1]);

describe('Enviar — a family the store does not have', () => {
  it('the main product, then its first variation: ONE POST each, their links, both hidden; it stops at the price step', async () => {
    const rig = novaFamilia();
    await enviar(rig);
    expect(rig.p.chamadas()).toEqual([
      'GET /v1/categoria/',
      'GET /v1/marca/',
      BUSCA,
      POST,
      BUSCA,
      GET_RAIZ,
      POST,
    ]);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    const [raiz, filho] = rig.registroDosPosts.map((p) => p.corpo);
    expect(raiz).toMatchObject({
      sku: 'SKU-A',
      nome: 'Produto 500',
      apelido: apelidoLi('Produto 500', 'SKU-A'),
      tipo: 'atributo',
      ativo: false,
    });
    expect(filho).toMatchObject({
      sku: 'SKU-A-1',
      tipo: 'atributo_opcao',
      ativo: false,
      pai: uriProdutoLi(ID_RAIZ),
      variacoes: [uriOpcaoLi(8946, 501)],
    });
    // The package's builder sends no category for a variation.
    expect(filho).toHaveProperty('categorias', null);
    expect(rig.lido()).toMatchObject({
      ...NO_PRECO,
      ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ, [FILHO_ENVIAR_LI]: ID_FILHO },
      intencao: null,
      problemas: [],
    });
    expect(rig.lido().orfaos).toEqual({});
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({
      contaLojaIntegrada: `documents/integracao/${CONTA_ENVIAR_LI}`,
      id: ID_RAIZ,
      sku: 'SKU-A',
      ativo: false,
      removido: false,
    });
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)?.paiProdutoIntegradaId ?? null).toBeNull();
    expect(vinculoEm(rig, FILHO_ENVIAR_LI, ID_FILHO)).toMatchObject({
      id: ID_FILHO,
      sku: 'SKU-A-1',
      paiProdutoIntegradaId: ID_RAIZ,
    });
    expect(rig.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] passo-nao-construido',
      expect.objectContaining({ etapa: ETAPA.preco }),
    );
  });

  it('NEIGHBOUR under a dry run: no POST, no link, no read of a main product nobody created', async () => {
    const rig = novaFamilia({ valvula: MODO_LI.dryRun });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.p.chamadas()).toEqual(['GET /v1/categoria/', 'GET /v1/marca/', BUSCA, BUSCA]);
    expect(vinculosDe(rig, RAIZ_ENVIAR_LI)).toEqual([]);
    expect(vinculosDe(rig, FILHO_ENVIAR_LI)).toEqual([]);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({
        codigo: N.simulacao,
        mensagem: mensagemNotaAnuncioLi(N.simulacao, { n: 2 }),
      }),
    );
  });

  it('a main product the store answers 404 right after its create ⇒ one look, then the variation', async () => {
    const rig = novaFamilia({ loja: { novoInvisivelPor: 1 } });
    const rodadas = await enviar(rig);
    expect(rodadas.map(desfechoStatusLi)).toContain('pausa');
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject(NO_PRECO);
  });

  it('a measure gone from the ERP after the start ⇒ `conferencia` naming it, nothing sent', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    sobreOProduto(rig, RAIZ_ENVIAR_LI, { alturaCm: null });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    const codigo = CODIGO_RECUSA_ANUNCIO_LI.medidaFaltando;
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
    expect(rig.lido().problemas).toEqual([
      {
        produtoId: RAIZ_ENVIAR_LI,
        codigo,
        mensagem: mensagemRecusaAnuncioLi(codigo, { rotulo: 'SKU-A', campos: ['altura'] }),
      },
    ]);
  });

  it('a size chart gone from the ERP after the start ⇒ `conferencia` saying so, nothing sent', async () => {
    const raiz = { tabelaDeMedidasModaUid: 'tabMedi/tab-1' };
    const rig = novaFamilia({ familia: { descricao: '<p>texto</p>', raiz } });
    rig.db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: '<p>P: 50</p>' });
    await rig.iniciarEnviar();
    await ateCriar(rig);
    sobreOProduto(rig, RAIZ_ENVIAR_LI, { tabelaDeMedidasModaUid: 'tabMedi/tab-9' });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    const codigo = CODIGO_RECUSA_ANUNCIO_LI.tabelaMedidasAusente;
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
    expect(rig.lido().problemas).toEqual([
      { produtoId: RAIZ_ENVIAR_LI, codigo, mensagem: mensagemRecusaAnuncioLi(codigo, {}) },
    ]);
  });
});

describe('Enviar — what the POSTs of a new family carry, and what its links record', () => {
  const FICHA = { ...FICHA_ENVIAR_LI, categorias: [1, 2], destaque: true, usado: true };
  async function publicar(): Promise<RigEnviarLi> {
    const rig = novaFamilia({ loja: { categorias: [categoriaLi(1), categoriaLi(2, 1)] } });
    await rig.iniciarEnviar({ ficha: FICHA });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    return rig;
  }
  const medidas = medidasDoMembroLi(
    { pesoBrutoKg: 0.2, alturaCm: 10, larguraCm: 12, profundidadeCm: 14 },
    null,
  );

  it('the main product: the description, the card flags, its brand, the categories in order, its measures', async () => {
    const rig = await publicar();
    const raiz = rig.registroDosPosts[0]?.corpo ?? {};
    expect(raiz.descricao_completa).toContain('texto');
    expect(raiz.destaque).toBe(true);
    expect(raiz.usado).toBe(true);
    expect(idDaUri(raiz.marca)).toBe(1);
    expect((raiz.categorias as unknown[]).map(idDaUri)).toEqual([1, 2]);
    expect({
      peso: raiz.peso,
      altura: raiz.altura,
      largura: raiz.largura,
      profundidade: raiz.profundidade,
    }).toEqual(medidas);
  });

  it.each([
    ['only a size chart', null, '<p>P: 50</p>', '<p>P: 50</p>'],
    [
      'NEIGHBOUR: the ERP’s text and a size chart',
      '<p>texto</p>',
      '<p>P: 50</p>',
      '<p>texto</p><br/><br/><p>P: 50</p>',
    ],
    ['NEAR-MISS: only a size chart that shows nothing', null, '<p>&nbsp;</p>', ''],
  ])('the main product’s description, %s', async (_caso, descricao, tabela, enviada) => {
    const raiz = { tabelaDeMedidasModaUid: 'tabMedi/tab-1' };
    const rig = novaFamilia({ familia: { descricao, raiz } });
    rig.db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: tabela });
    await enviar(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.registroDosPosts[0]?.corpo.descricao_completa).toBe(enviada);
  });

  it('a blank text typed on the card is no text: the size chart still goes alone', async () => {
    const raiz = { tabelaDeMedidasModaUid: 'tabMedi/tab-1' };
    const rig = novaFamilia({ familia: { descricao: null, raiz } });
    rig.db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: '<p>P: 50</p>' });
    await rig.iniciarEnviar({ ficha: { ...FICHA_ENVIAR_LI, descricao: ' ' } });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts[0]?.corpo.descricao_completa).toBe('<p>P: 50</p>');
  });

  it('a variation: its own name and slug, the brand, the main product’s measures', async () => {
    const rig = await publicar();
    const filho = rig.registroDosPosts[1]?.corpo ?? {};
    expect(filho.nome).toBe('Produto 501');
    expect(filho.apelido).toBe(apelidoLi('Produto 501', 'SKU-A-1'));
    expect(idDaUri(filho.marca)).toBe(1);
    expect({
      peso: filho.peso,
      altura: filho.altura,
      largura: filho.largura,
      profundidade: filho.profundidade,
    }).toEqual(medidas);
  });

  it("a variation that is a KIT (#2358): POSTed with its components' weight and box, never the wrong ones it stores", async () => {
    const rig = novaFamilia({
      loja: { categorias: [categoriaLi(1), categoriaLi(2, 1)] },
      familia: {
        filho: {
          componentesKit: { 'comp-1': { quantidade: 1, limitarEstoque: true, timestamp: null } },
          pesoBrutoKg: 9,
          alturaCm: 99,
          larguraCm: 99,
          profundidadeCm: 99,
        },
      },
    });
    rig.db.seed('produtos/comp-1', {
      sku: 'C-1',
      pesoBrutoKg: 0.15,
      alturaCm: 5,
      larguraCm: 6,
      profundidadeCm: 7.2,
    });
    await rig.iniciarEnviar({ ficha: FICHA });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    const filho = rig.registroDosPosts[1]?.corpo ?? {};
    // `dimensoesDoKit`'s package for the one component (the estimator's minimum sizes included).
    expect([filho.peso, filho.altura, filho.largura, filho.profundidade]).toEqual([
      0.15, 5, 12, 18,
    ]);
    // The near-miss: the main product is no kit and keeps its own stored measures.
    const raiz = rig.registroDosPosts[0]?.corpo ?? {};
    expect([raiz.peso, raiz.altura, raiz.largura, raiz.profundidade]).toEqual([0.2, 10, 12, 14]);
  });

  it('a variation that is a KIT whose components give no box: no POST of it, the components named', async () => {
    const rig = novaFamilia({
      familia: {
        filho: {
          componentesKit: { 'comp-1': { quantidade: 1, limitarEstoque: true, timestamp: null } },
          ...{ pesoBrutoKg: 9, alturaCm: 99, larguraCm: 99, profundidadeCm: 99 },
        },
      },
    });
    rig.db.seed('produtos/comp-1', { sku: 'C-1', pesoBrutoKg: 0.15 });
    await rig.iniciarEnviar({ ficha: FICHA });
    await rig.rodarTudo();
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido().problemas).toContainEqual({
      produtoId: 'comp-1',
      codigo: CODIGO_RECUSA_ANUNCIO_LI.kitSemCaixa,
      mensagem:
        'C-1: preencha a altura, a largura e a profundidade na aba Dimensões e peso. ' +
        'É componente de um kit, e a caixa do kit é calculada pelos componentes: ' +
        'nenhum deles tem as três medidas.',
    });
  });

  it('the links record the grades (main product) and the options (variation) the POSTs sent', async () => {
    const rig = await publicar();
    const vRaiz = vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ);
    const vFilho = vinculoEm(rig, FILHO_ENVIAR_LI, ID_FILHO);
    expect(vRaiz?.grades).toHaveLength(1);
    expect(vRaiz).not.toHaveProperty('variacoes');
    expect(vFilho?.variacoes).toHaveLength(1);
    expect(vFilho).not.toHaveProperty('grades');
  });
});

describe('Enviar — every answer to the main product’s POST', () => {
  it.each<[string, RespostaRoteirizadaLi | null, number]>([
    ['201 with the new id', null, 0],
    ['202 with the new id', '202', 0],
    ['202 with no id ⇒ looked up, adopted', '202-sem-id', 1],
    ['a 2xx with no id ⇒ looked up, adopted', 'sem-id', 1],
    ['a 2xx whose body breaks ⇒ looked up, adopted', 'corpo-cortado', 1],
    ['no answer, kept ⇒ looked up, adopted', { perdida: true, chegou: true }, 1],
    ['409, kept ⇒ looked up, adopted', { status: 409, chegou: true }, 1],
    ['301, kept ⇒ looked up, adopted', { status: 301, chegou: true }, 1],
    ['408, kept ⇒ looked up, adopted', { status: 408, chegou: true }, 1],
    ['429, kept ⇒ looked up, adopted', { status: 429, chegou: true }, 1],
    ['500, kept ⇒ looked up, adopted', { status: 500, chegou: true }, 1],
    ['503, kept ⇒ looked up, adopted', { status: 503, chegou: true }, 1],
  ])('%s: ONE POST of the SKU, the product hidden and linked', async (_r, resposta, lancou) => {
    const rig = novaFamilia(
      resposta === null ? {} : { loja: { postProduto: { uma: [resposta] } } },
    );
    const rodadas = await enviar(rig);
    expect(rodadas.filter((r) => desfechoStatusLi(r) === 'lancou')).toHaveLength(lancou);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({
      ...NO_PRECO,
      ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ },
      intencao: null,
    });
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({ id: ID_RAIZ });
  });

  it('a 201 showing the product visible ⇒ linked and recorded, then `dado-perdido` (ativo)', async () => {
    const rig = novaFamilia({ loja: { postIgnoraAtivo: true } });
    await enviar(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.dadoPerdido,
      ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ },
      intencao: null,
    });
    expect(rig.lido().mensagem).toBe(
      mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
        codigo: C.dadoPerdido,
        params: { rotulo: 'SKU-A', campo: CAMPO_PRODUTO_LI.ativo },
      }),
    );
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({ id: ID_RAIZ });
  });

  it.each([400, 404, 405, 413, 415, 422])(
    '%i ⇒ `recusado-pela-loja`, the intent taken back, nothing linked',
    async (status) => {
      const rig = novaFamilia({ loja: { postProduto: { uma: [{ status, chegou: false }] } } });
      await enviar(rig);
      expect(skusDosPosts(rig)).toEqual(['SKU-A']);
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: C.recusadoPelaLoja,
        intencao: null,
      });
      expect(rig.lido().ocultos).toEqual({});
      expect(vinculosDe(rig, RAIZ_ENVIAR_LI)).toEqual([]);
      expect(rig.lido().mensagem).toBe(
        mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
          codigo: C.recusadoPelaLoja,
          params: { rotulo: 'SKU-A', status },
        }),
      );
    },
  );

  it('401, and the confirming search refused too ⇒ the conta parks, `credencial`, the intent taken back', async () => {
    const rig = novaFamilia();
    rig.p.fila.push(
      naProxima('/v1/produto', 'POST', () => respostaJson(401, {})),
      naProxima('/v1/produto/', 'GET', () => respostaJson(401, {})),
    );
    await enviar(rig);
    expect(rig.p.chamadas()).toContain(POST);
    expect(rig.p.chamadas().slice(-2)).toEqual([POST, BUSCA]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.credencial, intencao: null });
  });

  it('403, and the confirming search reads ⇒ `recusado-pela-loja` 403, the intent taken back', async () => {
    const rig = novaFamilia();
    rig.p.fila.push(naProxima('/v1/produto', 'POST', () => respostaJson(403, {})));
    await enviar(rig);
    expect(rig.p.chamadas().slice(-2)).toEqual([POST, BUSCA]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.recusadoPelaLoja,
      intencao: null,
    });
    expect(rig.lido().mensagem).toContain('403');
  });

  it('401, and the confirming search fails on its own ⇒ the task throws with the intent kept', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.p.fila.push(
      naProxima('/v1/produto', 'POST', () => respostaJson(401, {})),
      naProxima('/v1/produto/', 'GET', () => respostaJson(503, {})),
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(rig.lido().intencao).toMatchObject({ produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' });
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    conferir(rig);
  });

  it('the reservation lost to a takeover ⇒ nothing sent, the old run stops', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      sobreODoc(rig, { execucao: 'exec-outra' });
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('parado');
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido().intencao).toBeNull();
  });

  it('the reservation lost to the same run ⇒ nothing sent, a wait; the next task sends ONE POST', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      sobreODoc(rig, { atualizadoEm: rig.relogio.agoraMs });
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.registroDosPosts).toEqual([]);
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
  });
});

describe('Enviar — what the look-up before a create finds', () => {
  /** A product of the store at `id`, outside the family. */
  const naLoja = (rig: RigEnviarLi, id: number, over: DocData) => {
    rig.p.estado.produtos.set(id, detalhePaiDaLojaLi(id, [], over));
  };

  it.each<[string, DocData, string]>([
    ['a longer SKU (`SKU-A-X`)', { sku: 'SKU-A-X' }, 'prefixo'],
    ['the SKU in another case', { sku: 'sku-a' }, 'outra-caixa'],
    ['the SKU with a trailing space', { sku: 'SKU-A ' }, 'prefixo'],
  ])('NEAR-MISS, not the same SKU: %s ⇒ the POST goes', async (_r, over, modo) => {
    const rig = novaFamilia({ loja: { buscaSku: { sempre: modo as 'prefixo' } } });
    naLoja(rig, 900, over);
    await enviar(rig);
    expect(skusDosPosts(rig)).toContain('SKU-A');
  });

  it('the exact SKU, live ⇒ `sku-ja-existe` naming it, no POST', async () => {
    const rig = novaFamilia();
    naLoja(rig, 900, { sku: 'SKU-A' });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.skuJaExiste });
    expect(rig.lido().mensagem).toContain('900');
  });

  it('the exact SKU, in the trash ⇒ `sku-na-lixeira`, no POST', async () => {
    const rig = novaFamilia();
    naLoja(rig, 900, { sku: 'SKU-A', removido: true });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.skuNaLixeira });
  });

  it.each(['mais-paginas', 'sem-total', 'linha-ilegivel'] as const)(
    'a search that does not come back whole (%s) ⇒ `busca-inconclusiva`, no POST',
    async (modo) => {
      const rig = novaFamilia({ loja: { buscaSku: { sempre: modo } } });
      await enviar(rig);
      expect(rig.registroDosPosts).toEqual([]);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.buscaInconclusiva });
    },
  );

  it('a draft of this conta appearing on the main product after the start ⇒ `vinculo-ilegivel`, no POST', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await rig.rodarProxima();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.conferencia,
      problemas: [{ produtoId: RAIZ_ENVIAR_LI, codigo: CODIGO_RECUSA_ANUNCIO_LI.vinculoIlegivel }],
    });
  });

  it('NEIGHBOUR: another conta’s draft ⇒ kept, and the POST goes', async () => {
    const rig = novaFamilia();
    const outra = { ...RASCUNHO, contaLojaIntegrada: 'documents/integracao/conta-2' };
    rig.db.seed(RASCUNHO_RAIZ, outra);
    await enviar(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toEqual(outra);
  });

  it('a draft of this conta appearing on a variation after the start ⇒ the variation’s own sentence', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await rig.rodarProxima();
    rig.db.seed(RASCUNHO_FILHO, RASCUNHO);
    await rig.rodarTudo();
    conferir(rig);
    const codigo = CODIGO_RECUSA_ANUNCIO_LI.vinculoIlegivel;
    expect(rig.lido().problemas).toEqual([
      {
        produtoId: FILHO_ENVIAR_LI,
        codigo,
        mensagem: mensagemRecusaAnuncioLi(codigo, {
          rotulo: 'SKU-A-1',
          conta: `Loja ${CONTA_ENVIAR_LI}`,
          raiz: false,
        }),
      },
    ]);
  });

  it('a link of this conta naming a store id appearing on the main product after the start, no intent open ⇒ `conferencia`, nothing sent', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await rig.rodarProxima();
    seedLinkFilho(rig.db, RAIZ_ENVIAR_LI, '600', CONTA_ENVIAR_LI, 600, {
      paiProdutoIntegradaId: null,
    });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
  });
});

describe('Enviar — the drafts of this conta on a new member, at the start', () => {
  it('removed before anything is sent; the creates go: ONE POST each', async () => {
    const rig = novaFamilia();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    rig.db.seed(RASCUNHO_FILHO, RASCUNHO);
    await enviar(rig);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toBeUndefined();
    expect(rig.db.ler(RASCUNHO_FILHO)).toBeUndefined();
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject(NO_PRECO);
    expect(rig.logger.warn).not.toHaveBeenCalledWith(
      '[loja-integrada/anuncio] rascunho-mudou',
      expect.anything(),
    );
  });

  it('NEIGHBOUR: a draft beside a member the store lists ⇒ kept (only a new member loses its drafts)', async () => {
    const rig = montarEnviarLi({
      passos: PASSOS_SO_CRIACAO_LI,
      filas: 'abertas',
      familia: { raiz: COM_PRECO },
    });
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    await enviar(rig);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toEqual(RASCUNHO);
    expect(rig.registroDosPosts).toEqual([]);
  });

  it('under a dry run ⇒ kept, and the simulation answers as the real run would', async () => {
    const rig = novaFamilia({ valvula: MODO_LI.dryRun });
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    await enviar(rig);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toEqual(RASCUNHO);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, problemas: [] });
  });

  it('changed between its read and its delete, still a draft ⇒ kept with ONE WARNING; its create refuses it', async () => {
    const rig = novaFamilia();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    rig.db.antesDaProximaEscrita(RASCUNHO_RAIZ, () => {
      rig.db.seed(RASCUNHO_RAIZ, { ...RASCUNHO, nome: 'outro nome' });
    });
    await enviar(rig);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toEqual({ ...RASCUNHO, nome: 'outro nome' });
    expect(rig.logger.warn).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] rascunho-mudou',
      expect.objectContaining({ membro: RAIZ_ENVIAR_LI, docId: 'rascunho' }),
    );
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.conferencia });
  });

  it('a delete failing for another reason ⇒ the start throws (it is retried), the draft kept, nothing sent; the retry removes it', async () => {
    const rig = novaFamilia();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    rig.db.falharEscrita(RASCUNHO_RAIZ, grpc(14, 'UNAVAILABLE'));
    await rig.iniciarEnviar();
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(rig.db.ler(RASCUNHO_RAIZ)).toEqual(RASCUNHO);
    expect(rig.logger.warn).not.toHaveBeenCalledWith(
      '[loja-integrada/anuncio] rascunho-mudou',
      expect.anything(),
    );
    rig.db.falharEscrita(RASCUNHO_RAIZ, null);
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toBeUndefined();
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
  });

  it('NEIGHBOUR: removed by someone else meanwhile ⇒ no warning; the create goes', async () => {
    const rig = novaFamilia();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    rig.db.antesDaProximaEscrita(RASCUNHO_RAIZ, async () => {
      await produtoLojaIntegradaLinkCollection
        .docRef(asDb(rig.db), { produtoId: RAIZ_ENVIAR_LI }, 'rascunho')
        .delete();
    });
    await enviar(rig);
    expect(rig.logger.warn).not.toHaveBeenCalledWith(
      '[loja-integrada/anuncio] rascunho-mudou',
      expect.anything(),
    );
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
  });

  it('NEIGHBOUR: the delete answered NOT_FOUND, the draft gone ⇒ no warning; the create goes', async () => {
    const rig = novaFamilia();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    rig.db.falharEscrita(RASCUNHO_RAIZ, grpc(5, 'NOT_FOUND'));
    rig.db.antesDaProximaLeitura(RASCUNHO_RAIZ, async () => {
      rig.db.falharEscrita(RASCUNHO_RAIZ, null);
      await produtoLojaIntegradaLinkCollection
        .docRef(asDb(rig.db), { produtoId: RAIZ_ENVIAR_LI }, 'rascunho')
        .delete();
    });
    await enviar(rig);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toBeUndefined();
    expect(rig.logger.warn).not.toHaveBeenCalledWith(
      '[loja-integrada/anuncio] rascunho-mudou',
      expect.anything(),
    );
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
  });

  it('NEIGHBOUR: a start with problems ⇒ the draft kept', async () => {
    const rig = novaFamilia({ familia: { raiz: { alturaCm: null } } });
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    await enviar(rig);
    expect(rig.lido().problemas.length).toBeGreaterThan(0);
    expect(rig.db.ler(RASCUNHO_RAIZ)).toEqual(RASCUNHO);
  });

  it('NEIGHBOUR: a draft that became a store link between its read and its delete ⇒ no warning', async () => {
    const rig = novaFamilia();
    rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    rig.db.antesDaProximaEscrita(RASCUNHO_RAIZ, () => {
      rig.db.seed(RASCUNHO_RAIZ, { ...RASCUNHO, id: 600 });
    });
    await enviar(rig);
    expect(rig.logger.warn).not.toHaveBeenCalledWith(
      '[loja-integrada/anuncio] rascunho-mudou',
      expect.anything(),
    );
  });
});

describe('Enviar — a lost create is adopted only when the product is ours', () => {
  /** The main product's POST kept and unanswered; `mudar` runs on the store's copy before the retry. */
  async function perdidaNaRaiz(mudar: (d: DocData) => void): Promise<RigEnviarLi> {
    const rig = novaFamilia({ loja: { postProduto: { uma: [{ perdida: true, chegou: true }] } } });
    await rig.iniciarEnviar();
    await ateCriar(rig);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    const d = rig.p.estado.produtos.get(ID_RAIZ);
    if (d === undefined) throw new Error('a loja não guardou o produto');
    mudar(d);
    await rig.rodarTudo();
    conferir(rig);
    return rig;
  }

  const adotada = (rig: RigEnviarLi) => {
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ } });
  };
  const recusada = (rig: RigEnviarLi, codigo: string = C.skuJaExiste) => {
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
    expect(rig.lido().ocultos).toEqual({});
    // The product found is not ours: ours may still be out there.
    expect(rig.lido().intencao).toMatchObject({ produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' });
  };

  it('untouched ⇒ adopted', async () => {
    adotada(await perdidaNaRaiz(() => undefined));
  });

  it.each<[string, (d: DocData) => void]>([
    ['its kind is not a main product with variations', (d) => (d.tipo = 'normal')],
    ['it shows in the store', (d) => (d.ativo = true)],
    ['it has a photo', (d) => (d.imagens = [{ id: 77, caminho: 'x.jpg', principal: true }])],
    ['its photo list is absent', (d) => delete d.imagens],
    ['its photo list is null', (d) => (d.imagens = null)],
    ['another grade', (d) => (d.grades = ['/api/v1/grades/9999'])],
    ['a variation already', (d) => (d.filhos = [uriProdutoLi(79_999)])],
    ['its variation list is absent', (d) => delete d.filhos],
  ])('not ours: %s ⇒ `sku-ja-existe`, the intent kept', async (_r, mudar) => {
    recusada(await perdidaNaRaiz(mudar));
  });

  it('not ours: in the trash ⇒ `sku-na-lixeira`', async () => {
    recusada(await perdidaNaRaiz((d) => (d.removido = true)), C.skuNaLixeira);
  });

  it('not ours: another ERP produto links that id ⇒ `sku-ja-existe`', async () => {
    const rig = novaFamilia({ loja: { postProduto: { uma: [{ perdida: true, chegou: true }] } } });
    await rig.iniciarEnviar();
    await ateCriar(rig);
    await rig.rodarProxima();
    seedLinkFilho(rig.db, 'prod-outro', String(ID_RAIZ), CONTA_ENVIAR_LI, ID_RAIZ, {
      paiProdutoIntegradaId: null,
    });
    await rig.rodarTudo();
    conferir(rig);
    recusada(rig);
  });

  /** The first variation's POST kept and unanswered; `mudar` runs on its copy before the retry. */
  async function perdidaNoFilho(
    mudar: (d: DocData) => void,
    o: OpcoesRigEnviarLi = {},
  ): Promise<RigEnviarLi> {
    const uma: RespostaRoteirizadaLi[] = [];
    const rig = novaFamilia({ ...o, loja: { postProduto: { uma } } });
    await rig.iniciarEnviar();
    await ateCriar(rig, FILHO_ENVIAR_LI);
    uma.push({ perdida: true, chegou: true });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    const d = rig.p.estado.produtos.get(ID_FILHO);
    if (d === undefined) throw new Error('a loja não guardou a variação');
    mudar(d);
    await rig.rodarTudo();
    conferir(rig);
    return rig;
  }

  it('a variation untouched ⇒ looked at as the main product’s unknown variation first, then adopted', async () => {
    const rig = await perdidaNoFilho(() => undefined);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({
      ...NO_PRECO,
      ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO },
      intencao: null,
    });
    expect(rig.lido().orfaos).toEqual({});
    expect(rig.p.chamadas().filter((c) => c === GET_FILHO).length).toBeGreaterThanOrEqual(2);
  });

  it('NEIGHBOUR: its main product named in the store’s other URI form ⇒ ours, adopted', async () => {
    const rig = await perdidaNoFilho((d) => (d.pai = `/v1/produto/${String(ID_RAIZ)}/`));
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO } });
  });

  it.each<[string, (d: DocData) => void]>([
    ['another main product', (d) => (d.pai = uriProdutoLi(79_999))],
    ['another option', (d) => (d.variacoes = [uriOpcaoLi(8946, 599)])],
    ['its kind is not a variation', (d) => (d.tipo = 'normal')],
  ])('a variation, not ours: %s ⇒ `sku-ja-existe`, the intent kept', async (_r, mudar) => {
    const rig = await perdidaNoFilho(mudar);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.skuJaExiste });
    expect(rig.lido().intencao).toMatchObject({ produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' });
  });

  it('NEIGHBOUR: the same two options in another order ⇒ ours, adopted', async () => {
    const duasOpcoes = (variacao: string) => ({
      variacoesUid: [
        varianteFakePath(GRUPO_ENVIAR_LI, variacao),
        varianteFakePath('grupo-2', 'var-x'),
      ],
    });
    const inverter = (d: DocData) => (d.variacoes = [...(d.variacoes as unknown[])].reverse());
    const rig = await perdidaNoFilho(inverter, {
      familia: {
        segundoGrupo: true,
        filho: duasOpcoes('var-1'),
        segundoFilho: duasOpcoes('var-2'),
      },
    });
    expect(rig.registroDosPosts[1]?.corpo.variacoes).toHaveLength(2);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO } });
  });
});

describe('Enviar — a product this run created counts only while its link names it', () => {
  it('a hidden id recorded with no link naming it ⇒ not created: the look-up, then ONE POST', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    sobreODoc(rig, { ocultos: { [RAIZ_ENVIAR_LI]: 79_999 } });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido().ocultos).toMatchObject({ [RAIZ_ENVIAR_LI]: ID_RAIZ });
  });

  it('NEIGHBOUR: the link names it ⇒ created: no POST for it; its variation goes under it', async () => {
    const rig = novaFamilia();
    rig.p.estado.produtos.set(600, detalhePaiDaLojaLi(600, [], { sku: 'SKU-A', ativo: false }));
    await rig.iniciarEnviar();
    await rig.rodarProxima();
    // Recorded after the start's own read of the links: the member is still a new one.
    seedLinkFilho(rig.db, RAIZ_ENVIAR_LI, '600', CONTA_ENVIAR_LI, 600, {
      paiProdutoIntegradaId: null,
    });
    sobreODoc(rig, { ocultos: { [RAIZ_ENVIAR_LI]: 600 } });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-1']);
    expect(rig.registroDosPosts[0]?.corpo).toMatchObject({ pai: uriProdutoLi(600) });
  });

  it('the same, its own intent still open ⇒ the intent taken back; the variation goes', async () => {
    const rig = novaFamilia();
    rig.p.estado.produtos.set(600, detalhePaiDaLojaLi(600, [], { sku: 'SKU-A', ativo: false }));
    await rig.iniciarEnviar();
    await rig.rodarProxima();
    seedLinkFilho(rig.db, RAIZ_ENVIAR_LI, '600', CONTA_ENVIAR_LI, 600, {
      paiProdutoIntegradaId: null,
    });
    sobreODoc(rig, { ocultos: { [RAIZ_ENVIAR_LI]: 600 }, intencao: intencaoAntiga(rig) });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
  });

  it('a variation’s hidden id recorded with no link naming it ⇒ read once, as an unknown variation: `sku-ja-existe` naming it, no POST for it', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig, FILHO_ENVIAR_LI);
    rig.p.estado.produtos.set(650, detalheFilhoDaLojaLi(650, ID_RAIZ, { sku: 'SKU-A-1' }));
    const pai = rig.p.estado.produtos.get(ID_RAIZ);
    if (pai === undefined) throw new Error('a loja não tem o produto principal');
    pai.filhos = [uriProdutoLi(650)];
    sobreODoc(rig, { ocultos: { ...rig.lido().ocultos, [FILHO_ENVIAR_LI]: 650 } });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.p.chamadas().filter((c) => c === 'GET /v1/produto/650/')).toHaveLength(1);
    expect(Object.keys(rig.lido().orfaos ?? {})).toEqual(['650']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.skuJaExiste,
      passo: { produtoId: FILHO_ENVIAR_LI, etapa: ETAPA.criar },
    });
    expect(rig.lido().mensagem).toContain('650');
  });
});

describe('Enviar — an open intent of another produto', () => {
  it('not a member of this run ⇒ dropped with a note; the run creates as usual', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig, { produtoId: 'prod-outro', sku: 'SKU-Z' });
    sobreODoc(rig, { intencao: i });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido().intencao).toBeNull();
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({
        codigo: N.podeExistirOculto,
        mensagem: mensagemNotaAnuncioLi(N.podeExistirOculto, { sku: 'SKU-Z' }),
      }),
    );
  });

  it('a later member of this run ⇒ `criacao-incerta` for its SKU, nothing sent, the intent kept', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig, { produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' });
    sobreODoc(rig, { intencao: i });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.criacaoIncerta, intencao: i });
    expect(rig.lido().mensagem).toContain('SKU-A-1');
  });

  it('a later member, its SKU confirmed absent by a person ⇒ dropped, no note; the run creates', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig, { produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' });
    sobreODoc(rig, { intencao: i, ausenciaConfirmada: 'SKU-A-1' });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido().avisos.map((n) => n.codigo)).not.toContain(N.podeExistirOculto);
  });

  it('NEIGHBOUR: an intent left EXACTLY a write’s flight before this run ⇒ the confirmation counts; the run creates', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const inicio = rig.lido().iniciadoEm;
    if (typeof inicio !== 'number') throw new Error('o trabalho não guardou o início');
    const em = inicio - PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS;
    const i = intencaoAntiga(rig, { produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1', em });
    sobreODoc(rig, { intencao: i, ausenciaConfirmada: 'SKU-A-1' });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
  });

  it.each<[string, Partial<{ execucao: string; em: number }>]>([
    ['by this very run', { execucao: 'exec-enviar-1' }],
    ['less than a write’s flight before this run', { em: AGORA_MS }],
  ])(
    'NEAR-MISS, a confirmation that does not count: an intent left %s ⇒ `criacao-incerta`',
    async (_r, over) => {
      const rig = novaFamilia();
      await rig.iniciarEnviar();
      const i = intencaoAntiga(rig, { produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1', ...over });
      sobreODoc(rig, { intencao: i, ausenciaConfirmada: 'SKU-A-1' });
      await rig.rodarTudo();
      conferir(rig);
      expect(rig.registroDosPosts).toEqual([]);
      expect(rig.lido()).toMatchObject({ codigo: C.criacaoIncerta, intencao: i });
    },
  );

  it('NEAR-MISS: a confirmation of another SKU ⇒ `criacao-incerta`', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig, { produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' });
    sobreODoc(rig, { intencao: i, ausenciaConfirmada: 'SKU-A-2' });
    await rig.rodarTudo();
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ codigo: C.criacaoIncerta });
  });
});

describe('Enviar — the main product’s own intent from an earlier run', () => {
  it('nothing found, not confirmed ⇒ no POST, the task throws (it is retried)', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig);
    sobreODoc(rig, { intencao: i });
    await ateCriar(rig);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido().intencao).toEqual(i);
    conferir(rig);
  });

  it('nothing found, confirmed ⇒ ONE POST, its own intent replacing the old one', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    sobreODoc(rig, { intencao: intencaoAntiga(rig), ausenciaConfirmada: 'SKU-A' });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
  });

  it('confirmed, and our POST refused 400 ⇒ the older intent is back, not cleared', async () => {
    const rig = novaFamilia({ loja: { postProduto: { uma: [{ status: 400, chegou: false }] } } });
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig);
    sobreODoc(rig, { intencao: i, ausenciaConfirmada: 'SKU-A' });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({ codigo: C.recusadoPelaLoja, intencao: i });
  });

  it('two products in the store under its SKU, one of them ours ⇒ `criacao-incerta` (the panel decides): neither adopted, nothing sent, the intent kept', async () => {
    const rig = novaFamilia();
    rig.p.estado.produtos.set(
      ID_RAIZ,
      detalhePaiDaLojaLi(ID_RAIZ, [], { sku: 'SKU-A', ativo: false, imagens: [] }),
    );
    rig.p.estado.produtos.set(600, detalhePaiDaLojaLi(600, [], { sku: 'SKU-A' }));
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig);
    sobreODoc(rig, { intencao: i });
    const rodadas = await rig.rodarTudo();
    conferir(rig);
    // At once: a retry would find the same two.
    expect(rodadas.map(desfechoStatusLi)).not.toContain('lancou');
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.criacaoIncerta, intencao: i });
    expect(rig.lido().mensagem).toBe(
      mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
        codigo: C.criacaoIncerta,
        params: { sku: 'SKU-A' },
      }),
    );
    expect(rig.lido().ocultos).not.toHaveProperty(RAIZ_ENVIAR_LI);
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toBeUndefined();
  });

  it('NEIGHBOUR: the same two, only ours under its SKU ⇒ adopted', async () => {
    const rig = novaFamilia();
    rig.p.estado.produtos.set(
      ID_RAIZ,
      detalhePaiDaLojaLi(ID_RAIZ, [], { sku: 'SKU-A', ativo: false, imagens: [] }),
    );
    rig.p.estado.produtos.set(600, detalhePaiDaLojaLi(600, [], { sku: 'SKU-B' }));
    await rig.iniciarEnviar();
    sobreODoc(rig, { intencao: intencaoAntiga(rig) });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-1']);
    expect(rig.lido().ocultos).toMatchObject({ [RAIZ_ENVIAR_LI]: ID_RAIZ });
  });

  it('confirmed, and another dispatch of the task reserved first ⇒ nothing sent here, and the older intent is NOT put back over the other’s', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    sobreODoc(rig, { intencao: intencaoAntiga(rig), ausenciaConfirmada: 'SKU-A' });
    await ateCriar(rig);
    const outra = {
      ...intencaoAntiga(rig),
      execucao: rig.lido().execucao,
      despacho: 'despacho-outro',
      em: rig.relogio.agoraMs,
    };
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      sobreODoc(rig, { intencao: outra, despacho: 'despacho-outro' });
    });
    await rig.rodarProxima();
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido().intencao).toEqual(outra);
  });

  it('confirmed, and the reservation landed past the last write’s deadline ⇒ nothing sent, the older intent is back', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig);
    sobreODoc(rig, { intencao: i, ausenciaConfirmada: 'SKU-A' });
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.relogio.agoraMs += 300_000;
    });
    await rig.rodarProxima();
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido().intencao).toEqual(i);
  });

  it('its SKU changed in the ERP, the product found under the old one is ours ⇒ adopted, then `sku-diferente`', async () => {
    const rig = novaFamilia();
    rig.p.estado.produtos.set(
      ID_RAIZ,
      detalhePaiDaLojaLi(ID_RAIZ, [], { sku: 'SKU-A-VELHO', ativo: false, imagens: [] }),
    );
    await rig.iniciarEnviar();
    sobreODoc(rig, { intencao: intencaoAntiga(rig, { sku: 'SKU-A-VELHO' }) });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.skuDiferente,
      ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ },
      intencao: null,
    });
    expect(rig.lido().mensagem).toBe(
      mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
        codigo: C.skuDiferente,
        params: { id: ID_RAIZ, naLoja: 'SKU-A-VELHO', noErp: 'SKU-A' },
      }),
    );
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({ id: ID_RAIZ });
  });

  it('its SKU changed in the ERP, nothing found, the old SKU confirmed ⇒ the intent dropped, the ERP’s SKU looked up and created', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    sobreODoc(rig, {
      intencao: intencaoAntiga(rig, { sku: 'SKU-A-VELHO' }),
      ausenciaConfirmada: 'SKU-A-VELHO',
    });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
  });

  it('its one candidate answering 404 ⇒ the task throws (retried), never a look; then adopted', async () => {
    const rig = novaFamilia();
    rig.p.estado.produtos.set(
      ID_RAIZ,
      detalhePaiDaLojaLi(ID_RAIZ, [], { sku: 'SKU-A', ativo: false, imagens: [] }),
    );
    await rig.iniciarEnviar();
    sobreODoc(rig, { intencao: intencaoAntiga(rig) });
    rig.p.fila.push(
      naProxima(`/v1/produto/${String(ID_RAIZ)}/`, 'GET', () => respostaJson(404, {})),
    );
    const rodadas = await rig.rodarTudo();
    conferir(rig);
    const desfechos = rodadas.map(desfechoStatusLi);
    expect(desfechos).toContain('lancou');
    expect(desfechos).not.toContain('pausa');
    expect(rig.lido().ocultos).toMatchObject({ [RAIZ_ENVIAR_LI]: ID_RAIZ });
  });

  it('under a dry run, the product found and ours ⇒ nothing written: no link, nothing recorded, the intent kept', async () => {
    const rig = novaFamilia({ valvula: MODO_LI.dryRun });
    rig.p.estado.produtos.set(
      ID_RAIZ,
      detalhePaiDaLojaLi(ID_RAIZ, [], { sku: 'SKU-A', ativo: false, imagens: [] }),
    );
    await rig.iniciarEnviar();
    const i = intencaoAntiga(rig);
    sobreODoc(rig, { intencao: i });
    await rig.rodarTudo();
    conferir(rig);
    expect(vinculosDe(rig, RAIZ_ENVIAR_LI)).toEqual([]);
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.lido().intencao).toEqual(i);
  });

  it('under a dry run, nothing found ⇒ `criacao-incerta` at once, no retry', async () => {
    const rig = novaFamilia({ valvula: MODO_LI.dryRun });
    await rig.iniciarEnviar();
    sobreODoc(rig, { intencao: intencaoAntiga(rig) });
    const rodadas = await rig.rodarTudo();
    conferir(rig);
    expect(rodadas.map(desfechoStatusLi)).not.toContain('lancou');
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.criacaoIncerta });
  });
});

describe('Enviar — a new variation beside a main product already in the store', () => {
  /** The store's family (500 with 501), and `prod-filho-2` new: no link, not in the store. */
  async function comFilhoNovo(o: OpcoesRigEnviarLi = {}): Promise<RigEnviarLi> {
    const rig = montarEnviarLi({
      passos: PASSOS_SO_CRIACAO_LI,
      ...o,
      filas: 'abertas',
      familia: { segundoFilho: {}, raiz: COM_PRECO, ...o.familia },
    });
    await produtoLojaIntegradaLinkCollection
      .docRef(asDb(rig.db), { produtoId: FILHO_2_ENVIAR_LI }, 'link-502')
      .delete();
    rig.p.estado.produtos.delete(ID_FILHO_2_ENVIAR_LI);
    const pai = rig.paiNaLoja();
    pai.filhos = (pai.filhos as unknown[]).filter((u) => u !== uriProdutoLi(ID_FILHO_2_ENVIAR_LI));
    return rig;
  }
  /** The store's main product also lists `id`, a variation no member names. */
  const comOrfao = (rig: RigEnviarLi, id: number, over: DocData) => {
    const pai = rig.paiNaLoja();
    pai.filhos = [...(pai.filhos as unknown[]), uriProdutoLi(id)];
    rig.p.estado.produtos.set(id, detalheFilhoDaLojaLi(id, 500, over));
  };

  it('the census finds nothing unknown ⇒ ONE POST under the store’s main product', async () => {
    const rig = await comFilhoNovo();
    await enviar(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-2']);
    expect(rig.registroDosPosts[0]?.corpo).toMatchObject({ pai: uriProdutoLi(500) });
    expect(rig.lido().ocultos).toEqual({ [FILHO_2_ENVIAR_LI]: 70_001 });
    expect(rig.lido().orfaos).toEqual({});
  });

  it('an unknown variation with the same option ⇒ `opcao-ja-existe` naming it, no POST', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO', variacoes: [uriOpcaoLi(8946, 502)] });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.opcaoJaExiste });
    expect(rig.lido().mensagem).toContain('777');
    expect(rig.lido().mensagem).toContain('SKU-OUTRO');
    expect(rig.lido().orfaos).toEqual({
      '777': { sku: 'SKU-OUTRO', removido: false, opcoes: [{ gradeId: 8946, opcaoId: 502 }] },
    });
  });

  it('⚠️ unlinked with its hidden id still recorded, its SKU changed in the ERP since ⇒ `opcao-ja-existe` naming the old product, no second variation', async () => {
    const rig = await comFilhoNovo({ familia: { segundoFilho: { sku: 'SKU-NOVO' } } });
    comOrfao(rig, 777, { sku: 'SKU-A-2', variacoes: [uriOpcaoLi(8946, 502)], ativo: false });
    await rig.iniciarEnviar();
    sobreODoc(rig, { ocultos: { [FILHO_2_ENVIAR_LI]: 777 } });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.opcaoJaExiste });
    expect(rig.lido().mensagem).toContain('777');
    expect(rig.lido().mensagem).toContain('SKU-A-2');
    // The fact stays: it counts only while a link names that id.
    expect(rig.lido().ocultos).toEqual({ [FILHO_2_ENVIAR_LI]: 777 });
  });

  it.each([
    ['a produto that left the family', 'prod-filho-9'],
    ['a variation linked to another store product since', FILHO_ENVIAR_LI],
  ])(
    '⚠️ a hidden id still recorded for %s, with this one’s option ⇒ `opcao-ja-existe` naming it, no POST',
    async (_caso, dono) => {
      const rig = await comFilhoNovo({ familia: { segundoFilho: { sku: 'SKU-NOVO' } } });
      comOrfao(rig, 777, { sku: 'SKU-Z', variacoes: [uriOpcaoLi(8946, 502)], ativo: false });
      await rig.iniciarEnviar();
      sobreODoc(rig, { ocultos: { [dono]: 777 } });
      await rig.rodarTudo();
      conferir(rig);
      expect(rig.registroDosPosts).toEqual([]);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.opcaoJaExiste });
      expect(rig.lido().mensagem).toContain('777');
    },
  );

  it('⚠️ two variations unlinked, the options of both swapped ⇒ `opcao-ja-existe` at the first: the hidden id of one still to create is no product of this run', async () => {
    const rig = await comFilhoNovo({ familia: { filho: { sku: 'SKU-NOVO' } } });
    await produtoLojaIntegradaLinkCollection
      .docRef(asDb(rig.db), { produtoId: FILHO_ENVIAR_LI }, 'link-501')
      .delete();
    rig.p.estado.produtos.delete(501);
    rig.paiNaLoja().filhos = [];
    comOrfao(rig, 777, { sku: 'SKU-Z', variacoes: [uriOpcaoLi(8946, 501)], ativo: false });
    await rig.iniciarEnviar();
    sobreODoc(rig, { ocultos: { [FILHO_2_ENVIAR_LI]: 777 } });
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.opcaoJaExiste,
      passo: { produtoId: FILHO_ENVIAR_LI, etapa: ETAPA.criar },
    });
  });

  it('NEAR-MISS: ANOTHER variation this run created, still recorded hidden ⇒ known, never read as an unknown one: ONE POST each', async () => {
    const rig = novaFamilia({ passos: PASSOS_COM_FOTOS_LI });
    await rig.iniciarEnviar();
    await ateCriar(rig, FILHO_2_ENVIAR_LI);
    sobreODoc(rig, { ocultos: { ...rig.lido().ocultos, [FILHO_ENVIAR_LI]: ID_FILHO } });
    const antes = rig.p.chamadas().length;
    while (rig.registroDosPosts.length < 3 && rig.pendentes() > 0) await rig.rodarProxima();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1', 'SKU-A-2']);
    expect(rig.lido().orfaos).toEqual({});
    expect(rig.p.chamadas().slice(antes)).not.toContain(GET_FILHO);
  });

  it('NEIGHBOUR: the same option, in the trash, another SKU ⇒ the POST goes', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO', removido: true, variacoes: [uriOpcaoLi(8946, 502)] });
    await enviar(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-2']);
  });

  it('another option, the same SKU ⇒ `sku-ja-existe`, no POST', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-A-2', variacoes: [uriOpcaoLi(8946, 599)] });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.skuJaExiste });
  });

  it('an unknown variation whose options do not read ⇒ `busca-inconclusiva`, no POST', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO', variacoes: 'x' });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.buscaInconclusiva });
  });

  it('an unknown variation answering 404 once ⇒ a look, then read and judged', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO', variacoes: [uriOpcaoLi(8946, 599)] });
    rig.p.fila.push(naProxima('/v1/produto/777/', 'GET', () => respostaJson(404, {})));
    const rodadas = await enviar(rig);
    expect(rodadas.map(desfechoStatusLi)).toContain('pausa');
    expect(skusDosPosts(rig)).toEqual(['SKU-A-2']);
  });

  it('the main product gone from the store after the start ⇒ `produto-nao-encontrado`, nothing sent', async () => {
    const rig = await comFilhoNovo();
    await rig.iniciarEnviar();
    await ateCriar(rig, FILHO_2_ENVIAR_LI);
    rig.p.estado.produtos.delete(500);
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.produtoNaoEncontrado });
  });

  it('its list of variations unreadable ⇒ `busca-inconclusiva`, nothing sent', async () => {
    const rig = await comFilhoNovo();
    await rig.iniciarEnviar();
    await ateCriar(rig, FILHO_2_ENVIAR_LI);
    rig.paiNaLoja().filhos = 'x';
    await rig.rodarTudo();
    conferir(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.buscaInconclusiva });
  });

  it('an unknown variation with the same option and an unreadable trash flag ⇒ `opcao-ja-existe`', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO', variacoes: [uriOpcaoLi(8946, 502)] });
    const d = rig.p.estado.produtos.get(777);
    if (d !== undefined) d.removido = null;
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.opcaoJaExiste });
  });

  it('an unknown variation with no option list ⇒ `busca-inconclusiva`, no POST', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO' });
    const d = rig.p.estado.produtos.get(777);
    if (d !== undefined) delete d.variacoes;
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.buscaInconclusiva });
  });

  it.each<[string, OpcoesRigEnviarLi]>([
    ['the store’s search listing it', {}],
    ['the store’s search not listing it', { loja: { buscaSku: { sempre: 'vazia' } } }],
  ])(
    'an unknown variation in the trash with its SKU, another option, %s ⇒ `sku-na-lixeira`, no POST',
    async (_r, o) => {
      const rig = await comFilhoNovo(o);
      comOrfao(rig, 777, { sku: 'SKU-A-2', removido: true, variacoes: [uriOpcaoLi(8946, 599)] });
      await enviar(rig);
      expect(rig.registroDosPosts).toEqual([]);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.skuNaLixeira });
    },
  );

  it('an unknown variation with its option AND its SKU ⇒ `opcao-ja-existe` (the option is judged first)', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-A-2', variacoes: [uriOpcaoLi(8946, 502)] });
    await enviar(rig);
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.opcaoJaExiste });
  });

  it('an unknown variation appearing after another was read ⇒ both judged, each read once: ONE POST', async () => {
    const rig = await comFilhoNovo();
    comOrfao(rig, 777, { sku: 'SKU-OUTRO', variacoes: [uriOpcaoLi(8946, 599)] });
    await rig.iniciarEnviar();
    while ((rig.lido().orfaos ?? {})['777'] == null) {
      if (rig.pendentes() === 0) throw new Error('a variação desconhecida nunca foi lida');
      await rig.rodarProxima();
    }
    comOrfao(rig, 778, { sku: 'SKU-OUTRO-2', variacoes: [uriOpcaoLi(8946, 598)] });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-2']);
    expect(rig.p.chamadas().filter((c) => c === 'GET /v1/produto/777/')).toHaveLength(1);
    expect(rig.p.chamadas().filter((c) => c === 'GET /v1/produto/778/')).toHaveLength(1);
  });

  /** The store's family (500 with 502), and `prod-filho-1` new: no link, not in the store. */
  async function comPrimeiroFilhoNovo(): Promise<RigEnviarLi> {
    const rig = montarEnviarLi({
      passos: PASSOS_SO_CRIACAO_LI,
      filas: 'abertas',
      familia: { segundoFilho: {}, raiz: COM_PRECO },
    });
    await produtoLojaIntegradaLinkCollection
      .docRef(asDb(rig.db), { produtoId: FILHO_ENVIAR_LI }, 'link-501')
      .delete();
    rig.p.estado.produtos.delete(ID_FILHO_ANUNCIO_LI);
    const pai = rig.paiNaLoja();
    pai.filhos = (pai.filhos as unknown[]).filter((u) => u !== uriProdutoLi(ID_FILHO_ANUNCIO_LI));
    return rig;
  }
  /** An earlier run's intent naming `prod-filho-2`, which the store lists; then the whole run. */
  async function comIntencaoNoSegundo(rig: RigEnviarLi): Promise<RigEnviarLi> {
    await rig.iniciarEnviar();
    sobreODoc(rig, {
      intencao: intencaoAntiga(rig, { produtoId: FILHO_2_ENVIAR_LI, sku: 'SKU-A-2' }),
    });
    await rig.rodarTudo();
    conferir(rig);
    return rig;
  }

  it('an intent naming a later variation the store lists, its product hidden and ours ⇒ the first variation’s create records it hidden, then sends ONE POST', async () => {
    const rig = await comPrimeiroFilhoNovo();
    const d = rig.p.estado.produtos.get(ID_FILHO_2_ENVIAR_LI);
    if (d === undefined) throw new Error('a loja não tem a segunda variação');
    d.ativo = false;
    d.imagens = [];
    await comIntencaoNoSegundo(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
    expect(rig.lido().ocultos).toMatchObject({ [FILHO_2_ENVIAR_LI]: ID_FILHO_2_ENVIAR_LI });
  });

  it('NEIGHBOUR: the same intent, that product visible ⇒ not ours: the intent dropped, nothing recorded for it; the first variation created', async () => {
    const rig = await comIntencaoNoSegundo(await comPrimeiroFilhoNovo());
    expect(skusDosPosts(rig)).toEqual(['SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
    expect(rig.lido().ocultos).not.toHaveProperty(FILHO_2_ENVIAR_LI);
  });

  it('the same intent, its product hidden and ours, answering 404 once ⇒ a look, then recorded hidden', async () => {
    const rig = await comPrimeiroFilhoNovo();
    const d = rig.p.estado.produtos.get(ID_FILHO_2_ENVIAR_LI);
    if (d === undefined) throw new Error('a loja não tem a segunda variação');
    d.ativo = false;
    d.imagens = [];
    await rig.iniciarEnviar();
    sobreODoc(rig, {
      intencao: intencaoAntiga(rig, { produtoId: FILHO_2_ENVIAR_LI, sku: 'SKU-A-2' }),
    });
    rig.p.fila.push(
      naProxima(`/v1/produto/${String(ID_FILHO_2_ENVIAR_LI)}/`, 'GET', () => respostaJson(404, {})),
    );
    const rodadas = await rig.rodarTudo();
    conferir(rig);
    expect(rodadas.map(desfechoStatusLi)).toContain('pausa');
    expect(rig.lido().ocultos).toMatchObject({ [FILHO_2_ENVIAR_LI]: ID_FILHO_2_ENVIAR_LI });
    expect(skusDosPosts(rig)).toEqual(['SKU-A-1']);
  });
});

describe('Enviar — races, ends and deaths around a create', () => {
  const CREDENCIAL = caminhoCredencial(CONTA_ENVIAR_LI);
  const LINK_RAIZ = `produtos/${RAIZ_ENVIAR_LI}/produtolojaintegrada/${String(ID_RAIZ)}`;
  const pausar = ACAO_ANUNCIO_LI.pausar;

  it('a POST the store never answers, nothing found on any retry ⇒ the queue’s last attempt ends `criacao-incerta` for its SKU; ONE POST, the intent kept', async () => {
    const rig = novaFamilia({ loja: { postProduto: { uma: [{ status: 503, chegou: false }] } } });
    const rodadas = await enviar(rig);
    expect(rodadas.filter((r) => desfechoStatusLi(r) === 'lancou')).toHaveLength(TASK_MAX_ATTEMPTS);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.criacaoIncerta,
      intencao: { produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' },
    });
    expect(rig.lido().mensagem).toBe(
      mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
        codigo: C.criacaoIncerta,
        params: { sku: 'SKU-A' },
      }),
    );
  });

  it('NEIGHBOUR: the store found the product on a retry ⇒ adopted, never `criacao-incerta`', async () => {
    const rig = novaFamilia({ loja: { postProduto: { uma: [{ status: 503, chegou: true }] } } });
    await enviar(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, intencao: null });
  });

  it('the same task dispatched twice at once ⇒ ONE POST; the dispatch that lost sends nothing', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.duplicarProxima();
    let segunda: RodadaStatusLi | null = null;
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
      segunda = await rig.rodarProxima();
    });
    const primeira = await rig.rodarProxima();
    expect(segunda).not.toBeNull();
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(desfechoStatusLi(primeira)).not.toBe('feito');
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ } });
  });

  it.each<[string, 'releitura' | 'escrita']>([
    ['its re-read failing on a transient error', 'releitura'],
    ['its write failing on a deadline, not landed', 'escrita'],
  ])(
    'the same task dispatched twice over an earlier run’s confirmed intent, the second reservation lost and %s ⇒ the first dispatch’s intent stays: ONE POST of the SKU, then `criacao-incerta`',
    async (_r, falha) => {
      const rig = novaFamilia({
        loja: {
          postProduto: { uma: [{ perdida: true, chegou: true }] },
          buscaSku: { sempre: 'vazia' },
        },
      });
      await rig.iniciarEnviar();
      sobreODoc(rig, { intencao: intencaoAntiga(rig), ausenciaConfirmada: 'SKU-A' });
      await ateCriar(rig);
      rig.duplicarProxima();
      rig.db.antesDaProximaEscrita(rig.caminhos.doc, async () => {
        expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
        if (falha === 'releitura') {
          rig.db.falharProximaLeitura(rig.caminhos.doc, grpc(14, 'indisponivel'));
          return;
        }
        throw grpc(4, 'prazo');
      });
      expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
      expect(skusDosPosts(rig)).toEqual(['SKU-A']);
      expect(rig.lido().intencao).toMatchObject({ execucao: rig.lido().execucao, sku: 'SKU-A' });
      await rig.rodarTudo();
      conferir(rig);
      expect(skusDosPosts(rig)).toEqual(['SKU-A']);
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: C.criacaoIncerta,
        intencao: { produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' },
      });
    },
  );

  it('a Pausar lands between the reservation and the POST ⇒ the POST goes, its product linked and recorded hidden as facts; the Pausar ends; the next Enviar goes on from it: ONE POST of that SKU', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.db.antesDaProximaLeitura(CREDENCIAL, async () => {
        expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
      });
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('parado');
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({ id: ID_RAIZ, ativo: false });
    expect(rig.p.estado.produtos.get(ID_RAIZ)).toMatchObject({ ativo: false });
    expect(rig.lido()).toMatchObject({
      acao: pausar,
      estado: E.concluido,
      intencao: null,
      ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ },
    });

    expect(await rig.clicarEnviar()).toMatchObject({ kind: 'iniciado' });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({
      ...NO_PRECO,
      acao: ACAO_ANUNCIO_LI.enviar,
      ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ, [FILHO_ENVIAR_LI]: ID_FILHO },
    });
  });

  it('the link write fails after the POST landed ⇒ the task throws; the retry adopts the product: ONE POST', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.falharEscrita(LINK_RAIZ, grpc(14, 'indisponivel'));
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(rig.lido().intencao).toMatchObject({ produtoId: RAIZ_ENVIAR_LI });
    rig.db.falharEscrita(LINK_RAIZ, null);
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ } });
  });

  /**
   * A draft of this conta lands on the main product while its create is in flight, so the new id's
   * link is refused; then a person clicks Enviar again and every task runs.
   */
  async function vinculoRecusadoEOutroEnviar(o: OpcoesRigEnviarLi = {}): Promise<RigEnviarLi> {
    const rig = novaFamilia(o);
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.db.seed(RASCUNHO_RAIZ, RASCUNHO);
    });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.skuJaExiste,
      intencao: { produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' },
    });
    expect(rig.lido().mensagem).toContain(String(ID_RAIZ));
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.lido().avisos.map((n) => n.codigo)).toContain(N.podeExistirOculto);
    expect(await rig.clicarEnviar()).toMatchObject({ kind: 'iniciado' });
    await rig.rodarTudo();
    conferir(rig);
    return rig;
  }

  it('the new id’s link refused ⇒ `sku-ja-existe` naming it, the intent kept; the next Enviar finds the product by its SKU and adopts it: ONE POST', async () => {
    const rig = await vinculoRecusadoEOutroEnviar();
    expect(rig.db.ler(RASCUNHO_RAIZ)).toBeUndefined();
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ } });
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({ id: ID_RAIZ });
  });

  it('the new id’s link refused, the store’s search not listing the product ⇒ the next Enviar sends no second POST: `criacao-incerta`', async () => {
    const rig = await vinculoRecusadoEOutroEnviar({ loja: { buscaSku: { sempre: 'vazia' } } });
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.criacaoIncerta,
      intencao: { produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' },
    });
  });

  it('a link of another store id landing on the main product meanwhile ⇒ `sku-ja-existe`, the intent kept, a note', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      seedLinkFilho(rig.db, RAIZ_ENVIAR_LI, 'link-x', CONTA_ENVIAR_LI, 600, {
        paiProdutoIntegradaId: null,
      });
    });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.skuJaExiste,
      intencao: { produtoId: RAIZ_ENVIAR_LI, sku: 'SKU-A' },
    });
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({
        codigo: N.podeExistirOculto,
        mensagem: mensagemNotaAnuncioLi(N.podeExistirOculto, { sku: 'SKU-A' }),
      }),
    );
  });

  it('a new Enviar right after a create that may have landed: the person’s confirmation does not count yet ⇒ no second POST', async () => {
    const rig = novaFamilia({
      backoffMs: 1_000,
      loja: { postProduto: { uma: [{ perdida: true, chegou: false }] } },
    });
    await enviar(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.criacaoIncerta });
    expect(await rig.clicarEnviar({ ausenciaConfirmada: 'SKU-A' })).toMatchObject({
      kind: 'iniciado',
    });
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.criacaoIncerta });
  });

  it('the checkpoint fails after the link landed ⇒ the task throws; the retry finds the product through its own link and adopts it: ONE POST', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(LINK_RAIZ, () => {
      rig.db.falharEscrita(rig.caminhos.doc, grpc(14, 'indisponivel'));
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    expect(rig.lido()).toMatchObject({ intencao: { produtoId: RAIZ_ENVIAR_LI } });
    expect(rig.lido().ocultos).toEqual({});
    expect(vinculoEm(rig, RAIZ_ENVIAR_LI, ID_RAIZ)).toMatchObject({ id: ID_RAIZ });
    rig.db.falharEscrita(rig.caminhos.doc, null);
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ } });
  });

  it('NEIGHBOUR: the same, the store’s search not listing the product ⇒ found through its own link, adopted: ONE POST', async () => {
    const rig = novaFamilia({ loja: { buscaSku: { sempre: 'vazia' } } });
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(LINK_RAIZ, () => {
      rig.db.falharEscrita(rig.caminhos.doc, grpc(14, 'indisponivel'));
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    rig.db.falharEscrita(rig.caminhos.doc, null);
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ ...NO_PRECO, ocultos: { [RAIZ_ENVIAR_LI]: ID_RAIZ } });
  });

  it('the same, its SKU changed in the store before the retry ⇒ not ours: `sku-ja-existe`, the intent kept', async () => {
    const rig = novaFamilia();
    await rig.iniciarEnviar();
    await ateCriar(rig);
    rig.db.antesDaProximaEscrita(LINK_RAIZ, () => {
      rig.db.falharEscrita(rig.caminhos.doc, grpc(14, 'indisponivel'));
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    rig.db.falharEscrita(rig.caminhos.doc, null);
    const d = rig.p.estado.produtos.get(ID_RAIZ);
    if (d === undefined) throw new Error('a loja não guardou o produto');
    d.sku = 'SKU-X';
    await rig.rodarTudo();
    conferir(rig);
    expect(skusDosPosts(rig)).toEqual(['SKU-A']);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.skuJaExiste });
    expect(rig.lido().intencao).toMatchObject({ produtoId: RAIZ_ENVIAR_LI });
    expect(rig.lido().ocultos).toEqual({});
  });
});

describe('Enviar — an open intent naming a member the store already lists, at its own step', () => {
  /** The store's family, `prod-filho-1` hidden as a create of ours leaves it; an earlier run's intent names it. */
  async function comIntencaoNoFilho(filho: DocData): Promise<RigEnviarLi> {
    const rig = montarEnviarLi({
      passos: PASSOS_SO_CRIACAO_LI,
      filas: 'abertas',
      filho,
      familia: { raiz: COM_PRECO },
    });
    await rig.iniciarEnviar();
    sobreODoc(rig, {
      intencao: intencaoAntiga(rig, { produtoId: FILHO_ENVIAR_LI, sku: 'SKU-A-1' }),
    });
    await rig.rodarTudo();
    conferir(rig);
    return rig;
  }

  it('ours ⇒ recorded hidden and the intent cleared, no edit sent; then the hidden variation’s `corpo` reads it and sends nothing, and its `preco` has no executor (`passo-nao-construido`)', async () => {
    const rig = await comIntencaoNoFilho({ ativo: false, imagens: [] });
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.puts().filter((p) => p.caminho.endsWith('/501'))).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: C.falhaInterna,
      intencao: null,
      ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO_ANUNCIO_LI },
      passo: { produtoId: FILHO_ENVIAR_LI, etapa: ETAPA.preco },
    });
    expect(rig.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] passo-nao-construido',
      expect.objectContaining({ etapa: ETAPA.preco }),
    );
  });

  it('NEIGHBOUR: visible in the store ⇒ not ours: the intent dropped, nothing recorded; the edit runs as usual', async () => {
    const rig = await comIntencaoNoFilho({});
    expect(rig.registroDosPosts).toEqual([]);
    expect(rig.lido().intencao).toBeNull();
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });
});

describe('Enviar — the slowest create task, measured', () => {
  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it(
    'a variation’s POST refused 401, confirmed by the search, takes exactly PIOR_PASSO_CRIAR_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const rig = novaFamilia({ cronometrado: true });
      await rig.iniciarEnviar();
      await ateCriar(rig, FILHO_ENVIAR_LI);
      rig.p.fila.push(
        naProxima('/v1/produto', 'POST', () => respostaJson(401, {})),
        naProxima('/v1/produto/', 'GET', () => respostaJson(401, {})),
      );
      const antes = rig.p.chamadas().length;
      const r = await rig.rodarProxima();
      expect(rig.p.chamadas().slice(antes)).toEqual([BUSCA, GET_RAIZ, POST, BUSCA]);
      expect(r.decorridoMs).toBe(PIOR_PASSO_CRIAR_ANUNCIO_LI_MS);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: C.credencial });
      conferir(rig);
    },
  );

  it(
    'NEIGHBOUR: every task of a whole create run, a lost answer included, fits the bound',
    { timeout: 30_000 },
    async () => {
      const rig = novaFamilia({
        cronometrado: true,
        loja: { postProduto: { uma: [{ perdida: true, chegou: true }] } },
      });
      const rodadas = await enviar(rig);
      expect(skusDosPosts(rig)).toEqual(['SKU-A', 'SKU-A-1']);
      for (const r of rodadas)
        expect(r.decorridoMs).toBeLessThanOrEqual(PIOR_PASSO_CRIAR_ANUNCIO_LI_MS);
      expect(rodadas.some((r) => r.decorridoMs === PIOR_PASSO_CRIAR_ANUNCIO_LI_MS)).toBe(false);
    },
  );
});

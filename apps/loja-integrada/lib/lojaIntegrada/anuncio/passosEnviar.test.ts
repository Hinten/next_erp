/**
 * An Enviar over a family already in the store (master plan step 11), each through the start write,
 * then the REAL dispatch over the fake Firestore and the fake listing store. Every row ends by
 * checking what every edit keeps (`invariantesEnviar`). Invented values only; the global `fetch`
 * throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CAMPO_PRODUTO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  type CampoProdutoLi,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  LIMITE_PAGINA_CATALOGO_LI,
  MAX_PAGINAS_CATALOGO_LI,
  MAX_VARIACOES_LI,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
  varianteFakePath,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { CANARIO_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { categoriaLi, marcaLi } from '../testing/catalogoLi';
import { type DocData, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS, caminhoConta, caminhoCredencial } from '../testing/fixtures';
import {
  type GravacaoProdutoLi,
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  gravarProdutoApagandoLi,
  gravarProdutoInteiroLi,
  gravarProdutoReescrevendoHtmlLi,
} from '../testing/lojaAnuncioLi';
import { linhaEstoqueLi, naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { uriOpcaoLi, uriProdutoLi } from '../testing/produtosLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import type { TabelaDePassosLi } from './despachoAnuncio';
import {
  CONTA_ENVIAR_LI,
  FICHA_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  GRUPO_ENVIAR_LI,
  ID_FILHO_2_ENVIAR_LI,
  NOTAS_FLUXOS_FECHADOS_LI,
  PASSOS_COM_FOTOS_LI,
  RAIZ_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { type RodadaStatusLi, desfechoStatusLi, montarStatusLi } from '../testing/rigStatusLi';
import {
  MAX_PAUSAS_ANUNCIO_LI,
  PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS,
  gravarInicioAnuncioLi,
  lerAnuncioLi,
  mensagemDoErroLi,
} from './estadoAnuncio';
import { hashCurtoLi } from './freio';
import { ACAO_ENVIAR_LI, PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS } from './passosEnviar';
import { PIOR_PASSO_ANUNCIO_LI_MS } from './passosStatus';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('passosEnviar.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const E = ESTADO_ANUNCIO_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const C = CAMPO_PRODUTO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;
const GET_PAI = 'GET /v1/produto/500/';
const GET_FILHO = 'GET /v1/produto/501/';
const PUT_PAI = 'PUT /v1/produto/500';
const PUT_FILHO = 'PUT /v1/produto/501';
const ROTULO_FILHO = 'SKU-A-1';

type Clique = Parameters<RigEnviarLi['iniciarEnviar']>[0];

/** A click on Enviar and every task it queues; every edit's invariants hold. */
async function enviarTudo(rig: RigEnviarLi, c?: Clique): Promise<void> {
  await rig.iniciarEnviar(c);
  await rig.rodarTudo();
  expect(rig.invariantesEnviar()).toEqual([]);
}

/** Run the queued tasks until the job waits at `etapa` (its task not yet run). */
async function enviarAteEm(rig: RigEnviarLi, etapa: string): Promise<void> {
  while (rig.lido().passo?.etapa !== etapa || rig.lido().seq === 0) {
    if (rig.pendentes() === 0) throw new Error(`a fila acabou antes de ${etapa}`);
    await rig.rodarProxima();
  }
}

/** Every task still queued; every edit's invariants hold. */
async function enviarRestante(rig: RigEnviarLi): Promise<void> {
  await rig.rodarTudo();
  expect(rig.invariantesEnviar()).toEqual([]);
}

/** A click on Enviar, run until the job waits at `etapa` (its task not yet run). */
async function enviarAte(rig: RigEnviarLi, etapa: string, c?: Clique): Promise<void> {
  await rig.iniciarEnviar(c);
  await enviarAteEm(rig, etapa);
  expect(rig.invariantesEnviar()).toEqual([]);
}

/** Run until the job waits at `produtoId`'s `corpo` (its task not yet run). */
async function enviarAteOCorpoDe(rig: RigEnviarLi, produtoId: string): Promise<void> {
  while (rig.lido().passo?.produtoId !== produtoId || rig.lido().passo?.etapa !== ETAPA.corpo) {
    if (rig.pendentes() === 0) throw new Error(`a fila acabou antes do corpo de ${produtoId}`);
    await rig.rodarProxima();
  }
}

/** The store keeps our description with `<br/>` written its own way. */
const reescreverBr = () => gravarProdutoReescrevendoHtmlLi((h) => h.replace('<br/>', '<br />'));

const MEDIDAS = ['peso', 'altura', 'largura', 'profundidade'] as const;

/** A store detail, its measures as numbers: the fake store keeps a sent number as its own text. */
function naLoja(rig: RigEnviarLi, id: number): DocData {
  const d = structuredClone(rig.p.estado.produtos.get(id) ?? {});
  for (const k of MEDIDAS) if (Object.hasOwn(d, k)) d[k] = Number(d[k]);
  return d;
}

/** A photo the store does not have: with it, the photo steps follow the members'. */
const COM_FOTO = { fotos: { raiz: ['arq-1'] } } satisfies OpcoesRigEnviarLi['familia'];

/** The rig with the three photo steps stubbed: a family with photos ends too, and none is posted. */
const ate0Fim = (o: OpcoesRigEnviarLi = {}) =>
  montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI, ...o });

describe('Enviar — an untouched family', () => {
  it('nothing differs ⇒ ONE GET per member, zero PUT, zero catalogue call, `concluido`, no note', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: NOTAS_FLUXOS_FECHADOS_LI,
      problemas: [],
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().membros.map((m) => m.feito)).toEqual([true, true]);
  });

  it('the production table: a family with no photo anywhere ends `concluido` with no photo call', async () => {
    const rig = montarEnviarLi();
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: NOTAS_FLUXOS_FECHADOS_LI,
      fotos: null,
    });
    expect(rig.logger.error).not.toHaveBeenCalled();
  });
});

describe("Enviar — a kit's weight and box are its components' (#2358)", () => {
  const RECEITA = { 'comp-1': { quantidade: 1, limitarEstoque: true, timestamp: null } };
  /** Every stored value WRONG: none of it may reach the store. */
  const ERRADAS = { pesoBrutoKg: 9, alturaCm: 99, larguraCm: 99, profundidadeCm: 99 };
  /** `dimensoesDoKit`'s package for the one component, as the store keeps it. */
  const CALCULADAS = { peso: 0.15, altura: 5, largura: 12, profundidade: 18 };
  const componente = (rig: RigEnviarLi) =>
    rig.db.seed('produtos/comp-1', {
      sku: 'C-1',
      pesoBrutoKg: 0.15,
      alturaCm: 5,
      larguraCm: 6,
      profundidadeCm: 7.2,
    });

  it('a variation that is a kit storing WRONG values ⇒ ONE PUT with the computed ones; a second Enviar ⇒ no PUT (no flap)', async () => {
    const rig = ate0Fim({ familia: { filho: { componentesKit: RECEITA, ...ERRADAS } } });
    componente(rig);
    const filho = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual({ ...filho, ...CALCULADAS });
    expect(rig.lido()).toMatchObject({ estado: E.concluido, problemas: [] });

    const antes = rig.p.chamadas().length;
    await enviarTudo(rig);
    expect(rig.p.chamadas().slice(antes)).toEqual([GET_PAI, GET_FILHO]);
  });

  it("a main product that is a kit ⇒ its computed values; the variation with none of its own takes THOSE, never the root's stored ones", async () => {
    const rig = ate0Fim({
      familia: { raiz: { ehKit: true, componentesKit: RECEITA, ...ERRADAS } },
    });
    componente(rig);
    const pai = naLoja(rig, ID_PAI_ANUNCIO_LI);
    const filho = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI)).toEqual({ ...pai, ...CALCULADAS });
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual({ ...filho, ...CALCULADAS });
  });

  it('near-miss: the same values on a variation that is NO kit (no recipe) are its own, sent as stored', async () => {
    const rig = ate0Fim({ familia: { filho: { pesoBrutoKg: 0.35, alturaCm: 11 } } });
    componente(rig);
    const filho = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    // Its own weight and height; the rest still from the main product.
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual({ ...filho, peso: 0.35, altura: 11 });
  });

  it('⭐ a kit ALREADY in the store whose components give no box ⇒ refused at the start (owner decision 1), the component named, nothing sent', async () => {
    const rig = ate0Fim({ familia: { filho: { componentesKit: RECEITA, ...ERRADAS } } });
    rig.db.seed('produtos/comp-1', { sku: 'C-1', pesoBrutoKg: 0.15 });
    const filho = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await rig.iniciarEnviar();
    await rig.rodarTudo();
    expect(rig.puts()).toEqual([]);
    // The store keeps exactly what it had: not the computed weight, not the stored 99 cm.
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual(filho);
    expect(rig.lido().problemas.map((p) => [p.codigo, p.produtoId, p.mensagem])).toEqual([
      [
        CODIGO_RECUSA_ANUNCIO_LI.kitSemCaixa,
        'comp-1',
        expect.stringMatching(/^C-1: preencha a altura, a largura e a profundidade/),
      ],
    ]);
  });

  it('a kit in a cycle ⇒ refused at the start, naming the kits, nothing sent', async () => {
    const rig = ate0Fim({ familia: { filho: { componentesKit: RECEITA, ...ERRADAS } } });
    rig.db.seed('produtos/comp-1', {
      sku: 'KIT-C',
      ehKit: true,
      componentesKit: {
        [FILHO_ENVIAR_LI]: { quantidade: 1, limitarEstoque: true, timestamp: null },
      },
    });
    await rig.iniciarEnviar();
    await rig.rodarTudo();
    expect(rig.puts()).toEqual([]);
    expect(rig.lido().problemas.map((p) => [p.codigo, p.produtoId])).toEqual([
      [CODIGO_RECUSA_ANUNCIO_LI.kitNaoCalculavel, FILHO_ENVIAR_LI],
      [CODIGO_RECUSA_ANUNCIO_LI.kitNaoCalculavel, 'comp-1'],
    ]);
    // What to fix — the cycle — never "fill in the kit's measures".
    expect(rig.lido().problemas[1]?.mensagem).toMatch(/^KIT-C está num ciclo de kits/);
  });
});

describe('Enviar — the main product', () => {
  it.each([
    ['its name', { familia: { raiz: { nome: 'Produto novo' } } }, { nome: 'Produto novo' }],
    [
      'its description',
      { familia: { descricao: '<p>outro texto</p>' } },
      { descricao_completa: '<p>outro texto</p>' },
    ],
  ] as const)(
    '%s changed in the ERP ⇒ ONE PUT changing exactly that, every other value repeated; read back ⇒ `concluido`',
    async (_campo, o, mudou) => {
      const rig = ate0Fim(o);
      const antes = naLoja(rig, ID_PAI_ANUNCIO_LI);
      await enviarTudo(rig);
      expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
      expect(naLoja(rig, ID_PAI_ANUNCIO_LI)).toEqual({ ...antes, ...mudou });
      expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
      expect(rig.lido().emEscrita).toEqual({});
    },
  );

  it('its measures changed ⇒ ONE PUT changing exactly them; the variation with none of its own takes them too', async () => {
    const raiz = { pesoBrutoKg: 0.35, alturaCm: 11, larguraCm: 13, profundidadeCm: 15 };
    const rig = ate0Fim({ familia: { raiz } });
    const pai = naLoja(rig, ID_PAI_ANUNCIO_LI);
    const filho = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    const medidas = { peso: 0.35, altura: 11, largura: 13, profundidade: 15 };
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI)).toEqual({ ...pai, ...medidas });
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual({ ...filho, ...medidas });
  });

  it.each([
    ['destaque', { ...FICHA_ENVIAR_LI, destaque: true }, { destaque: true }],
    ['usado', { ...FICHA_ENVIAR_LI, usado: true }, { usado: true }],
  ] as const)('the card’s %s ⇒ ONE PUT changing exactly that', async (_campo, ficha, mudou) => {
    const rig = ate0Fim();
    const antes = naLoja(rig, ID_PAI_ANUNCIO_LI);
    await enviarTudo(rig, { ficha });
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI)).toEqual({ ...antes, ...mudou });
  });

  it('a new description is remembered only once the store took it, as the store gave it back', async () => {
    const rig = ate0Fim({ familia: { descricao: '<p>outro texto</p>' } });
    await enviarTudo(rig);
    expect(rig.lido().descricaoNaLoja).toEqual({
      idLi: ID_PAI_ANUNCIO_LI,
      enviada: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
      devolvida: expect.stringMatching(/^[0-9a-f]{16}$/) as unknown,
    });
  });

  it('a store that keeps our description in its own form ⇒ ONE PUT, that form remembered; the next Enviar sends nothing', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>linha<br/>outra</p>' },
      loja: {
        gravacaoProduto: gravarProdutoReescrevendoHtmlLi((h) => h.replace('<br/>', '<br />')),
      },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI).descricao_completa).toBe('<p>linha<br />outra</p>');
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
  });

  it.each([
    [
      'a bold tag a person added in the store since',
      (rig: RigEnviarLi) => {
        Object.assign(rig.paiNaLoja(), { descricao_completa: '<p>linha<br /><b>outra</b></p>' });
      },
    ],
    [
      'a memory of another store id',
      (rig: RigEnviarLi) => {
        const doc = rig.bruto() ?? {};
        const memoria = doc.descricaoNaLoja as DocData;
        rig.db.seed(rig.caminhos.doc, { ...doc, descricaoNaLoja: { ...memoria, idLi: 999 } });
      },
    ],
  ] as const)('⚠️ NEAR-MISS: %s ⇒ the next Enviar sends our text again', async (_c, mudar) => {
    const rig = ate0Fim({
      familia: { descricao: '<p>linha<br/>outra</p>' },
      loja: {
        gravacaoProduto: gravarProdutoReescrevendoHtmlLi((h) => h.replace('<br/>', '<br />')),
      },
    });
    await enviarTudo(rig);
    mudar(rig);
    await enviarTudo(rig);
    expect(rig.corpoDosPuts().map((c) => c.descricao_completa)).toEqual([
      '<p>linha<br/>outra</p>',
      '<p>linha<br/>outra</p>',
    ]);
  });

  it('a PUT the store refuses ⇒ `recusado-pela-loja`, and no description remembered', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>outro texto</p>' },
      loja: { putProduto: { uma: [{ status: 400, chegou: false }] } },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja,
      descricaoNaLoja: null,
    });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('a category the store has but the product does not show ⇒ GET, the category list (no PUT), GET, PUT, read-back', async () => {
    const rig = ate0Fim({ loja: { categorias: [categoriaLi(1), categoriaLi(2)] } });
    const antes = naLoja(rig, ID_PAI_ANUNCIO_LI);
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
    expect(rig.p.chamadas()).toEqual([
      GET_PAI,
      'GET /v1/categoria/',
      GET_PAI,
      PUT_PAI,
      GET_PAI,
      GET_FILHO,
    ]);
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI)).toEqual({
      ...antes,
      categorias: ['/api/v1/categoria/2'],
    });
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });

  it('a new brand ⇒ the brand list once; the main product AND the variation take it', async () => {
    const rig = ate0Fim({ loja: { marcas: [marcaLi(1), marcaLi(2)] } });
    const pai = naLoja(rig, ID_PAI_ANUNCIO_LI);
    const filho = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, marca: 2 } });
    expect(rig.p.chamadas()).toEqual([
      GET_PAI,
      'GET /v1/marca/',
      GET_PAI,
      PUT_PAI,
      GET_PAI,
      GET_FILHO,
      PUT_FILHO,
      GET_FILHO,
    ]);
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI)).toEqual({ ...pai, marca: '/api/v1/marca/2' });
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual({ ...filho, marca: '/api/v1/marca/2' });
  });

  it('a category the store does not have ⇒ `categoria-inexistente`, nothing sent', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, categorias: [7] } });
    expect(rig.p.chamadas()).toEqual([GET_PAI, 'GET /v1/categoria/']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.categoriaInexistente,
    });
  });

  describe('a family this conta’s store does not have', () => {
    /**
     * The family's links name another conta, so nothing of it is in this conta's store; the conta
     * names a price table and a depósito, and both flows a new product needs are open.
     */
    const semVinculo = () => {
      const rig = ate0Fim({
        familia: { raiz: { precos: { 'tab-n': { valor: 50 } } } },
        ambiente: {
          [VALVULA_ENV_LI.preco]: MODO_LI.on,
          [CANARIO_ENV_LI.preco]: '*',
          [VALVULA_ENV_LI.estoque]: MODO_LI.on,
          [CANARIO_ENV_LI.estoque]: '*',
        },
      });
      const conta = rig.db.ler(caminhoConta(CONTA_ENVIAR_LI)) ?? {};
      rig.db.seed(caminhoConta(CONTA_ENVIAR_LI), {
        ...conta,
        depositoOuterRef: 'documents/depositos/dep-1',
        tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n',
      });
      seedLinkFilho(rig.db, RAIZ_ENVIAR_LI, 'link-500', 'conta-2', ID_PAI_ANUNCIO_LI);
      seedLinkFilho(rig.db, FILHO_ENVIAR_LI, 'link-501', 'conta-2', ID_FILHO_ANUNCIO_LI);
      return rig;
    };

    it('its category and brand to check ⇒ one list each, then the create’s search finds the SKU taken ⇒ `sku-ja-existe`, nothing sent', async () => {
      const rig = semVinculo();
      await enviarTudo(rig);
      expect(rig.p.chamadas()).toEqual([
        'GET /v1/categoria/',
        'GET /v1/marca/',
        'GET /v1/produto/',
      ]);
      expect(rig.lido().membros.map((m) => [m.produtoId, m.idLi])).toEqual([
        [RAIZ_ENVIAR_LI, null],
        [FILHO_ENVIAR_LI, null],
      ]);
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.skuJaExiste,
        passo: { produtoId: RAIZ_ENVIAR_LI, etapa: ETAPA.criar },
        cadastro: { categorias: [{ id: 1 }], marcas: [{ id: 1 }] },
      });
      expect(rig.logger.error).not.toHaveBeenCalled();
      expect(rig.puts()).toEqual([]);
      expect(rig.registroDosPosts).toEqual([]);
    });

    it('a category the store does not have ⇒ `categoria-inexistente`, nothing else read or sent', async () => {
      const rig = semVinculo();
      await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, categorias: [7] } });
      expect(rig.p.chamadas()).toEqual(['GET /v1/categoria/']);
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.categoriaInexistente,
      });
      expect(rig.lido().mensagem).toContain('Loja conta-1');
      expect(rig.puts()).toEqual([]);
    });
  });

  it('the brand list refused with 403 ⇒ read as empty, the edit goes on and the PUT decides', async () => {
    const rig = ate0Fim();
    rig.p.fila.push(naProxima('/v1/marca/', 'GET', () => respostaJson(403, {})));
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, marca: 2 } });
    expect(rig.p.chamadas().slice(0, 4)).toEqual([GET_PAI, 'GET /v1/marca/', GET_PAI, PUT_PAI]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, cadastro: { marcas: [] } });
  });

  it('ERP fields left empty keep the store’s values ⇒ no PUT, ONE `vazio-no-erp` note naming them, `concluido`', async () => {
    const rig = ate0Fim({
      familia: { raiz: { pesoBrutoKg: null, alturaCm: 0 }, descricao: null },
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    const campos = [C.descricao, C.peso, C.altura];
    expect(rig.lido().avisos).toEqual([
      {
        codigo: N.vazioNoErp,
        caso: null,
        mensagem: mensagemNotaAnuncioLi(N.vazioNoErp, { campos }),
        itens: campos,
      },
      ...NOTAS_FLUXOS_FECHADOS_LI,
    ]);
  });

  describe('a size chart', () => {
    /** The store shows `<p>texto</p>`, and the ERP’s chart is `<p>P: 50</p>`. */
    async function comTabela(descricao: string | null, c?: Clique): Promise<RigEnviarLi> {
      const raiz = { tabelaDeMedidasModaUid: 'tabMedi/tab-1' };
      const rig = ate0Fim({ familia: { descricao, raiz } });
      rig.db.seed('tabMedi/tab-1', { nome: 'Camisas', descricao: '<p>P: 50</p>' });
      await enviarTudo(rig, c);
      expect(rig.lido()).toMatchObject({ estado: E.concluido });
      return rig;
    }
    const notaVazio = {
      codigo: N.vazioNoErp,
      caso: null,
      mensagem: mensagemNotaAnuncioLi(N.vazioNoErp, { campos: [C.descricao] }),
      itens: [C.descricao],
    };

    it('and no text in the ERP ⇒ no PUT: the store’s description stays, and the note names it', async () => {
      const rig = await comTabela(null);
      expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
      expect(naLoja(rig, ID_PAI_ANUNCIO_LI).descricao_completa).toBe('<p>texto</p>');
      expect(rig.lido().avisos).toEqual([notaVazio, ...NOTAS_FLUXOS_FECHADOS_LI]);
    });

    it('and no text in the ERP, over a main product an earlier run left hidden ⇒ no PUT either', async () => {
      const rig = await comTabela(null);
      rig.db.seed(rig.caminhos.doc, {
        ...rig.bruto(),
        ocultos: { [RAIZ_ENVIAR_LI]: ID_PAI_ANUNCIO_LI },
      });
      await enviarTudo(rig);
      expect(rig.registroDosPuts).toEqual([]);
      expect(naLoja(rig, ID_PAI_ANUNCIO_LI).descricao_completa).toBe('<p>texto</p>');
    });

    it('and a blank text typed on the card ⇒ no PUT either', async () => {
      const rig = await comTabela(null, { ficha: { ...FICHA_ENVIAR_LI, descricao: ' ' } });
      expect(rig.registroDosPuts).toEqual([]);
      expect(naLoja(rig, ID_PAI_ANUNCIO_LI).descricao_completa).toBe('<p>texto</p>');
    });

    it('NEIGHBOUR: and the ERP’s own text ⇒ ONE PUT with the chart after it, no such note', async () => {
      const rig = await comTabela('<p>texto</p>');
      expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
      const naLojaAgora = naLoja(rig, ID_PAI_ANUNCIO_LI).descricao_completa;
      expect(naLojaAgora).toBe('<p>texto</p><br/><br/><p>P: 50</p>');
      expect(rig.lido().avisos).toEqual(NOTAS_FLUXOS_FECHADOS_LI);
    });
  });

  it('a paused main product stays paused: `ativo` repeated as the store holds it', async () => {
    const rig = ate0Fim({ pai: { ativo: false }, familia: { raiz: { nome: 'Produto novo' } } });
    await enviarTudo(rig);
    expect(rig.corpoDosPuts()).toEqual([expect.objectContaining({ ativo: false })]);
    expect(naLoja(rig, ID_PAI_ANUNCIO_LI).ativo).toBe(false);
  });

  it.each([
    ['its SKU', { sku: 'SKU-Z' }, CODIGO_ANUNCIO_LI.skuDiferente],
    ['in the trash', { removido: true }, CODIGO_ANUNCIO_LI.produtoRemovido],
    ['blocked', { bloqueado: true }, CODIGO_ANUNCIO_LI.produtoBloqueado],
    ['another product type', { tipo: 'atributo_opcao' }, CODIGO_ANUNCIO_LI.familiaDiferente],
  ] as const)(
    'the store’s main product with %s otherwise ⇒ the job ends `%s`, nothing sent',
    async (_c, pai, codigo) => {
      const rig = ate0Fim({ pai, familia: { raiz: { nome: 'Produto novo' } } });
      await enviarTudo(rig);
      expect(rig.p.chamadas()).toEqual([GET_PAI]);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo, problemas: [] });
    },
  );

  it('⚠️ NEAR-MISS: a store SKU differing only in case or a trailing space is another SKU', async () => {
    for (const sku of ['sku-a', 'SKU-A ']) {
      const rig = ate0Fim({ pai: { sku } });
      await enviarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.skuDiferente });
    }
  });

  it('gone from the store (404) ⇒ `produto-nao-encontrado`, nothing sent', async () => {
    const rig = ate0Fim();
    rig.p.estado.produtos.delete(ID_PAI_ANUNCIO_LI);
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.produtoNaoEncontrado,
    });
    expect(rig.puts()).toEqual([]);
  });

  it.each([
    ['another grade', ['/api/v1/grades/77'], CODIGO_ANUNCIO_LI.gradesDiferentes],
    [
      'one grade more',
      ['/api/v1/grades/8946', '/api/v1/grades/77'],
      CODIGO_ANUNCIO_LI.gradesDiferentes,
    ],
    ['a grade it cannot read', ['/api/v1/grade/8946'], CODIGO_ANUNCIO_LI.semCopiaSegura],
  ] as const)(
    'the store’s main product with %s ⇒ `%s`, nothing sent',
    async (_c, grades, codigo) => {
      const rig = ate0Fim({ pai: { grades: [...grades] } });
      await enviarTudo(rig);
      expect(rig.p.chamadas()).toEqual([GET_PAI]);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
    },
  );

  it('a grade it cannot read ⇒ ONE WARN line naming the field', async () => {
    const rig = ate0Fim({ pai: { grades: ['/api/v1/grade/8946'] } });
    await enviarTudo(rig);
    expect(rig.logger.warn).toHaveBeenCalledWith('[loja-integrada/anuncio] sem-copia-segura', {
      contaId: CONTA_ENVIAR_LI,
      produtoId: RAIZ_ENVIAR_LI,
      idLi: ID_PAI_ANUNCIO_LI,
      campo: 'grades',
    });
  });

  it('neighbour: two grades the store lists in descending order are the family’s two grades ⇒ the edit goes on', async () => {
    const rig = ate0Fim({
      pai: { grades: ['/api/v1/grades/8947', '/api/v1/grades/8946'] },
      filho: { variacoes: [uriOpcaoLi(8946, ID_FILHO_ANUNCIO_LI), uriOpcaoLi(8947, 3)] },
      familia: {
        segundoGrupo: true,
        filho: {
          variacoesUid: [
            varianteFakePath(GRUPO_ENVIAR_LI, 'var-1'),
            varianteFakePath('grupo-2', 'var-x'),
          ],
        },
      },
    });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: NOTAS_FLUXOS_FECHADOS_LI,
      problemas: [],
    });
  });

  it('neighbour: the family’s grade listed twice by the store ⇒ the same grades, the edit goes on', async () => {
    const rig = ate0Fim({ pai: { grades: ['/api/v1/grades/8946', '/api/v1/grades/8946'] } });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });

  it('the card’s own description is the one sent', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, descricao: 'Texto do anúncio' } });
    expect(rig.corpoDosPuts()[0]?.descricao_completa).toEqual(
      expect.stringContaining('Texto do anúncio'),
    );
  });

  it('dry run ⇒ nothing sent and no read-back; ONE `simulacao` note counting every product it would change', async () => {
    const rig = ate0Fim({
      valvula: MODO_LI.dryRun,
      familia: { raiz: { nome: 'Produto novo' }, filho: { nome: 'Produto 501 novo' } },
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido().avisos).toEqual([
      {
        codigo: N.simulacao,
        caso: null,
        mensagem: mensagemNotaAnuncioLi(N.simulacao, { n: 2 }),
        itens: ['SKU-A', ROTULO_FILHO],
      },
    ]);
    expect(rig.lido().emEscrita).toEqual({});
  });
});

describe('Enviar — a linked variation', () => {
  it('its name changed ⇒ ONE PUT on the variation changing exactly that', async () => {
    const rig = ate0Fim({ familia: { filho: { nome: 'Produto 501 novo' } } });
    const antes = naLoja(rig, ID_FILHO_ANUNCIO_LI);
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toEqual({ ...antes, nome: 'Produto 501 novo' });
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });

  it('neighbour: the variation’s main product named in the store’s other URI form ⇒ the same family, nothing sent', async () => {
    const rig = ate0Fim({ filho: { pai: '/v1/produto/500/' } });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, problemas: [] });
  });

  it('a hidden variation stays hidden', async () => {
    const rig = ate0Fim({
      filho: { ativo: false },
      familia: { filho: { nome: 'Produto 501 novo' } },
    });
    await enviarTudo(rig);
    expect(rig.corpoDosPuts()).toEqual([expect.objectContaining({ ativo: false })]);
  });

  it('its options otherwise in the ERP ⇒ the store’s are repeated, ONE `opcoes-diferentes` note, no PUT', async () => {
    const rig = ate0Fim();
    const grupo = rig.db.ler(`grupoDeVariacoes/${GRUPO_ENVIAR_LI}`) ?? {};
    const links = grupo.linksVariacoesli as DocData[];
    const link = links[0] ?? {};
    const opcoes = link.variationOptions as DocData[];
    rig.db.seed(`grupoDeVariacoes/${GRUPO_ENVIAR_LI}`, {
      ...grupo,
      linksVariacoesli: [{ ...link, variationOptions: [{ ...opcoes[0], li_option_id: 999 }] }],
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido().avisos).toEqual([
      {
        codigo: N.opcoesDiferentes,
        caso: null,
        mensagem: mensagemNotaAnuncioLi(N.opcoesDiferentes, { rotulos: [ROTULO_FILHO] }),
        itens: [ROTULO_FILHO],
      },
      ...NOTAS_FLUXOS_FECHADOS_LI,
    ]);
  });

  it.each([
    ['its SKU', { sku: 'SKU-Z' }, CODIGO_ANUNCIO_LI.skuDiferente],
    ['in the trash', { removido: true }, CODIGO_ANUNCIO_LI.produtoRemovido],
    ['blocked', { bloqueado: true }, CODIGO_ANUNCIO_LI.produtoBloqueado],
    [
      'under another main product',
      { pai: '/api/v1/produto/600' },
      CODIGO_ANUNCIO_LI.familiaDiferente,
    ],
  ] as const)(
    'the store’s variation with %s otherwise ⇒ a problem recorded, nothing sent for it, the chain goes on',
    async (_c, filho, codigo) => {
      const rig = montarEnviarLi({
        filho,
        familia: { filho: { nome: 'Produto 501 novo' }, ...COM_FOTO },
      });
      await enviarAte(rig, ETAPA.foto);
      expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
      const [problema] = rig.lido().problemas;
      expect(rig.lido().problemas).toHaveLength(1);
      expect(problema).toMatchObject({ produtoId: FILHO_ENVIAR_LI, codigo });
      expect(rig.lido()).toMatchObject({ estado: E.executando });
    },
  );

  it('the problem’s sentence is the end sentence the same refusal would have given the job', async () => {
    const rig = montarEnviarLi({ filho: { sku: 'SKU-Z' }, familia: COM_FOTO });
    await enviarAte(rig, ETAPA.foto);
    const x = {
      codigo: CODIGO_ANUNCIO_LI.skuDiferente,
      params: { id: ID_FILHO_ANUNCIO_LI, naLoja: 'SKU-Z', noErp: 'SKU-A-1' },
    };
    expect(rig.lido().problemas).toEqual([
      {
        produtoId: FILHO_ENVIAR_LI,
        codigo: x.codigo,
        mensagem: mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, x),
      },
    ]);
  });

  it('a variation a run left hidden and that the store shows since, its stock managed ⇒ edited as a visible one and it leaves `ocultos`', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig);
    rig.p.estado.estoque.set(ID_FILHO_ANUNCIO_LI, linhaEstoqueLi(ID_FILHO_ANUNCIO_LI));
    rig.db.seed(rig.caminhos.doc, {
      ...rig.bruto(),
      ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO_ANUNCIO_LI },
    });
    const antes = rig.p.chamadas().length;
    await enviarTudo(rig);
    expect(rig.p.chamadas().slice(antes)).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().ocultos).toEqual({});
    expect(rig.logger.error).not.toHaveBeenCalled();
  });

  it('a member gone from the ERP at its turn ⇒ `conferencia`, the missing product named, nothing sent', async () => {
    const rig = ate0Fim({ familia: { filho: { nome: 'Produto 501 novo' } } });
    await enviarAte(rig, ETAPA.corpo);
    await produtoCollection.docRef(asDb(rig.db), {}, FILHO_ENVIAR_LI).delete();
    await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(rig.p.chamadas()).toEqual([GET_PAI]);
    const codigo = CODIGO_RECUSA_ANUNCIO_LI.produtoAusente;
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.conferencia,
      problemas: [
        { produtoId: FILHO_ENVIAR_LI, codigo, mensagem: mensagemRecusaAnuncioLi(codigo, {}) },
      ],
    });
  });

  it('the store shows it as a main product ⇒ its `familia-diferente` problem, nothing sent for it', async () => {
    const rig = montarEnviarLi({
      filho: { tipo: 'atributo' },
      familia: { filho: { nome: 'Produto 501 novo' }, ...COM_FOTO },
    });
    await enviarAte(rig, ETAPA.foto);
    expect(rig.puts()).toEqual([]);
    expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
      [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.familiaDiferente],
    ]);
  });

  it('its detail over the restore cap ⇒ its `sem-copia-segura` problem, the chain goes on', async () => {
    const rig = ate0Fim({
      filho: { descricao_completa: `<p>${'a'.repeat(210_000)}</p>` },
      familia: { filho: { nome: 'Produto 501 novo' } },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.comProblemas,
      problemas: [{ produtoId: FILHO_ENVIAR_LI, codigo: CODIGO_ANUNCIO_LI.semCopiaSegura }],
    });
  });

  it('its options stop resolving after the first task ⇒ the family’s grades unknown, no stop; its note', async () => {
    const rig = ate0Fim();
    await enviarAte(rig, ETAPA.corpo);
    const grupo = rig.db.ler(`grupoDeVariacoes/${GRUPO_ENVIAR_LI}`) ?? {};
    rig.db.seed(`grupoDeVariacoes/${GRUPO_ENVIAR_LI}`, { ...grupo, linksVariacoesli: [] });
    await enviarRestante(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, problemas: [] });
    expect(rig.lido().avisos.map((n) => n.codigo)).toEqual([
      N.opcoesDiferentes,
      ...NOTAS_FLUXOS_FECHADOS_LI.map((n) => n.codigo),
    ]);
  });

  it('its grupo named by one ref, not a list ⇒ its options resolve: no note, nothing sent', async () => {
    const rig = ate0Fim({
      familia: { filho: { variacoesUid: varianteFakePath(GRUPO_ENVIAR_LI, 'var-1') } },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toEqual([]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
  });
});

describe('Enviar — the end', () => {
  const comProblemas = (n: number) =>
    mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
      codigo: CODIGO_ANUNCIO_LI.comProblemas,
      params: { n },
    });

  it('a variation refused ⇒ `erro com-problemas` counting the problems, not the members; the list kept', async () => {
    const rig = ate0Fim({ filho: { sku: 'SKU-Z' } });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.comProblemas,
      mensagem: comProblemas(1),
      problemas: [{ produtoId: FILHO_ENVIAR_LI, codigo: CODIGO_ANUNCIO_LI.skuDiferente }],
    });
  });

  it('two variations refused ⇒ both listed, in the members’ order, and counted', async () => {
    const rig = ate0Fim({ filho: { sku: 'SKU-Z' }, familia: { segundoFilho: {} } });
    Object.assign(rig.p.estado.produtos.get(ID_FILHO_2_ENVIAR_LI) ?? {}, { removido: true });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO, 'GET /v1/produto/502/']);
    expect(rig.lido()).toMatchObject({ estado: E.erro, mensagem: comProblemas(2) });
    expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
      [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
      [FILHO_2_ENVIAR_LI, CODIGO_ANUNCIO_LI.produtoRemovido],
    ]);
  });

  it('two variations with the same refusal ⇒ both listed, counted 2', async () => {
    const rig = ate0Fim({ filho: { sku: 'SKU-Z' }, familia: { segundoFilho: {} } });
    Object.assign(rig.p.estado.produtos.get(ID_FILHO_2_ENVIAR_LI) ?? {}, { sku: 'SKU-Y' });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, mensagem: comProblemas(2) });
    expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
      [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
      [FILHO_2_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
    ]);
  });

  it('neighbour: a second variation with nothing wrong ⇒ edited, and only the first is listed', async () => {
    const rig = ate0Fim({
      filho: { sku: 'SKU-Z' },
      familia: { segundoFilho: { nome: 'Produto 502 novo' } },
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas().slice(-3)).toEqual([
      'GET /v1/produto/502/',
      'PUT /v1/produto/502',
      'GET /v1/produto/502/',
    ]);
    expect(rig.lido().problemas.map((p) => p.produtoId)).toEqual([FILHO_ENVIAR_LI]);
  });

  it('a problem the LAST step records counts too, the list it writes whole read once', async () => {
    const problema = { produtoId: RAIZ_ENVIAR_LI, codigo: 'foto-x', mensagem: 'Uma foto.' };
    const passos: TabelaDePassosLi = {
      ...PASSOS_COM_FOTOS_LI,
      [ACAO_ANUNCIO_LI.enviar]: {
        ...ACAO_ENVIAR_LI,
        passos: {
          ...PASSOS_COM_FOTOS_LI[ACAO_ANUNCIO_LI.enviar]?.passos,
          // A step writes the whole list: the stored problems and its own.
          [ETAPA.apagarFoto]: {
            executar: (e) =>
              Promise.resolve({
                kind: 'feito',
                fatos: [],
                decisoes: { problemas: [...e.doc.problemas, problema] },
                notas: [],
                estagioTerminado: true,
              }),
          },
        },
      },
    };
    const rig = montarEnviarLi({ passos, filho: { sku: 'SKU-Z' }, familia: COM_FOTO });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, mensagem: comProblemas(2) });
    expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
      [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
      [RAIZ_ENVIAR_LI, 'foto-x'],
    ]);
  });

  /** The production table, its last step adding `novos` to the list. */
  const ultimoPassoAcrescenta = (
    novos: readonly { produtoId: string; codigo: string; mensagem: string }[],
  ): TabelaDePassosLi => ({
    ...PASSOS_COM_FOTOS_LI,
    [ACAO_ANUNCIO_LI.enviar]: {
      ...ACAO_ENVIAR_LI,
      passos: {
        ...PASSOS_COM_FOTOS_LI[ACAO_ANUNCIO_LI.enviar]?.passos,
        [ETAPA.apagarFoto]: {
          executar: (e) =>
            Promise.resolve({
              kind: 'feito',
              fatos: [],
              decisoes: { problemas: [...e.doc.problemas, ...novos] },
              notas: [],
              estagioTerminado: true,
            }),
        },
      },
    },
  });

  it('one variation with two problems of different codes ⇒ both kept', async () => {
    const foto = { produtoId: FILHO_ENVIAR_LI, codigo: 'foto-x', mensagem: 'Uma foto.' };
    const rig = montarEnviarLi({
      passos: ultimoPassoAcrescenta([foto]),
      filho: { sku: 'SKU-Z' },
      familia: COM_FOTO,
    });
    await enviarTudo(rig);
    expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
      [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
      [FILHO_ENVIAR_LI, 'foto-x'],
    ]);
  });

  it('more problems than the schema holds ⇒ the end keeps and counts the first ones only', async () => {
    const novos = Array.from({ length: MAX_VARIACOES_LI + 2 }, (_, i) => ({
      produtoId: `prod-filho-${String(i + 1)}`,
      codigo: 'codigo-x',
      mensagem: 'Um problema.',
    }));
    const rig = montarEnviarLi({ passos: ultimoPassoAcrescenta(novos), familia: COM_FOTO });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.comProblemas,
      mensagem: comProblemas(MAX_VARIACOES_LI + 1),
    });
    expect(rig.lido().problemas.map((p) => p.produtoId)).toEqual(
      novos.slice(0, MAX_VARIACOES_LI + 1).map((p) => p.produtoId),
    );
  });

  it('a main product id outside the family grammar ⇒ `falha-interna`, ONE `alvo-invalido` ERROR line, no PUT', async () => {
    const raiz = 'prod pai';
    const rig = montarStatusLi({ raiz, passos: PASSOS_COM_FOTOS_LI });
    const db = asDb(rig.db);
    const alvo = { contaId: CONTA_ENVIAR_LI, produtoId: raiz };
    const g = await gravarInicioAnuncioLi(db, alvo, await lerAnuncioLi(db, CONTA_ENVIAR_LI, raiz), {
      acao: ACAO_ANUNCIO_LI.enviar,
      execucao: 'exec-1',
      agoraMs: rig.relogio.agoraMs,
      ficha: FICHA_ENVIAR_LI,
      fichaEm: rig.relogio.agoraMs,
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
    });
    expect(g.kind).toBe('gravado');
    await rig.agendador.enfileirar(
      { tipo: 'anuncio', ...alvo, execucao: 'exec-1', seq: 0 },
      { atrasoS: 0 },
    );
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(rig.logger.error).toHaveBeenCalledTimes(1);
    expect(rig.logger.error).toHaveBeenCalledWith('[loja-integrada/anuncio] alvo-invalido', {
      contaId: CONTA_ENVIAR_LI,
      produtoId: raiz,
    });
    expect(rig.puts()).toEqual([]);
  });

  it('an error end at a photo step keeps a variation’s problem', async () => {
    const rig = montarEnviarLi({ filho: { sku: 'SKU-Z' }, familia: COM_FOTO });
    await enviarAte(rig, ETAPA.foto);
    rig.p.fila.push(
      naProxima('/v1/produto_imagem', 'POST', () => respostaJson(401, {})),
      naProxima('/v1/produto/500/', 'GET', () => respostaJson(401, {})),
    );
    await enviarRestante(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.credencial });
    expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
      [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
    ]);
  });

  describe('a variation’s problem, then the next variation stops the job', () => {
    const SKU_Z = [[FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente]];
    const problemaEOutro = (o: OpcoesRigEnviarLi = {}) =>
      ate0Fim({ ...o, filho: { sku: 'SKU-Z' }, familia: { segundoFilho: {}, ...o.familia } });

    it('its read past the pause cap ⇒ `loja-nao-respondeu`, the problem still listed', async () => {
      const rig = problemaEOutro();
      for (let i = 0; i <= MAX_PAUSAS_ANUNCIO_LI; i++) {
        rig.p.fila.push(naProxima('/v1/produto/502/', 'GET', () => respostaJson(503, {})));
      }
      await enviarTudo(rig);
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      });
      expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual(SKU_Z);
    });

    it('its read refused 401 ⇒ `credencial`, the problem still listed', async () => {
      const rig = problemaEOutro();
      for (let i = 0; i < 2; i++) {
        rig.p.fila.push(naProxima('/v1/produto/502/', 'GET', () => respostaJson(401, {})));
      }
      await enviarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.credencial });
      expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual(SKU_Z);
    });

    it('its PUT cut before it landed on every attempt ⇒ the last attempt’s `loja-nao-respondeu`, the problem still listed', async () => {
      const rig = problemaEOutro({
        familia: { segundoFilho: { nome: 'Produto 502 novo' } },
        loja: { putProduto: { sempre: { perdida: true, chegou: false } } },
      });
      await enviarTudo(rig);
      expect(rig.lido()).toMatchObject({
        estado: E.erro,
        codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      });
      expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual(SKU_Z);
    });

    it('gone from the ERP at its turn ⇒ `conferencia`, both problems listed', async () => {
      const rig = problemaEOutro();
      await rig.iniciarEnviar();
      await enviarAteOCorpoDe(rig, FILHO_2_ENVIAR_LI);
      await produtoCollection.docRef(asDb(rig.db), {}, FILHO_2_ENVIAR_LI).delete();
      await enviarRestante(rig);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
      expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
        ...SKU_Z,
        [FILHO_2_ENVIAR_LI, CODIGO_RECUSA_ANUNCIO_LI.produtoAusente],
      ]);
    });
  });

  it('⚠️ NEAR-MISS: a new Enviar’s error end lists none of the problems an earlier run recorded', async () => {
    const rig = ate0Fim({ filho: { sku: 'SKU-Z' } });
    await enviarTudo(rig);
    expect(rig.lido().problemas.map((p) => p.codigo)).toEqual([CODIGO_ANUNCIO_LI.skuDiferente]);
    Object.assign(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI) ?? {}, { sku: 'SKU-A-1' });
    for (let i = 0; i <= MAX_PAUSAS_ANUNCIO_LI; i++) {
      rig.p.fila.push(naProxima('/v1/produto/500/', 'GET', () => respostaJson(503, {})));
    }
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    });
    expect(rig.lido().problemas).toEqual([]);
  });

  it('a dry run that would change something ⇒ `simulado`, its note on the card', async () => {
    const rig = ate0Fim({ valvula: MODO_LI.dryRun, familia: { raiz: { nome: 'Produto novo' } } });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, codigo: null, problemas: [] });
    expect(rig.lido().avisos.map((n) => n.codigo)).toEqual([N.simulacao]);
  });

  it('neighbour: a dry run with nothing to change ⇒ `concluido`', async () => {
    const rig = ate0Fim({ valvula: MODO_LI.dryRun });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: [] });
  });

  it('an Enviar over a paused product ends `concluido` and leaves it paused', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    expect((await rig.iniciar(ACAO_ANUNCIO_LI.pausar)).kind).toBe('iniciado');
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      acao: ACAO_ANUNCIO_LI.enviar,
      estado: E.concluido,
      pausado: true,
    });
    expect(rig.corpoDosPuts().at(-1)).toMatchObject({ nome: 'Produto novo', ativo: false });
  });
});

describe('Enviar — the slowest task, measured', () => {
  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it(
    'a category looked up on a list at its page ceiling takes exactly PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS; the write task PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const n = MAX_PAGINAS_CATALOGO_LI * LIMITE_PAGINA_CATALOGO_LI;
      const categorias = Array.from({ length: n }, (_, i) => categoriaLi(i + 1));
      const rig = ate0Fim({ cronometrado: true, loja: { categorias } });
      await rig.iniciarEnviar({ ficha: { ...FICHA_ENVIAR_LI, categorias: [n] } });
      const rodadas = await rig.rodarTudo();
      expect(rig.invariantesEnviar()).toEqual([]);
      expect(rig.p.chamadas().filter((c) => c === 'GET /v1/categoria/')).toHaveLength(
        MAX_PAGINAS_CATALOGO_LI,
      );
      const comChamadas = rodadas.map((r) => r.decorridoMs).filter((ms) => ms > 0);
      expect(comChamadas).toEqual([
        PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS,
        PIOR_PASSO_ANUNCIO_LI_MS,
        24_000,
      ]);
      expect(rig.lido()).toMatchObject({ estado: E.concluido });
      expect(naLoja(rig, 500).categorias).toEqual([`/api/v1/categoria/${String(n)}`]);
    },
  );

  it(
    'neighbour: a list past its page ceiling is not slower, and the write then decides',
    { timeout: 30_000 },
    async () => {
      const n = MAX_PAGINAS_CATALOGO_LI * LIMITE_PAGINA_CATALOGO_LI + 1;
      const categorias = Array.from({ length: n }, (_, i) => categoriaLi(i + 1));
      const rig = ate0Fim({ cronometrado: true, loja: { categorias } });
      await rig.iniciarEnviar({ ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
      const rodadas = await rig.rodarTudo();
      expect(rig.invariantesEnviar()).toEqual([]);
      for (const r of rodadas) {
        expect(r.decorridoMs).toBeLessThanOrEqual(PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS);
      }
      expect(rig.corpoDosPuts().at(0)).toMatchObject({ categorias: ['/api/v1/categoria/2'] });
    },
  );
});

/* ------------------------------ races and failures ------------------------------ */

const desfechos = (rodadas: readonly RodadaStatusLi[]) => rodadas.map(desfechoStatusLi);
const CREDENCIAL = caminhoCredencial(CONTA_ENVIAR_LI);
const GET_CATEGORIAS = 'GET /v1/categoria/';
const execucaoDe = (r: RodadaStatusLi) => (r.tarefa as { readonly execucao?: unknown }).execucao;

/** The store keeps every key of a PUT but `chave`, which it holds at `valor` (absent: as it was). */
function gravarMenos(chave: string, valor?: unknown): GravacaoProdutoLi {
  return (corpo, detalhe, estoque) => {
    const antes = detalhe[chave];
    gravarProdutoInteiroLi(corpo, detalhe, estoque);
    detalhe[chave] = valor === undefined ? antes : valor;
  };
}

/** `fn` runs right before the job's SECOND write from now (the first is let through). */
function antesDaSegundaEscrita(rig: RigEnviarLi, fn: () => Promise<void> | void): void {
  rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, fn);
  });
}

interface RodadaVelha {
  readonly desfecho: string;
  readonly chamadas: number;
  readonly escritas: number;
}

/** Every task until the queue is empty; what each dispatch of the run `velha` did. */
async function rodarSeparando(rig: RigEnviarLi, velha: string): Promise<RodadaVelha[]> {
  const velhas: RodadaVelha[] = [];
  for (let n = 0; rig.pendentes() > 0; n++) {
    if (n >= 40) throw new Error('passosEnviar.test: despachos demais');
    const chamadas = rig.p.requisicoes.length;
    const escritas = rig.db.escritasEm(rig.caminhos.doc).length;
    const r = await rig.rodarProxima();
    if (execucaoDe(r) !== velha) continue;
    velhas.push({
      desfecho: desfechoStatusLi(r),
      chamadas: rig.p.requisicoes.length - chamadas,
      escritas: rig.db.escritasEm(rig.caminhos.doc).length - escritas,
    });
  }
  return velhas;
}

describe('Enviar — a store that misbehaves during an edit', () => {
  it('keeps a third, non-empty name ⇒ `loja-nao-guardou` naming it, no second PUT, `concluido`', async () => {
    const rig = ate0Fim({
      familia: { raiz: { nome: 'Produto novo' } },
      loja: { gravacaoProduto: gravarMenos('nome', 'Produto da loja') },
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().avisos.map((n) => [n.codigo, n.itens])).toEqual([
      [N.lojaNaoGuardou, [C.nome]],
      ...NOTAS_FLUXOS_FECHADOS_LI.map((n) => [n.codigo, n.itens]),
    ]);
  });

  it('answers 2xx and keeps showing the old name ⇒ looks, waits, the same PUT again; at the pause cap `loja-nao-respondeu`', async () => {
    const rig = ate0Fim({
      familia: { raiz: { nome: 'Produto novo' } },
      loja: { gravacaoProduto: gravarMenos('nome') },
    });
    await rig.iniciarEnviar();
    const rodadas = await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(desfechos(rodadas)).toEqual([
      'passo',
      ...Array.from({ length: MAX_PAUSAS_ANUNCIO_LI }, () => 'pausa'),
      'fim',
    ]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    });
    // One PUT per look that finds the old name, each after the last one's fingerprint is waited out.
    expect(rig.corpoDosPuts().map((c) => c.nome)).toEqual([
      'Produto novo',
      'Produto novo',
      'Produto novo',
    ]);
    expect(rig.paiNaLoja().nome).toBe('Produto 500');
  });

  it('⚠️ NEAR-MISS: one member’s looks across its own steps share one count ⇒ a category list answered 503, then a store keeping the old name ⇒ `loja-nao-respondeu` at the 10th pause', async () => {
    const rig = ate0Fim({
      familia: { raiz: { nome: 'Produto novo' } },
      loja: { categorias: [categoriaLi(1), categoriaLi(2)], gravacaoProduto: gravarMenos('nome') },
    });
    rig.p.fila.push(naProxima('/v1/categoria/', 'GET', () => respostaJson(503, {})));
    await rig.iniciarEnviar({ ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
    const rodadas = await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(desfechos(rodadas)).toEqual([
      'passo',
      'pausa',
      'passo',
      ...Array.from({ length: MAX_PAUSAS_ANUNCIO_LI - 1 }, () => 'pausa'),
      'fim',
    ]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    });
  });

  it('empties the description it was sent ⇒ a strike; still empty at the next look ⇒ `dado-perdido`, ONE PUT', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>novo</p>' },
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']) },
    });
    await enviarAte(rig, ETAPA.corpo);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().emEscrita[RAIZ_ENVIAR_LI]).toMatchObject({ vezes: 1 });
    await enviarRestante(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
      descricaoNaLoja: { idLi: ID_PAI_ANUNCIO_LI, devolvida: null },
    });
    expect(rig.lido().emEscrita).toEqual({});
    // The read-back's strike, then ONE more look.
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_PAI]);
  });

  it('empties a variation’s name it was sent ⇒ a strike, then `dado-perdido` ends the job (a lost value stops either member)', async () => {
    const rig = ate0Fim({
      familia: { filho: { nome: 'Produto 501 novo' } },
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['nome']) },
    });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
      mensagem: mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
        codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
        params: { rotulo: ROTULO_FILHO, campo: C.nome },
      }),
      problemas: [],
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.p.chamadas().filter((c) => c === PUT_FILHO)).toHaveLength(1);
  });

  it('wipes a variation’s price and stock flag, which the body never carries ⇒ not judged: `concluido`, ONE PUT', async () => {
    const rig = ate0Fim({
      familia: { filho: { nome: 'Produto 501 novo' } },
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['preco_cheio', 'estoque_gerenciado']) },
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toMatchObject({
      nome: 'Produto 501 novo',
      preco_cheio: null,
    });
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      codigo: null,
      avisos: NOTAS_FLUXOS_FECHADOS_LI,
    });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('a person changes a repeated field after our PUT, before its read-back ⇒ a strike; still changed ⇒ `dado-perdido`, ONE PUT', async () => {
    const rig = ate0Fim({
      familia: { raiz: { nome: 'Produto novo' } },
      loja: { gravacaoProduto: gravarMenos('destaque', true) },
    });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.dadoPerdido });
    expect(rig.corpoDosPuts()).toMatchObject([{ nome: 'Produto novo', destaque: false }]);
  });

  it('a read-back answered 503 ⇒ a look; the fingerprint waited out with zero calls; the next GET confirms ⇒ ONE PUT', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    rig.depoisDoPut(503);
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    expect(rig.lido().emEscrita).toEqual({});
  });

  const TRES_MUDADOS = {
    raiz: { nome: 'Produto novo' },
    filho: { nome: 'Produto 501 novo' },
    segundoFilho: { nome: 'Produto 502 novo' },
  };

  it.each([
    ['a store one read behind', { loja: { leiturasAtrasadas: 1 } }, 0],
    ['every read-back answered 503', {}, 3],
  ] as const)(
    '%s on the main product and two variations ⇒ each member waits out its own look; past the run’s first 10 pauses ⇒ `concluido`, ONE PUT each',
    async (_caso, o, recusas) => {
      const rig = ate0Fim({ ...o, familia: TRES_MUDADOS });
      for (let i = 0; i < recusas; i++) rig.depoisDoPut(503);
      await rig.iniciarEnviar();
      const rodadas = await rig.rodarTudo();
      expect(rig.invariantesEnviar()).toEqual([]);
      expect(desfechos(rodadas).filter((d) => d === 'pausa')).toHaveLength(15);
      expect(rig.putsPorId().map((p) => p.id)).toEqual([
        ID_PAI_ANUNCIO_LI,
        ID_FILHO_ANUNCIO_LI,
        ID_FILHO_2_ENVIAR_LI,
      ]);
      expect(rig.lido()).toMatchObject({ estado: E.concluido, codigo: null });
      expect(rig.lido().emEscrita).toEqual({});
    },
  );

  it('the store’s own form of our description first seen at the look after an unanswered read-back ⇒ remembered then, no note, ONE PUT', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>a<br/>b</p>' },
      loja: {
        gravacaoProduto: gravarProdutoReescrevendoHtmlLi((h) => h.replace('<br/>', '<br />')),
      },
    });
    rig.depoisDoPut(503);
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().descricaoNaLoja?.devolvida).toBe(hashCurtoLi('<p>a<br />b</p>'));
  });

  it('the store’s own form of our description first seen after a read-back that could not read a field ⇒ remembered, no note, ONE PUT', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>a<br/>b</p>' },
      loja: { gravacaoProduto: reescreverBr() },
    });
    let putou = false;
    rig.p.fila.push((r) => {
      if (r.metodo === 'PUT') putou = true;
      if (!putou || r.metodo !== 'GET') return null;
      return respostaJson(200, { ...rig.paiNaLoja(), categorias: ['nao-e-uma-uri'] });
    });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().descricaoNaLoja?.devolvida).toBe(hashCurtoLi('<p>a<br />b</p>'));
  });

  it('a store that keeps our description in its own form ⇒ the main product settled in ONE task, no look', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>a<br/>b</p>' },
      loja: { gravacaoProduto: reescreverBr() },
    });
    await rig.iniciarEnviar();
    const rodadas = await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(desfechos(rodadas)).not.toContain('pausa');
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
  });

  it('the first look that recognises the store’s form, then a PUT of another field ⇒ that form remembered', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>a<br/>b</p>' },
      loja: { gravacaoProduto: reescreverBr() },
    });
    rig.depoisDoPut(503);
    await enviarAte(rig, ETAPA.corpo);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    const caminho = `produtos/${RAIZ_ENVIAR_LI}`;
    rig.db.seed(caminho, { ...(rig.db.ler(caminho) ?? {}), nome: 'Produto novo' });
    await enviarRestante(rig);
    expect(rig.corpoDosPuts().map((c) => c.nome)).toEqual(['Produto 500', 'Produto novo']);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().descricaoNaLoja?.devolvida).toBe(hashCurtoLi('<p>a<br />b</p>'));
  });

  it('a read-back that cannot read a fingerprinted field ⇒ a look, no strike; read again ⇒ confirmed', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    let putou = false;
    rig.p.fila.push((r) => {
      if (r.metodo === 'PUT') putou = true;
      if (!putou || r.metodo !== 'GET') return null;
      return respostaJson(200, { ...rig.paiNaLoja(), categorias: ['nao-e-uma-uri'] });
    });
    await enviarAte(rig, ETAPA.corpo);
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().emEscrita[RAIZ_ENVIAR_LI]).toMatchObject({ vezes: 0 });
    await enviarRestante(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('a main product whose detail is over the restore cap ⇒ `sem-copia-segura`, nothing sent', async () => {
    const enorme = `<p>${'a'.repeat(210_000)}</p>`;
    const rig = ate0Fim({
      pai: { descricao_completa: enorme },
      familia: { raiz: { nome: 'Produto novo' }, descricao: null },
    });
    await enviarTudo(rig);
    expect(rig.puts()).toEqual([]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.semCopiaSegura,
    });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('a variation’s PUT refused with 400 ⇒ its problem, the chain goes on ⇒ `com-problemas`', async () => {
    const rig = ate0Fim({ familia: { filho: { nome: 'Produto 501 novo' } } });
    rig.p.fila.push(naProxima('/v1/produto/501', 'PUT', () => respostaJson(400, {})));
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.comProblemas,
      problemas: [{ produtoId: FILHO_ENVIAR_LI, codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja }],
    });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('a variation’s PUT and its confirming read refused 401 ⇒ the credential sentence names the store', async () => {
    const rig = ate0Fim({ familia: { filho: { nome: 'Produto 501 novo' } } });
    rig.p.fila.push(
      naProxima('/v1/produto/501', 'PUT', () => respostaJson(401, {})),
      naProxima('/v1/produto/501/', 'GET', () => respostaJson(401, {})),
    );
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.credencial,
      mensagem: mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, {
        codigo: CODIGO_ANUNCIO_LI.credencial,
        params: { conta: 'Loja conta-1' },
      }),
    });
  });

  it('a variation’s PUT refused with 401, the confirming read too ⇒ the job stops `credencial`, no problem', async () => {
    const rig = ate0Fim({ familia: { filho: { nome: 'Produto 501 novo' } } });
    rig.p.fila.push(
      naProxima('/v1/produto/501', 'PUT', () => respostaJson(401, {})),
      naProxima('/v1/produto/501/', 'GET', () => respostaJson(401, {})),
    );
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.credencial,
      problemas: [],
    });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('the category list answered 503 ⇒ a look; read again ⇒ the PUT', async () => {
    const rig = ate0Fim({ loja: { categorias: [categoriaLi(1), categoriaLi(2)] } });
    rig.p.fila.push(naProxima('/v1/categoria/', 'GET', () => respostaJson(503, {})));
    await rig.iniciarEnviar({ ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
    const rodadas = await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(desfechos(rodadas).slice(0, 3)).toEqual(['passo', 'pausa', 'passo']);
    expect(rig.p.chamadas()).toEqual([
      GET_PAI,
      GET_CATEGORIAS,
      GET_PAI,
      GET_CATEGORIAS,
      GET_PAI,
      PUT_PAI,
      GET_PAI,
      GET_FILHO,
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
  });
});

describe('Enviar — lost replies', () => {
  it('the main product’s PUT cut after it landed ⇒ rethrown; the retry finds the fingerprint confirmed ⇒ no second PUT', async () => {
    const rig = ate0Fim({
      familia: { raiz: { nome: 'Produto novo' } },
      loja: { putProduto: { uma: [{ perdida: true, chegou: true }] } },
    });
    await rig.iniciarEnviar();
    const rodadas = await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(desfechos(rodadas).slice(0, 3)).toEqual(['passo', 'lancou', 'passo']);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('⚠️ NEAR-MISS: the same PUT cut before it landed ⇒ the retry finds the old name ⇒ the same PUT again, read back', async () => {
    const rig = ate0Fim({
      familia: { raiz: { nome: 'Produto novo' } },
      loja: { putProduto: { uma: [{ perdida: true, chegou: false }] } },
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.paiNaLoja().nome).toBe('Produto novo');
  });

  it('a formatting-only description change, its PUT cut before it landed ⇒ the retry sends it again (nothing remembered unsent)', async () => {
    const rig = ate0Fim({
      pai: { descricao_completa: '<p>a<br />b</p>' },
      familia: { descricao: '<p>a<br/>b</p>' },
      loja: { putProduto: { uma: [{ perdida: true, chegou: false }] } },
    });
    await enviarTudo(rig);
    expect(rig.corpoDosPuts().map((c) => c.descricao_completa)).toEqual([
      '<p>a<br/>b</p>',
      '<p>a<br/>b</p>',
    ]);
    expect(rig.paiNaLoja().descricao_completa).toBe('<p>a<br/>b</p>');
  });

  it('the reservation lands behind a lost reply ⇒ judged by a fresh read; ONE PUT, read back', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    await enviarAte(rig, ETAPA.corpo);
    rig.db.respostaPerdidaNaProximaEscrita(rig.caminhos.doc);
    await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().emEscrita).toEqual({});
  });

  it('the checkpoint after a description PUT lands behind a lost reply ⇒ judged by a fresh read; the memory kept', async () => {
    const rig = ate0Fim({ familia: { descricao: '<p>novo</p>' } });
    await enviarAte(rig, ETAPA.corpo);
    antesDaSegundaEscrita(rig, () => {
      rig.db.respostaPerdidaNaProximaEscrita(rig.caminhos.doc);
    });
    const rodadas = await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(desfechos(rodadas)[0]).toBe('passo');
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().emEscrita).toEqual({});
    const memoria = rig.lido().descricaoNaLoja;
    expect(memoria).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI });
    expect(memoria?.devolvida).toBe(memoria?.enviada);
  });

  it.each([
    ['a lost reply', () => grpc(9, 'FAILED_PRECONDITION'), ['passo']],
    ['a DEADLINE_EXCEEDED', () => grpc(4, 'DEADLINE_EXCEEDED'), ['lancou', 'cortesia']],
  ])(
    'the checkpoint recording a variation’s problem lands behind %s ⇒ the chain goes on; the problem once',
    async (_caso, erro, inicio) => {
      const rig = ate0Fim({ filho: { sku: 'SKU-Z' }, familia: COM_FOTO });
      await enviarAte(rig, ETAPA.corpo);
      const doFilho = async () => {
        while (rig.lido().passo?.produtoId !== FILHO_ENVIAR_LI) await rig.rodarProxima();
      };
      await doFilho();
      rig.db.respostaPerdidaNaProximaEscrita(rig.caminhos.doc, erro());
      const rodadas = await rig.rodarTudo();
      expect(rig.invariantesEnviar()).toEqual([]);
      expect(desfechos(rodadas).slice(0, inicio.length)).toEqual(inicio);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.comProblemas });
      expect(rig.lido().problemas.map((p) => [p.produtoId, p.codigo])).toEqual([
        [FILHO_ENVIAR_LI, CODIGO_ANUNCIO_LI.skuDiferente],
      ]);
    },
  );

  it('the task dies after a description PUT the store keeps in its own form ⇒ the retry notes it not kept; the next Enviar sends it once more, then nothing', async () => {
    const rig = ate0Fim({
      familia: { descricao: '<p>a<br/>b</p>' },
      loja: {
        gravacaoProduto: gravarProdutoReescrevendoHtmlLi((h) => h.replace('<br/>', '<br />')),
      },
    });
    await enviarAte(rig, ETAPA.corpo);
    antesDaSegundaEscrita(rig, () => {
      throw grpc(14, 'UNAVAILABLE');
    });
    await enviarRestante(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, descricaoNaLoja: null });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().avisos.map((n) => [n.codigo, n.itens])).toEqual([
      [N.lojaNaoGuardou, [C.descricao]],
      ...NOTAS_FLUXOS_FECHADOS_LI.map((n) => [n.codigo, n.itens]),
    ]);
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(2);
    expect(rig.lido().descricaoNaLoja).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(2);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: NOTAS_FLUXOS_FECHADOS_LI });
  });

  it('a field not kept behind a lost reply, then another not kept on the next PUT ⇒ the note lists both in the fields’ order', async () => {
    /** A store that keeps a changed name with a suffix and a changed height one more than sent. */
    const gravacao: GravacaoProdutoLi = (corpo, detalhe, estoque) => {
      const antes = { nome: detalhe.nome, altura: detalhe.altura };
      gravarProdutoInteiroLi(corpo, detalhe, estoque);
      if (detalhe.nome !== antes.nome) detalhe.nome = `${String(detalhe.nome)} (loja)`;
      if (detalhe.altura !== antes.altura) detalhe.altura = Number(detalhe.altura) + 1;
    };
    const rig = ate0Fim({
      familia: { raiz: { alturaCm: 20 } },
      loja: { gravacaoProduto: gravacao, putProduto: { uma: [{ perdida: true, chegou: true }] } },
    });
    await rig.iniciarEnviar();
    while (rig.puts().length < 1) await rig.rodarProxima();
    const caminho = `produtos/${RAIZ_ENVIAR_LI}`;
    rig.db.seed(caminho, { ...(rig.db.ler(caminho) ?? {}), nome: 'Produto novo' });
    await enviarRestante(rig);
    expect(rig.corpoDosPuts().map((c) => [c.nome, c.altura])).toEqual([
      ['Produto 500', 20],
      ['Produto novo', 20],
      ['Produto 501', 20],
    ]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().avisos.map((n) => [n.codigo, n.itens])).toEqual([
      [N.lojaNaoGuardou, [C.nome, C.altura]],
      ...NOTAS_FLUXOS_FECHADOS_LI.map((n) => [n.codigo, n.itens]),
    ]);
  });
});

describe('Enviar — another click meanwhile', () => {
  it('an Enviar start read before another start landed ⇒ `perdido`, with the fresh read; the first run edits once', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    const db = asDb(rig.db);
    const antes = await lerAnuncioLi(db, CONTA_ENVIAR_LI, RAIZ_ENVIAR_LI);
    const execucao = await rig.iniciarEnviar();
    const r = await gravarInicioAnuncioLi(
      db,
      { contaId: CONTA_ENVIAR_LI, produtoId: RAIZ_ENVIAR_LI },
      antes,
      {
        acao: ACAO_ANUNCIO_LI.enviar,
        execucao: 'exec-outro',
        agoraMs: rig.relogio.agoraMs,
        ficha: FICHA_ENVIAR_LI,
        fichaEm: rig.relogio.agoraMs,
        opcoes: { mostrar: false, baixarPreco: false },
        ausenciaConfirmada: null,
      },
    );
    expect(r.kind).toBe('perdido');
    expect(r.kind === 'perdido' && r.leitura.kind === 'lido' && r.leitura.bruto.execucao).toBe(
      execucao,
    );
    await rig.rodarTudo();
    expect(rig.invariantesEnviar()).toEqual([]);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ execucao, estado: E.concluido });
  });
});

describe('Enviar — a Pausar takes over', () => {
  const pausar = ACAO_ANUNCIO_LI.pausar;
  const assumir = async (rig: RigEnviarLi) => {
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
  };
  /** Each PUT: its path, the `ativo` it sent, and whether its own dispatch's reservation preceded it. */
  const putsDe = (rig: RigEnviarLi) =>
    rig.registroDosPuts.map((p) => [p.caminho, p.corpo.ativo, p.reserva?.despacho === p.despacho]);
  const ESCONDE = ['/v1/produto/500', false, true];
  const EDITA = ['/v1/produto/500', true, true];

  it.each([
    ['its first task (the start check and `conferir-cadastro`)', null],
    ['the main product’s `corpo`', RAIZ_ENVIAR_LI],
    ['a variation’s `corpo`', FILHO_ENVIAR_LI],
  ])(
    'waiting for %s ⇒ the old task does nothing; the Pausar hides the product',
    async (_caso, membro) => {
      const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
      const velha = await rig.iniciarEnviar();
      while (membro !== null && rig.lido().passo?.produtoId !== membro) {
        await rig.rodarProxima();
      }
      const enviados = rig.puts().length;
      await assumir(rig);
      expect(await rodarSeparando(rig, velha)).toEqual([
        { desfecho: 'outra-execucao', chamadas: 0, escritas: 0 },
      ]);
      expect(putsDe(rig).slice(enviados)).toEqual([ESCONDE]);
      expect(rig.lido()).toMatchObject({ acao: pausar, estado: E.concluido, pausado: true });
      expect(rig.invariantesEnviar()).toEqual([]);
    },
  );

  it('right before the main product’s reservation ⇒ the Enviar ends `parado` with NO PUT; the Pausar hides it', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    const velha = await rig.iniciarEnviar();
    await enviarAteEm(rig, ETAPA.corpo);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => assumir(rig));
    const velhas = await rodarSeparando(rig, velha);
    expect(velhas.map((v) => [v.desfecho, v.chamadas])).toEqual([['parado', 1]]);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_PAI, PUT_PAI, GET_PAI]);
    expect(putsDe(rig)).toEqual([ESCONDE]);
    expect(rig.paiNaLoja()).toMatchObject({ nome: 'Produto 500', ativo: false });
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantesEnviar()).toEqual([]);
  });

  it('between the reservation and the PUT ⇒ the PUT goes, its read-back confirms it, the Enviar ends `parado` with its fingerprint removed; the Pausar hides the edited product', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    const velha = await rig.iniciarEnviar();
    await enviarAteEm(rig, ETAPA.corpo);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.db.antesDaProximaLeitura(CREDENCIAL, () => assumir(rig));
    });
    const r = await rig.rodarProxima();
    expect([execucaoDe(r), desfechoStatusLi(r)]).toEqual([velha, 'parado']);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI]);
    // The Enviar's own end removed its fingerprint, before the Pausar ran.
    expect(rig.lido().emEscrita).toEqual({});
    expect(await rodarSeparando(rig, velha)).toEqual([]);
    expect(rig.p.chamadas()).toEqual([GET_PAI, PUT_PAI, GET_PAI, GET_PAI, PUT_PAI, GET_PAI]);
    expect(putsDe(rig)).toEqual([EDITA, ESCONDE]);
    expect(rig.corpoDosPuts()[0]).toMatchObject({ nome: 'Produto novo' });
    expect(rig.paiNaLoja()).toMatchObject({ nome: 'Produto novo', ativo: false });
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantesEnviar()).toEqual([]);
  });

  it('the same with the read-back unanswered ⇒ the fingerprint kept; the Pausar waits it out with zero calls, judges the edit’s fingerprint, then hides', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    const velha = await rig.iniciarEnviar();
    await enviarAteEm(rig, ETAPA.corpo);
    rig.depoisDoPut(429);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => {
      rig.db.antesDaProximaLeitura(CREDENCIAL, () => assumir(rig));
    });
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('parado');
    expect(rig.lido().emEscrita[RAIZ_ENVIAR_LI]).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI });
    const reservadaEm = rig.lido().emEscrita[RAIZ_ENVIAR_LI]?.em ?? Number.NaN;
    const depois = rig.p.chamadas().length;
    const rodadas = await rodarSeparando(rig, velha);
    expect(rodadas).toEqual([]);
    expect(rig.relogio.agoraMs - reservadaEm).toBeGreaterThanOrEqual(
      PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS,
    );
    expect(rig.p.chamadas().slice(depois)).toEqual([GET_PAI, PUT_PAI, GET_PAI]);
    expect(putsDe(rig)).toEqual([EDITA, ESCONDE]);
    expect(rig.paiNaLoja()).toMatchObject({ nome: 'Produto novo', ativo: false });
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantesEnviar()).toEqual([]);
  });

  it('while the main product’s task reads a category list ⇒ its checkpoint loses, nothing sent; the Pausar hides it', async () => {
    const rig = ate0Fim({ loja: { categorias: [categoriaLi(1), categoriaLi(2)] } });
    const velha = await rig.iniciarEnviar({ ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
    await enviarAteEm(rig, ETAPA.corpo);
    rig.db.antesDaProximaEscrita(rig.caminhos.doc, () => assumir(rig));
    const velhas = await rodarSeparando(rig, velha);
    expect(velhas.map((v) => [v.desfecho, v.chamadas])).toEqual([['parado', 2]]);
    expect(putsDe(rig)).toEqual([ESCONDE]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, cadastro: null });
    expect(rig.invariantesEnviar()).toEqual([]);
  });
});

describe('Enviar — the store’s variations no member names', () => {
  /** The store's main product lists `ids` as its variations, after the family's own. */
  const comSobras = (rig: RigEnviarLi, ...ids: number[]) => {
    const pai = rig.paiNaLoja();
    const filhos = Array.isArray(pai.filhos) ? pai.filhos : [];
    pai.filhos = [...filhos, ...ids.map((id) => uriProdutoLi(id))];
  };
  const sobras = (ids: readonly number[]) => ({
    codigo: N.sobrasNaLoja,
    caso: null,
    mensagem: mensagemNotaAnuncioLi(N.sobrasNaLoja, { ids }),
    itens: ids.map(String),
  });

  it('the store lists 501 and 777, the members name 501 ⇒ ONE note naming 777, nothing sent', async () => {
    const rig = ate0Fim();
    comSobras(rig, 777);
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(0);
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      avisos: [sobras([777]), ...NOTAS_FLUXOS_FECHADOS_LI],
    });
  });

  it('two linked variations and 777, 778 listed out of order ⇒ only those two, ascending', async () => {
    const rig = ate0Fim({ familia: { segundoFilho: {} } });
    comSobras(rig, 778, 777);
    await enviarTudo(rig);
    expect(rig.lido().avisos.filter((n) => n.codigo === N.sobrasNaLoja)).toEqual([
      sobras([777, 778]),
    ]);
  });

  it('neighbour: the store lists only the members ⇒ no note', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig);
    expect(rig.lido().avisos.filter((n) => n.codigo === N.sobrasNaLoja)).toEqual([]);
  });

  it.each([
    ['not a list', 'nao-e-uma-lista'],
    ['a list with an entry that is no product', [uriProdutoLi(ID_FILHO_ANUNCIO_LI), 'x']],
  ])(
    'near-miss: the store’s list of variations %s ⇒ no note, never “all” nor “none”',
    async (_c, filhos) => {
      const rig = ate0Fim();
      rig.paiNaLoja().filhos = filhos;
      await enviarTudo(rig);
      expect(rig.lido().avisos.filter((n) => n.codigo === N.sobrasNaLoja)).toEqual([]);
    },
  );

  it('a PUT of the main product looked at again ⇒ still ONE note naming 777', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    comSobras(rig, 777);
    rig.depoisDoPut(503);
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido().avisos.filter((n) => n.codigo === N.sobrasNaLoja)).toEqual([sobras([777])]);
  });
});

describe('Enviar — a card field its PUT changed in the store', () => {
  const trocado = (campo: CampoProdutoLi, antes: string | null, depois: string) => ({
    codigo: N.trocadoNaLoja,
    caso: campo,
    mensagem: mensagemNotaAnuncioLi(N.trocadoNaLoja, { campo, antes, depois }),
    itens: [],
  });
  const trocados = (rig: RigEnviarLi) =>
    rig.lido().avisos.filter((n) => n.codigo === N.trocadoNaLoja);

  it('the card’s category 2 over the store’s 1 ⇒ ONE note with both', async () => {
    const rig = ate0Fim({ loja: { categorias: [categoriaLi(1), categoriaLi(2)] } });
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
    expect(trocados(rig)).toEqual([trocado(C.categorias, '1', '2')]);
    expect(trocados(rig)[0]?.mensagem).toBe('Trocado na loja: Categoria, de 1 para 2.');
  });

  it('`destaque` from no to yes ⇒ “de não para sim”', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, destaque: true } });
    expect(trocados(rig)).toEqual([trocado(C.destaque, 'false', 'true')]);
    expect(trocados(rig)[0]?.mensagem).toBe('Trocado na loja: Destaque, de não para sim.');
  });

  it('`usado` from no to yes ⇒ “de não para sim”', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, usado: true } });
    expect(trocados(rig)).toEqual([trocado(C.usado, 'false', 'true')]);
    expect(trocados(rig)[0]?.mensagem).toBe('Trocado na loja: Produto usado, de não para sim.');
  });

  it('a new brand on the main product and its variation ⇒ ONE note, the main product’s', async () => {
    const rig = ate0Fim({ loja: { marcas: [marcaLi(1), marcaLi(2)] } });
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, marca: 2 } });
    expect(rig.puts()).toHaveLength(2);
    expect(trocados(rig)).toEqual([trocado(C.marca, '1', '2')]);
  });

  it('a variation whose brand the store holds otherwise ⇒ its PUT changes it, and no note', async () => {
    const rig = ate0Fim({ loja: { marcas: [marcaLi(1), marcaLi(3)] } });
    Object.assign(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI) ?? {}, {
      marca: '/api/v1/marca/3',
    });
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO, PUT_FILHO, GET_FILHO]);
    expect(naLoja(rig, ID_FILHO_ANUNCIO_LI)).toMatchObject({ marca: '/api/v1/marca/1' });
    expect(trocados(rig)).toEqual([]);
  });

  it('neighbour: a changed name ⇒ ONE PUT and no note', async () => {
    const rig = ate0Fim({ familia: { raiz: { nome: 'Produto novo' } } });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(trocados(rig)).toEqual([]);
  });

  it('a category the store keeps as a third one ⇒ `loja-nao-guardou` for it, and no note of a swap', async () => {
    const rig = ate0Fim({
      loja: {
        categorias: [categoriaLi(1), categoriaLi(2)],
        gravacaoProduto: gravarMenos('categorias', ['/api/v1/categoria/3']),
      },
    });
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, categorias: [2] } });
    expect(rig.lido().avisos.map((n) => n.codigo)).toContain(N.lojaNaoGuardou);
    expect(trocados(rig)).toEqual([]);
  });

  it('under a dry run ⇒ no note', async () => {
    const rig = ate0Fim({ valvula: MODO_LI.dryRun });
    await enviarTudo(rig, { ficha: { ...FICHA_ENVIAR_LI, destaque: true } });
    expect(rig.puts()).toHaveLength(0);
    expect(trocados(rig)).toEqual([]);
  });
});

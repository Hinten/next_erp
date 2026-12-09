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
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  LIMITE_PAGINA_CATALOGO_LI,
  MAX_PAGINAS_CATALOGO_LI,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI } from '../core/valvulas';
import { categoriaLi, marcaLi } from '../testing/catalogoLi';
import { type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  gravarProdutoReescrevendoHtmlLi,
} from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import type { TabelaDePassosLi } from './despachoAnuncio';
import {
  FICHA_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  GRUPO_ENVIAR_LI,
  ID_FILHO_2_ENVIAR_LI,
  PASSOS_COM_FOTOS_LI,
  RAIZ_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  type RigEnviarLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { mensagemDoErroLi } from './estadoAnuncio';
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

/** A click on Enviar, run until the job waits at `etapa` (its task not yet run). */
async function enviarAte(rig: RigEnviarLi, etapa: string, c?: Clique): Promise<void> {
  await rig.iniciarEnviar(c);
  while (rig.lido().passo?.etapa !== etapa || rig.lido().seq === 0) {
    if (rig.pendentes() === 0) throw new Error(`a fila acabou antes de ${etapa}`);
    await rig.rodarProxima();
  }
  expect(rig.invariantesEnviar()).toEqual([]);
}

const MEDIDAS = ['peso', 'altura', 'largura', 'profundidade'] as const;

/** A store detail, its measures as numbers: the fake store keeps a sent number as its own text. */
function naLoja(rig: RigEnviarLi, id: number): DocData {
  const d = structuredClone(rig.p.estado.produtos.get(id) ?? {});
  for (const k of MEDIDAS) if (Object.hasOwn(d, k)) d[k] = Number(d[k]);
  return d;
}

/** The rig with the photo steps stubbed, so the job reaches its end. */
const ate0Fim = (o: OpcoesRigEnviarLi = {}) =>
  montarEnviarLi({ passos: PASSOS_COM_FOTOS_LI, ...o });

describe('Enviar — an untouched family', () => {
  it('nothing differs ⇒ ONE GET per member, zero PUT, zero catalogue call, `concluido`, no note', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: [], problemas: [] });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.lido().membros.map((m) => m.feito)).toEqual([true, true]);
  });

  it('the production table: the photo step after the members has no executor ⇒ `erro falha-interna`, ONE ERROR line', async () => {
    const rig = montarEnviarLi();
    await enviarTudo(rig);
    expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      passo: { etapa: ETAPA.foto },
    });
    expect(rig.logger.error).toHaveBeenCalledTimes(1);
    expect(rig.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] passo-nao-construido',
      expect.objectContaining({ etapa: ETAPA.foto }),
    );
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
      expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: [] });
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
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: [] });
    await enviarTudo(rig);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, avisos: [] });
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
    ]);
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

  it('neighbour: the family’s grade listed twice by the store ⇒ the same grades, the edit goes on', async () => {
    const rig = ate0Fim({ pai: { grades: ['/api/v1/grades/8946', '/api/v1/grades/8946'] } });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido });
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
      const rig = montarEnviarLi({ filho, familia: { filho: { nome: 'Produto 501 novo' } } });
      await enviarAte(rig, ETAPA.foto);
      expect(rig.p.chamadas()).toEqual([GET_PAI, GET_FILHO]);
      const [problema] = rig.lido().problemas;
      expect(rig.lido().problemas).toHaveLength(1);
      expect(problema).toMatchObject({ produtoId: FILHO_ENVIAR_LI, codigo });
      expect(rig.lido()).toMatchObject({ estado: E.executando });
    },
  );

  it('the problem’s sentence is the end sentence the same refusal would have given the job', async () => {
    const rig = montarEnviarLi({ filho: { sku: 'SKU-Z' } });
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

  it('a variation a run left hidden is not edited here ⇒ `falha-interna`, ONE ERROR line, no call for it', async () => {
    const rig = ate0Fim();
    await enviarTudo(rig);
    rig.db.seed(rig.caminhos.doc, {
      ...rig.bruto(),
      ocultos: { [FILHO_ENVIAR_LI]: ID_FILHO_ANUNCIO_LI },
    });
    const antes = rig.p.chamadas().length;
    await enviarTudo(rig);
    expect(rig.p.chamadas().slice(antes)).toEqual([GET_PAI]);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(rig.logger.error).toHaveBeenCalledWith(
      '[loja-integrada/anuncio] passo-nao-construido',
      expect.objectContaining({ membro: FILHO_ENVIAR_LI, etapa: ETAPA.corpo }),
    );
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

  it('a problem the LAST step records counts too', async () => {
    const problema = { produtoId: RAIZ_ENVIAR_LI, codigo: 'foto-x', mensagem: 'Uma foto.' };
    const passos: TabelaDePassosLi = {
      ...PASSOS_COM_FOTOS_LI,
      [ACAO_ANUNCIO_LI.enviar]: {
        ...ACAO_ENVIAR_LI,
        passos: {
          ...PASSOS_COM_FOTOS_LI[ACAO_ANUNCIO_LI.enviar]?.passos,
          [ETAPA.apagarFoto]: {
            executar: () =>
              Promise.resolve({
                kind: 'feito',
                fatos: [],
                decisoes: { problemas: [problema] },
                notas: [],
                estagioTerminado: true,
              }),
          },
        },
      },
    };
    const rig = montarEnviarLi({ passos });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      mensagem: comProblemas(1),
      problemas: [problema],
    });
  });

  it('the production table: the photo step’s `falha-interna` replaces a variation’s problem (until the photos are built)', async () => {
    const rig = montarEnviarLi({ filho: { sku: 'SKU-Z' } });
    await enviarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.falhaInterna,
      problemas: [],
    });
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

/**
 * The fake store of products and photos: what it answers with no switch, and each switch against
 * that default. The requests go straight to its `fetch`; nothing reaches a network.
 */
import {
  lerProdutosPorSkuLi,
  liProdutoCompletoDetalheSchema,
} from '@delfrance/integrations-loja-integrada';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { categoriaLi, marcaLi } from './catalogoLi';
import type { DocData } from './fakeDb';
import {
  criarLojaAnuncioLi,
  detalheFilhoDaLojaLi,
  detalhePaiDaLojaLi,
  gravarProdutoApagandoLi,
  gravarProdutoParcialLi,
  gravarProdutoReescrevendoHtmlLi,
  type BuscaSkuRoteirizadaLi,
  type OpcoesLojaAnuncioLi,
  type RespostaRoteirizadaLi,
} from './lojaAnuncioLi';
import { criarPlataformaEscritaLi, linhaEstoqueLi } from './plataformaEscritaLi';

const PAI = 500;
const FILHO = 501;
const FOTO = 901;

const FOTO_NA_LOJA: DocData = { id: FOTO, caminho: 'fotos/901.jpg', posicao: '0', principal: true };

/** The JSON object an answer holds. */
const corpoDe = async (r: Response): Promise<DocData> =>
  z.record(z.string(), z.unknown()).parse(await r.json());

/** A parent with one photo and one child with a managed stock row. */
function montar(o: OpcoesLojaAnuncioLi = {}, produtos: readonly DocData[] = []) {
  const plataforma = criarPlataformaEscritaLi({
    produtos: [
      detalhePaiDaLojaLi(PAI, [FILHO], {
        sku: 'SKU-A',
        descricao_completa: '<p>texto</p>',
        seo_title: 'titulo',
        imagens: [FOTO_NA_LOJA],
      }),
      detalheFilhoDaLojaLi(FILHO, PAI, { sku: 'SKU-A-1', preco_cheio: 22.22 }),
      ...produtos,
    ],
    estoque: [linhaEstoqueLi(FILHO, { quantidade: 4 })],
    anuncio: criarLojaAnuncioLi(o),
  });
  const pedir = (metodo: string, caminho: string, corpo?: DocData) =>
    plataforma.fetch(`https://loja.invalid${caminho}`, {
      method: metodo,
      ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
    });
  const ler = async (id: number) => corpoDe(await pedir('GET', `/v1/produto/${String(id)}/`));
  return { plataforma, pedir, ler };
}

type Montagem = ReturnType<typeof montar>;

const CORPO_PAI: DocData = {
  tipo: 'atributo',
  sku: 'SKU-B',
  nome: 'Novo',
  ativo: false,
  peso: 0.45,
};
const CORPO_FILHO: DocData = {
  tipo: 'atributo_opcao',
  sku: 'SKU-A-2',
  nome: 'Novo filho',
  ativo: false,
  pai: `/api/v1/produto/${String(PAI)}`,
  variacoes: ['/api/v1/grade/8946/variacao/9'],
  categorias: null,
};
const CORPO_FOTO: DocData = {
  imagem_url: 'https://fotos.invalid/a',
  produto: `/api/v1/produto/${String(PAI)}`,
  mime: 'image/png',
  principal: true,
  posicao: 0,
};

const criar = (m: Montagem, corpo = CORPO_PAI) => m.pedir('POST', '/v1/produto', corpo);
const postarFoto = (m: Montagem) => m.pedir('POST', '/v1/produto_imagem', CORPO_FOTO);
const editar = (m: Montagem, corpo: DocData) => m.pedir('PUT', `/v1/produto/${String(PAI)}`, corpo);
const apagar = (m: Montagem, id = FOTO) => m.pedir('DELETE', `/v1/produto_imagem/${String(id)}`);
const idsDasFotos = (d: DocData) => (d.imagens as DocData[]).map((f) => f.id);

describe('the store with no switch', () => {
  it('answers details the full produto schema reads, a child with no grades or filhos key', async () => {
    const m = montar();
    const pai = liProdutoCompletoDetalheSchema.parse(await m.ler(PAI));
    const filho = liProdutoCompletoDetalheSchema.parse(await m.ler(FILHO));
    expect(pai.filhos).toEqual(['/api/v1/produto/501']);
    expect(Object.hasOwn(filho, 'grades') || Object.hasOwn(filho, 'filhos')).toBe(false);
    expect(filho).toMatchObject({ pai: '/api/v1/produto/500', estoque_quantidade: 4 });
    expect((await m.pedir('GET', '/v1/produto/999/')).status).toBe(404);
  });

  it('creates a hidden parent with no price and no managed stock, and a child inside its parent', async () => {
    const m = montar({ proximoId: 600 });
    const novo = await criar(m);
    expect(novo.status).toBe(201);
    expect((await corpoDe(novo)).id).toBe(600);
    expect(await m.ler(600)).toMatchObject({
      sku: 'SKU-B',
      ativo: false,
      peso: '0.45',
      preco_cheio: null,
      estoque_gerenciado: false,
      filhos: [],
    });
    expect(m.plataforma.estado.lista).toHaveLength(2);
    await criar(m, CORPO_FILHO);
    expect((await m.ler(PAI)).filhos).toEqual(['/api/v1/produto/501', '/api/v1/produto/601']);
    expect(await m.ler(601)).toMatchObject({ categorias: [], variacoes: CORPO_FILHO.variacoes });
    expect((await criar(m, { ...CORPO_FILHO, pai: '/api/v1/produto/999' })).status).toBe(400);
  });

  it('shows the price and the stock its other routes wrote', async () => {
    const m = montar();
    await m.pedir('PUT', '/v1/produto_preco/501', {
      cheio: 33.33,
      promocional: null,
      sob_consulta: false,
    });
    await m.pedir('PUT', '/v1/produto_estoque/501', {
      gerenciado: true,
      quantidade: 9,
      situacao_em_estoque: 0,
      situacao_sem_estoque: -1,
    });
    expect(await m.ler(FILHO)).toMatchObject({ preco_cheio: 33.33, estoque_quantidade: 9 });
    const precos = await m.pedir('GET', '/v1/produto_preco/set/501;999');
    expect(await precos.json()).toMatchObject({
      objects: [{ cheio: '33.33', promocional: null, produto: '/api/v1/produto/501' }],
      not_found: ['999'],
    });
  });

  it('replaces the product with a PUT body, emptying what it omits, and never the photos', async () => {
    const m = montar();
    expect((await editar(m, { tipo: 'atributo', sku: 'SKU-A', nome: 'Outro' })).status).toBe(200);
    expect(await m.ler(PAI)).toMatchObject({
      nome: 'Outro',
      descricao_completa: null,
      grades: [],
      ativo: false,
      seo_title: 'titulo',
      imagens: [FOTO_NA_LOJA],
    });
    expect((await m.pedir('PUT', '/v1/produto/999', {})).status).toBe(404);
  });

  it('adds a photo and deletes one', async () => {
    const m = montar({ proximoId: 910 });
    const criada = await postarFoto(m);
    expect(criada.status).toBe(201);
    expect(await criada.json()).toMatchObject({ id: 910, imagem_url: 'https://fotos.invalid/a' });
    const [velha, nova] = (await m.ler(PAI)).imagens as DocData[];
    expect(velha).toMatchObject({ id: FOTO, principal: false });
    expect(nova).toMatchObject({ id: 910, principal: true, posicao: '0' });
    expect(nova).not.toHaveProperty('imagem_url');
    const apagada = await apagar(m);
    expect([apagada.status, await apagada.text()]).toEqual([204, '']);
    expect(idsDasFotos(await m.ler(PAI))).toEqual([910]);
    expect((await apagar(m)).status).toBe(404);
  });

  it('a new main photo becomes the main photo of the detail; one that is not main does not', async () => {
    const m = montar({ proximoId: 910 });
    await postarFoto(m);
    expect((await m.ler(PAI)).imagem_principal).toMatchObject({ id: 910, principal: true });
    await m.pedir('POST', '/v1/produto_imagem', { ...CORPO_FOTO, principal: false });
    expect((await m.ler(PAI)).imagem_principal).toMatchObject({ id: 910 });
  });

  it('a photo for a product the store does not have is a 404, and nothing is kept', async () => {
    const m = montar();
    const corpo = { ...CORPO_FOTO, produto: '/api/v1/produto/999' };
    expect((await m.pedir('POST', '/v1/produto_imagem', corpo)).status).toBe(404);
    expect(m.plataforma.estado.produtos.has(999)).toBe(false);
  });

  it('a new product has a stock row the stock routes answer for; an unknown id has none', async () => {
    const m = montar({ proximoId: 600 });
    await criar(m);
    expect((await m.pedir('GET', '/v1/produto_estoque/600')).status).toBe(200);
    expect((await m.pedir('GET', '/v1/produto_estoque/601')).status).toBe(404);
  });

  it('a SKU search with more rows than its page names the next one; one that fits does not', async () => {
    const m = montar({}, [detalhePaiDaLojaLi(512, [], { sku: 'SKU-A-1', removido: true })]);
    const cheia = await corpoDe(await m.pedir('GET', '/v1/produto/?sku=SKU-A-1&limit=1'));
    expect(cheia.meta).toMatchObject({ total_count: 2, next: expect.stringContaining('offset=1') });
    expect(cheia.objects).toHaveLength(1);
    const cabe = await corpoDe(await m.pedir('GET', '/v1/produto/?sku=SKU-A-1&limit=2'));
    expect(cabe.meta).toMatchObject({ total_count: 2, next: null });
  });

  it('lists categories and brands, and counts what was sent', async () => {
    const m = montar();
    for (const recurso of ['categoria', 'marca']) {
      const r = await m.pedir('GET', `/v1/${recurso}/?limit=50`);
      expect(await r.json()).toMatchObject({
        meta: { total_count: 1, next: null },
        objects: [{ id: 1 }],
      });
    }
    await criar(m);
    expect(m.plataforma.enviados('POST')).toHaveLength(1);
    expect(m.plataforma.enviados('GET', '/v1/marca/')).toHaveLength(1);
    expect(m.plataforma.enviados('POST', '/v1/produto_imagem')).toHaveLength(0);
  });

  it('is not there without the option', async () => {
    const semLoja = criarPlataformaEscritaLi({ produtos: [detalhePaiDaLojaLi(PAI)] });
    const r = await semLoja.fetch('https://loja.invalid/v1/produto', {
      method: 'POST',
      body: '{}',
    });
    expect([r.status, await r.json()]).toEqual([500, { erro: 'rota nao roteirizada' }]);
  });
});

describe('the scripted replies', () => {
  const VERBOS = [
    [
      'postProduto',
      (m: Montagem) => criar(m),
      (m: Montagem) => m.plataforma.estado.produtos.size === 3,
    ],
    [
      'putProduto',
      (m: Montagem) => editar(m, { ...CORPO_PAI, nome: 'Outro' }),
      (m: Montagem) => m.plataforma.estado.produtos.get(PAI)?.nome === 'Outro',
    ],
    [
      'postImagem',
      postarFoto,
      (m: Montagem) => idsDasFotos(m.plataforma.estado.produtos.get(PAI)!).length === 2,
    ],
    [
      'deleteImagem',
      (m: Montagem) => apagar(m),
      (m: Montagem) => idsDasFotos(m.plataforma.estado.produtos.get(PAI)!).length === 0,
    ],
  ] as const;

  describe.each(VERBOS)('%s', (verbo, mandar, guardou) => {
    it.each<[RespostaRoteirizadaLi, number, boolean]>([
      [{ status: 400, chegou: false }, 400, false],
      [{ status: 302, chegou: false }, 302, false],
      [{ status: 204, chegou: true }, 204, true],
      [{ status: 503, chegou: true }, 503, true],
      ['202', 202, true],
      ['202-sem-id', 202, true],
    ])('%j answers %i', async (passo, status, chegou) => {
      const m = montar({ [verbo]: { uma: [passo] } });
      expect((await mandar(m)).status).toBe(status);
      expect(guardou(m)).toBe(chegou);
    });

    it.each([true, false])('a dropped connection rejects (kept: %s)', async (chegou) => {
      const m = montar({ [verbo]: { uma: [{ perdida: true, chegou }] } });
      await expect(mandar(m)).rejects.toThrow('fetch failed');
      expect(guardou(m)).toBe(chegou);
    });

    it('a cut body is a 2xx whose text rejects', async () => {
      const m = montar({ [verbo]: { uma: ['corpo-cortado'] } });
      const r = await mandar(m);
      expect(r.ok).toBe(true);
      await expect(r.text()).rejects.toThrow('terminated');
      expect(guardou(m)).toBe(true);
    });

    it('`sem-id` is a 2xx body with no id, once; `sempre` repeats', async () => {
      const m = montar({
        [verbo]: { uma: ['sem-id'], sempre: { status: 500, chegou: false } },
      });
      const r = await mandar(m);
      expect(r.ok).toBe(true);
      expect(await r.json()).not.toHaveProperty('id');
      if (verbo === 'deleteImagem') return; // its photo is gone by now
      expect([(await mandar(m)).status, (await mandar(m)).status]).toEqual([500, 500]);
    });
  });
});

describe('the behaviour switches', () => {
  const EDICAO: DocData = { tipo: 'atributo', sku: 'SKU-A', descricao_completa: '<p>novo</p>' };

  it('gravacaoProduto: partial, wiping, rewriting the HTML', async () => {
    const parcial = montar({ gravacaoProduto: gravarProdutoParcialLi });
    await editar(parcial, EDICAO);
    expect(await parcial.ler(PAI)).toMatchObject({
      nome: 'Produto 500',
      descricao_completa: '<p>novo</p>',
    });

    const apagando = montar({
      gravacaoProduto: gravarProdutoApagandoLi(['imagens', 'seo_title', 'descricao_completa']),
    });
    await editar(apagando, EDICAO);
    expect(await apagando.ler(PAI)).toMatchObject({
      imagens: [],
      seo_title: null,
      descricao_completa: null,
    });

    const estoque = montar({ gravacaoProduto: gravarProdutoApagandoLi(['estoque_quantidade']) });
    await estoque.pedir('PUT', '/v1/produto/501', CORPO_FILHO);
    expect(await estoque.ler(FILHO)).toMatchObject({
      estoque_gerenciado: false,
      estoque_quantidade: 0,
    });

    const html = montar({ gravacaoProduto: gravarProdutoReescrevendoHtmlLi((t) => `${t}\n`) });
    await editar(html, EDICAO);
    expect((await html.ler(PAI)).descricao_completa).toBe('<p>novo</p>\n');
  });

  it('postIgnoraAtivo: the new product is visible', async () => {
    const m = montar({ postIgnoraAtivo: true, proximoId: 600 });
    await criar(m);
    expect((await m.ler(600)).ativo).toBe(true);
  });

  it('leiturasAtrasadas: that many reads show the product as it was', async () => {
    const m = montar({ leiturasAtrasadas: 2 });
    await editar(m, { ...EDICAO, nome: 'Outro' });
    const nomes = [await m.ler(PAI), await m.ler(PAI), await m.ler(PAI)].map((d) => d.nome);
    expect(nomes).toEqual(['Produto 500', 'Produto 500', 'Outro']);
  });

  it('novoInvisivelPor: that many reads answer 404', async () => {
    const m = montar({ novoInvisivelPor: 1, proximoId: 600 });
    await criar(m);
    const ler = async () => (await m.pedir('GET', '/v1/produto/600/')).status;
    expect([await ler(), await ler()]).toEqual([404, 200]);
  });

  it.each<[OpcoesLojaAnuncioLi['fotoAceita'], number[]]>([
    ['mostra', [2, 2, 2]],
    ['nunca-mostra', [1, 1, 1]],
    [1, [1, 2, 2]],
  ])('fotoAceita %s', async (fotoAceita, esperado) => {
    const m = montar({ fotoAceita });
    await postarFoto(m);
    const vistas = [await m.ler(PAI), await m.ler(PAI), await m.ler(PAI)];
    expect(vistas.map((d) => idsDasFotos(d).length)).toEqual(esperado);
  });

  it('categorias: the list it is given, paged by offset', async () => {
    const m = montar({ categorias: [categoriaLi(7), categoriaLi(8), categoriaLi(9)] });
    const pagina = await corpoDe(await m.pedir('GET', '/v1/categoria/?limit=2&offset=2'));
    expect(pagina).toMatchObject({ meta: { total_count: 3 } });
    expect((pagina.objects as DocData[]).map((c) => c.id)).toEqual([9]);
  });

  it('marcas: the list it is given, paged by offset', async () => {
    const m = montar({ marcas: [marcaLi(4), marcaLi(5)] });
    const pagina = await corpoDe(await m.pedir('GET', '/v1/marca/?limit=1&offset=1'));
    expect((pagina.objects as DocData[]).map((c) => c.id)).toEqual([5]);
  });

  it('maxImagensNoDetalhe: the list is cut, the store still holds them all', async () => {
    const m = montar({ maxImagensNoDetalhe: 1 });
    await postarFoto(m);
    expect(idsDasFotos(await m.ler(PAI))).toEqual([FOTO]);
    expect(idsDasFotos(m.plataforma.estado.produtos.get(PAI)!)).toHaveLength(2);
  });

  describe('buscaSku', () => {
    const OUTROS = [
      detalhePaiDaLojaLi(510, [], { sku: 'SKU-A-10' }),
      detalhePaiDaLojaLi(511, [], { sku: 'sku-a-1', removido: true }),
      detalhePaiDaLojaLi(512, [], { sku: 'SKU-A-1', removido: true }),
    ];
    it.each<[BuscaSkuRoteirizadaLi, string, number[]]>([
      ['exata', 'completa', [FILHO, 512]],
      ['vazia', 'completa', []],
      ['prefixo', 'completa', [FILHO, 510, 512]],
      ['outra-caixa', 'completa', [FILHO, 511, 512]],
      ['sem-filhos', 'completa', [512]],
      ['sem-lixeira', 'completa', [FILHO]],
      ['sem-total', 'incompleta', [FILHO, 512]],
      ['mais-paginas', 'incompleta', [FILHO, 512]],
      ['linha-ilegivel', 'ilegivel', [FILHO, 512]],
    ])('%s reads as %s', async (modo, busca, ids) => {
      const m = montar({ buscaSku: { uma: [modo] } }, OUTROS);
      // The package's own reader, over this store: the modes are told apart by what IT answers.
      const lida = await lerProdutosPorSkuLi(
        {
          get: async (p) => {
            const q = new URLSearchParams({ sku: String(p.query?.sku), limit: '100' });
            const r = await m.pedir('GET', `${p.caminho}?${q.toString()}`);
            return {
              dados: p.schema.parse(await r.json()),
              status: r.status,
              correlationId: 'c',
              refCredencial: 'r',
            };
          },
        },
        'SKU-A-1',
      );
      expect(lida.busca).toBe(busca);
      expect(lida.linhas.map((l) => l.id)).toEqual(ids);
      // One-shot: the next search is the default again.
      const segunda = await m.pedir('GET', '/v1/produto/?sku=SKU-A-1&limit=100');
      expect(await segunda.json()).toMatchObject({ meta: { total_count: 2, next: null } });
    });
  });
});

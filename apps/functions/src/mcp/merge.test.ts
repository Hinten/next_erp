import { describe, expect, it } from 'vitest';
import { combinar, edicaoDe, produtoDaJuncao, registro, type Original } from './merge';

const foto = (id: string) => ({ arquivoOuterRef: 'documents/arquivos/' + id, variantePath: null });
/** The live product, in the shape `estadoDoProduto` returns. */
const vivo = {
  antes: {
    nome: 'Conjunto',
    gtin: null,
    codPai: null,
    custo: 50,
    categoriaProdutoOuterRef: 'documents/categorias/c1',
    grupoDeVariacoesUid: ['g'],
    variacoesUid: ['g/p'],
    componentes: [],
    extraData: { marca: null, descricao: 'Texto' },
  },
  variacoes: [{ produtoId: 'v1', antes: { nome: 'P', gtin: '1', componentes: [] } }],
  ordemAntes: ['P1'],
  tabelaMedidas: { antes: null },
  fotos: { before: [foto('a'), foto('b')] },
  videos: { antes: [] },
  anexos: { antes: [] },
  precos: [{ listaId: 'l', alteracoes: [{ precoAtual: 100 }] }],
};
let n = 0;
const proposta = (tool: string, input: object, preview: object = {}): Original => ({
  id: 'id' + String(++n),
  tool,
  input: { produtoId: 'p', ...input },
  // Unless a test says otherwise, a proposal was made from the product as it still is.
  preview: { ...vivo, ...preview },
});
const dados = (alteracoes: object, antes: object = {}) =>
  proposta('propor_alteracao_produto', { alteracoes }, { antes: { ...vivo.antes, ...antes } });
const midia = (tool: string, input: object, preview: Record<string, unknown>): Original => ({
  id: 'id' + String(++n),
  tool,
  input: { id: 'p', ...input },
  preview,
});
const fotos = (input: object, before = vivo.fotos.before) =>
  midia('organizar_fotos', { owner: 'product', uploadIds: [], ...input }, { before });
const preco = (regra: object, precoAtual = 100): Original => ({
  id: 'id' + String(++n),
  tool: 'propor_precos',
  input: { produtoIds: ['p'], listaId: 'l', regra },
  preview: { listaId: 'l', alteracoes: [{ precoAtual }] },
});
const campos = (rows: Original[], escolhas = {}) =>
  combinar(rows, vivo, escolhas).conflitos.map((c) => c.campo);

describe('merging proposals for one product', () => {
  it('unites different fields of every kind of proposal without asking anything', () => {
    const rows = [
      dados({ nome: 'Novo', extraData: { marca: 'X' } }),
      dados({ codPai: 'CP', extraData: { descricao: 'Y' } }),
      proposta('propor_alteracao_variacoes', { variacoes: [{ produtoId: 'v1', gtin: '2' }] }),
      proposta('propor_alteracao_variacoes', {
        variacoes: [{ produtoId: 'v1', nome: 'Pequena' }],
        ordem: ['v1'],
      }),
      proposta('propor_vinculo_tabela', { tabMediId: 't' }, { antes: null }),
      fotos({ remover: [1] }),
      midia('organizar_midia', { tipo: 'anexo', remover: [0] }, { antes: [] }),
      preco({ tipo: 'recalcular' }),
    ];
    expect(combinar(rows, vivo, {})).toEqual({
      conflitos: [],
      decisoes: [],
      input: {
        produtoId: 'p',
        alteracoes: { nome: 'Novo', codPai: 'CP', extraData: { marca: 'X', descricao: 'Y' } },
        variacoes: { variacoes: [{ produtoId: 'v1', nome: 'Pequena', gtin: '2' }], ordem: ['v1'] },
        tabelaMedidas: { tabMediId: 't' },
        fotos: { uploadIds: [], remover: [1] },
        anexos: { uploadIds: [], remover: [0] },
        precos: [{ listaId: 'l', regra: { tipo: 'recalcular' } }],
      },
    });
  });

  it('asks about two values for the same thing, and accepts the same value twice', () => {
    const [a, b] = [dados({ nome: 'A', gtin: '1' }), dados({ nome: 'B', gtin: '1' })];
    const { conflitos } = combinar([a, b], vivo, {});
    expect(conflitos).toMatchObject([
      {
        campo: 'alteracoes.nome',
        opcoes: [
          { proposta: a.id, valor: 'A' },
          { proposta: b.id, valor: 'B' },
        ],
      },
    ]);
    const uma = [{ produtoId: 'c', quantidade: 1 }];
    const kit = (quantidade: number) =>
      proposta('propor_kit', { componentes: [{ produtoId: 'c', quantidade }], variacoes: [] });
    expect(campos([kit(1), kit(1)])).toEqual([]);
    expect(campos([kit(1), kit(2)])).toEqual(['kit']);
    expect(
      combinar([kit(1), kit(2)], vivo, { ajustes: { kit: { componentes: uma, variacoes: [] } } })
        .input.kit?.componentes,
    ).toEqual(uma);
    expect(
      campos([preco({ tipo: 'recalcular' }), preco({ tipo: 'valorFixo', novoPreco: 120 })]),
    ).toEqual(['precos.l']);
    expect(campos([fotos({ remover: [0] }), fotos({ remover: [1] })])).toEqual(['fotos']);
  });

  it.each([
    ['an empty text and a cleared field', { codPai: '' }, { codPai: null }],
    [
      'a different order of the same words',
      { extraData: { keyWords: ['a', 'b'] } },
      { extraData: { keyWords: ['b', 'a'] } },
    ],
    ['texts that differ only in case', { nome: 'Conjunto Verão' }, { nome: 'Conjunto verão' }],
    ['codes that are equal as numbers', { gtin: '01' }, { gtin: '1' }],
  ])('keeps %s apart', (_nome, a, b) => {
    expect(campos([dados(a), dados(b)])).toHaveLength(1);
  });

  it('asks again when the product is no longer what a proposal was made from', () => {
    // Someone removed the first photo since: "remove photo 1" now means another photo.
    const antiga = fotos({ remover: [1] }, [foto('x'), ...vivo.fotos.before]);
    const nome = dados({ nome: 'Novo' });
    const { conflitos } = combinar([antiga, nome], vivo, {});
    expect(conflitos).toMatchObject([
      {
        campo: 'fotos',
        opcoes: [
          { proposta: antiga.id, valor: { remover: [1] } },
          {
            proposta: null,
            valor: [
              { indice: 0, arquivoId: 'a' },
              { indice: 1, arquivoId: 'b' },
            ],
          },
        ],
      },
    ]);
    // A change to anything the proposals do not touch is not a conflict.
    expect(campos([dados({ nome: 'Novo' }, { custo: 10 }), fotos({ remover: [1] })])).toEqual([]);
    expect(campos([dados({ custo: 60 }, { custo: 10 }), nome])).toEqual(['alteracoes.custo']);
    expect(campos([preco({ tipo: 'recalcular' }, 90), nome])).toEqual(['precos.l']);
    // The value is already there: nothing to decide.
    expect(campos([dados({ custo: 50 }, { custo: 10 }), nome])).toEqual([]);
    // Every stored form of the same reference is the same category.
    const categoria = (ref: string) =>
      dados({ categoriaId: 'c2' }, { categoriaProdutoOuterRef: ref });
    expect(campos([categoria('categorias/c1'), nome])).toEqual([]);
    expect(campos([categoria('categorias/c3'), nome])).toEqual(['alteracoes.categoriaId']);
  });

  it('leaves out what the product already has, and says so when nothing else remains', () => {
    const salvo = dados({ nome: 'Conjunto' }, { nome: 'Antigo' });
    const tabela = proposta('propor_vinculo_tabela', { tabMediId: 't' }, { antes: null });
    expect(combinar([salvo, tabela], vivo, {})).toEqual({
      input: { produtoId: 'p', tabelaMedidas: { tabMediId: 't' } },
      conflitos: [],
      decisoes: [],
    });
    // Near misses that still are changes.
    for (const nome of ['conjunto', 'Conjunto 2'])
      expect(combinar([dados({ nome }), tabela], vivo, {}).input.alteracoes).toEqual({ nome });
    // Saved by one proposal's value only: the other one still disagrees.
    expect(campos([salvo, dados({ nome: 'Outro' })])).toEqual(['alteracoes.nome']);
    // What the agent asks for in `ajustes` is never dropped in silence.
    expect(
      combinar([salvo, tabela], vivo, { ajustes: { alteracoes: { nome: 'Conjunto' } } }).input,
    ).toHaveProperty('alteracoes');
    expect(() => combinar([salvo, salvo], vivo, {})).toThrow(/Não sobra nenhuma alteração/);
    expect(() =>
      combinar([tabela, dados({ gtin: '7' })], vivo, {
        descartar: ['tabelaMedidas', 'alteracoes.gtin'],
      }),
    ).toThrow(/Não sobra nenhuma alteração/);
  });

  it('compares the recipes of a kit by variation, not by their order', () => {
    const [p, m] = ['p1', 'm1'].map((c, i) => ({
      produtoId: 'v' + String(i + 1),
      antes: { componentes: [{ produtoId: c, quantidade: 1 }] },
    })) as [object, object];
    const dois = { ...vivo, variacoes: [p, m] };
    const input = { kit: { componentes: [{ produtoId: 'c', quantidade: 1 }], variacoes: [] } };
    const conflitos = (variacoes: object[]) =>
      combinar(
        [proposta('propor_edicao_produto', input, { variacoes }), dados({ nome: 'Novo' })],
        dois,
        {},
      ).conflitos.map((c) => c.campo);
    expect(conflitos([m, p])).toEqual([]);
    const trocadas = [
      { ...p, produtoId: 'v2' },
      { ...m, produtoId: 'v1' },
    ];
    expect(conflitos(trocadas)).toEqual(['kit']);
  });

  it('asks about a field that names a variation its own proposal creates', () => {
    const base = proposta('propor_edicao_produto', {});
    const edicao = {
      ...base,
      input: {
        ...base.input,
        novasVariacoes: { variacoes: [{ grupoId: 'g', varianteId: 'm' }] },
        variacoes: {
          variacoes: [
            { produtoId: 'v1', gtin: '2' },
            { produtoId: base.id + '-v2', gtin: '3' },
          ],
          ordem: [base.id + '-v2', 'v1'],
        },
      },
    };
    const nome = dados({ nome: 'Novo' });
    const { conflitos } = combinar([edicao, nome], vivo, {});
    expect(conflitos.map((c) => c.campo)).toEqual([
      'variacoes.' + base.id + '-v2.gtin',
      'variacoes.ordem',
    ]);
    expect(conflitos[1]!.motivo).toMatch(/esse ID muda na junção/);
    expect(
      combinar([edicao, nome], vivo, {
        ajustes: { variacoes: { variacoes: [], ordem: ['v1'] } },
        descartar: ['variacoes.' + base.id + '-v2'],
      }),
    ).toMatchObject({
      conflitos: [],
      input: { variacoes: { variacoes: [{ produtoId: 'v1', gtin: '2' }], ordem: ['v1'] } },
    });
  });

  it('reads what a complete edit was made from under each of its parts', () => {
    const edicao = (preview: object) =>
      proposta(
        'propor_edicao_produto',
        { fotos: { remover: [0] }, precos: [{ listaId: 'l', regra: { tipo: 'recalcular' } }] },
        preview,
      );
    const nome = dados({ nome: 'Novo' });
    expect(campos([edicao({}), nome])).toEqual([]);
    expect(
      campos([
        edicao({
          fotos: { before: [foto('b'), foto('a')] },
          precos: [{ listaId: 'l', alteracoes: [{ precoAtual: 99 }] }],
        }),
        nome,
      ]),
    ).toEqual(['precos.l', 'fotos']);
  });

  it('uses the agent’s decision and records it with every option it had', () => {
    const [a, b] = [
      dados({ nome: 'A', codPai: 'X', gtin: '7' }),
      dados({ nome: 'B' }, { nome: 'Outro' }),
    ];
    const { input, conflitos, decisoes } = combinar([a, b], vivo, {
      ajustes: { alteracoes: { nome: 'C', codFornecedor: 'F' } },
      descartar: ['alteracoes.codPai'],
    });
    expect(conflitos).toEqual([]);
    expect(input.alteracoes).toEqual({ nome: 'C', gtin: '7', codFornecedor: 'F' });
    expect(decisoes).toEqual([
      {
        campo: 'alteracoes.nome',
        opcoes: [
          { proposta: a.id, valor: 'A' },
          { proposta: b.id, valor: 'B' },
          { proposta: null, valor: 'Conjunto' },
        ],
        escolhido: 'C',
      },
      {
        campo: 'alteracoes.codPai',
        opcoes: [{ proposta: a.id, valor: 'X' }],
        escolhido: 'Não alterar',
      },
    ]);
    // A whole part may leave; a name that only starts the same way does not match.
    expect(
      combinar([a, fotos({ remover: [0] })], vivo, { descartar: ['fotos'] }).input,
    ).not.toHaveProperty('fotos');
    expect(() => combinar([a, b], vivo, { descartar: ['alteracoes.cod'] })).toThrow(
      /Nenhuma proposta altera/,
    );
    expect(() =>
      combinar([a, b], vivo, { ajustes: { alteracoes: { nome: 'C' } }, descartar: ['alteracoes'] }),
    ).toThrow(/ao mesmo tempo/);
  });

  it('names the proposals that cannot be merged', () => {
    const nome = dados({ nome: 'A' });
    const fora: Original[] = [
      proposta('propor_produto', { nome: 'N' }),
      proposta('propor_anuncio', {}),
      midia('organizar_fotos', { owner: 'chart', uploadIds: [] }, {}),
      {
        ...preco({ tipo: 'recalcular' }),
        input: { produtoIds: ['p', 'q'], listaId: 'l', regra: { tipo: 'recalcular' } },
      },
    ];
    for (const row of fora) {
      expect(edicaoDe(row)).toBeNull();
      expect(() => produtoDaJuncao([nome, row])).toThrow(row.id + ' (' + row.tool + ')');
    }
    expect(() =>
      produtoDaJuncao([nome, { ...nome, input: { produtoId: 'q', alteracoes: { nome: 'A' } } }]),
    ).toThrow(/produtos diferentes: p, q/);
  });

  it('keeps the history of a merge that is merged again', () => {
    const decisao = (campo: string, escolhido: string) => ({ campo, opcoes: [], escolhido });
    const primeira = {
      ...dados({ nome: 'A' }),
      comment: 'Ajuste o nome',
      juncao: {
        propostas: [{ id: 'z', tool: 'propor_kit' }],
        decisoes: [decisao('kit', '1'), decisao('alteracoes.nome', 'A')],
        pedido: {},
      },
    };
    const outra = dados({ gtin: '1' });
    expect(
      registro([primeira, outra], [decisao('alteracoes.nome', 'B')], { x: 1 }, 'Porque sim'),
    ).toEqual({
      propostas: [
        { id: primeira.id, tool: primeira.tool, comentario: 'Ajuste o nome' },
        { id: outra.id, tool: outra.tool },
        { id: 'z', tool: 'propor_kit' },
      ],
      decisoes: [decisao('alteracoes.nome', 'B'), decisao('kit', '1')],
      motivo: 'Porque sim',
      pedido: { x: 1 },
    });
  });
});

import { describe, expect, it } from 'vitest';
import { CAMPOS_DIMENSOES_KIT, produtoExtraDataSchema } from '@delfrance/schemas';
import type { Proposal } from '@/lib/erp-mcp/console';
import {
  changes,
  editableField,
  formValues,
  marks,
  nextInput,
  otherInputKeys,
  productProposal,
  sameValue,
  type ProductProposal,
} from './productProposal';

const product = {
  nome: 'Camiseta básica',
  sku: 'CAM-01',
  gtin: null,
  codPai: null,
  codFornecedor: null,
  categoriaProdutoOuterRef: 'documents/categorias/cat-a',
  tabelaDeMedidasModaUid: null,
  custo: 20,
  precos: null,
  propagatePriceToChildren: true,
  pesoBrutoKg: 0.3,
  pesoLiquidoKg: 0.25,
  larguraCm: 20,
  alturaCm: 3,
  profundidadeCm: 25,
  crossdocking: 0,
  ehUsado: false,
  ofereceFreteGratis: false,
  publicado: false,
  ehKit: false,
  ehKitVirtual: false,
  grupoDeVariacoesUid: null,
  variacoesUid: null,
  filhoUnicoId: 'p1-un',
  ordem: null,
  componentes: [],
};
const extra = {
  descricao: 'Algodão',
  marca: 'Marca A',
  metaDescricao: null,
  keyWords: null,
  youtube: null,
  condicao: 1,
  coteudoAdulto: false,
  itensNoKit: null,
  googleMerchantData: { title: 'Antigo', gender: null },
};

function proposal(over: Partial<Proposal>): Proposal {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    revision: 2,
    tool: 'propor_alteracao_produto',
    status: 'review',
    createdAt: 1,
    updatedAt: 1,
    input: {},
    preview: {},
    warnings: [],
    confirmations: [],
    blocked: [],
    links: [],
    ...over,
  };
}

const editInput = {
  produtoId: 'p1',
  alteracoes: {
    nome: 'Camiseta premium',
    extraData: { googleMerchantData: { title: 'Novo' } },
  },
};
const edit = proposal({
  input: editInput,
  preview: {
    produtoId: 'p1',
    antes: { ...product, extraData: extra },
    depois: {
      ...product,
      nome: 'Camiseta premium',
      extraData: { ...extra, googleMerchantData: { title: 'Novo', gender: null } },
    },
  },
});
const newInput = {
  nome: 'Caneca',
  custo: 12.5,
  extraData: { descricao: 'Porcelana' },
  listasDePrecoIds: ['varejo'],
  futuro: { tabela: 'x' },
};
const create = proposal({
  tool: 'propor_produto',
  input: newInput,
  preview: {
    produtoId: 'p2',
    antes: null,
    depois: {
      ...product,
      nome: 'Caneca',
      sku: 'GER-0001',
      custo: 12.5,
      precos: { varejo: { valor: 25 } },
      extraData: { ...extra, descricao: 'Porcelana', marca: null, googleMerchantData: null },
    },
  },
});

const view = (p: Proposal) => productProposal(p)!;

describe('sameValue', () => {
  it('treats reordered keys and an absent key against null as the same value', () => {
    expect(sameValue({ a: 1, b: null }, { a: 1 })).toBe(true);
    expect(sameValue({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true);
  });
  it('near-miss: keeps empty, zero, false and null apart, and arrays in order', () => {
    expect(sameValue('', null)).toBe(false);
    expect(sameValue(0, null)).toBe(false);
    expect(sameValue(false, null)).toBe(false);
    expect(sameValue('1', 1)).toBe(false);
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue({ a: '' }, {})).toBe(false);
  });
});

describe('productProposal', () => {
  it('reads both product tools and falls back for anything else or a broken preview', () => {
    expect(view(edit)).toMatchObject({ tool: 'propor_alteracao_produto', produtoId: 'p1' });
    expect(view(create).before).toBeNull();
    expect(productProposal(proposal({ tool: 'propor_precos', preview: edit.preview }))).toBeNull();
    expect(productProposal(proposal({ preview: { produtoId: 'p1', depois: 'x' } }))).toBeNull();
  });

  it('opens the editor on the produto after approval, without the read-only recipe list', () => {
    const values = formValues(view(edit));
    expect(values).toMatchObject({ id: 'p1', nome: 'Camiseta premium', custo: 20 });
    expect(values).not.toHaveProperty('componentes');
    expect(values.extraData).toMatchObject({ googleMerchantData: { title: 'Novo' } });
  });
});

describe('changes and marks', () => {
  it('lists an edit field by field, nested merchant keys included', () => {
    const list = changes(view(edit), edit.input);
    expect(list).toEqual([
      { formKey: 'nome', path: 'nome', before: 'Camiseta básica', after: 'Camiseta premium' },
      {
        formKey: 'extraData',
        path: 'extraData.googleMerchantData.title',
        before: 'Antigo',
        after: 'Novo',
      },
    ]);
    const m = marks(view(edit), list);
    expect([...m.fields]).toEqual(['nome', 'extraData']);
    expect(m.hints.get('nome')).toBe('Valor atual: Camiseta básica');
    expect(m.extraHints.get('extraData.googleMerchantData.title')).toBe('Valor atual: Antigo');
    expect(m.counts.get('extraData')).toBe(1);
  });

  it('marks what a new produto proposal set, the generated SKU and initial prices included', () => {
    const m = marks(view(create), changes(view(create), create.input));
    expect([...m.fields].sort()).toEqual(
      ['custo', 'extraData', 'nome', 'precos', 'sku', ...CAMPOS_DIMENSOES_KIT].sort(),
    );
    expect(m.hints.get('sku')).toBe('Proposto pela IA');
    expect([...m.extraMarks]).toEqual(['extraData.descricao']);
  });

  it('marks an omitted weight or box as the ERP default, never one that was sent or is empty', () => {
    const v = view(create);
    const v2 = { ...v, after: { ...v.after, larguraCm: null } };
    const m = marks(v2, changes(v2, { ...newInput, pesoBrutoKg: 0.3 }));
    expect(m.hints.get('alturaCm')).toBe('Valor padrão do ERP: confira com o produto real');
    expect(m.hints.get('pesoBrutoKg')).toBe('Proposto pela IA');
    expect(m.fields.has('larguraCm')).toBe(false);
    // A kit's are computed from its components, and an edit has no defaults.
    expect(marks(v, changes({ ...v, kit: true }, newInput)).fields.has('alturaCm')).toBe(false);
    expect(changes(view(edit), edit.input).some((c) => c.padrao)).toBe(false);
  });

  it('formats the old value for people: money, empty and a named category', () => {
    const list = [
      { formKey: 'custo', path: 'custo', before: 20, after: 25 },
      { formKey: 'gtin', path: 'gtin', before: null, after: '789' },
      {
        formKey: 'categoriaProdutoOuterRef',
        path: 'categoriaProdutoOuterRef',
        before: 'documents/categorias/cat-a',
        after: 'documents/categorias/cat-b',
      },
    ];
    const m = marks(view(edit), list, (key) =>
      key === 'categoriaProdutoOuterRef' ? 'Camisetas' : undefined,
    );
    expect(m.hints.get('custo')).toMatch(/^Valor atual: R\$\s?20,00$/);
    expect(m.hints.get('gtin')).toBe('Valor atual: vazio');
    expect(m.hints.get('categoriaProdutoOuterRef')).toBe('Valor atual: Camisetas');
  });
});

describe('editableField', () => {
  it('opens exactly the proposable fields, and closes cost and size for a kit', () => {
    const v = view(edit);
    expect(editableField(v, 'nome')).toBe(true);
    expect(editableField(v, 'categoriaProdutoOuterRef')).toBe(true);
    expect(editableField(v, 'extraData')).toBe(true);
    expect(editableField(v, 'precos')).toBe(false);
    expect(editableField(v, 'tabelaDeMedidasModaUid')).toBe(false);
    const kit: ProductProposal = { ...v, kit: true };
    expect(editableField(kit, 'custo')).toBe(false);
    expect(editableField(kit, 'pesoBrutoKg')).toBe(false);
    expect(editableField(kit, 'nome')).toBe(true);
  });
});

describe('nextInput', () => {
  const v = view(edit);
  const initial = formValues(v);

  it('returns the stored input untouched when nothing was edited', () => {
    expect(nextInput(v, edit.input, initial, initial)).toEqual(editInput);
  });

  it('keeps an edited key, adds a newly edited one and maps the category to its id', () => {
    const values = {
      ...initial,
      nome: 'Camiseta luxo',
      gtin: '7890000000000',
      categoriaProdutoOuterRef: 'documents/categorias/cat-b',
    };
    expect(nextInput(v, edit.input, initial, values)).toEqual({
      produtoId: 'p1',
      alteracoes: {
        nome: 'Camiseta luxo',
        gtin: '7890000000000',
        categoriaId: 'cat-b',
        extraData: { googleMerchantData: { title: 'Novo' } },
      },
    });
  });

  it('drops a field set back to the produto current value, nested ones included', () => {
    const values = {
      ...initial,
      nome: 'Camiseta básica',
      extraData: { ...(initial.extraData as object), googleMerchantData: { title: 'Antigo' } },
    };
    expect(nextInput(v, edit.input, initial, values)).toEqual({
      produtoId: 'p1',
      alteracoes: {},
    });
  });

  it('writes one merchant key on its own, because the server merges the rest', () => {
    const values = {
      ...initial,
      extraData: {
        ...(initial.extraData as object),
        googleMerchantData: { title: 'Novo', gender: 'female' },
      },
    };
    expect(nextInput(v, edit.input, initial, values)).toEqual({
      produtoId: 'p1',
      alteracoes: {
        nome: 'Camiseta premium',
        extraData: { googleMerchantData: { title: 'Novo', gender: 'female' } },
      },
    });
  });

  it('ignores an edit to a field the tool does not accept', () => {
    const values = { ...initial, precos: { varejo: { valor: 99 } }, ehKit: true };
    expect(nextInput(v, edit.input, initial, values)).toEqual(editInput);
  });

  it('new produto: an untouched generated SKU stays omitted, unknown keys travel verbatim', () => {
    const c = view(create);
    const start = formValues(c);
    const result = nextInput(c, create.input, start, { ...start, custo: 14 });
    expect(result).toEqual({ ...newInput, custo: 14 });
    expect(result).not.toHaveProperty('sku');
  });

  it('new kit: the recipe of each variation and the fixed-size flag survive an edit', () => {
    const kit = {
      ...newInput,
      kitTamanhoFixo: true,
      componentes: [{ produtoId: 'peca', quantidade: 1 }],
      detalhesVariacoes: [
        {
          opcoes: [{ grupoId: 'g', varianteId: 'm' }],
          componentes: [{ produtoId: 'peca-m', quantidade: 2 }],
        },
      ],
    };
    const c = view({ ...create, input: kit });
    const start = formValues(c);
    expect(nextInput(c, kit, start, { ...start, nome: 'Kit' })).toEqual({ ...kit, nome: 'Kit' });
    // No field of its own in the editor, so it is listed under the other data.
    expect(otherInputKeys(c, kit)).toContain('kitTamanhoFixo');
  });

  it('new produto: a SKU the operator typed is sent', () => {
    const c = view(create);
    const start = formValues(c);
    expect(nextInput(c, create.input, start, { ...start, sku: 'CAN-01' })).toMatchObject({
      sku: 'CAN-01',
    });
  });

  it('new produto without a complement: typing a description sends only that key', () => {
    const bare = proposal({
      tool: 'propor_produto',
      input: { nome: 'Caneca', sku: 'CAN-01' },
      preview: { produtoId: 'p3', antes: null, depois: { ...product, extraData: null } },
    });
    const c = view(bare);
    const start = formValues(c);
    expect(start.extraData).toBeNull();
    // What ExtraDataManager writes on the first keystroke: every schema default
    // plus the typed key. Only the typed key differs from those defaults.
    const defaults = {
      ...start,
      extraData: { ...produtoExtraDataSchema.parse({}), descricao: 'X' },
    };
    expect(nextInput(c, bare.input, start, defaults)).toEqual({
      nome: 'Caneca',
      sku: 'CAN-01',
      extraData: { descricao: 'X' },
    });
  });
});

describe('a complete edit of one produto', () => {
  const child = (id: string, over: object, now: object = {}) => ({
    produtoId: id,
    antes: { nome: 'Camiseta ' + id, sku: 'CAM-' + id, ordem: 1, componentes: [], ...now },
    depois: {
      nome: 'Camiseta ' + id,
      sku: 'CAM-' + id,
      ordem: 1,
      componentes: [],
      ...now,
      ...over,
    },
  });
  const family = { ...product, filhoUnicoId: null, extraData: extra };
  const complete = (variacoes: unknown[], input: object = {}, depois: object = {}) =>
    proposal({
      tool: 'propor_edicao_produto',
      input: { produtoId: 'p1', ...input },
      preview: { produtoId: 'p1', antes: family, depois: { ...family, ...depois }, variacoes },
    });
  const marked = (p: Proposal) => marks(view(p), changes(view(p), p.input));

  it('marks the variations tab when only the variations changed', () => {
    const m = marked(complete([child('P', { gtin: '789' }), child('M', {})]));
    expect([...m.fields]).toEqual(['variacoesUid']);
    expect(m.counts.get('variacoesUid')).toBe(1);
    expect(m.hints.get('variacoesUid')).toBe('1 variação alterada: veja os valores atuais abaixo');
  });

  it('marks the kit tab alone when only the recipes changed', () => {
    const recipe = { componentes: [{ produtoId: 'c1', quantidade: 2 }] };
    const m = marked(complete([child('P', recipe), child('M', recipe)]));
    expect([...m.fields]).toEqual(['componentesKit']);
    expect(m.hints.get('componentesKit')).toBe(
      '2 composições alteradas: veja os valores atuais abaixo',
    );
  });

  it('near-miss: variations sent back unchanged mark nothing', () => {
    expect([...marked(complete([child('P', {}), child('M', {})])).fields]).toEqual([]);
  });

  it('counts a created variation, and never the hidden member of a simple produto', () => {
    const created = { produtoId: 'G', antes: null, depois: { nome: 'Camiseta G', ordem: 2 } };
    expect([...marked(complete([child('P', {}), created])).fields]).toEqual(['variacoesUid']);
    const simple = view(
      complete(
        [child('un', { gtin: '7' }, { nome: product.nome, sku: product.sku })],
        {},
        {
          filhoUnicoId: 'un',
        },
      ),
    );
    expect(simple.children).toEqual([]);
  });

  it('writes the edited fields to their own part and leaves the other parts as they were', () => {
    const parts = { fotos: { order: [1, 0] }, variacoes: { ordem: ['M', 'P'] } };
    const p = complete([], { ...parts, alteracoes: { nome: 'Nova' } }, { nome: 'Nova' });
    const v = view(p);
    const initial = formValues(v);
    expect(nextInput(v, p.input, initial, { ...initial, gtin: '789' })).toEqual({
      produtoId: 'p1',
      ...parts,
      alteracoes: { nome: 'Nova', gtin: '789' },
    });
    // The last field set back to its current value takes the whole part away.
    expect(nextInput(v, p.input, initial, { ...initial, nome: product.nome })).toEqual({
      produtoId: 'p1',
      ...parts,
    });
    const bare = complete([], parts);
    expect(
      nextInput(view(bare), bare.input, formValues(view(bare)), {
        ...formValues(view(bare)),
        gtin: '789',
      }),
    ).toEqual({ produtoId: 'p1', ...parts, alteracoes: { gtin: '789' } });
  });

  it('names a part this screen does not know, and none of the known ones', () => {
    const p = complete([], { fotos: {}, precos: [], kit: {}, futuro: 1 });
    expect(otherInputKeys(view(p), p.input)).toEqual(['futuro']);
  });
});

describe('otherInputKeys', () => {
  it('names the input keys the editor does not show', () => {
    expect(otherInputKeys(view(create), create.input)).toEqual(['futuro']);
    expect(otherInputKeys(view(edit), edit.input)).toEqual([]);
  });
});

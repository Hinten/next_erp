import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO, dimensoesDoKit, kitSchema } from '@delfrance/schemas';
import { catalogTools } from './catalog';
import { createAdminProdutoPort } from './catalogPort';
import { dimensoesNaTransacao, productFields, readFamily, readProducts } from './catalogBase';
import type { ToolContext } from './types';

type Row = Record<string, unknown>;
const ref = (path: string) => ({ path, id: path.split('/').at(-1)! });
class Collection {
  constructor(
    readonly path: string,
    readonly group = false,
  ) {}
  limitSize = Infinity;
  filters: ((data: Row) => boolean)[] = [];
  doc(id: string) {
    return ref(this.path + '/' + id);
  }
  where(key: string, op: string, value: unknown) {
    this.filters.push((data) => {
      if (op === '==') return data[key] === value;
      if (op === 'in') return Array.isArray(value) && value.includes(data[key]);
      if (op === 'array-contains') {
        const arr = data[key];
        return Array.isArray(arr) && arr.includes(value);
      }
      if (op === '>=') return String(data[key]) >= String(value);
      if (op === '<=') return String(data[key]) <= String(value);
      throw new Error('Operador não implementado');
    });
    return this;
  }
  limit(n: number) {
    this.limitSize = n;
    return this;
  }
  select() {
    return this;
  }
  orderBy() {
    return this;
  }
}

// No Firebase credentials and no success-only mocks. Reads run the actual filters, writes
// stay outside the seed until the test explicitly exercises the approval callback.
function setup(seed: Record<string, Row> = {}) {
  const snapshot = ({ path, id }: ReturnType<typeof ref>) => {
    const data = seed[path];
    const owner = path.split('/').slice(0, -2).join('/');
    return {
      id,
      exists: !!data,
      data: () => data,
      get: (key: string) => data?.[key],
      updateTime: data ? { seconds: 1, nanoseconds: 0 } : undefined,
      ref: {
        id,
        path,
        parent: {
          parent: owner
            ? { ...ref(owner), parent: { path: owner.split('/').slice(0, -1).join('/') } }
            : null,
        },
      },
    };
  };
  const writes: Record<string, Row> = {};
  function write({ path }: ReturnType<typeof ref>, data: Row) {
    writes[path] = data;
  }
  const tx = {
    get: (target: ReturnType<typeof ref> | Collection) => {
      if (!(target instanceof Collection)) return snapshot(target);
      const docs = Object.entries(seed)
        .filter(
          ([path, data]) =>
            (target.group
              ? path.split('/').at(-2) === target.path
              : path.split('/').slice(0, -1).join('/') === target.path) &&
            target.filters.every((fn) => fn(data)),
        )
        .slice(0, target.limitSize)
        .map(([path]) => snapshot(ref(path)));
      return { docs, size: docs.length, empty: !docs.length };
    },
    getAll: (...targets: ReturnType<typeof ref>[]) => targets.filter((t) => t.path).map(snapshot),
    create: write,
    update: write,
  };
  const ctx = {
    tx,
    id: 'draft',
    now: 1,
    bits: -1n,
    applying: true,
    db: {
      collection: (path: string) => new Collection(path),
      collectionGroup: (path: string) => new Collection(path, true),
    },
  } as unknown as ToolContext;
  const run = async (name: string, input: Row) => catalogTools[name]!.run(ctx, input);
  return { run, seed, writes, ctx };
}
const identity = { nome: 'Camisa', sku: 'C01' };
const prices = { varejo: { valor: 100 }, clube: { valor: 75 } };
const family = {
  'produtos/p': { ...identity, custo: 60, precos: prices, filhoUnicoId: 'u' },
  'produtos/u': { ...identity, sku: 'C01-UN', precos: prices, paiId: 'p' },
};
const group = {
  'grupoDeVariacoes/g': {
    nome: 'Tamanho',
    variacoes: [
      { id: 'p', nome: 'Pequena', codigo: '-P' },
      { id: 'm', nome: 'Média', codigo: '-M' },
    ],
  },
};
const variacoes = ['p', 'm'].map((varianteId) => ({ grupoId: 'g', varianteId }));
const list = {
  'listaDePrecos/varejo': {
    nome: 'Varejo',
    ativo: true,
    formulasCalculoPreco: [{ limiar: 1000, formula: 'C * 2' }],
  },
};

describe('adaptador Admin do produto', () => {
  it('lê famílias, flags e referências apenas pela transação e limita as subcoleções', async () => {
    const { ctx } = setup({
      ...family,
      'produtos/k': { nome: 'Kit', ehKit: true, componentesKitKeys: ['u'] },
      'produtos/p/produtoMagalu2/doc': { id: 2 },
    });
    const port = createAdminProdutoPort(ctx);
    expect(await port.getKitFlags(['k', 'k', 'u', 'ausente', ''])).toEqual([
      { id: 'k', ehKit: true },
      { id: 'u', ehKit: false },
    ]);
    expect(await port.getChildren('p')).toMatchObject([{ id: 'u' }]);
    expect(await port.getKitReferences('u', 1)).toMatchObject([{ id: 'k' }]);
    expect(await port.subcollectionHasDocs('p', 'produtoMagalu2')).toBe(true);
    await expect(port.subcollectionHasDocs('p', 'sub/doc/privado')).rejects.toThrow();
    expect(port.now()).toBe(ctx.now);
    expect(port.newId()).toBe(createAdminProdutoPort(ctx).newId());
    await expect(
      port.commit([{ type: 'update', path: 'produtos/p', data: { nome: 'fora' } }]),
    ).rejects.toThrow();
  });
  it('rejeita exclusão, operação fora do escopo e aplicação sem aprovação', async () => {
    const { ctx, writes } = setup(family);
    ctx.applying = false;
    const port = createAdminProdutoPort(ctx, { kind: 'extra', id: 'p' });
    const path = 'produtos/p/extraData/singleton';
    await expect(port.commit([{ type: 'delete', path }])).rejects.toThrow();
    await expect(
      port.commit([{ type: 'set', path: 'produtos/q/extraData/singleton', data: { marca: 'X' } }]),
    ).rejects.toThrow();
    await expect(port.commit([{ type: 'set', path, data: { publicado: true } }])).rejects.toThrow();
    await port.commit([{ type: 'set', path, data: { marca: 'X' } }]);
    expect(() => port.apply()).toThrow();
    expect(writes).toEqual({});
  });
  it('recusa kit parcial e alteração de preço disfarçada de composição', async () => {
    const { ctx, writes } = setup(family);
    const port = createAdminProdutoPort(ctx, { kind: 'kit', family: await readFamily(ctx, 'p') });
    await expect(
      port.commit([{ type: 'update', path: 'produtos/p', data: { precos: prices } }]),
    ).rejects.toThrow();
    await expect(
      port.commitKitStatus('p', [], {
        ehKit: true,
        oldEhKit: false,
        oldEhKitVirtual: false,
        ehKitVirtual: false,
      }),
    ).rejects.toThrow();
    expect(() => port.apply()).toThrow();
    expect(writes).toEqual({});
  });
});

describe('contrato das ferramentas de catálogo', () => {
  it('só admite objetos estritos, exige as permissões e publica JSON Schema', () => {
    for (const tool of Object.values(catalogTools)) {
      expect(tool.permissions & PERM.produto.read).toBe(PERM.produto.read);
      if (tool.kind === 'proposal')
        expect(tool.permissions & PERM.produto.write).toBe(PERM.produto.write);
      expect(z.toJSONSchema(tool.schema, { io: 'input' })).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
    }
    expect(catalogTools.auditar_kit!.permissions & PERM.estoque.read).toBeTruthy();
  });
  it.each(['a/b/c', '__proto__', 'constructor', '.', '..', '   '])(
    'recusa id inválido %s',
    async (produtoId) => {
      await expect(setup().run('obter_produto', { produtoId })).rejects.toThrow();
    },
  );
  it('recusa campos extras tanto na raiz quanto no complemento', async () => {
    const { run } = setup();
    await expect(run('propor_produto', { ...identity, ehKitVirtual: true })).rejects.toThrow();
    await expect(
      run('propor_produto', { ...identity, permiteVendaSemEstoque: true }),
    ).rejects.toThrow();
    await expect(
      run('propor_produto', { ...identity, extraData: { fotos: [] } }),
    ).rejects.toThrow();
    await expect(
      run('propor_alteracao_produto', { produtoId: 'p', alteracoes: { precos: prices } }),
    ).rejects.toThrow();
  });
  it('localiza pelo código exato, caminho do pai e prefixo do nome e restringe anúncios', async () => {
    const { run, ctx } = setup(family);
    for (const termo of ['C01', '/produtos/p/editar', 'Cami']) {
      expect((await run('buscar_produtos', { termo })).preview.produtos).toContainEqual(
        expect.objectContaining({ produtoId: 'p' }),
      );
    }
    const selected = await run('obter_produto', { produtoId: 'u' });
    expect(selected.preview).toMatchObject({
      produtoId: 'p',
      selecionado: 'u',
      variacoes: [{ produtoId: 'u' }],
    });
    ctx.bits = PERM.produto.read;
    await expect(run('buscar_produtos', { termo: 'MLB123456789' })).rejects.toThrow(/integrações/);
  });
  it('identifica um anúncio Mercado Livre pelo código e limita a saída aos dados públicos de catálogo', async () => {
    const { run } = setup({
      ...family,
      'produtos/p/produtoMercadoLivre/ml': { id: 'MLB123456789', segredo: 'oculto' },
    });
    const result = await run('buscar_produtos', { termo: 'MLB-123456789' });
    expect(result.preview.produtos).toMatchObject([{ produtoId: 'p' }]);
    expect(JSON.stringify(result.preview)).not.toContain('oculto');
  });
});

describe('cadastros aguardam revisão', () => {
  it('projeta e aplica pai, filho implícito e singleton sem publicar', async () => {
    const { run, writes, ctx } = setup(list);
    ctx.applying = false;
    const input = {
      ...identity,
      extraData: { marca: 'Acme' },
      listasDePrecoIds: ['varejo'],
      custo: 60,
    };
    const draft = await run('propor_produto', input);
    expect(writes).toEqual({});
    expect(draft.confirmations).toHaveLength(1);
    ctx.applying = true;
    const result = await run('propor_produto', input);
    expect(result.preview).toEqual(draft.preview);
    result.apply!();
    expect(writes['produtos/draft']).toMatchObject({
      publicado: false,
      filhoUnicoId: 'draft-un',
      precos: { varejo: { valor: 120 } },
    });
    expect(writes['produtos/draft-un']).toMatchObject({
      paiId: 'draft',
      sku: 'C01-UN',
      precos: { varejo: { valor: 120 } },
    });
    expect(writes['produtos/draft/extraData/singleton']).toMatchObject({ marca: 'Acme' });
  });
  it('recusa preço inicial sem custo verificado ou sem fórmula', async () => {
    const input = { ...identity, listasDePrecoIds: ['varejo'] };
    await expect(setup(list).run('propor_produto', input)).rejects.toThrow(/custo/);
    await expect(
      setup({ 'listaDePrecos/varejo': { nome: 'A' } }).run('propor_produto', {
        ...input,
        custo: 1,
      }),
    ).rejects.toThrow();
  });
  it.each(['C01', 'C01-UN'])('recusa colisão com SKU %s', async (sku) => {
    const { run, writes } = setup({ 'produtos/old': { nome: 'Outro', sku } });
    await expect(run('propor_produto', identity)).rejects.toThrow(/SKU/);
    expect(writes).toEqual({});
  });
  it('preserva chaves desconhecidas e valores personalizados com patches mínimos', async () => {
    const key = 'produtos/p/extraData/singleton';
    const { run, writes, seed } = setup({
      ...family,
      'produtos/u': { ...family['produtos/u'], nome: 'Meu nome' },
      [key]: { marca: 'Acme', legado: 4 },
    });
    const input = {
      produtoId: 'p',
      alteracoes: { nome: 'Novo nome', extraData: { descricao: 'Texto' } },
    };
    const plan = await run('propor_alteracao_produto', input);
    expect(writes).toEqual({});
    plan.apply!();
    expect(writes['produtos/p']).toEqual({
      nome: 'Novo nome',
      ultimaModificacao: expect.any(Number),
    });
    expect(writes['produtos/u']).toBeUndefined();
    expect(writes[key]).toEqual({ descricao: 'Texto' });
    seed[key] = { marca: 'Editada' };
    expect((await run('propor_alteracao_produto', input)).preview).not.toEqual(plan.preview);
  });
  it('não aceita uma família truncada ou com ponteiro obsoleto', async () => {
    const { run } = setup({ ...family, 'produtos/b': { nome: 'Outra', paiId: 'p' } });
    await expect(
      run('propor_alteracao_produto', { produtoId: 'p', alteracoes: { nome: 'Novo' } }),
    ).rejects.toThrow(/incompleta/);
  });
});

describe('variações', () => {
  it('cria a família completa e preserva o ponteiro só para contagem igual a um', async () => {
    for (const count of [1, 2]) {
      const { run, writes } = setup(group);
      const input = { ...identity, variacoes: variacoes.slice(0, count) };
      const sim = await run('simular_variacoes', input);
      expect(sim.preview.variacoes).toHaveLength(count);
      expect(sim.apply).toBeUndefined();
      const result = await run('propor_produto', input);
      result.apply!();
      expect(writes['produtos/draft']!.filhoUnicoId).toBe(count === 1 ? 'draft-v1' : null);
      expect(writes['produtos/draft-v1']).toMatchObject({ paiId: 'draft', sku: 'C01-P' });
      expect(Object.keys(writes)).toHaveLength(count + 1);
    }
  });
  it('exige a escolha explícita da unidade a promover e conserva o ID', async () => {
    const { run, writes } = setup({ ...group, ...family });
    await expect(run('propor_variacoes', { produtoId: 'p', variacoes })).rejects.toThrow(
      /reaproveitar/,
    );
    const result = await run('propor_variacoes', {
      produtoId: 'p',
      variacoes,
      reaproveitarEmSku: 'C01-M',
    });
    result.apply!();
    expect(writes['produtos/u']).toMatchObject({ sku: 'C01-M', gtin: null });
    expect(writes['produtos/p']!.filhoUnicoId).toBeNull();
    const linked = setup({
      ...group,
      ...family,
      'produtos/u/variacaoMercadoLivre/v': { id: '123' },
    });
    await expect(
      linked.run('propor_variacoes', { produtoId: 'p', variacoes, reaproveitarEmSku: 'C01-M' }),
    ).rejects.toThrow(/vinculada/);
  });
  it('valida existência e unicidade e limita a matriz antes do produto cartesiano', async () => {
    const options = Array.from({ length: 8 }, (_, i) => ({
      id: 'o' + i,
      nome: String(i),
      codigo: String(i),
    }));
    const input = ['a', 'b'].flatMap((grupoId) =>
      options.map((o) => ({ grupoId, varianteId: o.id })),
    );
    const { run } = setup(
      Object.fromEntries(
        ['a', 'b'].map((id) => ['grupoDeVariacoes/' + id, { nome: id, variacoes: options }]),
      ),
    );
    for (const selected of [input, [input[0], input[0]], [{ grupoId: 'a', varianteId: 'sem' }]]) {
      await expect(run('propor_produto', { ...identity, variacoes: selected })).rejects.toThrow(
        /50 combinações/,
      );
    }
  });
});

describe('kit', () => {
  const component = {
    'produtos/a': { nome: 'A', sku: 'A', custo: 5, filhoUnicoId: 'b' },
    'produtos/b': { nome: 'B', sku: 'A-UN', paiId: 'a', pesoBrutoKg: 0.2 },
  };
  const componentes = [{ produtoId: 'a', quantidade: 2 }];
  it('gera kit com variações e cruza as receitas com os tamanhos de cada componente', async () => {
    const seed = {
      ...group,
      'produtos/a': { nome: 'A', custo: 5 },
      'produtos/b': {
        nome: 'Pequena',
        paiId: 'a',
        variacoesUid: ['documents/grupoDeVariacoes/g/variacoes/p'],
      },
      'produtos/c': {
        nome: 'Média',
        paiId: 'a',
        variacoesUid: ['documents/grupoDeVariacoes/g/variacoes/m'],
      },
    };
    const { run, writes } = setup(seed);
    const result = await run('propor_produto', { ...identity, variacoes, componentes });
    result.apply!();
    expect(writes['produtos/draft-v1']).toMatchObject({
      ehKit: true,
      custo: 10,
      componentesKitKeys: ['b'],
    });
    expect(writes['produtos/draft-v2']).toMatchObject({
      ehKit: true,
      custo: 10,
      componentesKitKeys: ['c'],
    });
    const review = setup({ ...seed, ...writes });
    await expect(
      review.run('propor_kit', {
        produtoId: 'draft',
        componentes,
        variacoes: ['draft-v1', 'draft-v2'].map((produtoId) => ({
          produtoId,
          componentes: [{ produtoId: 'b', quantidade: 2 }],
        })),
      }),
    ).rejects.toThrow(/receita/);
  });
  it('resolve a unidade física e calcula custo pelo pai, com espelho no membro implícito', async () => {
    const { run, writes } = setup({ ...family, ...component });
    const result = await run('propor_kit', { produtoId: 'p', componentes });
    expect(writes).toEqual({});
    result.apply!();
    for (const id of ['p', 'u'])
      expect(writes['produtos/' + id]).toMatchObject({
        ehKit: true,
        custo: 10,
        componentesKit: { b: { quantidade: 2 } },
        componentesKitKeys: ['b'],
      });
  });
  it('impede composição ausente, repetida, circular e kit de kit', async () => {
    const { run } = setup({ ...family, ...component, 'produtos/k': { nome: 'K', ehKit: true } });
    for (const recipe of [
      [...componentes, ...componentes],
      ...['p', 'u', 'k', 'inexistente'].map((produtoId) => [{ produtoId, quantidade: 1 }]),
    ]) {
      await expect(run('propor_kit', { produtoId: 'p', componentes: recipe })).rejects.toThrow();
    }
  });
  describe('#2358: peso e dimensões do kit calculados pelos componentes', () => {
    const medidas = {
      pesoBrutoKg: 0.2,
      pesoLiquidoKg: 0.15,
      alturaCm: 10,
      larguraCm: 20,
      profundidadeCm: 30,
    };
    // A stored copy nothing maintains any more — every preview must ignore it.
    const errado = {
      pesoBrutoKg: 99,
      pesoLiquidoKg: 99,
      alturaCm: 99,
      larguraCm: 99,
      profundidadeCm: 99,
    };
    const comMedidas = { ...component, 'produtos/b': { ...component['produtos/b'], ...medidas } };
    const kitDe = (quantidade: number) => ({
      ehKit: true,
      componentesKit: { b: { quantidade } },
      componentesKitKeys: ['b'],
      custo: 5 * quantidade,
      ...errado,
    });
    const esperado = (quantidade: number) =>
      dimensoesDoKit({ b: kitSchema.parse({ quantidade }) }, { b: { ...medidas, paiId: 'a' } });
    const cinco = (d: Record<string, unknown>) => ({
      pesoBrutoKg: d.pesoBrutoKg,
      pesoLiquidoKg: d.pesoLiquidoKg,
      alturaCm: d.alturaCm,
      larguraCm: d.larguraCm,
      profundidadeCm: d.profundidadeCm,
    });

    it('um kit com peso e caixa ERRADOS salvos mostra os valores calculados; um produto comum, os salvos', async () => {
      const { ctx } = setup({
        ...comMedidas,
        'produtos/k': { nome: 'Kit', sku: 'K', ...kitDe(2) },
        // Near miss: the same stored numbers on a plain produto are its real values.
        'produtos/n': { nome: 'Comum', sku: 'N', ...errado },
      });
      const itens = [...(await readProducts(ctx, ['k', 'n'])).values()];
      const dimensoes = await dimensoesNaTransacao(ctx, itens);
      const [kit, comum] = itens.map((i) => productFields(i.data, dimensoes.get(i.id)));
      expect(esperado(2).pesoBrutoKg).toBeCloseTo(0.4);
      expect(esperado(2).alturaCm).not.toBeNull();
      expect(kit).toMatchObject({ ...esperado(2), dimensoesDoKit: { situacao: 'calculadas' } });
      expect(comum).toMatchObject(errado);
      expect(comum).not.toHaveProperty('dimensoesDoKit');
    });

    it('sem o cálculo, um kit mostra null e nunca a cópia salva; um componente ausente é recusado', async () => {
      const { ctx } = setup({
        ...comMedidas,
        'produtos/k': { nome: 'Kit', sku: 'K', ...kitDe(2) },
        'produtos/x': {
          nome: 'Kit inválido',
          sku: 'X',
          ...kitDe(1),
          componentesKit: { 'a/b': { quantidade: 1 } },
        },
      });
      const itens = await readProducts(ctx, ['k', 'x']);
      const naoCalculado = productFields(itens.get('k')!.data);
      expect(Object.values(cinco(naoCalculado))).toEqual([null, null, null, null, null]);
      expect(naoCalculado.dimensoesDoKit).toEqual({ situacao: 'naoCalculadas' });
      const dimensoes = await dimensoesNaTransacao(ctx, [itens.get('x')!]);
      expect(productFields(itens.get('x')!.data, dimensoes.get('x'))).toMatchObject({
        pesoBrutoKg: null,
        dimensoesDoKit: { situacao: 'recusadas', motivo: 'naoCarregado', produtoIds: ['a/b'] },
      });
    });

    it('propor_kit mostra antes e depois calculados pela receita de cada versão', async () => {
      const { run } = setup({
        ...comMedidas,
        'produtos/p': { ...family['produtos/p'], ...kitDe(1) },
        'produtos/u': { ...family['produtos/u'], ...kitDe(1) },
      });
      const { preview } = await run('propor_kit', { produtoId: 'p', componentes });
      expect(preview.antes).toMatchObject(esperado(1));
      expect(preview.depois).toMatchObject(esperado(2));
      expect(JSON.stringify(preview)).not.toMatch(/:99[,}]/);
    });

    // Counts the kit reader's own reads: the field-masked `getAll` waves of
    // `dimensoesNaTransacao` (`readProducts` reads whole documents, unmasked).
    const contarLeituras = (ctx: ToolContext) => {
      const tx = ctx.tx as unknown as { getAll: (...args: unknown[]) => unknown };
      const original = tx.getAll.bind(tx);
      const contagem = { chamadas: 0 };
      tx.getAll = (...args: unknown[]) => {
        if (args.some((a) => typeof a === 'object' && a !== null && 'fieldMask' in a))
          contagem.chamadas += 1;
        return original(...args);
      };
      return contagem;
    };
    const kitFamilia = (quantidade: number) => ({
      ...comMedidas,
      'produtos/p': { ...family['produtos/p'], ...kitDe(quantidade) },
      'produtos/u': { ...family['produtos/u'], ...kitDe(quantidade) },
    });

    it('obter_produto mostra o peso e a caixa CALCULADOS de um kit que salvou valores errados', async () => {
      const { run, ctx } = setup(kitFamilia(2));
      const leituras = contarLeituras(ctx);
      const { preview } = await run('obter_produto', { produtoId: 'u' });
      expect(preview).toMatchObject({
        ...esperado(2),
        dimensoesDoKit: { situacao: 'calculadas' },
      });
      expect(preview.variacoes).toEqual([
        expect.objectContaining({ produtoId: 'u', ...esperado(2) }),
      ]);
      expect(JSON.stringify(preview)).not.toMatch(/:99[,}]/);
      // The component and its parent, in waves; never the kit's stored copy.
      expect(leituras.chamadas).toBeGreaterThan(0);
    });

    it('obter_produto de uma família sem kit mostra os valores salvos e não lê nada a mais', async () => {
      const { run, ctx } = setup({
        'produtos/p': { ...family['produtos/p'], ...errado },
        // Near miss: a child with no weight of its own needs its parent — a root already.
        'produtos/u': family['produtos/u'],
      });
      const leituras = contarLeituras(ctx);
      const { preview } = await run('obter_produto', { produtoId: 'p' });
      expect(preview).toMatchObject(errado);
      expect(preview).not.toHaveProperty('dimensoesDoKit');
      expect(preview.variacoes).toEqual([
        expect.objectContaining({ produtoId: 'u', pesoBrutoKg: null, alturaCm: null }),
      ]);
      expect(leituras.chamadas).toBe(0);
    });

    it('propor_produto mostra o kit novo e o membro único calculados pela receita', async () => {
      const { run } = setup(comMedidas);
      const { preview } = await run('propor_produto', { ...identity, componentes });
      expect(preview.depois).toMatchObject({
        ...esperado(2),
        dimensoesDoKit: { situacao: 'calculadas' },
      });
      expect(preview.variacoes).toEqual([
        expect.objectContaining({ antes: null, depois: expect.objectContaining(esperado(2)) }),
      ]);
    });

    it('propor_alteracao_produto e propor_alteracao_variacoes mostram o kit calculado, nunca a cópia salva', async () => {
      const produto = setup(kitFamilia(1));
      const leituras = contarLeituras(produto.ctx);
      const { preview } = await produto.run('propor_alteracao_produto', {
        produtoId: 'p',
        alteracoes: { nome: 'Kit novo' },
      });
      expect(preview.antes).toMatchObject(esperado(1));
      expect(preview.depois).toMatchObject({ ...esperado(1), nome: 'Kit novo' });
      expect(preview.variacoes).toEqual([
        expect.objectContaining({
          antes: expect.objectContaining(esperado(1)),
          depois: expect.objectContaining(esperado(1)),
        }),
      ]);
      expect(JSON.stringify(preview)).not.toMatch(/:99[,}]/);
      // `loadComponents` already read the component and its parent: both sides
      // are computed from those reads, with none of their own.
      expect(leituras.chamadas).toBe(0);

      const variacoesDoKit = setup({
        ...kitFamilia(1),
        'produtos/p': { ...kitFamilia(1)['produtos/p'], filhoUnicoId: null },
        'produtos/v': { ...kitFamilia(1)['produtos/u'], sku: 'C01-V', ordem: 1 },
      });
      const alteracao = await variacoesDoKit.run('propor_alteracao_variacoes', {
        produtoId: 'p',
        variacoes: [{ produtoId: 'u', nome: 'Kit P' }],
      });
      expect(alteracao.preview.variacoes).toEqual([
        expect.objectContaining({
          produtoId: 'u',
          antes: expect.objectContaining(esperado(1)),
          depois: expect.objectContaining({ ...esperado(1), nome: 'Kit P' }),
        }),
      ]);
    });
  });

  it('audita disponibilidade pela reserva e pela unidade da composição sem alterar estoque', async () => {
    const kit = {
      ehKit: true,
      componentesKit: { b: { quantidade: 2 } },
      componentesKitKeys: ['b'],
      custo: 10,
    };
    const { run, writes } = setup({
      ...component,
      'produtos/p': { ...family['produtos/p'], ...kit },
      'produtos/u': { ...family['produtos/u'], ...kit },
      'depositos/d': { nome: 'Principal' },
      'produtos/b/estoques/est-b-d': {
        depositoOuterRef: 'depositos/d',
        quantidade: 9,
        quantidadeReservada: 2,
      },
    });
    const result = await run('auditar_kit', { produtoId: 'p', depositoId: 'd' });
    expect(result.preview.kits).toContainEqual(
      expect.objectContaining({
        produtoId: 'p',
        custoCalculado: 10,
        disponivelPorComponentes: 3.5,
        kitsInteiros: 3,
      }),
    );
    expect(result.apply).toBeUndefined();
    expect(writes).toEqual({});
  });
});

describe('preços', () => {
  const input = {
    produtoIds: ['p'],
    listaId: 'varejo',
    regra: { tipo: 'percentual', percentual: 20 },
  };
  it('simula a mesma conta e grava somente a tabela completa do pai após aprovação', async () => {
    const { run, writes } = setup({ ...family, ...list });
    const sim = await run('simular_precos', input);
    const draft = await run('propor_precos', input);
    expect(sim.apply).toBeUndefined();
    expect(draft.preview).toEqual(sim.preview);
    expect(draft.confirmations).toHaveLength(0);
    expect(writes).toEqual({});
    draft.apply!();
    expect(writes['produtos/p']!.precos).toEqual({ ...prices, varejo: { valor: 120 } });
    expect(writes['produtos/u']).toBeUndefined();
    const more = await run('propor_precos', {
      ...input,
      regra: { tipo: 'acrescimo', reais: 20.01 },
    });
    expect(more.confirmations).toHaveLength(1);
  });
  it('bloqueia reduções, preço inalterado e divergência em qualquer outra tabela do filho', async () => {
    const { run, seed } = setup({ ...family, ...list });
    for (const novoPreco of [99, 100]) {
      const result = await run('propor_precos', {
        ...input,
        regra: { tipo: 'valorFixo', novoPreco },
      });
      expect(result.apply).toBeUndefined();
      expect(result.blocked).toHaveLength(1);
    }
    seed['produtos/u'] = { ...family['produtos/u'], precos: { ...prices, clube: { valor: 85 } } };
    expect((await run('propor_precos', input)).apply).toBeUndefined();
  });
  it('barra inclusive o risco de redução em lista promocional da Loja Integrada', async () => {
    const { run } = setup({
      ...family,
      ...list,
      'produtos/p': { ...family['produtos/p'], integracoesComProduto: ['li'] },
      'integracao/li': {
        tipo: INTEGRACAO_TIPO.lojaIntegrada,
        tabelaNormalOuterRef: 'documents/listaDePrecos/site',
        tabelaPromocionalOuterRef: 'listaDePrecos/varejo',
      },
    });
    const result = await run('propor_precos', input);
    expect(result.apply).toBeUndefined();
    expect(result.blocked?.[0]).toMatch(/Loja Integrada/);
  });
  it('detecta o risco no filho mesmo sem âncora no pai ou com vínculo legado sem âncora', async () => {
    const cases: Record<string, Row>[] = [
      {
        'produtos/u': { ...family['produtos/u'], integracoesComProduto: ['li'] },
        'integracao/li': { tipo: INTEGRACAO_TIPO.lojaIntegrada },
      },
      { 'produtos/u/produtolojaintegrada/legado': { id: 123 } },
    ];
    for (const links of cases) {
      const { run } = setup({ ...family, ...list, ...links });
      const result = await run('propor_precos', input);
      expect(result.apply).toBeUndefined();
      expect(result.blocked?.[0]).toMatch(/Loja Integrada/);
    }
  });
  it('recusa listas inativas e lotes sem seleção explícita de até 50 pais', async () => {
    const { run } = setup({ ...family, 'listaDePrecos/varejo': { nome: 'Inativa', ativo: false } });
    await expect(run('propor_precos', input)).rejects.toThrow(/inativa/);
    for (const produtoIds of [[], ['p', 'p'], Array.from({ length: 51 }, (_, i) => String(i))])
      await expect(run('propor_precos', { ...input, produtoIds })).rejects.toThrow();
  });
});

const many = {
  'produtos/p': { nome: 'Camisa', sku: 'C01', custo: 60 },
  'produtos/a': { nome: 'Camisa P', sku: 'C01-P', paiId: 'p', ordem: 0 },
  'produtos/b': { nome: 'Camisa M', sku: 'C01-M', paiId: 'p', ordem: 1 },
};
describe('cobertura da tela de produto', () => {
  it('lista fotos, vídeos e anexos do pai com os índices das ferramentas', async () => {
    const { run } = setup({
      ...family,
      'produtos/p': {
        ...family['produtos/p'],
        fotos: [
          { arquivoOuterRef: 'documents/arquivos/f0', variantePath: null },
          { arquivoOuterRef: 'documents/arquivos/f1', variantePath: 'g/m' },
        ],
        videos: [{ arquivoOuterRef: 'documents/arquivos/v0', nomeArquivo: 'giro.mp4' }],
        anexos: [{ arquivoOuterRef: 'documents/arquivos/a0' }],
      },
    });
    const { preview } = await run('obter_produto', { produtoId: 'p' });
    expect(preview).toMatchObject({
      fotos: [
        { indice: 0, arquivoId: 'f0', variacao: null },
        { indice: 1, arquivoId: 'f1', variacao: 'g/m' },
      ],
      videos: [{ indice: 0, arquivoId: 'v0', nomeArquivo: 'giro.mp4', usarMercadoLivre: false }],
      anexos: [{ indice: 0, arquivoId: 'a0' }],
    });
  });
  it('exige confirmação para publicar e para mudar a propagação de preços', async () => {
    const { run } = setup(family);
    const result = await run('propor_alteracao_produto', {
      produtoId: 'p',
      alteracoes: { publicado: true, propagatePriceToChildren: false },
    });
    expect(result.preview.depois).toMatchObject({
      publicado: true,
      propagatePriceToChildren: false,
    });
    expect(result.confirmations).toHaveLength(2);
    expect(result.confirmations?.[0]).toMatch(/publicação/);
    const plain = await setup().run('propor_produto', identity);
    expect(plain.preview.depois).toMatchObject({ publicado: false });
    expect(plain.confirmations).toEqual([]);
  });
  it('mescla os campos do Google Merchant sem apagar os vizinhos', async () => {
    const { run, writes } = setup({
      ...family,
      'produtos/p/extraData/singleton': {
        marca: 'Acme',
        googleMerchantData: { title: 'Camisa Acme', gender: 'male' },
      },
    });
    const result = await run('propor_alteracao_produto', {
      produtoId: 'p',
      alteracoes: { extraData: { googleMerchantData: { gender: 'unisex' } } },
    });
    expect(result.preview.depois).toMatchObject({
      extraData: { marca: 'Acme', googleMerchantData: { title: 'Camisa Acme', gender: 'unisex' } },
    });
    result.apply!();
    expect(writes['produtos/p/extraData/singleton']).toMatchObject({
      googleMerchantData: { title: 'Camisa Acme', gender: 'unisex' },
    });
  });
  it('renomeia e reordena variações existentes sem criar ou remover', async () => {
    const { run, writes } = setup(many);
    const result = await run('propor_alteracao_variacoes', {
      produtoId: 'p',
      variacoes: [{ produtoId: 'a', nome: 'Camisa Pequena', gtin: '7891234567895' }],
      ordem: ['b', 'a'],
    });
    expect(result.preview.variacoes).toEqual([
      expect.objectContaining({ produtoId: 'a', depois: expect.objectContaining({ ordem: 1 }) }),
      expect.objectContaining({ produtoId: 'b', depois: expect.objectContaining({ ordem: 0 }) }),
    ]);
    result.apply!();
    expect(writes['produtos/a']).toMatchObject({ nome: 'Camisa Pequena', ordem: 1 });
    expect(writes['produtos/a']).not.toHaveProperty('sku');
    expect(writes['produtos/b']).toMatchObject({ ordem: 0 });
    expect(Object.keys(writes).sort()).toEqual(['produtos/a', 'produtos/b']);
  });
  it('recusa variação de outra família, SKU repetido, ordem parcial e família de um', async () => {
    const { run } = setup({ ...many, 'produtos/x': { nome: 'Outro', sku: 'X01' } });
    await expect(
      run('propor_alteracao_variacoes', {
        produtoId: 'p',
        variacoes: [{ produtoId: 'x', nome: 'Y' }],
      }),
    ).rejects.toThrow(/fora desta família/);
    await expect(
      run('propor_alteracao_variacoes', {
        produtoId: 'p',
        variacoes: [{ produtoId: 'a', sku: 'X01' }],
      }),
    ).rejects.toThrow(/SKU X01/);
    await expect(
      run('propor_alteracao_variacoes', {
        produtoId: 'p',
        variacoes: [{ produtoId: 'a', sku: 'C01-M' }],
      }),
    ).rejects.toThrow(/repete/);
    await expect(
      run('propor_alteracao_variacoes', { produtoId: 'p', ordem: ['a'] }),
    ).rejects.toThrow(/cada variação/);
    const single = setup(family);
    await expect(
      single.run('propor_alteracao_variacoes', {
        produtoId: 'p',
        variacoes: [{ produtoId: 'u', nome: 'Z' }],
      }),
    ).rejects.toThrow(/não tem variações/);
  });
});

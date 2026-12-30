import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  INTEGRACAO_TIPO,
  MCP_PRODUTO_CAMPOS,
  MCP_PRODUTO_CAMPOS_EXTRA,
  MCP_PRODUTO_CAMPOS_MERCHANT,
  candidatoSku,
  dimensoesDoKit,
  kitSchema,
  productAnexoPath,
  productArquivoId,
  productOriginalPath,
  productVideoPath,
} from '@delfrance/schemas';
import { mlStrictChart } from '@delfrance/schemas/mercado-livre';
import { catalogTools } from './catalog';
import { sorteioDaProposta } from './catalogSku';
import { createAdminProdutoPort } from './catalogPort';
import { dimensoesNaTransacao, productFields, readFamily, readProducts } from './catalogBase';
import { editedGuide } from './mlCharts';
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
/** Real measures, so a new product draws no default weight or box (and no warning). */
const medidas = {
  pesoBrutoKg: 0.3,
  pesoLiquidoKg: 0.25,
  alturaCm: 3,
  larguraCm: 20,
  profundidadeCm: 25,
};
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
  // #2358: a kit's weight and box are computed wherever they are used, so the
  // kit scope has nothing to write there. The near-miss is the same recipe
  // patch without them, which stages.
  it('recusa gravar peso ou caixa num kit; a mesma composição sem eles é aceita', async () => {
    const { ctx } = setup({ ...family, 'produtos/b': { nome: 'B', sku: 'B' } });
    const receita = {
      ehKit: true,
      componentesKit: { b: { quantidade: 1, limitarEstoque: true, timestamp: null } },
      componentesKitKeys: ['b'],
    };
    for (const campo of [
      'pesoBrutoKg',
      'pesoLiquidoKg',
      'alturaCm',
      'larguraCm',
      'profundidadeCm',
    ]) {
      const port = createAdminProdutoPort(ctx, { kind: 'kit', family: await readFamily(ctx, 'p') });
      await expect(
        port.commit([{ type: 'update', path: 'produtos/p', data: { ...receita, [campo]: 1 } }]),
      ).rejects.toThrow();
    }
    const port = createAdminProdutoPort(ctx, { kind: 'kit', family: await readFamily(ctx, 'p') });
    await expect(
      port.commit([{ type: 'update', path: 'produtos/p', data: receita }]),
    ).resolves.toBeUndefined();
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
  it('aceita exatamente os campos que a tela de revisão sabe editar', () => {
    type Json = { properties?: Record<string, Json>; anyOf?: Json[] };
    const props = (node: Json | undefined): string[] =>
      Object.keys(node?.properties ?? node?.anyOf?.find((n) => n.properties)?.properties ?? {});
    const edit = z.toJSONSchema(catalogTools.propor_alteracao_produto!.schema, {
      io: 'input',
    }) as Json;
    const alteracoes = edit.properties!.alteracoes!;
    expect(props(alteracoes).sort()).toEqual([...MCP_PRODUTO_CAMPOS, 'extraData'].sort());
    const extra = alteracoes.properties!.extraData!;
    expect(props(extra).sort()).toEqual([...MCP_PRODUTO_CAMPOS_EXTRA].sort());
    expect(props(extra.properties!.googleMerchantData).sort()).toEqual(
      [...MCP_PRODUTO_CAMPOS_MERCHANT].sort(),
    );
    // A new product takes the same fields plus its own structural keys.
    const novo = props(
      z.toJSONSchema(catalogTools.propor_produto!.schema, { io: 'input' }) as Json,
    );
    expect(novo).toEqual(expect.arrayContaining([...MCP_PRODUTO_CAMPOS, 'extraData']));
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
  describe('anúncios Shopee e Amazon', () => {
    /** Record which collection groups a search reads, on top of the real filters. */
    function setupGrupos(seed: Record<string, Row>) {
      const env = setup(seed);
      const grupos: string[] = [];
      const db = env.ctx.db as unknown as { collectionGroup: (path: string) => Collection };
      const original = db.collectionGroup;
      db.collectionGroup = (path: string) => {
        grupos.push(path);
        return original(path);
      };
      return { ...env, grupos };
    }
    const shopee = {
      ...family,
      'produtos/p/prodshopee/s': { item_id: 22334455667, segredo: 'oculto' },
    };

    it('acha o produto pelo item_id Shopee, que é NÚMERO', async () => {
      const { run, grupos } = setupGrupos(shopee);
      const result = await run('buscar_produtos', { termo: '22334455667' });
      expect(result.preview).toMatchObject({ etapa: 'links', produtos: [{ produtoId: 'p' }] });
      expect(grupos).toContain('prodshopee');
      expect(JSON.stringify(result.preview)).not.toContain('oculto');
    });

    it('não acha um item_id gravado como TEXTO (quase-acerto numérico vs string)', async () => {
      const { run } = setupGrupos({
        ...family,
        'produtos/p/prodshopee/s': { item_id: '22334455667' },
      });
      const result = await run('buscar_produtos', { termo: '22334455667' });
      expect(result.preview.produtos).toEqual([]);
    });

    it('acha o produto pelo ASIN, em qualquer caixa e com #', async () => {
      const { run, grupos } = setupGrupos({
        ...family,
        'produtos/p/prodAmazon/a': { asin: 'B0ABC12345', sku: 'C01-AMZ' },
      });
      for (const termo of ['B0ABC12345', '#b0abc12345']) {
        const result = await run('buscar_produtos', { termo });
        expect(result.preview).toMatchObject({ etapa: 'links', produtos: [{ produtoId: 'p' }] });
      }
      expect(grupos).toContain('prodAmazon');
    });

    it('um ASIN vinculado a uma variação devolve o filho, com o paiId do anchor', async () => {
      const { run } = setupGrupos({
        ...family,
        'produtos/u/prodAmazon/a': { asin: 'B0ABC12345' },
      });
      const result = await run('buscar_produtos', { termo: 'B0ABC12345', modo: 'anuncio' });
      expect(result.preview).toMatchObject({
        etapa: 'anuncio',
        produtos: [{ produtoId: 'u', paiId: 'p' }],
      });
    });

    it('um termo MLB… ou um SKU comum não consulta Shopee nem Amazon', async () => {
      for (const termo of ['MLB-123456789', 'C01-XYZ']) {
        const { run, grupos } = setupGrupos(shopee);
        await run('buscar_produtos', { termo });
        expect(grupos).not.toContain('prodshopee');
        expect(grupos).not.toContain('prodAmazon');
        // The ML lookup itself still runs, so an empty list above is not vacuous.
        expect(grupos).toContain('produtoMercadoLivre');
      }
    });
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

describe('mídia do produto novo', () => {
  // Synthetic staged uploads: hashes and metadata only, no real files.
  const foto = '0b7a3c4e-5d6f-4a1b-8c2d-3e4f5a6b7c8d';
  const foto2 = '1c8b4d5f-6e7a-4b2c-9d3e-4f5a6b7c8d9e';
  const pdf = '2d9c5e6a-7f8b-4c3d-8e4f-5a6b7c8d9e0f';
  const clip = '3e0d6f7b-8a9c-4d4e-9f5a-6b7c8d9e0f1a';
  const hash = (c: string) => c.repeat(128);
  const live = { uid: 'agente', expiresAt: Date.now() + 86400000 };
  const uploads = {
    ['mcpUploads/' + foto]: { ...live, hash: hash('a'), count: 1 },
    ['mcpUploads/' + foto2]: { ...live, hash: hash('b'), count: 1 },
    ['mcpUploads/' + pdf]: {
      ...live,
      kind: 'media',
      tipo: 'anexo',
      hash: hash('c'),
      size: 10,
      contentType: 'application/pdf',
      ext: 'pdf',
      nome: 'ficha.pdf',
    },
    ['mcpUploads/' + clip]: {
      ...live,
      kind: 'media',
      tipo: 'video',
      hash: hash('d'),
      size: 20,
      contentType: 'video/mp4',
      ext: 'mp4',
      nome: 'giro.mp4',
    },
  };
  const anchor = (path: string) => ({
    filepath: path.slice(0, path.lastIndexOf('/')),
    filename: path.slice(path.lastIndexOf('/') + 1),
    url: 'https://storage.test/' + path,
  });
  // What the approval's promotion leaves behind before the final transaction.
  const promoted = {
    ['arquivos/' + productArquivoId('draft', hash('a'))]: anchor(
      productOriginalPath('draft', hash('a'), 'jpg'),
    ),
    ['arquivos/' + productArquivoId('draft', hash('c'))]: anchor(
      productAnexoPath('draft', hash('c'), 'pdf'),
    ),
    ['arquivos/' + productArquivoId('draft', hash('d'))]: anchor(
      productVideoPath('draft', hash('d'), 'mp4'),
    ),
  };
  function media(seed: Record<string, Row> = {}) {
    const harness = setup({ ...uploads, ...seed });
    Object.assign(harness.ctx, { uid: 'agente', applying: false });
    return harness;
  }
  const all = {
    ...identity,
    ...medidas,
    fotos: [{ uploadId: foto }],
    videos: [{ uploadId: clip }],
    anexos: [{ uploadId: pdf }],
  };

  it('mostra fotos, vídeos e anexos na prévia e grava tudo só no pai, depois da promoção', async () => {
    const { run, writes, ctx, seed } = media();
    const draft = await run('propor_produto', all);
    const ref = 'documents/arquivos/' + productArquivoId('draft', hash('a'));
    expect(draft.preview).toMatchObject({
      fotos: {
        before: [],
        removidas: [],
        after: [{ arquivoOuterRef: ref, variantePath: null }],
        fotosNovas: [{ uploadId: foto, arquivoOuterRef: ref, variantePath: null }],
      },
      videos: [{ uploadId: clip, nome: 'giro.mp4', tipo: 'video/mp4' }],
      anexos: [{ uploadId: pdf, nome: 'ficha.pdf', tipo: 'application/pdf' }],
    });
    expect(draft.warnings).toEqual([expect.stringMatching(/aba Vídeos/)]);
    ctx.applying = true;
    // Approval refuses to attach before the promotion landed the bytes.
    await expect(run('propor_produto', all)).rejects.toThrow(/envio incompleto/);
    Object.assign(seed, promoted);
    const approved = await run('propor_produto', all);
    expect(approved.preview).toEqual(draft.preview);
    approved.apply!();
    expect(writes['produtos/draft']).toMatchObject({
      fotos: [{ arquivoOuterRef: ref, variantePath: null }],
      fotosArquivosIds: expect.arrayContaining([productArquivoId('draft', hash('a'))]),
      videos: [{ nomeArquivo: 'giro.mp4', dataCadastro: 1, usarMercadoLivre: false }],
      anexos: [{ arquivoOuterRef: 'documents/arquivos/' + productArquivoId('draft', hash('c')) }],
    });
    expect(writes['produtos/draft-un']?.fotos ?? []).toEqual([]);
    expect(writes['produtos/draft-un']?.anexos ?? []).toEqual([]);
  });

  it('liga a foto a uma opção enviada em variacoes e recusa opção de fora', async () => {
    const { run } = media(group);
    const result = await run('propor_produto', {
      ...identity,
      variacoes,
      fotos: [{ uploadId: foto }, { uploadId: foto2, variacao: { grupoId: 'g', varianteId: 'm' } }],
    });
    expect(result.preview.fotos).toMatchObject({
      after: [
        { variantePath: null, grupoDeVariacoesOuterRef: null },
        {
          variantePath: 'documents/grupoDeVariacoes/g/variacoes/m',
          grupoDeVariacoesOuterRef: 'documents/grupoDeVariacoes/g',
        },
      ],
    });
    const outside = { uploadId: foto, variacao: { grupoId: 'g', varianteId: 'x' } };
    await expect(
      run('propor_produto', { ...identity, variacoes, fotos: [outside] }),
    ).rejects.toThrow(/variacoes desta proposta/);
    await expect(
      run('propor_produto', { ...identity, fotos: [{ ...outside, variacao: variacoes[0] }] }),
    ).rejects.toThrow(/variacoes desta proposta/);
  });

  it('recusa envio ausente, alheio, expirado, do tipo errado ou repetido', async () => {
    const missing = '4f1e7a8c-9b0d-4e5f-8a6b-7c8d9e0f1a2b';
    const cases: [Row, RegExp][] = [
      [{ fotos: [{ uploadId: missing }] }, /expirada/],
      [{ fotos: [{ uploadId: pdf }] }, /organizar_midia/],
      [{ anexos: [{ uploadId: foto }] }, /não é um anexo/],
      [{ videos: [{ uploadId: pdf }] }, /não é um vídeo/],
      [{ fotos: [{ uploadId: foto }, { uploadId: foto }] }, /repetida/],
      [{ anexos: [{ uploadId: pdf }, { uploadId: pdf }] }, /repetido/],
    ];
    for (const [extra, error] of cases)
      await expect(media().run('propor_produto', { ...identity, ...extra })).rejects.toThrow(error);
    for (const change of [{ uid: 'outro' }, { expiresAt: 1 }]) {
      const { run } = media({
        ['mcpUploads/' + foto]: { ...uploads['mcpUploads/' + foto], ...change },
      });
      await expect(
        run('propor_produto', { ...identity, fotos: [{ uploadId: foto }] }),
      ).rejects.toThrow(/expirada/);
    }
    // An arquivo at the same content address under another owner is never attached.
    const { run } = media({
      ['arquivos/' + productArquivoId('draft', hash('a'))]: anchor(
        'produtos/outro/originals/x.jpg',
      ),
    });
    await expect(
      run('propor_produto', { ...identity, fotos: [{ uploadId: foto }] }),
    ).rejects.toThrow(/outro cadastro/);
  });

  it('exige acesso a arquivos só quando a proposta traz mídia', async () => {
    const { run, ctx } = media();
    ctx.bits = PERM.produto.read | PERM.produto.write;
    await expect(
      run('propor_produto', { ...identity, anexos: [{ uploadId: pdf }] }),
    ).rejects.toThrow(/acesso de escrita a arquivos/);
    const plain = await run('propor_produto', identity);
    expect(plain.preview).not.toHaveProperty('fotos');
  });
});

describe('SKU gerado pelo ERP', () => {
  const nome = { nome: 'Camisa', ...medidas };
  // The candidates `propor_produto` draws for the proposal id used by setup().
  function candidatos(id = 'draft') {
    const sortear = sorteioDaProposta(id);
    return Array.from({ length: 3 }, () => candidatoSku(sortear()));
  }

  it('sorteioDaProposta repete a sequência para o mesmo id e varia entre ids', () => {
    const a = sorteioDaProposta('x');
    const b = sorteioDaProposta('x');
    const values = Array.from({ length: 20 }, () => a());
    expect(Array.from({ length: 20 }, () => b())).toEqual(values);
    for (const v of values) expect(v >= 0 && v < 1).toBe(true);
    expect(new Set(values).size).toBe(20);
    expect(sorteioDaProposta('y')()).not.toBe(values[0]);
  });

  it('gera um SKU livre, mostra-o na prévia e aplica exatamente esse valor', async () => {
    const [primeiro] = candidatos();
    const { run, writes, ctx } = setup();
    ctx.applying = false;
    const draft = await run('propor_produto', nome);
    expect(primeiro).toMatch(/^\d{1,9}$/u);
    expect(draft.preview.depois).toMatchObject({ sku: primeiro });
    expect(draft.warnings).toEqual([
      'SKU gerado pelo ERP: ' + primeiro + '. Confira antes de aprovar.',
    ]);
    expect(writes).toEqual({});
    // Approval re-runs the tool with the same proposal id: same SKU, same preview.
    ctx.applying = true;
    const approved = await run('propor_produto', nome);
    expect(approved.preview).toEqual(draft.preview);
    expect(approved.warnings).toEqual(draft.warnings);
    approved.apply!();
    expect(writes['produtos/draft']).toMatchObject({ sku: primeiro, filhoUnicoId: 'draft-un' });
    expect(writes['produtos/draft-un']).toMatchObject({ sku: primeiro + '-UN', paiId: 'draft' });
  });

  it('pula um candidato que outro produto já usa', async () => {
    const [primeiro, segundo] = candidatos();
    const { run } = setup({ 'produtos/old': { nome: 'Outro', sku: primeiro } });
    const result = await run('propor_produto', nome);
    expect(result.preview.depois).toMatchObject({ sku: segundo });
  });

  it('gera outro SKU para outra proposta', async () => {
    const { run, ctx } = setup();
    const a = await run('propor_produto', nome);
    ctx.id = 'outra';
    const b = await run('propor_produto', nome);
    expect((b.preview.depois as { sku: string }).sku).toBe(candidatos('outra')[0]);
    expect(b.preview.depois).not.toEqual(a.preview.depois);
  });

  it('deriva os SKUs das variações do SKU gerado', async () => {
    const [primeiro] = candidatos();
    const { run } = setup(group);
    const result = await run('propor_produto', { ...nome, variacoes });
    expect(result.preview.variacoes).toMatchObject([
      { depois: { sku: primeiro + '-P' } },
      { depois: { sku: primeiro + '-M' } },
    ]);
  });

  it('mantém o SKU informado, sem gerar nem avisar', async () => {
    const { run } = setup();
    const result = await run('propor_produto', { ...identity, ...medidas });
    expect(result.preview.depois).toMatchObject({ sku: 'C01' });
    expect(result.warnings).toEqual([]);
  });
});

describe('peso e embalagem padrão de um produto novo', () => {
  const padrao = {
    pesoBrutoKg: 1,
    pesoLiquidoKg: 0.9,
    alturaCm: 5,
    larguraCm: 10,
    profundidadeCm: 10,
  };

  it('usa os valores da tela Novo produto, avisa e grava no pai e em cada membro', async () => {
    const { run, writes, ctx } = setup(group);
    ctx.applying = false;
    const draft = await run('propor_produto', { ...identity, variacoes });
    expect(draft.preview.depois).toMatchObject(padrao);
    expect(draft.warnings).toEqual([
      'Valores padrão do ERP, não medidos: peso bruto 1 kg, peso líquido 0,9 kg, altura 5 cm, largura 10 cm, profundidade 10 cm. Confira com o produto real antes de aprovar, porque o frete usa esses valores.',
    ]);
    expect(writes).toEqual({});
    // Approval re-runs the tool on the same input: same preview, same warnings.
    ctx.applying = true;
    const approved = await run('propor_produto', { ...identity, variacoes });
    expect(approved.preview).toEqual(draft.preview);
    expect(approved.warnings).toEqual(draft.warnings);
    approved.apply!();
    const saved = Object.entries(writes).filter(([path]) => /^produtos\/[^/]+$/u.test(path));
    expect(saved).toHaveLength(3);
    for (const [, data] of saved) expect(data).toMatchObject(padrao);
  });

  it('completa só o que faltou, e null deixa o campo vazio sem aviso', async () => {
    const { run } = setup();
    const parcial = await run('propor_produto', {
      ...identity,
      pesoBrutoKg: 0.3,
      alturaCm: 2,
      larguraCm: null,
      profundidadeCm: 30,
    });
    expect(parcial.preview.depois).toMatchObject({
      pesoBrutoKg: 0.3,
      pesoLiquidoKg: 0.3,
      alturaCm: 2,
      larguraCm: null,
      profundidadeCm: 30,
    });
    expect(parcial.warnings).toEqual([
      expect.stringContaining('não medidos: peso líquido 0,3 kg.'),
    ]);
  });

  it('não avisa quando tudo foi informado nem mexe num produto que já existe', async () => {
    const completo = await setup().run('propor_produto', { ...identity, ...medidas });
    expect(completo.warnings).toEqual([]);
    const edicao = await setup(family).run('propor_alteracao_produto', {
      produtoId: 'p',
      alteracoes: { nome: 'Camisa nova' },
    });
    expect(edicao.preview.depois).toMatchObject({ pesoBrutoKg: null, alturaCm: null });
    expect(edicao.warnings ?? []).toEqual([]);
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
    for (const [selected, error] of [
      [input, /50 combinações/],
      [[input[0], input[0]], /50 combinações/],
      // A wrong id is named, for the option and for the whole group.
      [[{ grupoId: 'a', varianteId: 'sem' }], /inexistente: a\/sem/],
      [[{ grupoId: 'z', varianteId: 'o1' }], /Grupo de variação inexistente: z/],
    ] as const) {
      await expect(run('propor_produto', { ...identity, variacoes: selected })).rejects.toThrow(
        error,
      );
    }
  });

  describe('detalhesVariacoes', () => {
    const colours = {
      ...group,
      'grupoDeVariacoes/c': {
        nome: 'Cor',
        variacoes: [
          { id: 'azul', nome: 'Azul', codigo: '-AZ' },
          { id: 'rosa', nome: 'Rosa', codigo: '-RS' },
        ],
      },
    };
    const opt = (grupoId: string, varianteId: string) => ({ grupoId, varianteId });
    const both = [...variacoes, opt('c', 'azul'), opt('c', 'rosa')];
    const gtin = '7891234567895';

    it('grava os dados só na combinação citada, em qualquer ordem de opções', async () => {
      const { run, writes } = setup(colours);
      const result = await run('propor_produto', {
        ...identity,
        variacoes: both,
        detalhesVariacoes: [
          {
            opcoes: [opt('c', 'azul'), opt('g', 'm')],
            nome: 'Camisa azul média',
            sku: 'FORN-77',
            gtin,
            codFornecedor: '77',
          },
        ],
      });
      result.apply!();
      const children = Object.values(writes).filter((w) => w.paiId === 'draft');
      expect(children).toHaveLength(4);
      const edited = children.filter((w) => w.gtin);
      expect(edited).toMatchObject([
        { nome: 'Camisa azul média', sku: 'FORN-77', gtin, codFornecedor: '77' },
      ]);
      expect([...(edited[0]!.variacoesUid as string[])].sort()).toEqual([
        'documents/grupoDeVariacoes/c/variacoes/azul',
        'documents/grupoDeVariacoes/g/variacoes/m',
      ]);
      // The parent keeps the full selection the product screen shows.
      expect(writes['produtos/draft']!.variacoesUid).toHaveLength(4);
      expect([...(writes['produtos/draft']!.grupoDeVariacoesUid as string[])].sort()).toEqual([
        'c',
        'g',
      ]);
    });

    it('recusa combinação incompleta, com grupo repetido, de fora ou citada duas vezes', async () => {
      const row = (...opcoes: ReturnType<typeof opt>[]) => ({ opcoes, gtin });
      const full = row(opt('g', 'p'), opt('c', 'azul'));
      for (const [detalhesVariacoes, error] of [
        [[row(opt('g', 'p'))], /\[0\]: opcoes precisa/],
        // Near-miss: same length as a real combination, and every option belongs to one.
        [[row(opt('g', 'p'), opt('g', 'p'))], /\[0\]: opcoes precisa/],
        [[row(opt('g', 'p'), opt('g', 'm'))], /\[0\]: opcoes precisa/],
        [[row(opt('g', 'p'), opt('c', 'verde'))], /\[0\]: opcoes precisa/],
        [[full, row(opt('c', 'azul'), opt('g', 'p'))], /\[1\]: combinação repetida/],
      ] as const)
        await expect(
          setup(colours).run('propor_produto', { ...identity, variacoes: both, detalhesVariacoes }),
        ).rejects.toThrow(error);
      await expect(
        setup(colours).run('propor_produto', { ...identity, detalhesVariacoes: [full] }),
      ).rejects.toThrow(/exige variacoes/);
    });

    it('confere o SKU informado contra a família e o catálogo', async () => {
      const seed = { ...group, 'produtos/x': { nome: 'X', sku: 'USADO' } };
      const run = (sku: string) =>
        setup(seed).run('propor_produto', {
          ...identity,
          variacoes,
          detalhesVariacoes: [{ opcoes: [variacoes[0]], sku }],
        });
      await expect(run('USADO')).rejects.toThrow(/SKU USADO/);
      await expect(run('C01-M')).rejects.toThrow(/repete/);
    });

    it('não muda a prévia de uma proposta sem detalhes', async () => {
      const { preview } = await setup(group).run('propor_produto', { ...identity, variacoes });
      expect(JSON.stringify(preview)).not.toContain('detalhes');
    });
  });

  it('lista todos os problemas independentes numa única recusa', async () => {
    const { run, ctx } = setup({ ...group, 'produtos/x': { nome: 'X', sku: 'C01' } });
    Object.assign(ctx, { uid: 'agente', applying: false });
    const missing = '4f1e7a8c-9b0d-4e5f-8a6b-7c8d9e0f1a2b';
    const failure = await run('propor_produto', {
      ...identity,
      categoriaId: 'nenhuma',
      listasDePrecoIds: ['varejo'],
      variacoes,
      detalhesVariacoes: [{ opcoes: [{ grupoId: 'g', varianteId: 'x' }] }],
      tabelaMedidas: { integracaoId: 'acc', tabMediId: 't1' },
      fotos: [
        { uploadId: missing },
        { uploadId: missing, variacao: { grupoId: 'g', varianteId: 'x' } },
      ],
      anexos: [{ uploadId: missing }],
    }).then(
      () => '',
      (err: unknown) => (err instanceof Error ? err.message : ''),
    );
    const lines = failure.split('\n');
    expect(lines[0]).toBe('Corrija os ' + String(lines.length - 1) + ' problemas de uma vez:');
    for (const expected of [
      /Categoria não encontrada/,
      /Informe o custo/,
      /detalhesVariacoes\[0\]/,
      /SKU C01\b/,
      /fotos\[0\]: .*expirada/,
      /fotos\[1\]: .*variacoes desta proposta/,
      /anexos\[0\]: .*expirado/,
    ])
      expect(lines.filter((line) => expected.test(line))).toHaveLength(1);
    expect(lines).toHaveLength(9); // Those seven, the size chart account and the heading.
  });

  it('não coleta uma falha que não é do operador', async () => {
    const { run, ctx } = setup(group);
    const tx = ctx.tx as unknown as { getAll: () => never };
    tx.getAll = () => {
      throw new RangeError('aborted');
    };
    await expect(run('propor_produto', { ...identity, variacoes })).rejects.toThrow(RangeError);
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
    // The generated recipe is a suggestion: another one is noted, never refused.
    const { warnings } = await setup({ ...seed, ...writes }).run('propor_kit', {
      produtoId: 'draft',
      componentes,
      variacoes: ['draft-v1', 'draft-v2'].map((produtoId) => ({
        produtoId,
        componentes: [{ produtoId: 'b', quantidade: 2 }],
      })),
    });
    expect(warnings).toContain(
      'Composição diferente da sugestão automática em: C01-M. Confira se é intencional.',
    );
  });

  describe('uma composição por variação', () => {
    const opcao = (id: string) => 'documents/grupoDeVariacoes/g/variacoes/' + id;
    const unidade = (nome: string, variante: string) => ({
      nome,
      sku: 'A-' + variante.toUpperCase(),
      paiId: 'a',
      variacoesUid: [opcao(variante)],
    });
    const comTamanhos = {
      ...group,
      'produtos/a': { nome: 'A', sku: 'A', custo: 5 },
      'produtos/b': unidade('Pequena', 'p'),
      'produtos/c': unidade('Média', 'm'),
    };
    /** The matcher finds nothing for size M here: no component has it. */
    const semMedia = { ...comTamanhos, 'produtos/c': unidade('Grande', 'g') };
    const detalhe = (varianteId: string, produtoId: string, quantidade = 2) => ({
      opcoes: [{ grupoId: 'g', varianteId }],
      componentes: [{ produtoId, quantidade }],
    });
    const novoKit = { ...identity, ...medidas, variacoes, componentes };
    const semMedidas = { ...identity, variacoes, componentes };
    const chaves = (writes: Record<string, Row>, id: string) =>
      writes['produtos/' + id]!.componentesKitKeys;

    it('grava a composição enviada e sugere só as que faltam', async () => {
      const { run, writes } = setup(comTamanhos);
      const result = await run('propor_produto', {
        ...semMedidas,
        detalhesVariacoes: [detalhe('m', 'c', 3)],
      });
      result.apply!();
      expect(chaves(writes, 'draft-v1')).toEqual(['b']);
      expect(writes['produtos/draft-v2']).toMatchObject({
        ehKit: true,
        custo: 15,
        componentesKit: { c: { quantidade: 3 } },
        componentesKitKeys: ['c'],
      });
      // Not a stored field: the recipe lives in `componentesKit` only.
      expect(writes['produtos/draft-v2']).not.toHaveProperty('componentes');
      expect(result.warnings).toContain(
        'Composição diferente da sugestão automática em: C01-M. Confira se é intencional.',
      );
    });

    it('não avisa quando a composição enviada é igual à sugestão', async () => {
      const { run } = setup(comTamanhos);
      const { warnings } = await run('propor_produto', {
        ...semMedidas,
        detalhesVariacoes: [detalhe('p', 'b'), detalhe('m', 'c')],
      });
      expect(warnings?.join(' ')).not.toMatch(/sugestão automática/);
    });

    it('avisa, com os dois custos, quando uma variação custa mais que o pai', async () => {
      const avisos = async (quantidade: number, extra: Row = { listasDePrecoIds: ['varejo'] }) => {
        const { run, writes } = setup({ ...comTamanhos, ...list });
        const result = await run('propor_produto', {
          ...semMedidas,
          detalhesVariacoes: [detalhe('m', 'c', quantidade)],
          ...extra,
        });
        result.apply!();
        return { writes, texto: result.warnings?.join(' ') ?? '' };
      };
      // Size M costs 25 and starts at the family's price, 20.
      const { writes, texto } = await avisos(5);
      expect(writes['produtos/draft-v2']).toMatchObject({
        custo: 25,
        precos: { varejo: { valor: 20 } },
      });
      expect(texto).toContain(
        'custo do produto pai (R$ 10,00) e é igual em todas as variações, mas estas custam mais: C01-M (R$ 25,00). ',
      );
      // Same cost, a lower cost, or no initial price: nothing to check.
      expect((await avisos(2)).texto).not.toMatch(/custam mais/);
      expect((await avisos(1)).texto).not.toMatch(/custam mais/);
      expect((await avisos(5, {})).texto).not.toMatch(/custam mais/);
    });

    it('sem sugestão, nomeia a variação e o campo; com a composição enviada, aceita', async () => {
      await expect(setup(semMedia).run('propor_produto', semMedidas)).rejects.toThrow(
        /gerar a composição de: C01-M\. .*detalhesVariacoes\[\]\.componentes/,
      );
      const { run, writes } = setup(semMedia);
      const result = await run('propor_produto', {
        ...semMedidas,
        detalhesVariacoes: [detalhe('m', 'c')],
      });
      result.apply!();
      expect(chaves(writes, 'draft-v1')).toEqual(['b']);
      expect(chaves(writes, 'draft-v2')).toEqual(['c']);
    });

    it('recusa a composição por variação sem a do pai, ou sem a variação exata', async () => {
      const { run } = setup(comTamanhos);
      await expect(
        run('propor_produto', {
          ...identity,
          ...medidas,
          variacoes,
          detalhesVariacoes: [detalhe('p', 'b')],
        }),
      ).rejects.toThrow(/exige também componentes/);
      await expect(
        run('propor_produto', { ...semMedidas, detalhesVariacoes: [detalhe('p', 'a')] }),
      ).rejects.toThrow(/Composição de C01-P: Selecione a variação vendável/);
      // A kit's own weight and box stay refused, with or without explicit recipes.
      await expect(run('propor_produto', novoKit)).rejects.toThrow(/determina o custo/);
    });

    it('propor_kit nomeia as variações sem composição e as de outro produto', async () => {
      const criado = setup(comTamanhos);
      (await criado.run('propor_produto', semMedidas)).apply!();
      const { run } = setup({ ...comTamanhos, ...criado.writes });
      await expect(
        run('propor_kit', {
          produtoId: 'draft',
          componentes,
          variacoes: [
            { produtoId: 'draft-v1', componentes: [{ produtoId: 'b', quantidade: 2 }] },
            { produtoId: 'b', componentes: [{ produtoId: 'b', quantidade: 2 }] },
          ],
        }),
      ).rejects.toThrow(/Faltam: C01-M \(draft-v2\)\. Estas variações não são deste produto: b\./);
    });

    it('outras alterações num kit incompleto nomeiam a variação e indicam propor_kit', async () => {
      const criado = setup(comTamanhos);
      (await criado.run('propor_produto', semMedidas)).apply!();
      const media = criado.writes['produtos/draft-v2'];
      const { run } = setup({
        ...comTamanhos,
        ...criado.writes,
        'produtos/draft-v2': { ...media, componentesKit: null, componentesKitKeys: [] },
      });
      const esperado = /Sem componentes: C01-M – Camisa Média\. Use propor_kit/;
      await expect(
        run('propor_alteracao_produto', { produtoId: 'draft', alteracoes: { nome: 'Outro' } }),
      ).rejects.toThrow(esperado);
      await expect(
        run('propor_alteracao_variacoes', {
          produtoId: 'draft',
          variacoes: [{ produtoId: 'draft-v1', nome: 'Outra' }],
        }),
      ).rejects.toThrow(esperado);
    });

    it('kit sem variações feito de um tamanho só: recusa, e aceita quando é de propósito', async () => {
      const { run } = setup(comTamanhos);
      for (const produtoId of ['a', 'c'])
        await expect(
          run('propor_produto', { ...identity, componentes: [{ produtoId, quantidade: 1 }] }),
        ).rejects.toThrow(
          /têm variações: A.*Envie variacoes.*o produto pai de cada componente.*kitTamanhoFixo: true/,
        );
      const fixo = { componentes: [{ produtoId: 'c', quantidade: 1 }], kitTamanhoFixo: true };
      const { warnings } = await run('propor_produto', { ...identity, ...fixo });
      expect(warnings?.join(' ')).toMatch(/tamanhos fixos informados pelo agente: A-M/);
      await expect(run('propor_produto', { ...identity, ...fixo, variacoes })).rejects.toThrow(
        /kitTamanhoFixo vale só/,
      );
    });

    it('avisa quando a sugestão repete uma variação exata do componente em todo o kit', async () => {
      const exata = { ...semMedidas, componentes: [{ produtoId: 'c', quantidade: 2 }] };
      const { run, writes } = setup(comTamanhos);
      const result = await run('propor_produto', exata);
      result.apply!();
      expect(chaves(writes, 'draft-v1')).toEqual(['c']);
      expect(result.warnings).toContainEqual(
        expect.stringMatching(/repete a mesma variação .*\(A-M\) em: C01-P, C01-M\..*produto pai/),
      );
      const avisos = async (input: Row, seed: Record<string, Row> = comTamanhos) =>
        (await setup(seed).run('propor_produto', input)).warnings?.join(' ') ?? '';
      // Only the variations that rely on the suggestion are named.
      expect(await avisos({ ...exata, detalhesVariacoes: [detalhe('p', 'b')] })).toMatch(
        /\(A-M\) em: C01-M\./,
      );
      // Silent when the recipes sent differ, for the component's parent, and for a
      // component with nothing to choose.
      const proprias = [detalhe('p', 'b'), detalhe('m', 'c')];
      expect(await avisos({ ...exata, detalhesVariacoes: proprias })).not.toMatch(/repete/);
      expect(await avisos(semMedidas)).not.toMatch(/repete/);
      expect(await avisos(semMedidas, { ...group, ...component })).not.toMatch(/repete/);
    });

    it('avisa também quando o agente envia a mesma variação em todas as composições', async () => {
      const repetido = /repete a mesma variação .*\(A-M\) em: C01-P, C01-M\./;
      const exata = [{ produtoId: 'c', quantidade: 2 }];
      const criado = setup(comTamanhos);
      const novo = await criado.run('propor_produto', {
        ...semMedidas,
        componentes: exata,
        detalhesVariacoes: [detalhe('p', 'c'), detalhe('m', 'c')],
      });
      expect(novo.warnings).toContainEqual(expect.stringMatching(repetido));
      novo.apply!();
      const avisos = async (pequena: string, componentes = exata) =>
        (
          await setup({ ...comTamanhos, ...criado.writes }).run('propor_kit', {
            produtoId: 'draft',
            componentes,
            variacoes: [
              { produtoId: 'draft-v1', componentes: [{ produtoId: pequena, quantidade: 2 }] },
              { produtoId: 'draft-v2', componentes: exata },
            ],
          })
        ).warnings?.join(' ') ?? '';
      expect(await avisos('c')).toMatch(repetido);
      expect(await avisos('c', componentes)).toMatch(repetido);
      // The right size in each one is not a repetition, whatever the parent holds.
      expect(await avisos('b')).not.toMatch(/repete/);
      expect(await avisos('b', componentes)).not.toMatch(/repete/);
    });

    it('aceita uma variação exata de um componente com mais de 50 variações', async () => {
      const grande = {
        ...comTamanhos,
        ...Object.fromEntries(
          Array.from({ length: 49 }, (_, i) => [
            'produtos/x' + String(i),
            { nome: 'X', sku: 'X' + String(i), paiId: 'a' },
          ]),
        ),
      };
      expect(Object.values(grande).filter((row) => (row as Row).paiId === 'a')).toHaveLength(51);
      const exata = [{ produtoId: 'c', quantidade: 2 }];
      const fixo = { componentes: exata, kitTamanhoFixo: true };
      const avisos = async (nome: string, input: Row, seed: Record<string, Row> = grande) =>
        (await setup(seed).run(nome, input)).warnings?.join(' ') ?? '';

      expect(await avisos('propor_produto', { ...identity, ...fixo })).toMatch(
        /tamanhos fixos informados pelo agente: A-M/,
      );
      expect(
        await avisos('propor_kit', { produtoId: 'p', ...fixo }, { ...grande, ...family }),
      ).toMatch(/tamanhos fixos informados pelo agente: A-M/);

      const criado = setup(grande);
      const novo = await criado.run('propor_produto', { ...semMedidas, componentes: exata });
      expect(novo.warnings?.join(' ')).toMatch(/repete a mesma variação .*\(A-M\)/);
      novo.apply!();
      const kit = {
        produtoId: 'draft',
        componentes: exata,
        variacoes: ['draft-v1', 'draft-v2'].map((id) => ({ produtoId: id, componentes: exata })),
      };
      expect(await avisos('propor_kit', kit, { ...grande, ...criado.writes })).toMatch(
        /repete a mesma variação .*\(A-M\)/,
      );
    });

    it('não avisa em propor_kit quando o componente tem uma variação só', async () => {
      const seed = { ...group, ...component };
      const criado = setup(seed);
      (await criado.run('propor_produto', semMedidas)).apply!();
      const { warnings } = await setup({ ...seed, ...criado.writes }).run('propor_kit', {
        produtoId: 'draft',
        componentes,
        variacoes: ['draft-v1', 'draft-v2'].map((produtoId) => ({ produtoId, componentes })),
      });
      expect(warnings?.join(' ')).not.toMatch(/repete/);
    });

    it('propor_kit num produto sem variações segue a mesma regra', async () => {
      const { run } = setup({ ...comTamanhos, ...family });
      const input = { produtoId: 'p', componentes: [{ produtoId: 'c', quantidade: 1 }] };
      await expect(run('propor_kit', input)).rejects.toThrow(
        /propor_edicao_produto com novasVariacoes e kit/,
      );
      const { warnings } = await run('propor_kit', { ...input, kitTamanhoFixo: true });
      expect(warnings?.join(' ')).toMatch(/tamanhos fixos/);
    });

    it('um componente de variação única não pede tamanho fixo', async () => {
      const { run } = setup(component);
      const { warnings } = await run('propor_produto', { ...identity, componentes });
      expect(warnings?.join(' ') ?? '').not.toMatch(/tamanhos fixos/);
    });

    it('auditar_kit mostra a diferença como observação, não como problema', async () => {
      const criado = setup(comTamanhos);
      (
        await criado.run('propor_produto', {
          ...semMedidas,
          detalhesVariacoes: [detalhe('m', 'b')],
        })
      ).apply!();
      const { run } = setup({
        ...comTamanhos,
        ...criado.writes,
        'depositos/d': { nome: 'Principal' },
      });
      const { preview } = await run('auditar_kit', { produtoId: 'draft', depositoId: 'd' });
      const kits = (
        preview as { kits: { produtoId: string; problemas: string[]; observacoes: string[] }[] }
      ).kits;
      const media = kits.find((k) => k.produtoId === 'draft-v2')!;
      expect(media.observacoes).toEqual([expect.stringMatching(/diferente da sugestão/)]);
      expect(media.problemas.join(' ')).not.toMatch(/diverge|sugestão/);
      expect(kits.find((k) => k.produtoId === 'draft-v1')!.observacoes).toEqual([]);
    });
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

    const CINCO = ['pesoBrutoKg', 'pesoLiquidoKg', 'alturaCm', 'larguraCm', 'profundidadeCm'];

    // ⛔ PR B of #2358: nothing writes the computed values onto a kit any more.
    // The near-miss is the cost, written by the SAME patch.
    it('propor_kit grava a composição e o custo, nunca o peso nem a caixa', async () => {
      const { run, writes } = setup(kitFamilia(1));
      const result = await run('propor_kit', { produtoId: 'p', componentes });
      result.apply!();
      for (const id of ['p', 'u']) {
        expect(writes['produtos/' + id]).toMatchObject({ custo: 10, componentesKitKeys: ['b'] });
        for (const campo of CINCO) expect(writes['produtos/' + id]).not.toHaveProperty(campo);
      }
    });

    it('propor_produto cria o kit sem peso nem caixa salvos; a prévia mostra os calculados', async () => {
      const { run, writes } = setup(comMedidas);
      const result = await run('propor_produto', { ...identity, componentes });
      expect(result.preview.depois).toMatchObject(esperado(2));
      result.apply!();
      expect(writes['produtos/draft']).toMatchObject({ custo: 10 });
      for (const campo of CINCO) expect(writes['produtos/draft']![campo] ?? null).toBeNull();
    });

    type KitAuditado = { produtoId: string; dimensoesCalculadas: unknown; problemas: string[] };
    const kitAuditado = (preview: unknown, id: string) =>
      (preview as { kits: KitAuditado[] }).kits.find((k) => k.produtoId === id)!;

    it('auditar_kit mostra os valores calculados e não compara com a cópia salva', async () => {
      const { run } = setup({ ...kitFamilia(2), 'depositos/d': { nome: 'Principal' } });
      const { preview, warnings } = await run('auditar_kit', { produtoId: 'p', depositoId: 'd' });
      const kit = kitAuditado(preview, 'p');
      expect(kit.dimensoesCalculadas).toEqual(esperado(2));
      expect(kit.problemas).toEqual([]);
      expect(JSON.stringify(warnings)).not.toMatch(/diverg|medidas/i);
    });

    it('auditar_kit acusa um kit sem nenhum componente com as três medidas', async () => {
      const semCaixa = {
        ...kitFamilia(2),
        'produtos/b': { ...component['produtos/b'], pesoBrutoKg: 0.2 },
        'depositos/d': { nome: 'Principal' },
      };
      const { preview } = await setup(semCaixa).run('auditar_kit', {
        produtoId: 'p',
        depositoId: 'd',
      });
      const kit = kitAuditado(preview, 'p');
      expect(kit.dimensoesCalculadas).toMatchObject({ alturaCm: null });
      expect(kit.problemas).toEqual([expect.stringMatching(/três medidas/)]);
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
  it('um kit com variações sem composição bloqueia só a própria linha do lote', async () => {
    const kit = {
      ehKit: true,
      componentesKit: { b: { quantidade: 1 } },
      componentesKitKeys: ['b'],
    };
    const { run } = setup({
      ...family,
      ...list,
      'produtos/a': { nome: 'A', sku: 'A', custo: 5, filhoUnicoId: 'b' },
      'produtos/b': { nome: 'B', sku: 'A-UN', paiId: 'a' },
      'produtos/k': { nome: 'Kit', sku: 'K', precos: prices, custo: 5, ...kit },
      // Both stored shapes: a complete variation, and a legacy one not even marked as a kit.
      'produtos/kp': { nome: 'Kit P', sku: 'K-P', paiId: 'k', precos: prices, ...kit },
      'produtos/km': { nome: 'Kit M', sku: 'K-M', paiId: 'k', precos: prices, ehKit: false },
    });
    const lote = { ...input, produtoIds: ['p', 'k'] };
    for (const tool of ['simular_precos', 'propor_precos']) {
      const { preview, blocked, apply } = await run(tool, lote);
      expect(blocked).toEqual([expect.stringMatching(/^k — .*Sem componentes: K-M – Kit M\./)]);
      expect(apply).toBeUndefined();
      expect((preview as { alteracoes: Row[] }).alteracoes).toMatchObject([
        { produtoId: 'p', precoNovo: 120, erro: null },
        { produtoId: 'k', erro: expect.stringMatching(/Use propor_kit/) },
      ]);
    }
    // The healthy product alone is still approvable.
    expect((await run('propor_precos', input)).apply).toBeDefined();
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

describe('tabela de medidas no cadastro', () => {
  const guide = (sizes: string[]) =>
    editedGuide(
      mlStrictChart.parse({
        domain_id: 'MLB-T_SHIRTS',
        nome: 'Guia adulto',
        tipo: 'BODY_MEASURE',
        main_attribute_id: 'SIZE',
        attributes: [],
        rows: sizes.map((varianteId) => ({
          varianteId,
          attributes: [{ id: 'SIZE', value_name: varianteId.toUpperCase() }],
        })),
      }),
      'g',
      null,
      false,
    );
  const seed = (charts: unknown[]) => ({
    ...group,
    'integracao/acc': { ativo: true, tipo: INTEGRACAO_TIPO.mercadoLivre, user_id: 7 },
    'tabMedi/t1': {
      nome: 'Camisetas',
      codigo: null,
      descricao: null,
      tabelasDeMedidasMercadoLivre: { acc: { tabelas: charts } },
    },
  });
  const chart = { integracaoId: 'acc', tabMediId: 't1' };
  const input = { ...identity, ...medidas, variacoes, tabelaMedidas: chart };

  it('grava a tabela junto com o produto e mostra a linha de cada variação', async () => {
    const { run, writes } = setup(seed([guide(['p', 'm'])]));
    const result = await run('propor_produto', input);
    expect(result.blocked).toBeUndefined();
    expect(result.confirmations).toContain(
      'A tabela vale para todo o produto, inclusive nas outras contas e canais.',
    );
    expect(result.warnings).toEqual([expect.stringMatching(/ainda não foi enviada/)]);
    expect(result.preview.tabelaMedidas).toMatchObject({
      tabMediId: 't1',
      nome: 'Camisetas',
      guias: [
        {
          chartIndex: 0,
          enviada: false,
          cobertura: [
            { produtoId: 'draft-v1', linha: 1, tamanho: 'P' },
            { produtoId: 'draft-v2', linha: 2, tamanho: 'M' },
          ],
        },
      ],
    });
    expect(writes).toEqual({});
    result.apply!();
    expect(writes['produtos/draft']!.tabelaDeMedidasModaUid).toBe('documents/tabMedi/t1');
    expect(writes['produtos/draft-v1']!.tabelaDeMedidasModaUid).toBeNull();
  });
  it('bloqueia tamanho sem linha, guia inexistente e produto sem tamanhos', async () => {
    const partial = seed([guide(['p'])]);
    const blocked = async (extra: Row, data = partial) =>
      (await setup(data).run('propor_produto', { ...input, ...extra })).blocked;
    expect(await blocked({})).toEqual([expect.stringMatching(/Nenhuma guia/)]);
    expect(await blocked({ tabelaMedidas: { ...chart, chartIndex: 0 } })).toEqual([
      expect.stringContaining('draft-v2'),
    ]);
    expect(await blocked({ tabelaMedidas: { ...chart, chartIndex: 3 } })).toEqual([
      expect.stringMatching(/inexistente/),
    ]);
    const removed = seed([{ ...guide(['p', 'm']), exclusaoSolicitadaEm: 5 }]);
    expect(await blocked({}, removed)).toEqual([expect.stringMatching(/não tem guias/)]);
    expect(await blocked({ variacoes: undefined }, seed([guide(['p', 'm'])]))).toEqual([
      expect.stringMatching(/variações de tamanho/),
    ]);
  });
  it('muda a prévia quando só uma medida da guia muda', async () => {
    const data = seed([guide(['p', 'm'])]);
    const { run } = setup(data);
    const before = await run('propor_produto', input);
    const table = data['tabMedi/t1'] as {
      tabelasDeMedidasMercadoLivre: { acc: { tabelas: { rows: { attributes: unknown[] }[] }[] } };
    };
    table.tabelasDeMedidasMercadoLivre.acc.tabelas[0]!.rows[0]!.attributes.push({
      id: 'CHEST',
      value_name: '120',
      unit_id: 'cm',
    });
    const after = await run('propor_produto', input);
    // Same rows and sizes: only the guide's version tells the two apart.
    expect(after.preview.tabelaMedidas).toMatchObject({
      guias: [
        {
          cobertura: [
            { linha: 1, tamanho: 'P' },
            { linha: 2, tamanho: 'M' },
          ],
        },
      ],
    });
    expect(after.preview.tabelaMedidas).not.toEqual(before.preview.tabelaMedidas);
  });
  it('avisa sobre uma guia incompleta quando outra cobre todas', async () => {
    const result = await setup(seed([guide(['p']), guide(['p', 'm'])])).run(
      'propor_produto',
      input,
    );
    expect(result.blocked).toBeUndefined();
    expect(result.warnings).toContainEqual(expect.stringMatching(/não cobre todas/));
  });
  it('escolhe a tabela sem conta e sem permissão de integrações', async () => {
    const data: Record<string, Row> = seed([guide(['p', 'm'])]);
    delete data['integracao/acc'];
    const { run, writes, ctx } = setup(data);
    ctx.bits = PERM.produto.read | PERM.produto.write;
    const semConta = { ...input, tabelaMedidas: { tabMediId: 't1' } };
    const result = await run('propor_produto', semConta);
    expect(result.blocked).toBeUndefined();
    expect(result.warnings).toContainEqual(expect.stringMatching(/sem consultar o Mercado Livre/));
    expect(result.preview.tabelaMedidas).toMatchObject({
      tabMediId: 't1',
      integracaoId: null,
      guias: [{ integracaoId: 'acc', completa: true, cobertura: [{ linha: 1 }, { linha: 2 }] }],
    });
    // Approval compares a second run with the first.
    const again = await run('propor_produto', semConta);
    expect([again.preview, again.warnings]).toEqual([result.preview, result.warnings]);
    result.apply!();
    expect(writes['produtos/draft']!.tabelaDeMedidasModaUid).toBe('documents/tabMedi/t1');
    await expect(
      run('propor_produto', { ...input, tabelaMedidas: { tabMediId: 't1', chartIndex: 0 } }),
    ).rejects.toThrow(/chartIndex/);
  });
  it('sem conta, confere as guias de todas as contas sem escolher uma', async () => {
    const semConta = { ...input, tabelaMedidas: { tabMediId: 't1' } };
    const propose = (contas: unknown, extra: Record<string, Row> = {}) => {
      const data: Record<string, Row> = { ...seed([]), ...extra };
      data['tabMedi/t1'] = { ...data['tabMedi/t1'], tabelasDeMedidasMercadoLivre: contas };
      return setup(data).run('propor_produto', semConta);
    };
    const full = { tabelas: [guide(['p', 'm'])] };
    const partial = { tabelas: [guide(['p'])] };
    const mixed = await propose({ zeta: partial, alfa: full, quebrada: { tabelas: 'x' } });
    expect(mixed.blocked).toBeUndefined();
    expect(mixed.preview.tabelaMedidas).toMatchObject({
      guias: [
        { integracaoId: 'alfa', completa: true },
        { integracaoId: 'zeta', completa: false },
      ],
    });
    expect(mixed.warnings).toContain('Na conta zeta, nenhuma guia cobre todas as variações.');
    expect(mixed.warnings).toContainEqual(expect.stringMatching(/conta quebrada .*manual/));
    // The order Firestore returns the map's keys in must not turn an approval into a conflict.
    const reordered = await propose({ quebrada: { tabelas: 'x' }, alfa: full, zeta: partial });
    expect([reordered.preview, reordered.warnings]).toEqual([mixed.preview, mixed.warnings]);

    // Near miss: each size has a row somewhere, but no single guide has them all.
    const split = await propose({ alfa: partial, zeta: { tabelas: [guide(['m'])] } });
    expect(split.blocked).toEqual([expect.stringMatching(/Nenhuma guia da tabela/)]);

    for (const none of [null, {}, { alfa: { tabelas: [] } }]) {
      const empty = await propose(none);
      expect(empty.blocked).toBeUndefined();
      expect(empty.preview.tabelaMedidas).toMatchObject({ guias: [] });
      expect(empty.warnings).toContainEqual(expect.stringMatching(/Não conferi os tamanhos/));
    }
    const sending = await propose(
      { alfa: full },
      { 'tabMedi/t1/mlChartSync/alfa': { activeId: 'op', lastId: 'op' } },
    );
    expect(sending.blocked).toBeUndefined();
    expect(sending.warnings).toContain('Há um envio de guia pendente na conta alfa.');
  });
  it('mantém a prévia de uma proposta com conta já gravada', async () => {
    const result = await setup(seed([guide(['p', 'm'])])).run('propor_produto', input);
    // A stored proposal is compared key by key on approval: a new key would make it a conflict.
    const table = result.preview.tabelaMedidas as { guias: object[] };
    expect(Object.keys(table)).toEqual(['tabMediId', 'integracaoId', 'nome', 'codigo', 'guias']);
    expect(Object.keys(table.guias[0]!)).toEqual([
      'chartIndex',
      'nome',
      'guia',
      'dominio',
      'enviada',
      'cobertura',
      'completa',
      'versaoERP',
    ]);
  });
  it('exige leitura de integrações e uma conta ativa do Mercado Livre', async () => {
    const denied = setup(seed([guide(['p', 'm'])]));
    denied.ctx.bits = PERM.produto.read | PERM.produto.write;
    await expect(denied.run('propor_produto', input)).rejects.toThrow(/integrações/);
    const data = seed([guide(['p', 'm'])]);
    data['integracao/acc'] = { ...data['integracao/acc'], ativo: false };
    await expect(setup(data).run('propor_produto', input)).rejects.toThrow(/inativa/);
    const plain = setup(group);
    plain.ctx.bits = PERM.produto.read | PERM.produto.write;
    const { tabelaMedidas: _, ...withoutChart } = input;
    expect((await plain.run('propor_produto', withoutChart)).preview.tabelaMedidas).toBeUndefined();
  });
});

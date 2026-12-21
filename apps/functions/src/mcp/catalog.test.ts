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
  const nome = { nome: 'Camisa' };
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
    const result = await run('propor_produto', identity);
    expect(result.preview.depois).toMatchObject({ sku: 'C01' });
    expect(result.warnings).toEqual([]);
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
  const input = { ...identity, variacoes, tabelaMedidas: chart };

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

describe('propor_edicao_completa', () => {
  const cor = {
    'grupoDeVariacoes/g': {
      nome: 'Tamanho',
      variacoes: ['p', 'm', 'g'].map((id) => ({ id, nome: id.toUpperCase(), codigo: '-' + id })),
    },
  };
  const path = (id: string) => 'documents/grupoDeVariacoes/g/variacoes/' + id;
  const child = (id: string, ordem: number) => ({
    nome: 'Camisa ' + id,
    sku: 'C01-' + id,
    paiId: 'p',
    ordem,
    pesoBrutoKg: 0.2,
    variacoesUid: [path(id)],
    grupoDeVariacoesUid: ['g'],
  });
  const uploadId = (n: number) => '11111111-1111-4111-8111-11111111111' + String(n);
  const upload = (n: number) => ({
    ['mcpUploads/' + uploadId(n)]: {
      uid: 'agente',
      expiresAt: Date.now() + 60_000,
      hash: String(n).repeat(128),
      count: 1,
    },
  });
  const stored = {
    ...cor,
    'produtos/p': {
      nome: 'Camisa',
      sku: 'C01',
      custo: 60,
      precos: prices,
      pesoBrutoKg: 0.2,
      grupoDeVariacoesUid: ['g'],
      variacoesUid: [path('p'), path('m')],
      fotos: [
        { arquivoOuterRef: 'documents/arquivos/f0', variantePath: null },
        { arquivoOuterRef: 'documents/arquivos/f1', variantePath: path('m') },
      ],
      anexos: [{ arquivoOuterRef: 'documents/arquivos/a0' }],
    },
    'produtos/a': child('p', 0),
    'produtos/b': child('m', 1),
  };
  function edit(seed: Record<string, Row> = {}) {
    const harness = setup({ ...stored, ...upload(1), ...upload(2), ...seed });
    Object.assign(harness.ctx, { uid: 'agente', applying: false });
    return harness;
  }
  const options = (...ids: string[]) => ids.map((varianteId) => ({ grupoId: 'g', varianteId }));

  it('planeja pai, variações e fotos sobre a mesma família, com uma escrita por documento', async () => {
    const { run, writes, ctx, seed } = edit();
    const input = {
      produtoId: 'p',
      alteracoes: { pesoBrutoKg: 0.5, extraData: { marca: 'Acme' } },
      variacoes: options('p', 'm', 'g'),
      detalhesVariacoes: [{ opcoes: options('g'), gtin: '7891234567895' }],
      edicoesVariacoes: [{ produtoId: 'a', nome: 'Camisa Pequena' }],
      ordemVariacoes: ['b', 'a'],
      fotos: {
        // The new option exists only in this proposal.
        novas: [{ uploadId: uploadId(1), variacao: options('g')[0] }],
        remover: [0],
        ordem: [1, 0],
      },
      anexos: { remover: [0] },
    };
    const result = await run('propor_edicao_completa', input);
    expect(result.preview).toMatchObject({
      produtoId: 'p',
      antes: { pesoBrutoKg: 0.2, extraData: null },
      depois: { pesoBrutoKg: 0.5, extraData: { marca: 'Acme' } },
      fotos: {
        after: [{ variantePath: path('g') }, { arquivoOuterRef: 'documents/arquivos/f1' }],
        removidas: [0],
      },
      anexos: { depois: [], removidos: [0] },
    });
    // In the final order: the existing ones as asked, then the new one.
    expect(result.preview.variacoes).toMatchObject([
      { produtoId: 'b', depois: { ordem: 0 } },
      { produtoId: 'a', depois: { ordem: 1, nome: 'Camisa Pequena' } },
      { antes: null, depois: { ordem: 2, sku: 'C01-g', gtin: '7891234567895', pesoBrutoKg: 0.5 } },
    ]);
    // Approval re-runs the proposal after the promotion and compares the preview.
    ctx.applying = true;
    await expect(run('propor_edicao_completa', input)).rejects.toThrow(/envio incompleto/);
    const photo = productOriginalPath('p', '1'.repeat(128), 'jpg');
    seed['arquivos/' + productArquivoId('p', '1'.repeat(128))] = {
      filepath: photo.slice(0, photo.lastIndexOf('/')),
      filename: photo.slice(photo.lastIndexOf('/') + 1),
      url: 'https://storage.test/' + photo,
    };
    const approved = await run('propor_edicao_completa', input);
    expect(approved.preview).toEqual(result.preview);
    approved.apply!();
    const created = Object.keys(writes).filter((k) => k.startsWith('produtos/draft-v'));
    expect(created).toHaveLength(1);
    expect(Object.keys(writes).sort()).toEqual(
      [
        'produtos/a',
        'produtos/b',
        'produtos/p',
        'produtos/p/extraData/singleton',
        ...created,
      ].sort(),
    );
    expect(writes['produtos/p']).toMatchObject({
      pesoBrutoKg: 0.5,
      variacoesUid: [path('p'), path('m'), path('g')],
      anexos: [],
    });
    expect(writes['produtos/p']!.fotos).toHaveLength(2);
    // Untouched fields never travel, and existing variations keep their own weight.
    expect(writes['produtos/p']).not.toHaveProperty('custo');
    expect(writes['produtos/p']).not.toHaveProperty('videos');
    expect(writes['produtos/a']).toMatchObject({ nome: 'Camisa Pequena', ordem: 1 });
    expect(writes['produtos/a']).not.toHaveProperty('pesoBrutoKg');
  });

  it('converte um produto simples, junta a sincronização da unidade e pede a confirmação', async () => {
    const { run, writes } = setup({ ...cor, ...family });
    const result = await run('propor_edicao_completa', {
      produtoId: 'p',
      alteracoes: { pesoBrutoKg: 0.5 },
      variacoes: options('p', 'm'),
      reaproveitarEmSku: 'C01-p',
    });
    expect(result.confirmations).toEqual([expect.stringMatching(/reaproveitamento/)]);
    result.apply!();
    expect(writes['produtos/u']).toMatchObject({
      sku: 'C01-p',
      pesoBrutoKg: 0.5,
      variacoesUid: [path('p')],
      gtin: null,
    });
    expect(writes['produtos/p']).toMatchObject({ filhoUnicoId: null, pesoBrutoKg: 0.5 });
  });

  it('deixa duas variações trocarem de SKU, mas não tomarem o de outro produto', async () => {
    const swap = [
      { produtoId: 'a', sku: 'C01-m' },
      { produtoId: 'b', sku: 'C01-p' },
    ];
    const { run } = edit({ 'produtos/x': { nome: 'Outro', sku: 'X01' } });
    const result = await run('propor_edicao_completa', { produtoId: 'p', edicoesVariacoes: swap });
    expect(result.warnings).toEqual([expect.stringMatching(/vinculados pelo SKU/)]);
    await expect(
      run('propor_edicao_completa', {
        produtoId: 'p',
        edicoesVariacoes: [{ produtoId: 'a', sku: 'X01' }],
      }),
    ).rejects.toThrow(/SKU X01/);
    await expect(
      run('propor_edicao_completa', {
        produtoId: 'p',
        edicoesVariacoes: [{ produtoId: 'a', sku: 'C01-m' }],
      }),
    ).rejects.toThrow(/repete/);
  });

  it('lista os problemas de partes independentes em uma recusa e não aceita proposta vazia', async () => {
    const { run } = edit();
    const error = await run('propor_edicao_completa', {
      produtoId: 'p',
      alteracoes: { categoriaId: 'sumiu' },
      fotos: { novas: [{ uploadId: uploadId(9) }, { uploadId: uploadId(8) }] },
      videos: { remover: [3] },
    }).then(
      () => '',
      (err: unknown) => (err instanceof Error ? err.message : ''),
    );
    for (const part of [/Categoria/, /fotos\[0\]: /, /fotos\[1\]: /, /remover/])
      expect(error).toMatch(part);
    await expect(run('propor_edicao_completa', { produtoId: 'p' })).rejects.toThrow(/Nenhuma/);
    await expect(
      run('propor_edicao_completa', { produtoId: 'p', alteracoes: { nome: 'Camisa' } }),
    ).rejects.toThrow(/Nenhuma/);
    await expect(
      run('propor_edicao_completa', {
        produtoId: 'p',
        fotos: { novas: [{ uploadId: uploadId(1), variacao: options('g')[0] }] },
      }),
    ).rejects.toThrow(/Variação fora/);
    await expect(
      run('propor_edicao_completa', {
        produtoId: 'p',
        detalhesVariacoes: [{ opcoes: options('g') }],
      }),
    ).rejects.toThrow(/exigem variacoes/);
  });

  it('não muda os grupos de um kit nem remove variações', async () => {
    const { run } = edit({
      'produtos/p': { ...stored['produtos/p'], ehKit: true },
    });
    await expect(
      run('propor_edicao_completa', { produtoId: 'p', variacoes: options('p', 'm', 'g') }),
    ).rejects.toThrow(/kit/);
    await expect(
      edit().run('propor_edicao_completa', { produtoId: 'p', variacoes: options('p', 'g') }),
    ).rejects.toThrow(/Inclua todas as variações/);
  });
});

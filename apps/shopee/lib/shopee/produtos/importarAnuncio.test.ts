import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  shopeeCategoriaSchema,
  shopeeItemBaseInfoRowSchema,
  shopeeModelListPayloadSchema,
  type ShopeeCategoria,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';
import {
  importacaoShopeeOptionsSchema,
  productArquivoId,
  type ImportacaoShopeeOptions,
} from '@delfrance/schemas';

import { kitNativoDoAnuncio } from '../anuncios/montagemAnuncio';
import { podeEnviarEstoqueShopee } from '../estoque/podeEnviarEstoque';
import { limparTaxonomiaShopee } from '../taxonomia/cache';
import { FakeBucket, asBucket } from '../testing/fakeBucket';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { criarMemoDeCategorias } from './categoriaShopee';
import { ShopeeImportBlockedError } from './errosImportacao';
import { ShopeePrecoDesatualizadoError } from './estoquePrecos';
import {
  aplicarImportacaoShopee,
  importarAnuncioShopee,
  prepararImportacaoShopee,
} from './importarAnuncio';
import type { ImportarAnuncioDeps, ItemLido } from './itemLido';
import { idDoFilhoPlanejado, idDoPaiPlanejado } from './resolveProduto';
import { criarMemoDeGrupos } from './taxonomiaShopee';

/* ---------------------------------- fixtures ------------------------------ */

const ITEM_ID = 2500139861;
const OUTRO_ITEM_ID = 2500139862;
const MODEL_A = 2000458802;
const MODEL_B = 2000458803;
const INTEGRACAO = 'int-1';
const REF_CONTA = `documents/integracao/${INTEGRACAO}`;
const TABELA_NORMAL = 'documents/listaDePrecos/tab-normal';
const TABELA_NORMAL_ID = 'tab-normal';
const DEPOSITO = 'documents/depositos/dep-1';
const PAI_EXISTENTE = 'pai-existente';
const AGORA = 1_757_000_000_000;

const PRECO_BRL = [{ currency: 'BRL', original_price: 99.9, current_price: 49.9 }];
const ESTOQUE_7 = { seller_stock: [{ location_id: 'BR', stock: 7, if_saleable: true }] };

/** `Roupas > Camisetas > Manga Curta` — a leaf of 100017, three documents deep. */
const ARVORE: ShopeeCategoria[] = [
  { category_id: 100001, parent_category_id: 0, display_category_name: 'Roupas' },
  { category_id: 100009, parent_category_id: 100001, display_category_name: 'Camisetas' },
  { category_id: 100017, parent_category_id: 100009, display_category_name: 'Manga Curta' },
].map((c) => shopeeCategoriaSchema.parse({ has_children: false, ...c }));

const TIER_COR = [
  {
    name: 'Cor',
    option_list: [
      { option: 'Azul', image: null },
      { option: 'Verde', image: null },
    ],
  },
];

const TIERS_COR_TAMANHO = [
  ...TIER_COR,
  { name: 'Tamanho', option_list: [{ option: 'M', image: null }] },
];

const URL_FOTO = 'https://cf.shopee.com.br/file/foto-1';
const BYTES_FOTO = Buffer.from('bytes de uma imagem que ninguém decodifica');
const HASH_FOTO = createHash('sha512').update(BYTES_FOTO).digest('hex');

function opcoes(parcial: Partial<ImportacaoShopeeOptions> = {}): ImportacaoShopeeOptions {
  return importacaoShopeeOptionsSchema.parse(parcial);
}

function item(parcial: Record<string, unknown> = {}, models: ItemLido['models'] = null): ItemLido {
  const base = shopeeItemBaseInfoRowSchema.parse({
    item_id: ITEM_ID,
    item_name: 'Camiseta Básica',
    item_sku: 'CAM-001',
    category_id: 100017,
    weight: '0.5',
    ...parcial,
  });
  return { base, models, taxInfo: null, kit: null, itemId: base.item_id };
}

function modelos(ms: Record<string, unknown>[], tiers: unknown = TIERS_COR_TAMANHO) {
  return shopeeModelListPayloadSchema.parse({ model: ms, tier_variation: tiers });
}

/** The simple, no-model listing every ordering test starts from. */
function anuncioSimples(parcial: Record<string, unknown> = {}): ItemLido {
  return item({ price_info: PRECO_BRL, stock_info_v2: ESTOQUE_7, ...parcial });
}

/**
 * A listing with models and NO tier tree — `has_model` is true, so the memo is
 * loaded, while nothing is planned for `grupoDeVariacoes`. That is what lets a
 * memo-sharing test observe the READ without a create race in the way.
 */
function anuncioComModelosSemTiers(itemId: number, sku: string, modelId: number): ItemLido {
  return item(
    { item_id: itemId, item_sku: sku, has_model: true },
    modelos([{ model_id: modelId, model_sku: `${sku}-A`, price_info: PRECO_BRL }], []),
  );
}

/** Two models over two tiers — `Azul M` and `Verde M`. */
function anuncioDeDoisTiers(): ItemLido {
  return item(
    // ⚠️ O anúncio pai CARREGA estoque no payload — é o que torna visível a
    // regra de que um pai com filhos nunca recebe uma linha de estoque.
    { has_model: true, description: 'Uma camiseta.', stock_info_v2: ESTOQUE_7 },
    modelos([
      {
        model_id: MODEL_A,
        tier_index: [0, 0],
        model_sku: 'CAM-001-AZ',
        price_info: PRECO_BRL,
        stock_info_v2: ESTOQUE_7,
      },
      {
        model_id: MODEL_B,
        tier_index: [1, 0],
        model_sku: 'CAM-001-VD',
        price_info: PRECO_BRL,
        stock_info_v2: ESTOQUE_7,
      },
    ]),
  );
}

/**
 * A Shopee client that answers `get_category` and **throws on every other
 * property**, so the claim «o importador não emite nenhuma chamada de
 * `item_base_info`» is structural rather than asserted by counting.
 *
 * ⚠️ It records the property ACCESS, not the call: reaching for a method is
 * already the defect, whether or not the test awaits it.
 */
interface ClienteDeTeste {
  readonly client: ShopeeClient;
  readonly chamadas: string[];
}

function clienteQueRecusa(rows: readonly ShopeeCategoria[] = ARVORE): ClienteDeTeste {
  const chamadas: string[] = [];
  const client = new Proxy({} as Record<string, unknown>, {
    get(_alvo, prop) {
      if (typeof prop !== 'string') return undefined;
      chamadas.push(prop);
      if (prop === 'getCategory') return () => Promise.resolve({ category_list: [...rows] });
      return () => {
        throw new Error(`o importador chamou a Shopee: ${prop}`);
      };
    },
  }) as unknown as ShopeeClient;
  return { client, chamadas };
}

let cliente = clienteQueRecusa();

beforeEach(() => {
  limparTaxonomiaShopee();
  cliente = clienteQueRecusa();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

function deps(db: FakeDb, parcial: Partial<ImportarAnuncioDeps> = {}): ImportarAnuncioDeps {
  return {
    db: asDb(db),
    integracaoId: INTEGRACAO,
    tabelaNormalOuterRef: TABELA_NORMAL,
    tabelaPromocionalOuterRef: null,
    depositoOuterRef: DEPOSITO,
    options: opcoes({ importarFotos: false }),
    nowMs: AGORA,
    categorias: criarMemoDeCategorias(cliente.client, INTEGRACAO),
    ...parcial,
  };
}

/** A fetch double that serves {@link BYTES_FOTO} as a PNG. */
function fetchDeFoto(): typeof globalThis.fetch {
  return (() =>
    Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => 'image/png' },
      arrayBuffer: () => Promise.resolve(Uint8Array.from(BYTES_FOTO).buffer),
    })) as unknown as typeof globalThis.fetch;
}

/**
 * Every write this import made, as an ORDERED list of step labels.
 *
 * The parent produto is written by up to four different steps, so the label is
 * decided by the patch's KEYS — a path alone could not tell the guarded price
 * patch from the merge that follows it, which is the one ordering M11 is about.
 */
function passos(db: FakeDb, paiId: string, filhos: readonly string[] = []): string[] {
  return db.writes.map((w) => {
    const chaves = Object.keys(w.patch);
    if (w.path.startsWith('grupoDeVariacoes/')) return 'taxonomia';
    if (w.path.startsWith('categorias/')) return 'categoria';
    if (w.path.startsWith('arquivos/')) return 'arquivo';
    if (w.path === `produtos/${paiId}`) {
      if (chaves.some((k) => k.startsWith('precos.'))) return 'preco-pai';
      // ⚠️ `fotos` SOZINHO não distingue nada: o documento de criação também
      // carrega a chave. O append de fotos é o patch de exatamente duas.
      if (chaves.length === 2 && chaves.includes('fotos') && chaves.includes('fotosArquivosIds')) {
        return 'fotos-pai';
      }
      // Mesma armadilha: o documento de criação carrega `filhoUnicoId`. O
      // reparo do ponteiro é o patch de exatamente estas duas chaves.
      if (
        chaves.length === 2 &&
        chaves.includes('filhoUnicoId') &&
        chaves.includes('ultimaModificacao')
      ) {
        return 'filho-unico';
      }
      return 'produto-pai';
    }
    if (w.path.startsWith(`produtos/${paiId}/extraData/`)) return 'extraData';
    if (w.path.startsWith(`produtos/${paiId}/estoques/`)) return 'estoque-pai';
    if (w.path.startsWith(`produtos/${paiId}/prodshopee/`)) return 'link-pai';
    for (const [i, id] of filhos.entries()) {
      if (w.path === `produtos/${id}`) {
        return chaves.some((k) => k.startsWith('precos.'))
          ? `preco-filho${i}`
          : `produto-filho${i}`;
      }
      if (w.path.startsWith(`produtos/${id}/estoques/`)) return `estoque-filho${i}`;
      if (w.path.startsWith(`produtos/${id}/variashopee/`)) return `link-filho${i}`;
    }
    return `?? ${w.path}`;
  });
}

/** Seed a parent produto plus the `prodshopee` that makes rung 1 resolve it. */
function semearPaiComVinculo(db: FakeDb, extra: Record<string, unknown> = {}): void {
  db.seed(`produtos/${PAI_EXISTENTE}`, {
    nome: 'Camiseta Básica',
    sku: 'CAM-001',
    paiId: null,
    ...extra,
  });
  db.seed(`produtos/${PAI_EXISTENTE}/prodshopee/link-1`, {
    item_id: ITEM_ID,
    contaProdutoShopeeOuterRef: REF_CONTA,
  });
}

/** A stored grupo carrying a key only the Flutter app authors. */
function semearGrupoCor(db: FakeDb): void {
  db.seed('grupoDeVariacoes/g-cor', {
    nome: 'Cor',
    codigo: null,
    ordem: 7,
    tipo: 2,
    permiteFotos: true,
    variacoes: [{ id: 'v-azul', nome: 'Azul', codigo: null }],
    variacoesIds: ['v-azul'],
    campoSoDoFlutter: 'não modelado aqui',
  });
}

/** `Tamanho`, com uma única variante `M` — um grupo que já era do operador. */
function semearGrupoTamanho(db: FakeDb): void {
  db.seed('grupoDeVariacoes/g-tamanho', {
    nome: 'Tamanho',
    codigo: null,
    ordem: 3,
    tipo: 1,
    permiteFotos: false,
    variacoes: [{ id: 'v-m', nome: 'M', codigo: null }],
    variacoesIds: ['v-m'],
    campoSoDoFlutter: 'não modelado aqui',
  });
}

function consultasDeGrupo(db: FakeDb): unknown[] {
  return db.consultas.filter((c) => c.fonte === 'grupoDeVariacoes');
}

/**
 * Quantas vezes a cascata do PAI foi percorrida — uma por TENTATIVA de importar
 * um anúncio. É a testemunha independente de "zero replanejamentos": o replano
 * refaz o preparo inteiro, e com ele esta consulta.
 */
function cascatasDePai(db: FakeDb): unknown[] {
  return db.consultas.filter((c) => c.fonte === 'group:prodshopee');
}

/** Os nomes das variantes de um grupo, na ordem em que ficaram gravados. */
function nomesDeVariacao(db: FakeDb, grupoId: string): unknown[] {
  const doc = db.store[`grupoDeVariacoes/${grupoId}`]?.data ?? {};
  return ((doc.variacoes ?? []) as { nome?: unknown }[]).map((v) => v.nome);
}

/** Um anúncio de dois tiers, com um único modelo na opção `i` de cada tier. */
function anuncioDeTiers(
  itemId: number,
  sku: string,
  modelId: number,
  cores: string[],
  tamanhos: string[],
  indice: number,
): ItemLido {
  return item(
    { item_id: itemId, item_sku: sku, has_model: true },
    modelos(
      [
        {
          model_id: modelId,
          tier_index: [indice, indice],
          model_sku: `${sku}-A`,
          price_info: PRECO_BRL,
        },
      ],
      [
        { name: 'Cor', option_list: cores.map((option) => ({ option, image: null })) },
        { name: 'Tamanho', option_list: tamanhos.map((option) => ({ option, image: null })) },
      ],
    ),
  );
}

/**
 * The same FakeDb, with every WRITE verb replaced by a throw.
 *
 * ⚠️ This is the whole proof that `prepararImportacaoShopee` is write-free:
 * the property is structural (it must hold for every branch of the call
 * graph), and a `db.writes` assertion could only ever show that the branches
 * this test happened to take wrote nothing.
 */
const VERBOS_DE_ESCRITA = ['create', 'set', 'update', 'delete', 'add'];

function semEscrita<T>(alvo: T): T {
  if (typeof alvo !== 'object' || alvo === null) return alvo;
  return new Proxy(alvo as unknown as object, {
    get(t, prop) {
      if (typeof prop === 'string' && VERBOS_DE_ESCRITA.includes(prop)) {
        return () => {
          throw new Error(`escrita proibida na metade que só lê: ${prop}`);
        };
      }
      const valor: unknown = Reflect.get(t, prop);
      if (typeof valor === 'function') {
        return (...args: unknown[]) =>
          semEscrita((valor as (...a: unknown[]) => unknown).apply(t, args));
      }
      return valor;
    },
  }) as unknown as T;
}

/* ------------------------- 1. a ORDEM das escritas ------------------------ */

describe('aplicarImportacaoShopee — a ordem de escrita', () => {
  it('um anúncio SIMPLES escreve na ordem do docblock, com as fotos POR ÚLTIMO', async () => {
    const db = new FakeDb();
    const bucket = new FakeBucket();
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);

    await importarAnuncioShopee(
      deps(db, {
        options: opcoes(),
        bucket: asBucket(bucket),
        fetchImpl: fetchDeFoto(),
      }),
      anuncioSimples({ image: { image_url_list: [URL_FOTO], image_id_list: ['img-1'] } }),
    );

    // Uma SEQUÊNCIA, não um conjunto.
    expect(passos(db, paiId)).toEqual([
      'categoria',
      'categoria',
      'categoria',
      'produto-pai',
      'extraData',
      'estoque-pai',
      'link-pai',
      'arquivo',
      'arquivo',
      'fotos-pai',
    ]);
    expect(bucket.caminhos).toHaveLength(1);
  });

  it('um anúncio de DOIS tiers escreve taxonomia → categorias → pai → vínculo → filhos', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    // ⚠️ O pai já é uma FAMÍLIA (uma variação do ERP fora do anúncio): um pai
    // SEM filhos viraria família pela regra da família e ganharia o patch
    // guardado de preço — a ordem desse caso está em `precoDaFamilia.test.ts`.
    db.seed('produtos/variacao-fora-do-anuncio', {
      nome: 'Camiseta Básica Rosa',
      sku: 'CAM-001-RS',
      paiId: PAI_EXISTENTE,
    });
    const filhos = [MODEL_A, MODEL_B].map((m) => idDoFilhoPlanejado(PAI_EXISTENTE, m));

    await importarAnuncioShopee(deps(db), anuncioDeDoisTiers());

    expect(passos(db, PAI_EXISTENTE, filhos)).toEqual([
      'taxonomia',
      'taxonomia',
      'categoria',
      'categoria',
      'categoria',
      'produto-pai',
      'extraData',
      'link-pai',
      'produto-filho0',
      'estoque-filho0',
      'link-filho0',
      'produto-filho1',
      'estoque-filho1',
      'link-filho1',
    ]);
  });

  it('⛔ o patch de preço GUARDADO vai antes do merge do produto — trocar a ordem quebra a precondição', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);

    await importarAnuncioShopee(deps(db), anuncioSimples());

    expect(passos(db, PAI_EXISTENTE)).toEqual([
      'categoria',
      'categoria',
      'categoria',
      'preco-pai',
      'produto-pai',
      'estoque-pai',
      'link-pai',
    ]);
    // O patch nomeia UMA chave pontilhada: a tabela da conta, e nada mais.
    expect(Object.keys(db.patches[0]?.patch ?? {})).toEqual([`precos.${TABELA_NORMAL_ID}`]);
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data.precos).toEqual({
      [TABELA_NORMAL_ID]: { valor: 99.9 },
    });
  });

  it('reimportar um produto com mídia `documents/arquivos/<id>` grava o pai e não toca na mídia', async () => {
    const midia = {
      fotos: [{ arquivoOuterRef: 'documents/arquivos/foto-1' }],
      videos: [{ arquivoOuterRef: 'documents/arquivos/video-1' }],
    };
    const db = new FakeDb();
    semearPaiComVinculo(db, midia);

    await importarAnuncioShopee(deps(db), anuncioSimples());

    // O merge do pai aconteceu — senão "não toca" não provaria nada.
    expect(passos(db, PAI_EXISTENTE)).toContain('produto-pai');
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data).toMatchObject(midia);
  });

  it('o filho repete a ordem do pai um nível abaixo, e `filhoUnicoId` vem DEPOIS do último filho', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    db.seed('produtos/filho-existente', {
      nome: 'Camiseta Básica Azul',
      sku: 'CAM-001-AZ',
      paiId: PAI_EXISTENTE,
    });

    await importarAnuncioShopee(
      deps(db),
      item(
        { has_model: true },
        modelos(
          [
            {
              model_id: MODEL_A,
              tier_index: [0],
              model_sku: 'CAM-001-AZ',
              price_info: PRECO_BRL,
              stock_info_v2: ESTOQUE_7,
            },
          ],
          TIER_COR,
        ),
      ),
    );

    expect(passos(db, PAI_EXISTENTE, ['filho-existente'])).toEqual([
      'taxonomia',
      'categoria',
      'categoria',
      'categoria',
      'produto-pai',
      'link-pai',
      'preco-filho0',
      'produto-filho0',
      'estoque-filho0',
      'link-filho0',
      'filho-unico',
    ]);
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data.filhoUnicoId).toBe('filho-existente');
  });
});

/* ---------------------- 2. a metade que SÓ LÊ ----------------------------- */

describe('prepararImportacaoShopee — estruturalmente livre de escrita', () => {
  it('planeja um anúncio inteiro sobre um banco que LANÇA em todo verbo de escrita', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);

    const plano = await prepararImportacaoShopee(
      { ...deps(db), db: semEscrita(asDb(db)) },
      anuncioDeDoisTiers(),
    );

    expect(plano.produtoId).toBe(PAI_EXISTENTE);
    expect(plano.filhos).toHaveLength(2);
    expect(db.writes).toEqual([]);
  });

  it('⛔ o mesmo banco guardado RECUSA o aplicador — a prova acima não é vácua', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    const entrada = anuncioSimples();
    const plano = await prepararImportacaoShopee(deps(db), entrada);

    await expect(
      aplicarImportacaoShopee({ ...deps(db), db: semEscrita(asDb(db)) }, plano),
    ).rejects.toThrow('escrita proibida');
  });
});

/* ----------------------------- 3. as recusas ------------------------------ */

describe('importarAnuncioShopee — cada recusa vem antes da primeira escrita', () => {
  it('`sem-nome`', async () => {
    const db = new FakeDb();
    await expect(importarAnuncioShopee(deps(db), item({ item_name: '   ' }))).rejects.toMatchObject(
      { motivo: 'sem-nome', itemId: ITEM_ID },
    );
    expect(db.writes).toEqual([]);
  });

  it('`item-deletado`', async () => {
    const db = new FakeDb();
    await expect(
      importarAnuncioShopee(deps(db), anuncioSimples({ item_status: 'SELLER_DELETE' })),
    ).rejects.toMatchObject({ motivo: 'item-deletado' });
    expect(db.writes).toEqual([]);
  });

  it('`vinculo-inconsistente` — um `prodshopee` que mora sob um produto FILHO', async () => {
    const db = new FakeDb();
    db.seed('produtos/filho-x', { nome: 'Filho', paiId: 'outro-pai' });
    db.seed('produtos/filho-x/prodshopee/l1', {
      item_id: ITEM_ID,
      contaProdutoShopeeOuterRef: REF_CONTA,
    });

    await expect(importarAnuncioShopee(deps(db), anuncioSimples())).rejects.toMatchObject({
      motivo: 'vinculo-inconsistente',
    });
    expect(db.writes).toEqual([]);
  });

  /** Tamanho na Shopee; no ERP, o mesmo tamanho + as cores dadas. */
  function semearFamiliaComCor(db: FakeDb, cores: readonly string[]): string[] {
    semearGrupoCor(db);
    semearGrupoTamanho(db);
    const uid = (g: string, v: string) => `documents/grupoDeVariacoes/${g}/variacoes/${v}`;
    semearPaiComVinculo(db, {
      grupoDeVariacoesUid: [
        'documents/grupoDeVariacoes/g-tamanho',
        'documents/grupoDeVariacoes/g-cor',
      ],
    });
    return cores.map((cor) => {
      const id = `filho-m-${cor}`;
      db.seed(`produtos/${id}`, {
        nome: 'Camiseta Básica M',
        sku: `CAM-001-M-${cor}`,
        paiId: PAI_EXISTENTE,
        grupoDeVariacoesUid: [
          'documents/grupoDeVariacoes/g-tamanho',
          'documents/grupoDeVariacoes/g-cor',
        ],
        variacoesUid: [uid('g-tamanho', 'v-m'), uid('g-cor', cor)],
      });
      return id;
    });
  }
  const anuncioSoDeTamanho = () =>
    item(
      { has_model: true },
      modelos(
        [{ model_id: MODEL_A, tier_index: [0], model_sku: 'CAM-001-M', price_info: PRECO_BRL }],
        [{ name: 'Tamanho', option_list: [{ option: 'M', image: null }] }],
      ),
    );

  it('só tamanho na Shopee, tamanho + UMA cor no ERP: VINCULA o filho e não cria outro', async () => {
    const db = new FakeDb();
    const [filho] = semearFamiliaComCor(db, ['v-azul']);
    const antes = structuredClone(db.store[`produtos/${filho!}`]!.data);

    await importarAnuncioShopee(deps(db), anuncioSoDeTamanho());

    const daFamilia = Object.entries(db.store)
      .filter(([p, d]) => /^produtos\/[^/]+$/.test(p) && d?.data.paiId === PAI_EXISTENTE)
      .map(([p]) => p);
    expect(daFamilia).toEqual([`produtos/${filho!}`]);
    const vinculos = Object.entries(db.store).filter(([p]) =>
      p.startsWith(`produtos/${filho!}/variashopee/`),
    );
    expect(vinculos.map(([, d]) => d?.data.model_id)).toEqual([MODEL_A]);
    // O sku e a cor do ERP ficam: os três campos só preenchem o que está vazio.
    const depois = db.store[`produtos/${filho!}`]!.data;
    for (const campo of ['sku', 'variacoesUid', 'grupoDeVariacoesUid']) {
      expect(depois[campo], campo).toEqual(antes[campo]);
    }
  });

  it('a variação RECRIADA na Shopee retoma a linha marcada como ausente, sem uma segunda', async () => {
    const db = new FakeDb();
    const [filho] = semearFamiliaComCor(db, ['v-azul']);
    await importarAnuncioShopee(deps(db), anuncioSoDeTamanho());
    const linhas = () =>
      Object.entries(db.store).filter(([p]) => p.startsWith(`produtos/${filho!}/variashopee/`));
    const [caminho, linha] = linhas()[0]!;
    Object.assign(linha!.data, { model_id: 999, modeloAusenteEm: 1_700_000_000_000 });

    await importarAnuncioShopee(deps(db), anuncioSoDeTamanho());

    expect(linhas().map(([p, d]) => [p, d?.data.model_id, d?.data.modeloAusenteEm])).toEqual([
      [caminho, MODEL_A, null],
    ]);
  });

  it('`variacoes-nao-casam` — com DUAS cores recusa e não escreve NADA', async () => {
    const db = new FakeDb();
    semearFamiliaComCor(db, ['v-azul', 'v-verde']);

    await expect(importarAnuncioShopee(deps(db), anuncioSoDeTamanho())).rejects.toMatchObject({
      motivo: 'variacoes-nao-casam',
      itemId: ITEM_ID,
    });
    expect(db.writes).toEqual([]);
  });

  it('`taxonomia-em-conflito` — a SEGUNDA perda recusa, e nenhum produto foi escrito', async () => {
    const db = new FakeDb();
    semearGrupoCor(db);
    // Um vencedor permanente: todo `update` guardado do grupo perde.
    db.falhasDeUpdate.set('grupoDeVariacoes/g-cor', grpc(9, 'FAILED_PRECONDITION'));

    await expect(
      importarAnuncioShopee(
        deps(db),
        item(
          { has_model: true },
          modelos(
            [
              { model_id: MODEL_A, tier_index: [0], price_info: PRECO_BRL },
              { model_id: MODEL_B, tier_index: [1], price_info: PRECO_BRL },
            ],
            TIER_COR,
          ),
        ),
      ),
    ).rejects.toMatchObject({ motivo: 'taxonomia-em-conflito', itemId: ITEM_ID });

    expect(db.writes.filter((w) => w.path.startsWith('produtos/'))).toEqual([]);
    // Duas leituras do memo: a perda REPLANEJA contra um memo NOVO.
    expect(consultasDeGrupo(db)).toHaveLength(2);
  });

  it('uma perda ÚNICA relê, REPLANEJA e importa — o retry nunca reaplica o mesmo patch', async () => {
    const db = new FakeDb();
    semearGrupoCor(db);
    const original = db.falhasDeUpdate.get.bind(db.falhasDeUpdate);
    let restantes = 1;
    vi.spyOn(db.falhasDeUpdate, 'get').mockImplementation((chave: string) => {
      if (chave === 'grupoDeVariacoes/g-cor' && restantes > 0) {
        restantes -= 1;
        return grpc(9, 'FAILED_PRECONDITION');
      }
      return original(chave);
    });

    const resultado = await importarAnuncioShopee(
      deps(db),
      item(
        { has_model: true },
        modelos(
          [
            { model_id: MODEL_A, tier_index: [0], price_info: PRECO_BRL },
            { model_id: MODEL_B, tier_index: [1], price_info: PRECO_BRL },
          ],
          TIER_COR,
        ),
      ),
    );

    expect(resultado.variacoes.total).toBe(2);
    expect(consultasDeGrupo(db)).toHaveLength(2);
    expect(db.store['grupoDeVariacoes/g-cor']?.data.campoSoDoFlutter).toBe('não modelado aqui');
  });

  it('um KIT é recusado com um `Error` simples ANTES de qualquer leitura', async () => {
    const db = new FakeDb();
    const entrada = anuncioSimples({ tag: { kit: true } });

    await expect(importarAnuncioShopee(deps(db), entrada)).rejects.toThrow('importarKitShopee');
    await expect(importarAnuncioShopee(deps(db), entrada)).rejects.not.toBeInstanceOf(
      ShopeeImportBlockedError,
    );
    expect(db.caminhos).toEqual([]);
    expect(db.writes).toEqual([]);
  });
});

/* ------------------------ 4. a reimportação idêntica ---------------------- */

describe('importarAnuncioShopee — a reimportação byte-idêntica', () => {
  it('não produz patch de produto e o grupo não mudou', async () => {
    const db = new FakeDb();
    const entrada = anuncioDeDoisTiers();
    await importarAnuncioShopee(deps(db), entrada);
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);
    const filhos = [MODEL_A, MODEL_B].map((m) => idDoFilhoPlanejado(paiId, m));

    const plano = await prepararImportacaoShopee(deps(db), entrada);
    expect(plano.produtoPai).toBeNull();
    expect(plano.filhos.map((f) => f.produto)).toEqual([null, null]);
    expect(plano.taxonomia.every((g) => !g.criar && g.patch === null)).toBe(true);

    const escritasAntes = db.writes.length;
    await importarAnuncioShopee(deps(db), entrada);
    const segunda = passos(db, paiId, filhos).slice(escritasAntes);

    // Sobram as escritas idempotentes: os dois vínculos e o preço (set-only).
    expect(segunda).not.toContain('produto-pai');
    expect(segunda).not.toContain('taxonomia');
    expect(segunda).toEqual([
      'link-pai',
      'preco-filho0',
      'link-filho0',
      'preco-filho1',
      'link-filho1',
    ]);
  });
});

/* ------------------------ 5. o importador não chama a Shopee -------------- */

describe('importarAnuncioShopee — nenhuma chamada de anúncio', () => {
  it('recebe o `ItemLido` pronto: só a ÁRVORE de categorias é lida', async () => {
    const db = new FakeDb();

    await importarAnuncioShopee(deps(db), anuncioDeDoisTiers());

    expect(cliente.chamadas).toEqual(['getCategory']);
  });
});

/* ----------------------------- 6. os modelos ------------------------------ */

describe('importarAnuncioShopee — os modelos', () => {
  it('`model_id: 0` cria o filho, NÃO escreve vínculo e conta `semLink: 1`', async () => {
    const db = new FakeDb();
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);

    const resultado = await importarAnuncioShopee(
      deps(db),
      item(
        { has_model: true },
        modelos(
          [{ model_id: 0, tier_index: [0], model_sku: 'CAM-001-AZ', price_info: PRECO_BRL }],
          TIER_COR,
        ),
      ),
    );

    const filhoId = idDoFilhoPlanejado(paiId, 0);
    expect(db.store[`produtos/${filhoId}`]?.data.paiId).toBe(paiId);
    expect(db.writes.filter((w) => w.path.includes('/variashopee/'))).toEqual([]);
    expect(resultado.variacoes).toMatchObject({ total: 1, criadas: 1, semLink: 1 });
  });

  it('um anúncio SEM modelos não escreve nenhum `variashopee`', async () => {
    const db = new FakeDb();

    const resultado = await importarAnuncioShopee(deps(db), anuncioSimples());

    expect(db.writes.filter((w) => w.path.includes('/variashopee/'))).toEqual([]);
    expect(resultado.variacoes).toMatchObject({ total: 0, criadas: 0, semLink: 0 });
  });

  it('um anúncio de UM modelo vira pai + UM filho, com o `sku` = `model_sku` verbatim', async () => {
    const db = new FakeDb();
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);

    await importarAnuncioShopee(
      deps(db),
      item(
        { has_model: true },
        modelos(
          [
            {
              model_id: MODEL_A,
              tier_index: [0],
              model_sku: 'CAM-001-AZ',
              price_info: PRECO_BRL,
            },
          ],
          TIER_COR,
        ),
      ),
    );

    const filhoId = idDoFilhoPlanejado(paiId, MODEL_A);
    // ⛔ Nunca um sufixo de membro único: o `sku` do filho é o do modelo, inteiro.
    expect(db.store[`produtos/${filhoId}`]?.data.sku).toBe('CAM-001-AZ');
    expect(db.store[`produtos/${paiId}`]?.data.filhoUnicoId).toBe(filhoId);
  });
});

/* ------------------------------ 7. o resultado ---------------------------- */

describe('importarAnuncioShopee — os contadores', () => {
  it('reporta o produto criado, o nome e os três blocos', async () => {
    const db = new FakeDb();
    const bucket = new FakeBucket();

    const resultado = await importarAnuncioShopee(
      deps(db, {
        options: opcoes(),
        bucket: asBucket(bucket),
        fetchImpl: fetchDeFoto(),
      }),
      item(
        {
          has_model: true,
          image: { image_url_list: [URL_FOTO], image_id_list: ['img-1'] },
        },
        modelos([
          { model_id: MODEL_A, tier_index: [0, 0], price_info: PRECO_BRL },
          { model_id: MODEL_B, tier_index: [1, 0], price_info: PRECO_BRL },
        ]),
      ),
    );

    expect(resultado).toMatchObject({
      produtoId: idDoPaiPlanejado(INTEGRACAO, ITEM_ID),
      criado: true,
      nome: 'Camiseta Básica',
      variacoes: { total: 2, criadas: 2, semLink: 0 },
      fotos: { importadas: 1, ignoradas: 0, falhas: 0 },
    });
    // O endereçamento por conteúdo: o id do arquivo é o sha512 dos bytes que
    // subiram, e é por ele que uma reimportação não sobe a mesma foto de novo.
    const arquivoId = productArquivoId(idDoPaiPlanejado(INTEGRACAO, ITEM_ID), HASH_FOTO);
    expect(bucket.saved[0]?.bytes.toString()).toBe(BYTES_FOTO.toString());
    expect(db.store[`arquivos/${arquivoId}`]).toBeDefined();
  });

  it('`criado` vira FALSE quando a criação perde para um ALREADY_EXISTS', async () => {
    const db = new FakeDb();
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);
    // Outro gravador criou o documento no id determinístico — e com um `sku`
    // que a rung 2 não casa, para que a cascata continue não resolvendo nada.
    db.seed(`produtos/${paiId}`, { nome: 'De outro', sku: 'OUTRO-SKU', paiId: null });

    const resultado = await importarAnuncioShopee(deps(db), anuncioSimples());

    expect(resultado.criado).toBe(false);
    expect(resultado.produtoId).toBe(paiId);
  });
});

/* -------------------------------- 8. os memos ----------------------------- */

describe('importarAnuncioShopee — o memo do despacho', () => {
  it('dois anúncios com o MESMO deps fazem UMA leitura de `grupoDeVariacoes`', async () => {
    const db = new FakeDb();
    const compartilhado = deps(db, { grupos: criarMemoDeGrupos(asDb(db)) });

    await importarAnuncioShopee(
      compartilhado,
      anuncioComModelosSemTiers(ITEM_ID, 'CAM-001', MODEL_A),
    );
    await importarAnuncioShopee(
      compartilhado,
      anuncioComModelosSemTiers(OUTRO_ITEM_ID, 'CAM-002', MODEL_B),
    );

    expect(consultasDeGrupo(db)).toHaveLength(1);
  });

  it('o memo ABSORVE o que o DESPACHO escreve: o segundo anúncio não conflita nem replaneja', async () => {
    // As duas metades do envelhecimento, num despacho só: o segundo anúncio
    // CASA o `Cor` que o primeiro criou (sem absorver, ele planejaria a mesma
    // criação e perderia para um ALREADY_EXISTS) e PATCHEIA o `Tamanho` que o
    // primeiro já patcheou (sem absorver, o carimbo do memo é o velho e o
    // update perde a precondição). Qualquer uma das duas gasta a única
    // retentativa do item contra ele mesmo.
    const db = new FakeDb();
    semearGrupoTamanho(db);
    const compartilhado = deps(db, { grupos: criarMemoDeGrupos(asDb(db)) });

    await importarAnuncioShopee(
      compartilhado,
      anuncioDeTiers(ITEM_ID, 'CAM-001', MODEL_A, ['Azul'], ['M'], 0),
    );
    const resultado = await importarAnuncioShopee(
      compartilhado,
      anuncioDeTiers(OUTRO_ITEM_ID, 'CAM-002', MODEL_B, ['Azul', 'Verde'], ['M', 'G'], 1),
    );

    expect(resultado.variacoes.total).toBe(1);
    // ZERO conflitos e ZERO replanejamentos: um replano constrói um memo NOVO
    // (segunda leitura da coleção) e refaz o preparo inteiro (terceira cascata
    // de pai). Estas duas contagens são o espião do caminho da perda.
    expect(consultasDeGrupo(db)).toHaveLength(1);
    expect(cascatasDePai(db)).toHaveLength(2);
    // E o que ficou gravado é a UNIÃO dos dois anúncios, com o campo do Flutter
    // intacto no grupo que já existia.
    expect(nomesDeVariacao(db, 'g-tamanho')).toEqual(['M', 'G']);
    expect(nomesDeVariacao(db, 'n-cor')).toEqual(['Azul', 'Verde']);
    expect(db.store['grupoDeVariacoes/g-tamanho']?.data.campoSoDoFlutter).toBe('não modelado aqui');
  });

  it('uma perda no meio do despacho REINICIA o memo: o item 2 planeja contra o que a retentativa gravou', async () => {
    // O item 1 perde UMA vez a precondição do `Tamanho` — um gravador concorrente
    // entre a leitura do memo e o patch — e replaneja. O que a retentativa grava
    // (o patch do `Tamanho`, com o carimbo novo) tem de entrar no memo do
    // DESPACHO, senão o item 2 planeja contra a coleção anterior à perda e gasta
    // a própria retentativa contra um irmão.
    const db = new FakeDb();
    semearGrupoTamanho(db);
    const compartilhado = deps(db, { grupos: criarMemoDeGrupos(asDb(db)) });
    const original = db.falhasDeUpdate.get.bind(db.falhasDeUpdate);
    let restantes = 1;
    vi.spyOn(db.falhasDeUpdate, 'get').mockImplementation((chave: string) => {
      if (chave === 'grupoDeVariacoes/g-tamanho' && restantes > 0) {
        restantes -= 1;
        return grpc(9, 'FAILED_PRECONDITION');
      }
      return original(chave);
    });

    await importarAnuncioShopee(
      compartilhado,
      anuncioDeTiers(ITEM_ID, 'CAM-001', MODEL_A, ['Azul'], ['M'], 0),
    );
    const resultado = await importarAnuncioShopee(
      compartilhado,
      anuncioDeTiers(OUTRO_ITEM_ID, 'CAM-002', MODEL_B, ['Azul', 'Verde'], ['M', 'G'], 1),
    );

    expect(resultado.variacoes.total).toBe(1);
    // ⛔ As duas contagens são o espião do caminho da perda, e o par é o que
    // separa "reiniciar" de "descartar": DUAS leituras da coleção — a inicial e
    // a releitura da invalidação — e TRÊS cascatas de pai, que são as três
    // tentativas (item 1, a retentativa dele, item 2). Com o memo descartado o
    // item 2 conflitaria, virando três leituras e quatro cascatas.
    expect(consultasDeGrupo(db)).toHaveLength(2);
    expect(cascatasDePai(db)).toHaveLength(3);
    // E o gravado é a união dos dois anúncios, com o campo do Flutter intacto.
    expect(nomesDeVariacao(db, 'g-tamanho')).toEqual(['M', 'G']);
    expect(nomesDeVariacao(db, 'n-cor')).toEqual(['Azul', 'Verde']);
    expect(db.store['grupoDeVariacoes/g-tamanho']?.data.campoSoDoFlutter).toBe('não modelado aqui');
  });

  it('⛔ um memo que não sabe reiniciar é DESCARTADO na retentativa — nunca replaneja contra o perdedor', async () => {
    const db = new FakeDb();
    semearGrupoCor(db);
    const doDespacho = criarMemoDeGrupos(asDb(db));
    // Um `MemoDeGrupos` legal sem `invalidar` — a forma que o tipo permite.
    const semReset = { carregar: () => doDespacho.carregar() };
    const original = db.falhasDeUpdate.get.bind(db.falhasDeUpdate);
    let restantes = 1;
    vi.spyOn(db.falhasDeUpdate, 'get').mockImplementation((chave: string) => {
      if (chave === 'grupoDeVariacoes/g-cor' && restantes > 0) {
        restantes -= 1;
        return grpc(9, 'FAILED_PRECONDITION');
      }
      return original(chave);
    });

    const resultado = await importarAnuncioShopee(
      deps(db, { grupos: semReset }),
      item(
        { has_model: true },
        modelos(
          [
            { model_id: MODEL_A, tier_index: [0], price_info: PRECO_BRL },
            { model_id: MODEL_B, tier_index: [1], price_info: PRECO_BRL },
          ],
          TIER_COR,
        ),
      ),
    );

    expect(resultado.variacoes.total).toBe(2);
    expect(consultasDeGrupo(db)).toHaveLength(2);
  });

  it('⛔ um anúncio SEM modelos não lê `grupoDeVariacoes` nenhuma vez', async () => {
    const db = new FakeDb();

    await importarAnuncioShopee(
      deps(db, { grupos: criarMemoDeGrupos(asDb(db)) }),
      anuncioSimples(),
    );

    expect(consultasDeGrupo(db)).toEqual([]);
  });

  it('um deps NOVO lê de novo — é assim que uma retentativa enxerga quem venceu', async () => {
    const db = new FakeDb();
    const entrada = anuncioComModelosSemTiers(ITEM_ID, 'CAM-001', MODEL_A);

    await importarAnuncioShopee(deps(db, { grupos: criarMemoDeGrupos(asDb(db)) }), entrada);
    await importarAnuncioShopee(deps(db, { grupos: criarMemoDeGrupos(asDb(db)) }), entrada);

    expect(consultasDeGrupo(db)).toHaveLength(2);
  });
});

/* ------------- 9. o carimbo do PREPARO (regra 7, camada 1) ---------------- */

/**
 * Um operador salvando o produto no editor: uma escrita do documento inteiro que
 * MOVE o carimbo, como um save real. Por `seed`, para ficar FORA de
 * `db.writes`, que então lista só as escritas do import.
 */
function salvarComoOperador(db: FakeDb, produtoId: string, campos: Record<string, unknown>): void {
  const caminho = `produtos/${produtoId}`;
  db.seed(caminho, { ...(db.store[caminho]?.data ?? {}), ...campos });
}

/**
 * Roda `escrever` UMA vez, na ÚLTIMA leitura do preparo — a linha de estoque do
 * pai, que `lerPreparo` lê depois do pai E de cada filho — e antes de qualquer
 * escrita do aplicar. A escrita cai, portanto, exatamente na janela
 * preparo → patch que a guarda do preço cobre, para o pai e para os filhos. O
 * replano relê o mesmo estoque, e é por isso que a escrita não se repete.
 */
function escreverNoFimDoPreparo(db: FakeDb, escrever: () => void): void {
  const colecao = db.collection.bind(db);
  let pendente = true;
  vi.spyOn(db, 'collection').mockImplementation((caminho: string) => {
    if (pendente && caminho === `produtos/${PAI_EXISTENTE}/estoques`) {
      pendente = false;
      escrever();
    }
    return colecao(caminho);
  });
}

/** Quantos patches de preço POUSARAM num produto — o perdedor não chega ao log. */
function patchesDePreco(db: FakeDb, produtoId: string): number {
  return db.patches.filter(
    (p) =>
      p.path === `produtos/${produtoId}` &&
      Object.keys(p.patch).some((k) => k.startsWith('precos.')),
  ).length;
}

const PRECO_DO_OPERADOR = { [TABELA_NORMAL_ID]: { valor: 30 } };

/** O anúncio de UM modelo cujo filho o ERP já tem (a rung 2, pelo `model_sku`). */
function anuncioDoFilhoExistente(): ItemLido {
  return item(
    { has_model: true },
    modelos(
      [
        {
          model_id: MODEL_A,
          tier_index: [0],
          model_sku: 'CAM-001-AZ',
          price_info: PRECO_BRL,
          stock_info_v2: ESTOQUE_7,
        },
      ],
      TIER_COR,
    ),
  );
}

function semearFilhoExistente(db: FakeDb): void {
  db.seed('produtos/filho-existente', {
    nome: 'Camiseta Básica Azul',
    sku: 'CAM-001-AZ',
    paiId: PAI_EXISTENTE,
    precos: PRECO_DO_OPERADOR,
  });
}

describe('o patch de preço afirma o carimbo da leitura do PREPARO', () => {
  it('⛔ uma escrita do operador ENTRE o preparo e o aplicar faz o patch do pai PERDER — nada revertido em silêncio', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db, { precos: PRECO_DO_OPERADOR });
    const plano = await prepararImportacaoShopee(deps(db), anuncioSimples());
    expect(plano.precosPai?.patch).toEqual({ [`precos.${TABELA_NORMAL_ID}`]: { valor: 99.9 } });

    // O operador salva o produto DEPOIS da leitura do preparo. Um carimbo relido
    // no aplicar seria o desta escrita, e o patch a desfaria sem erro nenhum.
    salvarComoOperador(db, PAI_EXISTENTE, {
      precos: { [TABELA_NORMAL_ID]: { valor: 35 } },
      propagatePriceToChildren: false,
    });

    await expect(aplicarImportacaoShopee(deps(db), plano)).rejects.toBeInstanceOf(
      ShopeePrecoDesatualizadoError,
    );
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data).toMatchObject({
      precos: { [TABELA_NORMAL_ID]: { valor: 35 } },
      propagatePriceToChildren: false,
    });
    // O patch é o passo 3: nada do PRODUTO foi escrito antes da perda.
    expect(passos(db, PAI_EXISTENTE)).toEqual(['categoria', 'categoria', 'categoria']);
  });

  it('sem escrita concorrente o MESMO plano pousa — as categorias gravadas antes não movem o carimbo', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db, { precos: PRECO_DO_OPERADOR });
    const plano = await prepararImportacaoShopee(deps(db), anuncioSimples());

    await aplicarImportacaoShopee(deps(db), plano);

    expect(passos(db, PAI_EXISTENTE)).toEqual([
      'categoria',
      'categoria',
      'categoria',
      'preco-pai',
      'produto-pai',
      'estoque-pai',
      'link-pai',
    ]);
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data.precos).toEqual({
      [TABELA_NORMAL_ID]: { valor: 99.9 },
    });
  });

  it('o importador inteiro: sem escrita concorrente pousa na PRIMEIRA tentativa', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db, { precos: PRECO_DO_OPERADOR });

    await importarAnuncioShopee(deps(db), anuncioSimples());

    // UMA cascata de pai = zero replanos: nada que o import grava antes do
    // patch toca o documento do produto.
    expect(cascatasDePai(db)).toHaveLength(1);
    expect(patchesDePreco(db, PAI_EXISTENTE)).toBe(1);
  });

  it('uma escrita concorrente na janela ⇒ UM replano contra a leitura nova ⇒ o preço é RE-DERIVADO', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db, { precos: PRECO_DO_OPERADOR });

    escreverNoFimDoPreparo(db, () =>
      salvarComoOperador(db, PAI_EXISTENTE, {
        precos: { [TABELA_NORMAL_ID]: { valor: 35 }, 'tab-atacado': { valor: 28 } },
      }),
    );

    const resultado = await importarAnuncioShopee(deps(db), anuncioSimples());

    expect(resultado.produtoId).toBe(PAI_EXISTENTE);
    // DUAS cascatas: a primeira tentativa perdeu e o item foi replanejado — o
    // retry nunca reaplica o patch do perdedor.
    expect(cascatasDePai(db)).toHaveLength(2);
    expect(patchesDePreco(db, PAI_EXISTENTE)).toBe(1);
    // `sobrescreverPreco` (o padrão) re-deriva a tabela da conta sobre a leitura
    // NOVA; a tabela vizinha que o operador gravou fica.
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data.precos).toEqual({
      [TABELA_NORMAL_ID]: { valor: 99.9 },
      'tab-atacado': { valor: 28 },
    });
  });

  it('⛔ o operador forma a FAMÍLIA na janela ⇒ o replano vê o filho e o preço dele é RESPEITADO', async () => {
    // O gravador de família do ERP (`buildMembroUnicoWriteOps`) grava o filho E
    // o `filhoUnicoId` do pai na mesma escrita atômica — é o carimbo do PAI que
    // se move, e a guarda o vê. Com a releitura no aplicar, o patch pousaria num
    // pai que agora tem filho, com estoque, e o gatilho levaria o preço ao filho.
    const db = new FakeDb();
    semearPaiComVinculo(db, { precos: PRECO_DO_OPERADOR });

    escreverNoFimDoPreparo(db, () => {
      db.seed('produtos/filho-do-operador', { nome: 'Unidade', paiId: PAI_EXISTENTE });
      salvarComoOperador(db, PAI_EXISTENTE, { filhoUnicoId: 'filho-do-operador' });
    });

    await importarAnuncioShopee(deps(db), anuncioSimples());

    expect(cascatasDePai(db)).toHaveLength(2);
    expect(patchesDePreco(db, PAI_EXISTENTE)).toBe(0);
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data.precos).toEqual(PRECO_DO_OPERADOR);
    // E o replano também recusa o estoque de um pai que agora tem filho.
    expect(db.idsEm(`produtos/${PAI_EXISTENTE}/estoques`)).toEqual([]);
  });

  it('RESÍDUO documentado: um filho criado SEM escrever no pai não move o carimbo — o patch pousa', async () => {
    // Fixa a FRONTEIRA que `estoquePrecos.ts` documenta, não um comportamento
    // desejado: a precondição é de UM documento, e um filho gravado sozinho é
    // outro documento. Quem fechar esta janela atualiza este teste e o texto.
    const db = new FakeDb();
    semearPaiComVinculo(db, { precos: PRECO_DO_OPERADOR });

    escreverNoFimDoPreparo(db, () =>
      db.seed('produtos/filho-solto', { nome: 'Unidade', paiId: PAI_EXISTENTE }),
    );

    await importarAnuncioShopee(deps(db), anuncioSimples());

    expect(cascatasDePai(db)).toHaveLength(1);
    expect(db.store[`produtos/${PAI_EXISTENTE}`]?.data.precos).toEqual({
      [TABELA_NORMAL_ID]: { valor: 99.9 },
    });
  });

  it('⛔ o FILHO também: uma escrita no filho entre o preparo e o aplicar faz o patch dele PERDER', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    semearFilhoExistente(db);
    const plano = await prepararImportacaoShopee(deps(db), anuncioDoFilhoExistente());
    expect(plano.filhos[0]?.precos?.patch).toEqual({
      [`precos.${TABELA_NORMAL_ID}`]: { valor: 99.9 },
    });

    salvarComoOperador(db, 'filho-existente', { precos: { [TABELA_NORMAL_ID]: { valor: 45 } } });

    await expect(aplicarImportacaoShopee(deps(db), plano)).rejects.toBeInstanceOf(
      ShopeePrecoDesatualizadoError,
    );
    expect(db.store['produtos/filho-existente']?.data.precos).toEqual({
      [TABELA_NORMAL_ID]: { valor: 45 },
    });
    const escritos = passos(db, PAI_EXISTENTE, ['filho-existente']);
    expect(escritos).not.toContain('preco-filho0');
    expect(escritos).not.toContain('produto-filho0');
  });

  it('o filho, sem escrita concorrente: taxonomia, pai e vínculo gravados antes NÃO movem o carimbo dele', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    semearFilhoExistente(db);

    await importarAnuncioShopee(deps(db), anuncioDoFilhoExistente());

    expect(cascatasDePai(db)).toHaveLength(1);
    expect(passos(db, PAI_EXISTENTE, ['filho-existente'])).toEqual([
      'taxonomia',
      'categoria',
      'categoria',
      'categoria',
      'produto-pai',
      'link-pai',
      'preco-filho0',
      'produto-filho0',
      'estoque-filho0',
      'link-filho0',
      'filho-unico',
    ]);
  });

  it('o filho, com escrita concorrente na janela ⇒ UM replano ⇒ o preço dele é re-derivado', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    semearFilhoExistente(db);

    escreverNoFimDoPreparo(db, () =>
      salvarComoOperador(db, 'filho-existente', {
        precos: { [TABELA_NORMAL_ID]: { valor: 45 } },
      }),
    );

    await importarAnuncioShopee(deps(db), anuncioDoFilhoExistente());

    expect(cascatasDePai(db)).toHaveLength(2);
    expect(patchesDePreco(db, 'filho-existente')).toBe(1);
    expect(db.store['produtos/filho-existente']?.data.precos).toEqual({
      [TABELA_NORMAL_ID]: { valor: 99.9 },
    });
  });
});

/* --------------- 10. `kitNativo` no vínculo, e quem o lê ------------------ */

describe('importarAnuncioShopee — `kitNativo` no vínculo da listagem', () => {
  /** Os `prodshopee` sob um pai — caminho e dados. */
  function vinculosDe(
    db: FakeDb,
    paiId: string,
  ): { caminho: string; dados: Record<string, unknown> }[] {
    return Object.entries(db.store)
      .filter(([p]) => p.startsWith(`produtos/${paiId}/prodshopee/`))
      .map(([caminho, doc]) => ({ caminho, dados: doc.data as Record<string, unknown> }));
  }

  it('um anúncio COMUM grava `kitNativo: false` no prodshopee criado — um false é DADO, não ausência', async () => {
    for (const tag of [{ kit: false }, null]) {
      const db = new FakeDb();
      const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);

      await importarAnuncioShopee(deps(db), anuncioSimples({ tag }));

      const vinculos = vinculosDe(db, paiId);
      expect(vinculos).toHaveLength(1);
      expect(vinculos[0]?.dados).toHaveProperty('kitNativo', false);
    }
  });

  it('⛔ um re-import sobre um vínculo antigo (null) ou errado (true) grava false no MESMO documento', async () => {
    for (const armazenado of [null, true]) {
      const db = new FakeDb();
      semearPaiComVinculo(db);
      db.seed(`produtos/${PAI_EXISTENTE}/prodshopee/link-1`, {
        item_id: ITEM_ID,
        contaProdutoShopeeOuterRef: REF_CONTA,
        kitNativo: armazenado,
      });

      await importarAnuncioShopee(deps(db), anuncioSimples());

      // O ramo de MERGE: nenhum segundo vínculo, e o campo escrito é o novo.
      expect(vinculosDe(db, PAI_EXISTENTE).map((v) => v.caminho)).toEqual([
        `produtos/${PAI_EXISTENTE}/prodshopee/link-1`,
      ]);
      expect(vinculosDe(db, PAI_EXISTENTE)[0]?.dados.kitNativo).toBe(false);
    }
  });

  it('⛔ uma edição do ERP PENDENTE no vínculo: o conteúdo fica, o resto do vínculo converge, e o resultado avisa', async () => {
    const db = new FakeDb();
    semearPaiComVinculo(db);
    db.seed(`produtos/${PAI_EXISTENTE}/prodshopee/link-1`, {
      item_id: ITEM_ID,
      contaProdutoShopeeOuterRef: REF_CONTA,
      item_name: 'Editado no ERP',
      kitNativo: true,
      edicaoErpRevisao: 2,
      edicaoErpPendenteEm: AGORA - 1000,
    });

    const res = await importarAnuncioShopee(deps(db), anuncioSimples());

    const vinculo = vinculosDe(db, PAI_EXISTENTE)[0]?.dados ?? {};
    expect(res.edicaoErpPreservada).toBe(true);
    expect(vinculo.item_name).toBe('Editado no ERP'); // content: left alone
    expect(vinculo.kitNativo).toBe(false); // non-content: still converges
    expect(vinculo.edicaoErpPendenteEm).toBe(AGORA - 1000); // the import never clears it
    expect(vinculo.edicaoErpRevisao).toBe(2);
  });

  it('NEAR-MISS: sem edição pendente o import sobrescreve o conteúdo e NÃO marca a preservação', async () => {
    for (const pendente of [null, 0]) {
      const db = new FakeDb();
      semearPaiComVinculo(db);
      db.seed(`produtos/${PAI_EXISTENTE}/prodshopee/link-1`, {
        item_id: ITEM_ID,
        contaProdutoShopeeOuterRef: REF_CONTA,
        item_name: 'Nome antigo',
        edicaoErpRevisao: 2,
        edicaoErpPendenteEm: pendente,
      });

      const res = await importarAnuncioShopee(deps(db), anuncioSimples());

      expect(res.edicaoErpPreservada).toBeUndefined();
      expect(vinculosDe(db, PAI_EXISTENTE)[0]?.dados.item_name).not.toBe('Nome antigo');
    }
  });

  it('um re-import byte-idêntico mantém `kitNativo: false`', async () => {
    const db = new FakeDb();
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);
    await importarAnuncioShopee(deps(db), anuncioDeDoisTiers());
    await importarAnuncioShopee(deps(db), anuncioDeDoisTiers());

    const vinculos = vinculosDe(db, paiId);
    expect(vinculos).toHaveLength(1);
    expect(vinculos[0]?.dados.kitNativo).toBe(false);
  });

  it('IDA E VOLTA: o vínculo de um anúncio comum ENVIA no passo 12 e não recusa nos passos 11/13 — nem com o produto ehKit', async () => {
    const db = new FakeDb();
    const paiId = idDoPaiPlanejado(INTEGRACAO, ITEM_ID);
    await importarAnuncioShopee(deps(db), anuncioSimples());
    const vinculo = vinculosDe(db, paiId)[0]?.dados ?? {};
    // ⚠️ O catálogo legado: um kit do ERP É um anúncio comum na Shopee. Se o
    // produto decidisse, o estoque e o preço de milhares de kits parariam.
    const produtoKitDoErp = { ehKit: true, ehKitVirtual: true };

    expect(podeEnviarEstoqueShopee(vinculo, produtoKitDoErp, { nowMs: AGORA })).toEqual({
      enviar: true,
    });
    expect(kitNativoDoAnuncio(vinculo, produtoKitDoErp)).toBe(false);
  });
});

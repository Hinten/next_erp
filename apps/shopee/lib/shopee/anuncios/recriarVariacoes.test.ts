/**
 * The pure half of the re-creation guard: which live model each ERP variation
 * replaces, and what the operator's confirmation covers. The sequence it guards
 * (ask, pause, re-create, stock, re-list) is driven in `publicarAnuncio.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { shopeeModelListPayloadSchema } from '@delfrance/integrations-shopee';
import { varianteFakePath } from '@delfrance/schemas';

import type { EntradaDeModelos } from './planoPublicacao';
import {
  SEM_AUTORIZACAO_DE_RECRIACAO,
  conferirDecisao,
  decidirModelos,
  resumirRecriacao,
} from './recriarVariacoes';
import type { FilhoParaPublicar, ModeloArmazenado } from './tiersPublicacao';

const ITEM_ID = 2500139861;
const CATEGORIA = 100017;
const TAMANHOS = ['P', 'M', 'G'];

/** One ERP variation: a size, in the only colour. */
function filho(tamanho: string, over: Partial<FilhoParaPublicar> = {}): FilhoParaPublicar {
  return {
    produtoId: `f-${tamanho}`,
    sku: `SKU-${tamanho}`,
    gtin: null,
    ordem: TAMANHOS.indexOf(tamanho),
    variacoesUid: [varianteFakePath('g-tam', tamanho), varianteFakePath('g-cor', 'verde')],
    preco: 50,
    estoque: 5,
    fotos: [],
    linkModelId: null,
    linkDocId: null,
    tierIndexArmazenado: null,
    ...over,
  };
}

function vinculo(tamanho: string, modelId: number): ModeloArmazenado {
  return {
    produtoId: `f-${tamanho}`,
    linkDocId: `l-${tamanho}`,
    modelId,
    modelSku: null,
    tierIndex: [TAMANHOS.indexOf(tamanho)],
  };
}

function entrada(over: Partial<EntradaDeModelos> = {}): EntradaDeModelos {
  const grupo = (grupoId: string, nome: string, ordem: number, opcoes: readonly string[]) => ({
    grupoId,
    nome,
    ordem,
    permiteFotos: false,
    variacoes: opcoes.map((o, i) => ({ varianteId: o, nome: o, ordem: i })),
    linksVariacoesShopee: null,
  });
  return {
    integracaoId: 'int-1',
    produtoPaiId: 'pai',
    categoryId: CATEGORIA,
    grupos: [grupo('g-tam', 'Tamanho', 1, TAMANHOS), grupo('g-cor', 'Cor', 2, ['verde'])],
    filhos: TAMANHOS.map((t) => filho(t)),
    bandaDeEstoque: null,
    bandaNomeDoTier: null,
    bandaNomeDaOpcao: null,
    imagensDeOpcao: null,
    armazenados: [],
    ...over,
  };
}

interface Vivo {
  readonly id: number;
  readonly tamanho: string;
  readonly sku?: string;
  readonly preco?: number;
  readonly estoque?: number;
}

/** The listing as Shopee has it: sizes only. */
function viva(modelos: readonly Vivo[]) {
  return shopeeModelListPayloadSchema.parse({
    tier_variation: [{ name: 'Tamanho', option_list: TAMANHOS.map((option) => ({ option })) }],
    standardise_tier_variation: null,
    model: modelos.map((m) => ({
      model_id: m.id,
      tier_index: [TAMANHOS.indexOf(m.tamanho)],
      model_sku: m.sku ?? '',
      price_info: [{ original_price: m.preco ?? 50, current_price: m.preco ?? 50 }],
      stock_info_v2: { summary_info: { total_available_stock: m.estoque ?? 10 } },
    })),
  });
}

const VIVOS: readonly Vivo[] = [
  { id: 1, tamanho: 'P', sku: 'SKU-P' },
  { id: 2, tamanho: 'M', sku: 'SKU-M' },
  { id: 3, tamanho: 'G', sku: 'SKU-G' },
];

const controle = { autorizacao: SEM_AUTORIZACAO_DE_RECRIACAO, statusAntes: null, pausado: false };

function resumo(e: EntradaDeModelos, modelos: readonly Vivo[]) {
  return resumirRecriacao(decidirModelos(e, viva(modelos), ITEM_ID), controle, ITEM_ID);
}

/** `produtoId` → the name of the live variation it replaces. */
function pares(e: EntradaDeModelos, modelos: readonly Vivo[]) {
  return resumo(e, modelos).variacoes.map((v) => [v.produtoId, v.antes?.nome ?? null]);
}

describe('resumirRecriacao — quem substitui quem', () => {
  it('pelo SKU, quando nada está vinculado', () => {
    expect(pares(entrada(), VIVOS)).toEqual([
      ['f-P', 'P'],
      ['f-M', 'M'],
      ['f-G', 'G'],
    ]);
  });

  it('o vínculo gravado vence um SKU que aponta para outra variação', () => {
    const trocados = [
      { id: 1, tamanho: 'P', sku: 'SKU-M' },
      { id: 2, tamanho: 'M', sku: 'SKU-P' },
      { id: 3, tamanho: 'G', sku: 'SKU-G' },
    ];
    const armazenados = [vinculo('P', 1), vinculo('M', 2)];
    expect(pares(entrada({ armazenados }), trocados)).toEqual([
      ['f-P', 'P'],
      ['f-M', 'M'],
      ['f-G', 'G'],
    ]);
  });

  it('uma variação que só o ERP tem é nova; uma que só a Shopee tem sai do anúncio', () => {
    expect(pares(entrada(), VIVOS.slice(0, 2))).toEqual([
      ['f-P', 'P'],
      ['f-M', 'M'],
      ['f-G', null],
    ]);
    const semG = entrada({ filhos: [filho('P'), filho('M')] });
    expect(resumo(semG, VIVOS).variacoes.at(-1)).toEqual({
      produtoId: null,
      antes: { nome: 'G', preco: 50, estoque: 10 },
      depois: null,
      preco: 'livre',
    });
  });

  it.each([
    [
      'um SKU que não bate',
      entrada({ filhos: [filho('P'), filho('M'), filho('G', { sku: 'OUTRO' })] }),
      VIVOS,
    ],
    [
      'o mesmo SKU em duas variações da Shopee',
      entrada(),
      [VIVOS[0]!, VIVOS[1]!, { ...VIVOS[2]!, sku: 'SKU-M' }],
    ],
    [
      'o mesmo SKU em duas variações do ERP',
      entrada({ filhos: [filho('P'), filho('M', { sku: 'SKU-P' }), filho('G')] }),
      VIVOS,
    ],
    [
      'um SKU que só difere na caixa',
      entrada({ filhos: [filho('P', { sku: 'sku-p' }), filho('M'), filho('G')] }),
      VIVOS,
    ],
    [
      'SKUs vazios dos dois lados',
      entrada({ filhos: TAMANHOS.map((t) => filho(t, { sku: '' })) }),
      [],
    ],
  ])('⛔ %s, sobrando dos dois lados: recusa em vez de adivinhar', (rotulo, e, modelos) => {
    const lidos = modelos.length > 0 ? modelos : VIVOS.map((m) => ({ ...m, sku: '' }));
    expect(() => resumo(e, lidos), rotulo).toThrowError(
      expect.objectContaining({ motivo: 'variacao-sem-vinculo', itemId: ITEM_ID }),
    );
  });
});

describe('resumirRecriacao — a assinatura', () => {
  const base = resumo(entrada(), VIVOS).assinatura;

  it('não muda com o estoque, nem com a ordem em que a Shopee lista', () => {
    expect(
      resumo(
        entrada(),
        [...VIVOS].reverse().map((m) => ({ ...m, estoque: 1 })),
      ).assinatura,
    ).toBe(base);
    const menosEstoque = entrada({ filhos: TAMANHOS.map((t) => filho(t, { estoque: 3 })) });
    expect(resumo(menosEstoque, VIVOS).assinatura).toBe(base);
  });

  it('⛔ muda com um centavo na Shopee ou no ERP, um modelo a menos ou uma opção renomeada', () => {
    const [p, ...resto] = VIVOS;
    const outras = [
      resumo(entrada(), [{ ...p!, preco: 50.01 }, ...resto]),
      resumo(entrada({ filhos: [filho('P', { preco: 50.01 }), filho('M'), filho('G')] }), VIVOS),
      resumo(entrada(), resto),
      resumo(entrada(), [{ ...p!, id: 9 }, ...resto]),
      resumo(
        entrada({
          grupos: entrada().grupos.map((g) =>
            g.grupoId === 'g-cor' ? { ...g, nome: 'Cores' } : g,
          ),
        }),
        VIVOS,
      ),
    ].map((r) => r.assinatura);
    expect(new Set([base, ...outras]).size).toBe(outras.length + 1);
  });
});

describe('resumirRecriacao — o preço', () => {
  const limites = { maxAltaPct: null, maxQuedaPct: 50 };
  const veredicto = (preco: number) => {
    const decisao = decidirModelos(
      entrada({ filhos: [filho('P')] }),
      viva([{ ...VIVOS[0]!, preco }]),
      ITEM_ID,
    );
    const autorizacao = { ...SEM_AUTORIZACAO_DE_RECRIACAO, limites };
    return resumirRecriacao(decisao, { ...controle, autorizacao }, ITEM_ID).variacoes[0]?.preco;
  };

  it('igual ou subindo é livre; um centavo a menos pede permissão; acima de 50 % é bloqueado', () => {
    // O preço do ERP é 50.
    expect(veredicto(50)).toBe('livre');
    expect(veredicto(1)).toBe('livre');
    expect(veredicto(50.01)).toBe('autorizar');
    expect(veredicto(100)).toBe('autorizar');
    expect(veredicto(100.01)).toBe('bloqueado');
  });

  it('um preço que a Shopee não mostra pede permissão', () => {
    expect(veredicto(0)).toBe('autorizar');
  });
});

describe('conferirDecisao', () => {
  it('nenhuma variação viva ⇒ não há o que recriar, e ninguém é perguntado', () => {
    const decisao = decidirModelos(entrada(), viva([]), ITEM_ID);
    expect(decisao).toMatchObject({ recria: false, plano: { acao: 'init' } });
    expect(() => conferirDecisao(decisao, controle, ITEM_ID)).not.toThrow();
  });

  it('o ERP sem variação nenhuma não apaga as da Shopee', () => {
    const vazio = entrada({ filhos: [], armazenados: [vinculo('P', 1)] });
    const decisao = decidirModelos(vazio, viva(VIVOS), ITEM_ID);
    expect(decisao.recria).toBe(true);
    expect(() => conferirDecisao(decisao, controle, ITEM_ID)).toThrowError(
      expect.objectContaining({ motivo: 'variacao-sem-vinculo' }),
    );
  });
});

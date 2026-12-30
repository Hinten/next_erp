import { describe, expect, it } from 'vitest';
import { ESTADO_ANUNCIO_SHOPEE } from './shopeeLink';
import {
  CODIGO_RASCUNHO_SHOPEE,
  camposDoRascunhoShopee,
  type CamposRascunhoShopee,
} from './shopeeRascunho';
import {
  decidirCriacaoShopee,
  decidirEdicaoShopee,
  type DecisaoDeEdicaoShopee,
} from './shopeeEdicaoRascunho';

/**
 * The decision the draft route AND the MCP proposal save through. The route's
 * own suite (`apps/shopee/lib/shopee/anuncios/rascunho.test.ts`) drives every
 * refusal through it; these pin the shared contract by itself.
 */
const AGORA = 1_760_000_000_000;
const CONTA = 'documents/integracao/conta';
const rascunho = {
  contaProdutoShopeeOuterRef: CONTA,
  item_id: null,
  item_name: 'Camiseta',
  description: 'Algodão',
  category_id: 100,
  brand_id: 77,
  original_brand_name: 'Acme',
  attributes: [
    {
      attribute_id: 1,
      attribute_value_list: [{ value_id: 2, original_value_name: 'Azul', value_unit: '' }],
    },
  ],
};
const publicado = { ...rascunho, item_id: 987, estadoAnuncio: ESTADO_ANUNCIO_SHOPEE.ativo };

function editar(
  raw: Record<string, unknown> | null,
  patch: Partial<CamposRascunhoShopee>,
  over: Partial<Parameters<typeof decidirEdicaoShopee>[0]> = {},
): DecisaoDeEdicaoShopee {
  return decidirEdicaoShopee({
    raw,
    integracaoId: 'conta',
    linkDocId: 'L',
    alvo: raw?.item_id == null ? 'rascunho' : 'anuncio',
    base: raw === null ? {} : camposDoRascunhoShopee(raw),
    patch,
    nowMs: AGORA,
    ...over,
  });
}
const codigo = (d: DecisaoDeEdicaoShopee) => (d.tipo === 'recusa' ? d.recusa.code : d.tipo);

describe('decidirEdicaoShopee', () => {
  it('um rascunho grava só o campo que mudou, sem os carimbos de edição', () => {
    expect(editar(rascunho, { item_name: 'Camiseta azul', description: 'Algodão' })).toEqual({
      tipo: 'gravar',
      escrita: { item_name: 'Camiseta azul', ultimaModificacao: AGORA },
      gravados: ['item_name'],
    });
  });

  it('um anúncio publicado soma a revisão e marca a edição como não enviada', () => {
    expect(editar({ ...publicado, edicaoErpRevisao: 4 }, { item_name: 'Novo' })).toMatchObject({
      escrita: { item_name: 'Novo', edicaoErpRevisao: 5, edicaoErpPendenteEm: AGORA },
    });
  });

  it('PAR: reenviar o valor gravado não grava nada', () => {
    for (const raw of [rascunho, publicado]) {
      expect(editar(raw, { item_name: 'Camiseta', description: 'Algodão' })).toEqual({
        tipo: 'sem-mudanca',
      });
    }
  });

  it('⛔ QUASE: a mesma marca com OUTRO nome grava o par', () => {
    expect(
      editar(rascunho, { marca: { brand_id: 77, original_brand_name: 'ACME' } }),
    ).toMatchObject({ escrita: { brand_id: 77, original_brand_name: 'ACME' } });
    expect(editar(rascunho, { marca: { brand_id: 77, original_brand_name: 'Acme' } })).toEqual({
      tipo: 'sem-mudanca',
    });
  });

  it('a base divergente é conflito, e nomeia o que está gravado', () => {
    const d = editar(rascunho, { item_name: 'Novo' }, { base: { item_name: 'Antigo' } });
    expect(d).toMatchObject({
      recusa: {
        code: CODIGO_RASCUNHO_SHOPEE.conflito,
        conflitos: [{ campo: 'item_name', atual: 'Camiseta' }],
      },
    });
  });

  it('trocar a categoria limpa os atributos do rascunho e é recusado no anúncio publicado', () => {
    expect(editar(rascunho, { category_id: 200 })).toMatchObject({
      escrita: { category_id: 200, attributes: null },
      gravados: ['category_id', 'attributes'],
    });
    expect(codigo(editar(publicado, { category_id: 200 }))).toBe(
      CODIGO_RASCUNHO_SHOPEE.anuncioEdicaoInvalida,
    );
  });

  it('recusa o vínculo ausente, de outra conta, e o alvo errado', () => {
    const patch = { item_name: 'Novo' };
    expect(codigo(editar(null, patch))).toBe(CODIGO_RASCUNHO_SHOPEE.inexistente);
    expect(codigo(editar(rascunho, patch, { integracaoId: 'outra' }))).toBe(
      CODIGO_RASCUNHO_SHOPEE.inexistente,
    );
    expect(codigo(editar(publicado, patch, { alvo: 'rascunho' }))).toBe(
      CODIGO_RASCUNHO_SHOPEE.jaPublicado,
    );
    expect(codigo(editar(rascunho, patch, { alvo: 'anuncio' }))).toBe(
      CODIGO_RASCUNHO_SHOPEE.anuncioNaoEditavel,
    );
    expect(codigo(editar({ ...publicado, kitNativo: true }, patch))).toBe(
      CODIGO_RASCUNHO_SHOPEE.anuncioNaoEditavel,
    );
  });

  it('a trava de publicação é lida no instante da ESCRITA', () => {
    const preso = {
      ...rascunho,
      publicacaoEmCurso: { desde: AGORA, expiraEm: AGORA + 60_000, token: 't' },
    };
    const agora = editar(preso, { item_name: 'Novo' });
    const depois = editar(preso, { item_name: 'Novo' }, { nowMs: AGORA + 86_400_000 });
    expect(codigo(agora)).toBe(CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento);
    expect(codigo(depois)).not.toBe(CODIGO_RASCUNHO_SHOPEE.publicacaoEmAndamento);
  });
});

describe('decidirCriacaoShopee', () => {
  const criar = (over: Partial<Parameters<typeof decidirCriacaoShopee>[0]> = {}) =>
    decidirCriacaoShopee({
      produto: { nome: 'Camiseta', paiId: null },
      vinculos: [],
      integracaoId: 'conta',
      contaOuterRef: CONTA,
      produtoId: 'P',
      linkDocId: 'L',
      conteudo: {},
      confirmarSegundoAnuncio: false,
      nowMs: AGORA,
      ...over,
    });

  it('usa o nome do produto como título e deixa o resto nulo', () => {
    expect(criar()).toEqual({
      tipo: 'gravar',
      dados: {
        contaProdutoShopeeOuterRef: CONTA,
        item_id: null,
        item_name: 'Camiseta',
        description: null,
        category_id: null,
        brand_id: null,
        original_brand_name: null,
        attributes: null,
        dataCadastro: AGORA,
        ultimaModificacao: AGORA,
      },
    });
  });

  it('recusa variação, kit virtual, produto ausente e produto sem nome', () => {
    for (const produto of [
      null,
      { nome: 'P', paiId: 'pai' },
      { nome: 'K', ehKit: true, ehKitVirtual: true, componentesKit: { C: { quantidade: 1 } } },
      { nome: ' ' },
    ])
      expect(criar({ produto })).toMatchObject({ tipo: 'recusa' });
  });

  it('um segundo anúncio na conta exige confirmação; o próprio id não conta', () => {
    const vinculos = [{ id: 'X', data: publicado }];
    expect(criar({ vinculos })).toMatchObject({
      recusa: { code: CODIGO_RASCUNHO_SHOPEE.contaJaTemAnuncio },
    });
    expect(criar({ vinculos, confirmarSegundoAnuncio: true }).tipo).toBe('gravar');
    expect(criar({ vinculos: [{ id: 'L', data: rascunho }] }).tipo).toBe('gravar');
  });
});

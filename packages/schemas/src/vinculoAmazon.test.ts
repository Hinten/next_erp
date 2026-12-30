import { describe, expect, it } from 'vitest';
import { CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON } from './anunciosAoVivoAmazon';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ETIQUETA_AMAZON,
  CODIGO_ERRO_NFE_AMAZON,
} from './contaAmazon';
import { CODIGO_ERRO_DEFINICAO_AMAZON } from './definicaoAmazon';
import { CODIGO_ERRO_ESTOQUE_AMAZON } from './estoqueAmazon';
import * as barrel from './index';
import { CODIGO_ERRO_PRECO_AMAZON } from './precoAmazon';
import * as modulo from './vinculoAmazon';
import {
  CODIGO_ERRO_VINCULO_AMAZON,
  ESTOQUE_VINCULO_AMAZON,
  MAX_UNIDADES_SKU_VINCULO_AMAZON,
  MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  codigoErroVinculoAmazonSchema,
  corpoVinculoItemPedidoAmazonSchema,
  corpoVinculoSkuAmazonSchema,
  erroVinculoAmazonSchema,
  estoqueVinculoAmazonSchema,
  idIncidenteLinhaAmazon,
  motivoNaoEncontradoVinculoAmazonSchema,
  motivoRecusaVinculoAmazonSchema,
  orderItemIdDoIncidenteLinhaAmazon,
  reimportacaoVinculoAmazonSchema,
  respostaVinculoAmazonSchema,
  resultadoVinculoAmazonSchema,
  skuVinculoAmazonSchema,
} from './vinculoAmazon';

/** An invented ERP pedido document id: 64 lowercase hex characters. */
const PEDIDO = 'a'.repeat(64);

describe('★ the link routes’ codes', () => {
  it('pins every literal (apps/web keeps an exhaustive copy)', () => {
    expect(CODIGO_ERRO_VINCULO_AMAZON).toEqual({
      CORPO_INVALIDO: 'AMAZON_VINCULO_CORPO_INVALIDO',
      NAO_ENCONTRADO: 'AMAZON_VINCULO_NAO_ENCONTRADO',
      RECUSADO: 'AMAZON_VINCULO_RECUSADO',
      CONFIRMAR_PACOTE: 'AMAZON_VINCULO_CONFIRMAR_PACOTE',
      AMAZON_INDISPONIVEL: 'AMAZON_VINCULO_AMAZON_INDISPONIVEL',
      CONTA_INDISPONIVEL: 'AMAZON_VINCULO_CONTA_INDISPONIVEL',
    });
    for (const codigo of Object.values(CODIGO_ERRO_VINCULO_AMAZON)) {
      expect(codigo).toMatch(/^AMAZON_VINCULO_[A-Z_]+$/);
    }
  });

  it('★ every value is unique across ALL EIGHT sets: a copy of another set’s value reds', () => {
    const todos = [
      ...Object.values(CODIGO_ERRO_AMAZON),
      ...Object.values(CODIGO_ERRO_NFE_AMAZON),
      ...Object.values(CODIGO_ERRO_ETIQUETA_AMAZON),
      ...Object.values(CODIGO_ERRO_ESTOQUE_AMAZON),
      ...Object.values(CODIGO_ERRO_PRECO_AMAZON),
      ...Object.values(CODIGO_ERRO_VINCULO_AMAZON),
      ...Object.values(CODIGO_ERRO_DEFINICAO_AMAZON),
      ...Object.values(CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON),
    ];
    expect(new Set(todos).size).toBe(todos.length);
    // NEAR-MISS: the link body's code is ANOTHER code than the stock and price pushes'.
    expect(CODIGO_ERRO_VINCULO_AMAZON.CORPO_INVALIDO).not.toBe(
      CODIGO_ERRO_ESTOQUE_AMAZON.CORPO_INVALIDO,
    );
    expect(CODIGO_ERRO_VINCULO_AMAZON.CORPO_INVALIDO).not.toBe(
      CODIGO_ERRO_PRECO_AMAZON.CORPO_INVALIDO,
    );
    // NEAR-MISS: the definition routes' unavailable code is ANOTHER code than the link routes'.
    expect(CODIGO_ERRO_DEFINICAO_AMAZON.AMAZON_INDISPONIVEL).not.toBe(
      CODIGO_ERRO_VINCULO_AMAZON.AMAZON_INDISPONIVEL,
    );
    // NEAR-MISS: the live read's codes are OTHER codes than the definition routes'.
    expect(CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON.EDITOR_DESLIGADO).not.toBe(
      CODIGO_ERRO_DEFINICAO_AMAZON.EDITOR_DESLIGADO,
    );
  });

  it('pins every refusal and not-found slug', () => {
    expect(MOTIVO_RECUSA_VINCULO_AMAZON).toEqual({
      jaVinculado: 'ja-vinculado',
      vinculoAmbiguo: 'vinculo-ambiguo',
      unidadeComVariacoes: 'unidade-com-variacoes',
      naoListado: 'nao-listado',
      pai: 'pai',
      afn: 'afn',
      skuIlegivel: 'sku-ilegivel',
      pedidoNaoAmazon: 'pedido-nao-amazon',
      itemJaVinculado: 'item-ja-vinculado',
      itemSemSku: 'item-sem-sku',
    });
    expect(MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON).toEqual({
      conta: 'conta',
      produto: 'produto',
      pedido: 'pedido',
      item: 'item',
    });
  });

  it.each<[string, readonly string[], Record<string, string>]>([
    ['codigoErro', codigoErroVinculoAmazonSchema.options, CODIGO_ERRO_VINCULO_AMAZON],
    ['motivoRecusa', motivoRecusaVinculoAmazonSchema.options, MOTIVO_RECUSA_VINCULO_AMAZON],
    [
      'motivoNaoEncontrado',
      motivoNaoEncontradoVinculoAmazonSchema.options,
      MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON,
    ],
    ['resultado', resultadoVinculoAmazonSchema.options, RESULTADO_VINCULO_AMAZON],
    ['estoque', estoqueVinculoAmazonSchema.options, ESTOQUE_VINCULO_AMAZON],
    ['reimportacao', reimportacaoVinculoAmazonSchema.options, REIMPORTACAO_VINCULO_AMAZON],
  ])('the %s companion constant names exactly the enum’s members', (_nome, opcoes, constante) => {
    expect([...Object.values(constante)].sort()).toEqual([...opcoes].sort());
    expect(new Set(Object.values(constante)).size).toBe(opcoes.length);
  });

  it('every export reaches the package barrel', () => {
    for (const [nome, valor] of Object.entries(modulo)) {
      expect((barrel as Record<string, unknown>)[nome], nome).toBe(valor);
    }
  });
});

describe('★ the conta screen’s body', () => {
  const valido = { integracaoId: 'conta-1', sku: 'SKU-1', produtoId: 'p1' };

  it('parses the minimal body, and confirmarPacote absent, null or a boolean', () => {
    expect(corpoVinculoSkuAmazonSchema.parse(valido)).toEqual(valido);
    for (const confirmarPacote of [null, true, false]) {
      expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, confirmarPacote }).success).toBe(
        true,
      );
    }
  });

  it('★ is STRICT: an extra key is refused, never ignored', () => {
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, extra: 1 }).success).toBe(false);
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, asin: 'ASIN-UM' }).success).toBe(
      false,
    );
  });

  it('★ a SKU with whitespace at an end is refused; NEAR-MISS: an inner space passes', () => {
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, sku: ' X' }).success).toBe(false);
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, sku: 'X ' }).success).toBe(false);
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, sku: 'X\t' }).success).toBe(false);
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, sku: 'X Y' }).success).toBe(true);
  });

  it('the SKU is kept EXACT: never trimmed or case-folded', () => {
    expect(skuVinculoAmazonSchema.parse('sku-Ab')).toBe('sku-Ab');
  });

  it('the SKU length: 1 to the bound; NEAR-MISS: empty and one past the bound', () => {
    expect(MAX_UNIDADES_SKU_VINCULO_AMAZON).toBe(80);
    const limite = 'S'.repeat(MAX_UNIDADES_SKU_VINCULO_AMAZON);
    expect(skuVinculoAmazonSchema.safeParse(limite).success).toBe(true);
    expect(skuVinculoAmazonSchema.safeParse(`${limite}S`).success).toBe(false);
    expect(skuVinculoAmazonSchema.safeParse('').success).toBe(false);
  });

  it('the conta id follows the conta grammar; the produto id names one document', () => {
    expect(corpoVinculoSkuAmazonSchema.safeParse({ ...valido, integracaoId: 'a|b' }).success).toBe(
      false,
    );
    for (const produtoId of ['', 'a/b', '.', '..']) {
      expect(
        corpoVinculoSkuAmazonSchema.safeParse({ ...valido, produtoId }).success,
        produtoId,
      ).toBe(false);
    }
  });
});

describe('★ the order line’s body', () => {
  const valido = { pedidoId: PEDIDO, orderItemId: 'item-1', produtoId: 'p1' };

  it('parses the minimal body and confirmarPacote', () => {
    expect(corpoVinculoItemPedidoAmazonSchema.parse(valido)).toEqual(valido);
    expect(
      corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, confirmarPacote: true }).success,
    ).toBe(true);
  });

  it('★ has NO sku key: a body carrying one is refused; an extra key too', () => {
    expect('sku' in corpoVinculoItemPedidoAmazonSchema.shape).toBe(false);
    expect(corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, sku: 'SKU-1' }).success).toBe(
      false,
    );
    expect(corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, extra: 1 }).success).toBe(
      false,
    );
  });

  it('the pedido is a 64-hex document id; NEAR-MISSES: uppercase, 63 characters', () => {
    expect(
      corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, pedidoId: 'A'.repeat(64) }).success,
    ).toBe(false);
    expect(
      corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, pedidoId: 'a'.repeat(63) }).success,
    ).toBe(false);
  });

  it('the line and the produto each name one document', () => {
    expect(
      corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, orderItemId: 'a/b' }).success,
    ).toBe(false);
    expect(corpoVinculoItemPedidoAmazonSchema.safeParse({ ...valido, produtoId: '' }).success).toBe(
      false,
    );
  });
});

describe('the answers', () => {
  it('the 200 answer parses the conta screen’s and the order line’s shapes', () => {
    expect(
      respostaVinculoAmazonSchema.safeParse({
        vinculo: 'criado',
        produtoId: 'p1',
        asin: 'ASIN-UM',
        estoque: 'enfileirado',
        reimportacao: null,
      }).success,
    ).toBe(true);
    expect(
      respostaVinculoAmazonSchema.safeParse({
        vinculo: 'existente',
        produtoId: 'p1',
        asin: null,
        estoque: 'ja-coberto',
        reimportacao: 'congelado',
      }).success,
    ).toBe(true);
  });

  it('★ the 200 answer’s `produtoId` names one document: an empty id, a path and a relative name are refused', () => {
    const valida = {
      vinculo: 'criado',
      produtoId: 'p1',
      asin: null,
      estoque: 'enfileirado',
      reimportacao: null,
    };
    expect(respostaVinculoAmazonSchema.safeParse(valida).success).toBe(true);
    for (const produtoId of ['', 'a/b', '..']) {
      expect(
        respostaVinculoAmazonSchema.safeParse({ ...valida, produtoId }).success,
        produtoId,
      ).toBe(false);
    }
  });

  it('the error envelope keeps motivo and produtoId as plain strings (a newer backend slug parses)', () => {
    const r = erroVinculoAmazonSchema.parse({
      error: 'x',
      code: CODIGO_ERRO_VINCULO_AMAZON.RECUSADO,
      motivo: 'um-motivo-novo',
      produtoId: 'p2',
    });
    expect(r).toMatchObject({ motivo: 'um-motivo-novo', produtoId: 'p2' });
    expect(erroVinculoAmazonSchema.safeParse({ error: 'x', code: 'X' }).success).toBe(true);
  });
});

describe('★ the unbound line’s incidente id', () => {
  it('round-trips: the id this import files names its orderItemId back', () => {
    expect(idIncidenteLinhaAmazon('1')).toBe('amz-prod-1');
    expect(orderItemIdDoIncidenteLinhaAmazon(idIncidenteLinhaAmazon('1'))).toBe('1');
    expect(orderItemIdDoIncidenteLinhaAmazon(idIncidenteLinhaAmazon('item-9'))).toBe('item-9');
  });

  it.each([
    ['another Amazon incidente', 'amz-cliente-sem-identidade'],
    ['an informational code', 'amz-valor-zerado'],
    ['another channel’s line', 'ml-prod-1'],
    ['a bare prefix', 'amz-prod-'],
    ['a case-folded prefix', 'AMZ-prod-1'],
    ['a padded id', ' amz-prod-1'],
    ['a suffix that is no document id', 'amz-prod-a/b'],
    ['a relative suffix', 'amz-prod-..'],
  ])('NEAR-MISS: %s ⇒ null', (_nome, id) => {
    expect(orderItemIdDoIncidenteLinhaAmazon(id)).toBeNull();
  });
});

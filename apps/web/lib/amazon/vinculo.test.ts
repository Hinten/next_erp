import { describe, expect, it } from 'vitest';
import {
  ESTOQUE_VINCULO_AMAZON,
  FONTE_VALOR_FICHA_AMAZON,
  PAPEL_FICHA_AMAZON,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  docFamiliaAmazon,
  docRascunhoAmazon,
  estoqueVinculoAmazonSchema,
  fichaFamiliaAmazonSchema,
  fichaSkuAmazonSchema,
  reimportacaoVinculoAmazonSchema,
  resultadoVinculoAmazonSchema,
  type ProdutoDeFamilia,
  type RespostaVinculoAmazon,
} from '@delfrance/schemas';

import {
  LIMITE_FILHOS_DESVINCULO_AMAZON,
  LIMITE_SUGESTOES_VINCULO_AMAZON,
  MENSAGEM_NAO_SALVE_PEDIDO_AMAZON,
  lerVinculoAmazonDoProduto,
  linhaSemProdutoAmazon,
  linhasSemProdutoAmazon,
  mensagemVinculoItemPedidoAmazon,
  mensagemVinculoSkuAmazon,
  sugestoesDeProdutoAmazon,
  vinculosQueApontamAmazon,
} from './vinculo';

/** A sku ficha, and a draft and a family doc of conta c1 (master plan step 11). Invented values. */
const FICHA_SKU = fichaSkuAmazonSchema.parse({
  papel: PAPEL_FICHA_AMAZON.sku,
  versao: 1,
  productType: 'TIPO_TESTE',
  valores: { item_name: { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado } },
});
const RASCUNHO = docRascunhoAmazon({ contaId: 'c1', nome: 'Produto teste', ficha: FICHA_SKU });
const FAMILIA = docFamiliaAmazon({
  contaId: 'c1',
  nome: 'Produto teste',
  ficha: fichaFamiliaAmazonSchema.parse({
    papel: PAPEL_FICHA_AMAZON.familia,
    versao: 1,
    productType: 'TIPO_TESTE',
  }),
});

it('the two limits are the plan of reads they bound', () => {
  expect(LIMITE_SUGESTOES_VINCULO_AMAZON).toBe(10);
  expect(LIMITE_FILHOS_DESVINCULO_AMAZON).toBe(50);
});

describe('sugestoesDeProdutoAmazon — a family of one appears once', () => {
  const RAIZ: ProdutoDeFamilia = { id: 'raiz', paiId: null, filhoUnicoId: 'membro' };
  const MEMBRO: ProdutoDeFamilia = { id: 'membro', paiId: 'raiz', filhoUnicoId: null };
  const ids = (rows: readonly ProdutoDeFamilia[]) =>
    sugestoesDeProdutoAmazon(rows).map((r) => r.id);

  it('⭐ the ROOT is kept and its sole member dropped, whichever comes first', () => {
    expect(ids([RAIZ, MEMBRO])).toEqual(['raiz']);
    expect(ids([MEMBRO, RAIZ])).toEqual(['raiz']);
  });

  it('NEAR MISS — a member whose root is not in the list stays', () => {
    expect(ids([MEMBRO])).toEqual(['membro']);
  });

  it('⭐ NEAR MISS — a family of two keeps both children, its parent listed or not', () => {
    const pai: ProdutoDeFamilia = { id: 'pai', paiId: null, filhoUnicoId: null };
    const p: ProdutoDeFamilia = { id: 'p', paiId: 'pai' };
    const m: ProdutoDeFamilia = { id: 'm', paiId: 'pai' };
    expect(ids([p, m])).toEqual(['p', 'm']);
    expect(ids([pai, p, m])).toEqual(['pai', 'p', 'm']);
  });

  it('NEAR MISS — a stale `filhoUnicoId` hides nobody: the row must name that root back', () => {
    expect(ids([RAIZ, { id: 'membro', paiId: 'outro' }])).toEqual(['raiz', 'membro']);
    expect(ids([RAIZ, { id: 'membro', paiId: null }])).toEqual(['raiz', 'membro']);
    // A child is never a root, whatever `filhoUnicoId` it kept.
    const filho: ProdutoDeFamilia = { id: 'filho', paiId: 'raiz', filhoUnicoId: 'x' };
    expect(ids([filho, { id: 'x', paiId: 'filho' }])).toEqual(['filho', 'x']);
  });

  it('NEAR MISS — a row with no `paiId` key at all stays', () => {
    expect(ids([{ id: 'solto' }])).toEqual(['solto']);
  });

  it('keeps the row objects and the order of everything else', () => {
    const solto = { id: 'solto', paiId: null, nome: 'Solto' };
    const rows = [{ ...MEMBRO, nome: 'M' }, solto, { ...RAIZ, nome: 'R' }];
    const saida = sugestoesDeProdutoAmazon(rows);
    expect(saida.map((r) => r.nome)).toEqual(['Solto', 'R']);
    expect(saida[0]).toBe(solto);
    expect(sugestoesDeProdutoAmazon([])).toEqual([]);
  });
});

describe('linhasSemProdutoAmazon — the lines a link is offered on', () => {
  const LINHA = { produtoUid: null, mktplaceId: '111', sku: 'SKU-1' };

  it('a line with no produto, an mktplaceId and a SKU, and only those two fields of it', () => {
    expect(linhaSemProdutoAmazon({ ...LINHA, nomeDeVenda: 'x' } as typeof LINHA)).toStrictEqual({
      mktplaceId: '111',
      sku: 'SKU-1',
    });
    expect(linhaSemProdutoAmazon({ ...LINHA, produtoUid: '' })).not.toBeNull();
    expect(linhaSemProdutoAmazon({ mktplaceId: '111', sku: 'SKU-1' })).not.toBeNull();
  });

  it.each([
    ['a bound line', { ...LINHA, produtoUid: 'p1' }],
    ['no SKU (a row cleared with "Trocar produto")', { ...LINHA, sku: null }],
    ['an empty SKU', { ...LINHA, sku: '' }],
    ['no mktplaceId (a manual line)', { ...LINHA, mktplaceId: null }],
    ['an empty mktplaceId', { ...LINHA, mktplaceId: '' }],
    ['an empty row', {}],
  ])('NEAR MISS — %s ⇒ null', (_n, linha) => {
    expect(linhaSemProdutoAmazon(linha)).toBeNull();
  });

  it('the SKU is never trimmed: a trailing space, or one space alone, is the stored SKU', () => {
    expect(linhaSemProdutoAmazon({ ...LINHA, sku: 'SKU-1 ' })?.sku).toBe('SKU-1 ');
    expect(linhaSemProdutoAmazon({ ...LINHA, sku: ' ' })?.sku).toBe(' ');
  });

  it('the list keeps the order and drops the rest', () => {
    expect(
      linhasSemProdutoAmazon([
        { ...LINHA, mktplaceId: '2' },
        { ...LINHA, produtoUid: 'p1' },
        { ...LINHA, mktplaceId: '1', sku: 'B' },
      ]),
    ).toEqual([
      { mktplaceId: '2', sku: 'SKU-1' },
      { mktplaceId: '1', sku: 'B' },
    ]);
  });
});

describe('lerVinculoAmazonDoProduto — the tolerant row reader', () => {
  const DADOS = {
    contaAmazonOuterRef: 'documents/integracao/conta-1',
    sku: 'SKU-1',
    asin: 'B000000001',
    name: 'Produto X',
  };
  const ler = (dados: unknown) =>
    lerVinculoAmazonDoProduto({ produtoId: 'p1', linkId: 'l1', dados });

  it('reads the row of a whole doc, either conta ref form', () => {
    const linha = {
      linkId: 'l1',
      produtoId: 'p1',
      contaId: 'conta-1',
      sku: 'SKU-1',
      asin: 'B000000001',
      nome: 'Produto X',
    };
    expect(ler(DADOS)).toStrictEqual(linha);
    expect(ler({ ...DADOS, contaAmazonOuterRef: 'integracao/conta-1' })).toStrictEqual(linha);
  });

  it('NEAR MISS — a published link carrying its step-11 ficha still shows its row', () => {
    expect(ler({ ...DADOS, ficha: FICHA_SKU })).toStrictEqual({
      linkId: 'l1',
      produtoId: 'p1',
      contaId: 'conta-1',
      sku: 'SKU-1',
      asin: 'B000000001',
      nome: 'Produto X',
    });
  });

  it.each([
    ['⭐ a draft built by its builder (master plan step 11: sku null, a ficha)', RASCUNHO.dados],
    ['⭐ a family doc built by its builder (sku null)', FAMILIA.dados],
    ['a draft with no sku', { ...DADOS, sku: undefined }],
    ['a null sku', { ...DADOS, sku: null }],
    ['an empty sku', { ...DADOS, sku: '' }],
    ['a numeric sku', { ...DADOS, sku: 123 }],
    ['an array', [DADOS]],
    ['null', null],
    ['a string', 'SKU-1'],
  ])('⭐ %s is not a link: no row', (_n, dados) => {
    expect(ler(dados)).toBeNull();
  });

  it('NEAR MISS — a doc broken everywhere but its sku still shows, with nulls', () => {
    const vazio = {
      linkId: 'l1',
      produtoId: 'p1',
      contaId: null,
      sku: 'X',
      asin: null,
      nome: null,
    };
    expect(ler({ sku: 'X' })).toStrictEqual(vazio);
    expect(ler({ sku: 'X', contaAmazonOuterRef: 'conta-1', asin: '', name: 7 })).toStrictEqual(
      vazio,
    );
  });

  it("another channel's conta field is not the conta", () => {
    expect(ler({ sku: 'X', contaOuterRef: 'documents/integracao/c' })?.contaId).toBeNull();
  });
});

describe('vinculosQueApontamAmazon — who names this link as its parent', () => {
  const ALVO = { produtoId: 'p1', linkId: 'l1' };
  const filho = (produtoAmazonPaiOuterRef: unknown, produtoId = 'f1', linkId = 'lf') => ({
    produtoId,
    linkId,
    dados: { sku: 'F', produtoAmazonPaiOuterRef },
  });
  const apontam = (...docs: ReturnType<typeof filho>[]) => vinculosQueApontamAmazon(ALVO, docs);

  it('⭐ both stored forms of the pointer count, and the answer names the docs', () => {
    const a = filho('documents/produtos/p1/prodAmazon/l1');
    const b = filho('produtos/p1/prodAmazon/l1', 'f2');
    expect(apontam(a, b)).toEqual([a, b]);
  });

  it('⭐ a step-11 draft names no pointer, so it does not block; NEAR MISS — the same draft carrying a pointer to the link blocks', () => {
    const rascunho = { produtoId: 'f1', linkId: RASCUNHO.id, dados: RASCUNHO.dados };
    expect(vinculosQueApontamAmazon(ALVO, [rascunho])).toEqual([]);
    const apontando = {
      ...rascunho,
      dados: { ...RASCUNHO.dados, produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' },
    };
    expect(vinculosQueApontamAmazon(ALVO, [apontando])).toEqual([apontando]);
  });

  it('a pointing DRAFT (no sku) counts: the candidates are raw docs', () => {
    const doc = {
      ...filho(null),
      dados: { produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' },
    };
    expect(vinculosQueApontamAmazon(ALVO, [doc])).toEqual([doc]);
  });

  it.each([
    ['⭐ the same link id under ANOTHER produto', 'produtos/p2/prodAmazon/l1'],
    ['another link of the same produto', 'produtos/p1/prodAmazon/l2'],
    ['no pointer', null],
    ['an absent field', undefined],
    ['an unreadable pointer', 'produtos/p1/prodAmazon/l1/'],
    ['a pointer that is not a string', { path: 'produtos/p1/prodAmazon/l1' }],
  ])('NEAR MISS — %s does not block', (_n, ponteiro) => {
    expect(apontam(filho(ponteiro))).toEqual([]);
  });

  it('the link itself never counts, even pointing at itself; the same link id elsewhere does', () => {
    const ref = 'produtos/p1/prodAmazon/l1';
    expect(apontam(filho(ref, 'p1', 'l1'))).toEqual([]);
    expect(apontam(filho(ref, 'f1', 'l1'))).toHaveLength(1);
    expect(apontam(filho(ref, 'p1', 'l2'))).toHaveLength(1);
  });

  it('never throws on a doc that is not an object', () => {
    for (const dados of [null, undefined, 'x', 3, []]) {
      expect(vinculosQueApontamAmazon(ALVO, [{ produtoId: 'f', linkId: 'l', dados }])).toEqual([]);
    }
  });
});

describe('the copy of a link that was made', () => {
  const E = ESTOQUE_VINCULO_AMAZON;
  const R = REIMPORTACAO_VINCULO_AMAZON;
  const resposta = (over: Partial<RespostaVinculoAmazon> = {}): RespostaVinculoAmazon => ({
    vinculo: RESULTADO_VINCULO_AMAZON.criado,
    produtoId: 'p1',
    asin: null,
    estoque: E.enfileirado,
    reimportacao: R.enfileirada,
    ...over,
  });
  const NAO_SALVE =
    'Não salve o pedido antes de o item mostrar o produto: um pedido salvo à mão no ERP não é ' +
    'mais reimportado da Amazon. Alterações não salvas vão dar conflito depois da reimportação: ' +
    'recarregue o pedido e refaça-as.';
  const INCIDENTE = 'Quando o item mostrar o produto, resolva o incidente dele.';

  it('⭐ both texts are TOTAL over vinculo × estoque × reimportacao, each combination its own', () => {
    const conta = new Set<string>();
    const item = new Set<string>();
    for (const vinculo of resultadoVinculoAmazonSchema.options) {
      for (const estoque of estoqueVinculoAmazonSchema.options) {
        conta.add(mensagemVinculoSkuAmazon(resposta({ vinculo, estoque, reimportacao: null })));
        for (const reimportacao of [...reimportacaoVinculoAmazonSchema.options, null]) {
          const texto = mensagemVinculoItemPedidoAmazon(
            resposta({ vinculo, estoque, reimportacao }),
          );
          expect(texto).toContain(INCIDENTE);
          item.add(texto);
        }
      }
    }
    expect(conta.size).toBe(2 * 5);
    expect(item.size).toBe(2 * 5 * 4);
    for (const texto of [...conta, ...item]) {
      expect(texto).not.toMatch(/undefined|null| {2}/);
    }
  });

  it('the conta screen: the link and the stock, nothing about a pedido', () => {
    expect(mensagemVinculoSkuAmazon(resposta())).toBe(
      'SKU vinculado ao produto. O estoque deste SKU entrou na fila de envio; ainda não foi ' +
        'enviado à Amazon.',
    );
    expect(
      mensagemVinculoSkuAmazon(
        resposta({ vinculo: RESULTADO_VINCULO_AMAZON.existente, estoque: E.jaCoberto }),
      ),
    ).toBe(
      'Este SKU já estava vinculado a este produto. Nada novo entrou na fila de envio: o estoque ' +
        'dele segue a sincronização normal. Se a quantidade deste anúncio na Amazon não acompanha ' +
        'a do ERP, desvincule o SKU na aba Amazon do produto e vincule de novo.',
    );
    for (const estoque of estoqueVinculoAmazonSchema.options) {
      expect(mensagemVinculoSkuAmazon(resposta({ estoque }))).not.toContain('pedido');
    }
  });

  it('⭐ queued is not sent: no stock sentence claims the quantity reached Amazon', () => {
    const frase = (estoque: RespostaVinculoAmazon['estoque']) =>
      mensagemVinculoSkuAmazon(resposta({ estoque }));
    expect(frase(E.enfileirado)).toContain('ainda não foi enviado');
    expect(frase(E.naoTentado)).toContain('não entrou na fila, que está desligada');
    expect(frase(E.naoEnfileirado)).toContain('não entrou na fila de envio agora');
    expect(frase(E.pulado)).toContain('confira a quantidade na Seller Central');
  });

  it('⭐ the order line, queued: reload the pedido, do NOT save it first, the incidente', () => {
    // A save freezes the pedido, and the line then never receives its produto.
    expect(MENSAGEM_NAO_SALVE_PEDIDO_AMAZON).toBe(NAO_SALVE);
    expect(mensagemVinculoItemPedidoAmazon(resposta())).toBe(
      'SKU vinculado ao produto. O pedido entrou na fila para ser reimportado da Amazon: ' +
        'recarregue-o em instantes e confira se o item recebeu o produto. ' +
        `${NAO_SALVE} ${INCIDENTE} O estoque deste SKU entrou na fila de envio; ainda não foi ` +
        'enviado à Amazon.',
    );
  });

  it('⭐ `adiada` says to link again if the line stays unbound; NEAR MISS: `enfileirada` does not', () => {
    const adiada = mensagemVinculoItemPedidoAmazon(resposta({ reimportacao: R.adiada }));
    expect(adiada).toContain('ficou registrada e será tentada de novo');
    expect(adiada).toContain('se o item continuar sem produto, vincule de novo');
    expect(adiada).toContain(NAO_SALVE);
    expect(mensagemVinculoItemPedidoAmazon(resposta())).not.toContain('vincule de novo');
  });

  it('⭐ `congelado` says the line stays unbound, and neither asks to reload nor holds the save', () => {
    const texto = mensagemVinculoItemPedidoAmazon(resposta({ reimportacao: R.congelado }));
    expect(texto).toContain('já foi editado no ERP');
    expect(texto).toContain('o item continua sem produto');
    expect(texto).toContain('escolha o produto no próprio item');
    expect(texto).not.toMatch(/recarregue/i);
    expect(texto).not.toContain('Não salve');
  });

  it('a missing `reimportacao` still asks for the reload, and to hold the save', () => {
    const texto = mensagemVinculoItemPedidoAmazon(resposta({ reimportacao: null }));
    expect(texto).toContain('Recarregue o pedido em instantes');
    expect(texto).toContain(NAO_SALVE);
  });
});

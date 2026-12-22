/**
 * The pure pagamento decisions (master plan step 6, PR 6): the forma table, the
 * legs, the `valor` rule under CIF and FOB, the status ladder and its target,
 * and the write over a stored snapshot (create, overlays, fill-once stamps).
 * End-to-end pairs with the pedido estado live in `pedidoMapeamento.test.ts`.
 *
 * ⚠️ PLACEHOLDERS ONLY: every document is generated at run time
 * (`testing/documentos.ts`), never committed.
 */
import { describe, expect, it } from 'vitest';
import {
  BANDEIRA,
  ESTADO_PEDIDO,
  FORMA_PAGAMENTO,
  STATUS_PAGAMENTO,
  type ItemDoPedido,
} from '@delfrance/schemas';

import { gerarCnpj, gerarCpf, pontuarCnpj } from '../testing/documentos';
import { execucaoAmazon, pedidoAmazon } from '../testing/pedidoWireAmazon';
import {
  DESCRICAO_FORMA_NAO_INFORMADA_AMAZON,
  METODO_PAGAMENTO_NAO_DETALHADO_AMAZON,
  alvoStatusPagamentoAmazon,
  codigoAutorizacaoAmazon,
  execucaoPrincipalAmazon,
  execucoesPagamentoAmazon,
  formaDePagamentoAmazon,
  montarEscritaPagamentoAmazon,
  somaPagamentoAmazon,
  statusPagamentoAmazonAplicavel,
  totalDaNotaAmazon,
  valorPagamentoAmazon,
  type EntradaPagamentoAmazon,
  type TotaisDoPedidoAmazon,
  type ValorPagamentoAmazon,
} from './pagamentoAmazon';

const NOW_US = 1_900_000_000_000_000;
const WATERMARK_US = 1_800_000_000_000_000;
const ORDER = '171-9876543-2109876';

/** Legs → the read executions. */
function legs(...execucoes: Record<string, unknown>[]) {
  return execucoesPagamentoAmazon(pedidoAmazon({ pagamento: execucoes }));
}

function item(preco: number, quantidade: number): ItemDoPedido {
  return {
    produtoUid: null,
    ordem: 1,
    precoDeVenda: preco,
    descontoUnitario: 0,
    quantidade,
  } as ItemDoPedido;
}

/**
 * A derived `valor` (`valorPagamentoAmazon`'s answer): every flag off, no
 * `juros`, and `restante` equal to `valor`, unless stated.
 */
function derivado(valor: number, over: Partial<ValorPagamentoAmazon> = {}): ValorPagamentoAmazon {
  return {
    valor,
    divergente: false,
    cobertoPelaAmazon: false,
    acrescimoRetidoPelaAmazon: false,
    juros: null,
    restante: valor,
    ...over,
  };
}

/** An entrada for an approved, live order ("aprovado" target) with sane defaults. */
function entrada(over: Partial<EntradaPagamentoAmazon> = {}): EntradaPagamentoAmazon {
  const execucoes = over.execucoes ?? legs(execucaoAmazon('CreditCard', '20.00'));
  return {
    orderId: ORDER,
    watermarkUs: WATERMARK_US,
    maisNovo: true,
    alvo: { tipo: 'status', status: STATUS_PAGAMENTO.aprovado },
    cancelamento: false,
    modoValor: 'espelhar',
    execucoes,
    valor: derivado(20),
    ...over,
  };
}

function montar(raw: Record<string, unknown> | null, e: EntradaPagamentoAmazon | null = entrada()) {
  const status =
    raw === null
      ? 'ausente'
      : typeof raw.status_pagamento === 'number'
        ? (raw.status_pagamento as never)
        : 'ilegivel';
  return montarEscritaPagamentoAmazon(raw, status, e, { nowUs: NOW_US });
}

function corpoDe(r: ReturnType<typeof montar>): Readonly<Record<string, unknown>> {
  if (r.escrita.tipo !== 'criar') throw new Error(`esperava criar, veio ${r.escrita.tipo}`);
  return r.escrita.corpo;
}

function patchDe(r: ReturnType<typeof montar>): Readonly<Record<string, unknown>> {
  if (r.escrita.tipo !== 'atualizar') throw new Error(`esperava atualizar, veio ${r.escrita.tipo}`);
  return r.escrita.patch;
}

describe('the forma: an EXACT match', () => {
  it('★ each row of the table', () => {
    expect(formaDePagamentoAmazon('CreditCard')).toEqual({
      forma: FORMA_PAGAMENTO.cartao_credito,
      conhecida: true,
      alertar: false,
      descricao: null,
    });
    expect(formaDePagamentoAmazon('Pix').forma).toBe(FORMA_PAGAMENTO.pix);
    expect(formaDePagamentoAmazon('Boleto').forma).toBe(FORMA_PAGAMENTO.boleto_bancario);
    for (const outro of ['Other', 'Invoice', 'GC', 'Rewards']) {
      expect(formaDePagamentoAmazon(outro)).toEqual({
        forma: FORMA_PAGAMENTO.outros,
        conhecida: false,
        alertar: true,
        descricao: `Amazon: ${outro}`,
      });
    }
  });

  it('★ `Standard` ⇒ 99 "não informada" with NO alert; NEAR-MISS: another case or a space around it alerts like any unknown word', () => {
    expect(formaDePagamentoAmazon(METODO_PAGAMENTO_NAO_DETALHADO_AMAZON)).toEqual({
      forma: FORMA_PAGAMENTO.outros,
      conhecida: false,
      alertar: false,
      descricao: DESCRICAO_FORMA_NAO_INFORMADA_AMAZON,
    });
    expect(METODO_PAGAMENTO_NAO_DETALHADO_AMAZON).toBe('Standard');
    for (const quase of ['standard', 'STANDARD', 'Standard ', ' Standard', 'Standards']) {
      expect(formaDePagamentoAmazon(quase), quase).toEqual({
        forma: FORMA_PAGAMENTO.outros,
        conhecida: false,
        alertar: true,
        descricao: `Amazon: ${quase}`,
      });
    }
  });

  it('★ NEAR-MISS: another case, a trailing space, a longer word ⇒ 99 (never folded, never trimmed)', () => {
    for (const quase of ['pix', 'PIX', 'Pix ', 'Pixel', 'creditcard', 'CREDITCARD', ' Boleto']) {
      expect(formaDePagamentoAmazon(quase), quase).toMatchObject({
        forma: FORMA_PAGAMENTO.outros,
        conhecida: false,
        alertar: true,
      });
    }
    // A prototype key is no method.
    expect(formaDePagamentoAmazon('constructor').forma).toBe(FORMA_PAGAMENTO.outros);
  });

  it('blank or absent ⇒ 99 "não informada", alerted; a long method is cut to xPag’s 60', () => {
    for (const nada of [undefined, null, '', '   ', 7]) {
      expect(formaDePagamentoAmazon(nada).descricao).toBe(DESCRICAO_FORMA_NAO_INFORMADA_AMAZON);
      expect(formaDePagamentoAmazon(nada).alertar).toBe(true);
    }
    const longa = formaDePagamentoAmazon('X'.repeat(100)).descricao ?? '';
    expect(longa).toHaveLength(60);
    expect(longa.startsWith('Amazon: XXX')).toBe(true);
  });
});

describe('the legs', () => {
  it('Σ is null when ANY leg is unreadable; no leg sums to 0', () => {
    expect(
      somaPagamentoAmazon(
        legs(execucaoAmazon('CreditCard', '10.00'), execucaoAmazon('Pix', '5.50')),
      ),
    ).toBe(15.5);
    expect(
      somaPagamentoAmazon(legs(execucaoAmazon('CreditCard', '10.00'), execucaoAmazon('Pix', 'x'))),
    ).toBeNull();
    expect(somaPagamentoAmazon(legs(execucaoAmazon('CreditCard', null)))).toBeNull();
    expect(somaPagamentoAmazon([])).toBe(0);
    expect(execucoesPagamentoAmazon(pedidoAmazon({ pagamento: null }))).toEqual([]);
  });

  it('★ the principal leg is the LARGEST; ties broken by the key, never the array index (the same legs in another order pick the same leg)', () => {
    const a = execucaoAmazon('CreditCard', '30.00', { authorizationCode: 'A1' });
    const b = execucaoAmazon('Pix', '70.00', { authorizationCode: 'B1' });
    expect(execucaoPrincipalAmazon(legs(a, b))?.metodo).toBe('Pix');
    expect(execucaoPrincipalAmazon(legs(b, a))?.metodo).toBe('Pix');
    const empate1 = execucaoAmazon('Pix', '50.00', { authorizationCode: 'Z9' });
    const empate2 = execucaoAmazon('CreditCard', '50.00', { authorizationCode: 'A1' });
    expect(execucaoPrincipalAmazon(legs(empate1, empate2))?.metodo).toBe('CreditCard');
    expect(execucaoPrincipalAmazon(legs(empate2, empate1))?.metodo).toBe('CreditCard');
    // An unreadable amount never wins over a readable one.
    expect(
      execucaoPrincipalAmazon(
        legs(execucaoAmazon('Pix', 'abc'), execucaoAmazon('CreditCard', '0.01')),
      )?.metodo,
    ).toBe('CreditCard');
    expect(execucaoPrincipalAmazon([])).toBeNull();
  });

  it('★ the tie key covers EVERY field the pagamento reads: two legs equal in method, authorization and amount but not in brand or acquirer ⇒ the same card in either array order', () => {
    const visa = execucaoAmazon('CreditCard', '10.00', {
      cardBrand: 'Visa',
      acquirerId: gerarCnpj('434567890001'),
    });
    const master = execucaoAmazon('CreditCard', '10.00', {
      cardBrand: 'Mastercard',
      acquirerId: gerarCnpj('534567890001'),
    });
    const vm = montar(null, entrada({ execucoes: legs(visa, master) }));
    const mv = montar(null, entrada({ execucoes: legs(master, visa) }));
    expect(corpoDe(vm).cartao).toEqual(corpoDe(mv).cartao);
    expect(vm).toEqual(mv);
    // NEAR-MISS: the key differs on each of those fields (and on the currency) alone.
    const chave = (extra: Record<string, unknown>, moeda = 'BRL') =>
      execucoesPagamentoAmazon(
        pedidoAmazon({
          pagamento: [
            {
              ...execucaoAmazon('CreditCard', null, extra),
              paymentAmount: { amount: '10.00', currencyCode: moeda },
            },
          ],
        }),
      )[0]?.chave;
    const base = chave({});
    expect(chave({ cardBrand: 'Visa' })).not.toBe(base);
    expect(chave({ acquirerId: 'X' })).not.toBe(base);
    expect(chave({}, 'USD')).not.toBe(base);
    expect(chave({})).toBe(base);
  });

  it('cAut: trimmed, 1–128 characters, else null', () => {
    expect(codigoAutorizacaoAmazon(' 000123 ')).toBe('000123');
    expect(codigoAutorizacaoAmazon('')).toBeNull();
    expect(codigoAutorizacaoAmazon('   ')).toBeNull();
    expect(codigoAutorizacaoAmazon('9'.repeat(128))).toHaveLength(128);
    expect(codigoAutorizacaoAmazon('9'.repeat(129))).toBeNull();
    expect(codigoAutorizacaoAmazon(123)).toBeNull();
  });
});

describe('★ valor = what the NF-e states (CIF carries the freight, every other modalidade does not)', () => {
  const comFrete = (modalidade: unknown): TotaisDoPedidoAmazon => ({
    itens: [item(100, 1)],
    descontoTotal: 10,
    valorFrete: 15,
    modalidade,
  });

  it('the note’s total: the freight member only under CIF ("0")', () => {
    expect(totalDaNotaAmazon(comFrete('0'))).toBe(105);
    for (const m of ['1', '2', '3', '4', '9', null, undefined]) {
      expect(totalDaNotaAmazon(comFrete(m)), String(m)).toBe(90);
    }
  });

  it('★ CIF: Σ = lines − discount + freight ⇒ Σ, nothing filed (EQUAL); one centavo short ⇒ the total + divergente (NEAR-MISS); above ⇒ Σ + divergente', () => {
    const cif = (soma: number | null) =>
      valorPagamentoAmazon({
        soma,
        freteDoComprador: 15,
        recebidoPeloVendedor: null,
        totais: comFrete('0'),
      });
    expect(cif(105)).toEqual(derivado(105));
    expect(cif(104.99)).toEqual(derivado(105, { divergente: true, restante: 104.99 }));
    expect(cif(105.01)).toEqual(derivado(105.01, { divergente: true }));
    expect(cif(null)).toEqual(derivado(105, { divergente: true, restante: null }));
  });

  it('★ FOB: the buyer-paid freight is EXCLUDED — Σ − freight = lines − discount ⇒ that, nothing filed (EQUAL); one centavo off ⇒ divergente (NEAR-MISS)', () => {
    const fob = (soma: number | null, frete: number | null = 15) =>
      valorPagamentoAmazon({
        soma,
        freteDoComprador: frete,
        recebidoPeloVendedor: null,
        totais: comFrete('1'),
      });
    expect(fob(105)).toEqual(derivado(90));
    expect(fob(105.01)).toEqual(derivado(90.01, { divergente: true }));
    expect(fob(104.99)).toEqual(derivado(90, { divergente: true, restante: 89.99 }));
    // No freight row at all: nothing to exclude.
    expect(
      valorPagamentoAmazon({
        soma: 90,
        freteDoComprador: null,
        recebidoPeloVendedor: null,
        totais: { ...comFrete('1'), valorFrete: null },
      }),
    ).toEqual(derivado(90));
  });

  it('never negative: a negative total floors at 0, still divergente', () => {
    expect(
      valorPagamentoAmazon({
        soma: 0,
        freteDoComprador: null,
        recebidoPeloVendedor: null,
        totais: { itens: [item(5, 1)], descontoTotal: 9, valorFrete: null, modalidade: '1' },
      }),
    ).toEqual(derivado(0, { divergente: true }));
    // ABOVE a negative total, the remainder itself may be negative: floored too
    // (the pagamento schema refuses a negative valor, which would refuse the order).
    expect(
      valorPagamentoAmazon({
        soma: 0,
        freteDoComprador: 3,
        recebidoPeloVendedor: null,
        totais: { itens: [item(5, 1)], descontoTotal: 9, valorFrete: 3, modalidade: '1' },
      }),
    ).toEqual(derivado(0, { divergente: true, restante: -3 }));
    expect(
      valorPagamentoAmazon({
        soma: -1,
        freteDoComprador: 3,
        recebidoPeloVendedor: null,
        totais: { itens: [item(5, 1)], descontoTotal: 9, valorFrete: null, modalidade: '0' },
      }),
    ).toEqual(derivado(0, { divergente: true, restante: -1 }));
    // NEAR-MISS: a positive remainder above the total is kept as it is.
    expect(
      valorPagamentoAmazon({
        soma: 1,
        freteDoComprador: null,
        recebidoPeloVendedor: null,
        totais: { itens: [item(5, 1)], descontoTotal: 9, valorFrete: null, modalidade: '0' },
      }),
    ).toEqual(derivado(1, { divergente: true }));
  });
});

describe('★ money Amazon paid or kept: a payment off the total whose difference the seller’s proceeds account for exactly is not a divergence', () => {
  const linha100: TotaisDoPedidoAmazon = {
    itens: [item(100, 1)],
    descontoTotal: 0,
    valorFrete: null,
    modalidade: '1',
  };
  const v = (
    soma: number | null,
    recebido: number | null,
    totais: TotaisDoPedidoAmazon = linha100,
    frete: number | null = null,
  ) =>
    valorPagamentoAmazon({ soma, freteDoComprador: frete, recebidoPeloVendedor: recebido, totais });
  const coberto = (valor: number, restante: number) =>
    derivado(valor, { cobertoPelaAmazon: true, restante });
  const retido = (valor: number, juros: number, restante: number) =>
    derivado(valor, { acrescimoRetidoPelaAmazon: true, juros, restante });
  const divergente = (valor: number, restante: number | null = valor) =>
    derivado(valor, { divergente: true, restante });

  describe('SHORT: a discount Amazon paid', () => {
    it('EQUAL: Pix 95.00 on a 100.00 line, proceeds 100.00 ⇒ the valor is the total, nothing filed, counted as covered', () => {
      expect(v(95, 100)).toEqual(coberto(100, 95));
    });

    it('NEAR-MISS: proceeds one centavo off, either way ⇒ divergente, exactly as before', () => {
      expect(v(95, 99.99)).toEqual(divergente(100, 95));
      expect(v(95, 100.01)).toEqual(divergente(100, 95));
    });

    it('no evidence: proceeds absent or unreadable ⇒ divergente', () => {
      expect(v(95, null)).toEqual(divergente(100, 95));
    });

    it('FOB with freight: the Pix discount is on the goods only, and the proceeds go through the SAME freight subtraction as the payment', () => {
      const comFrete: TotaisDoPedidoAmazon = { ...linha100, itens: [item(200, 1)], valorFrete: 40 };
      // The buyer pays 200 × 0.95 + 40 = 230; the seller receives 200 + 40 = 240.
      expect(v(230, 240, comFrete, 40)).toEqual(coberto(200, 190));
      // NEAR-MISS: proceeds already net of the freight would lose it twice.
      expect(v(230, 200, comFrete, 40)).toEqual(divergente(200, 190));
    });

    it('CIF: the note carries the freight, so the proceeds are compared whole', () => {
      const cif: TotaisDoPedidoAmazon = {
        ...linha100,
        itens: [item(200, 1)],
        valorFrete: 40,
        modalidade: '0',
      };
      expect(v(230, 240, cif, 40)).toEqual(coberto(240, 230));
      // NEAR-MISS: under CIF nothing is subtracted, so the goods-only proceeds fall short.
      expect(v(230, 200, cif, 40)).toEqual(divergente(240, 230));
    });

    it('a discount the lines state (the seller’s) is in the note’s total and in the proceeds alike', () => {
      const comDesconto: TotaisDoPedidoAmazon = { ...linha100, descontoTotal: 10 };
      // Note 90; Amazon takes 5% more off the buyer's 90; the seller still receives 90.
      expect(v(85.5, 90, comDesconto)).toEqual(coberto(90, 85.5));
      // NEAR-MISS: proceeds at the price BEFORE the seller's discount are not the note's total.
      expect(v(85.5, 100, comDesconto)).toEqual(divergente(90, 85.5));
    });
  });

  describe('ABOVE: an excess Amazon kept (2026-12-17)', () => {
    it('★ EQUAL, the shape seen in production: one line, a Standard execution about 3 % above it, proceeds = the line (ITEM only) ⇒ the valor is the total, the excess in juros, nothing filed', () => {
      const linha: TotaisDoPedidoAmazon = { ...linha100, itens: [item(80.15, 1)] };
      expect(v(82.76, 80.15, linha)).toEqual(retido(80.15, 2.61, 82.76));
    });

    it('the smallest excess (one centavo) is still measured to the centavo', () => {
      expect(v(100.01, 100)).toEqual(retido(100, 0.01, 100.01));
    });

    it('NEAR-MISS: proceeds one centavo off either way, or absent ⇒ divergente at Σ, no juros, exactly as before', () => {
      expect(v(100.01, 99.99)).toEqual(divergente(100.01));
      expect(v(100.01, 100.01)).toEqual(divergente(100.01));
      expect(v(103, 100.01)).toEqual(divergente(103));
      expect(v(103, null)).toEqual(divergente(103));
    });

    it('FOB with freight: the excess is measured net of the freight on BOTH sides, and juros never carries the freight', () => {
      const comFrete: TotaisDoPedidoAmazon = { ...linha100, itens: [item(200, 1)], valorFrete: 40 };
      // The buyer pays 200 × 1.03 + 40 = 246; the seller receives 200 + 40 = 240.
      expect(v(246, 240, comFrete, 40)).toEqual(retido(200, 6, 206));
      // NEAR-MISS: proceeds already net of the freight would lose it twice.
      expect(v(246, 200, comFrete, 40)).toEqual(divergente(206));
    });

    it('CIF: the note carries the freight, so the payment and the proceeds are compared whole', () => {
      const cif: TotaisDoPedidoAmazon = {
        ...linha100,
        itens: [item(200, 1)],
        valorFrete: 40,
        modalidade: '0',
      };
      expect(v(246, 240, cif, 40)).toEqual(retido(240, 6, 246));
      // NEAR-MISS: under CIF the goods-only proceeds are not the note's total.
      expect(v(246, 200, cif, 40)).toEqual(divergente(246));
    });

    it('a discount the lines state (the seller’s) is in the note’s total and in the proceeds alike', () => {
      const comDesconto: TotaisDoPedidoAmazon = { ...linha100, descontoTotal: 10 };
      // Note 90; the buyer pays 3% more to Amazon; the seller receives 90.
      expect(v(92.7, 90, comDesconto)).toEqual(retido(90, 2.7, 92.7));
      // NEAR-MISS: proceeds at the price BEFORE the seller's discount are not the note's total.
      expect(v(92.7, 100, comDesconto)).toEqual(divergente(92.7));
    });

    it('a note with no positive total has nothing to measure an excess against ⇒ divergente', () => {
      const zerada: TotaisDoPedidoAmazon = { ...linha100, descontoTotal: 100 };
      expect(v(5, 0, zerada)).toEqual(divergente(5));
    });
  });

  it('Σ unreadable or zero ⇒ divergente in either direction, whatever the proceeds say', () => {
    expect(v(null, 100)).toEqual(divergente(100, null));
    expect(v(0, 100)).toEqual(divergente(100, 0));
  });

  it('an EQUAL payment never consults the proceeds: a lower, higher or absent grand total changes nothing', () => {
    expect(v(100, 80)).toEqual(derivado(100));
    expect(v(100, 120)).toEqual(derivado(100));
    expect(v(100, null)).toEqual(derivado(100));
  });
});

describe('the status: a ladder of two equal rungs', () => {
  const aprovado = { tipo: 'status', status: STATUS_PAGAMENTO.aprovado } as const;
  const estornado = { tipo: 'status', status: STATUS_PAGAMENTO.estornado } as const;
  const manter = { tipo: 'manter' } as const;

  it('★ none stored ⇒ created at aprovado only; never at estornado', () => {
    expect(statusPagamentoAmazonAplicavel('ausente', aprovado, { maisNovo: false })).toEqual({
      escrever: true,
      status: STATUS_PAGAMENTO.aprovado,
      ressuscitado: false,
    });
    expect(statusPagamentoAmazonAplicavel('ausente', estornado, { maisNovo: true })).toEqual({
      escrever: false,
      motivo: 'ausente',
    });
  });

  it('★ aprovado → estornado always; estornado → aprovado ONLY on a strictly newer clock (ressuscitado)', () => {
    expect(
      statusPagamentoAmazonAplicavel(STATUS_PAGAMENTO.aprovado, estornado, { maisNovo: false }),
    ).toMatchObject({ escrever: true, status: STATUS_PAGAMENTO.estornado });
    expect(
      statusPagamentoAmazonAplicavel(STATUS_PAGAMENTO.estornado, aprovado, { maisNovo: false }),
    ).toEqual({ escrever: false, motivo: 'terminal' });
    expect(
      statusPagamentoAmazonAplicavel(STATUS_PAGAMENTO.estornado, aprovado, { maisNovo: true }),
    ).toEqual({ escrever: true, status: STATUS_PAGAMENTO.aprovado, ressuscitado: true });
  });

  it('★ an operator’s status (or an unreadable one) is never walked', () => {
    for (const status of [
      STATUS_PAGAMENTO.em_disputa,
      STATUS_PAGAMENTO.recusado,
      STATUS_PAGAMENTO.devolvido,
      STATUS_PAGAMENTO.estornado_parcialmente,
      STATUS_PAGAMENTO.cancelado,
      STATUS_PAGAMENTO.pendente,
      'ilegivel' as const,
    ]) {
      for (const alvo of [aprovado, estornado]) {
        expect(
          statusPagamentoAmazonAplicavel(status, alvo, { maisNovo: true }),
          String(status),
        ).toEqual({ escrever: false, motivo: 'fora-da-escada' });
      }
    }
  });

  it('manter and the same status write nothing', () => {
    expect(
      statusPagamentoAmazonAplicavel(STATUS_PAGAMENTO.aprovado, manter, { maisNovo: true }),
    ).toEqual({ escrever: false, motivo: 'manter' });
    expect(
      statusPagamentoAmazonAplicavel(STATUS_PAGAMENTO.aprovado, aprovado, { maisNovo: true }),
    ).toEqual({ escrever: false, motivo: 'sem-mudanca' });
  });

  it('★ the target is PAIRED with the pedido estado this attempt leaves', () => {
    const alvo = (e: Partial<Parameters<typeof alvoStatusPagamentoAmazon>[0]>) =>
      alvoStatusPagamentoAmazon({
        cancelamento: false,
        aprovadoNaAmazon: true,
        revertido: false,
        estadoFinal: ESTADO_PEDIDO.pago,
        ...e,
      });
    expect(alvo({})).toEqual({ tipo: 'status', status: STATUS_PAGAMENTO.aprovado });
    // A cancellation: estornado exactly beside estornadoIntegralmente.
    expect(alvo({ cancelamento: true, estadoFinal: ESTADO_PEDIDO.estornadoIntegralmente })).toEqual(
      { tipo: 'status', status: STATUS_PAGAMENTO.estornado },
    );
    expect(alvo({ cancelamento: true, estadoFinal: ESTADO_PEDIDO.cancelado })).toEqual({
      tipo: 'manter',
    });
    expect(alvo({ cancelamento: true, estadoFinal: ESTADO_PEDIDO.pago })).toEqual({
      tipo: 'manter',
    });
    // Never beside our error, a kept terminal, an operator's estado, PENDING or a reversal.
    for (const estadoFinal of [
      ESTADO_PEDIDO.error,
      ESTADO_PEDIDO.cancelado,
      ESTADO_PEDIDO.estornadoIntegralmente,
      ESTADO_PEDIDO.emProcessamento,
      ESTADO_PEDIDO.finalizado,
      ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
      null,
    ]) {
      expect(alvo({ estadoFinal }), String(estadoFinal)).toEqual({ tipo: 'manter' });
    }
    expect(alvo({ aprovadoNaAmazon: false })).toEqual({ tipo: 'manter' });
    // (PR 5-f) A reversal ending pago keeps too, but says WHY (a missing pagamento is reported).
    expect(alvo({ revertido: true })).toEqual({ tipo: 'manter-reversao' });
    // NEAR-MISS: a reversal that does not end pago, or on an order Amazon has not approved, is a plain keep.
    for (const estadoFinal of [ESTADO_PEDIDO.error, ESTADO_PEDIDO.finalizado, null]) {
      expect(alvo({ revertido: true, estadoFinal }), String(estadoFinal)).toEqual({
        tipo: 'manter',
      });
    }
    expect(alvo({ revertido: true, aprovadoNaAmazon: false })).toEqual({ tipo: 'manter' });
    expect(
      alvo({ revertido: true, cancelamento: true, estadoFinal: ESTADO_PEDIDO.cancelado }),
    ).toEqual({ tipo: 'manter' });
  });

  it('★ PR 5-f: manter-reversao writes nothing, like manter, on every stored status', () => {
    for (const status of [
      'ausente' as const,
      'ilegivel' as const,
      STATUS_PAGAMENTO.aprovado,
      STATUS_PAGAMENTO.estornado,
      STATUS_PAGAMENTO.em_disputa,
    ]) {
      expect(
        statusPagamentoAmazonAplicavel(status, { tipo: 'manter-reversao' }, { maisNovo: true }),
        String(status),
      ).toEqual({ escrever: false, motivo: 'manter' });
    }
  });
});

describe('the CREATE', () => {
  it('★ a live approved order ⇒ the whole document: id, forma, aprovado, valor, the stamps; never the Shopee/MP-only fields', () => {
    const r = montar(null);
    expect(corpoDe(r)).toEqual({
      id: ORDER,
      metodoPagamentoOuterRef: null,
      forma_de_pagamento: FORMA_PAGAMENTO.cartao_credito,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
      cartao: {
        tpIntegra: '2',
        bandeira: null,
        numeroCartao: null,
        cAut: null,
        cnpj_instituicao: null,
        tarifa: null,
        tarifaFixa: null,
        prazoRecebimento: null,
      },
      cheque: null,
      descricaoPagamento: null,
      valor: 20,
      parcelas: 1,
      juros: null,
      tarifas: null,
      aVista: true,
      duplicata: false,
      nFat: null,
      vencimento: null,
      ultimaModificacao: NOW_US,
      lastProviderUpdate: WATERMARK_US,
      dataCancelamento: null,
      dataAprovacao: WATERMARK_US,
      dataCadastro: WATERMARK_US,
    });
    expect(r.statusFinal).toBe(STATUS_PAGAMENTO.aprovado);
    expect(r.incidentes).toEqual([]);
  });

  it('★ the card block on 3/4/17 even with every Amazon field absent; Pix never carries a brand; boleto and 99 none', () => {
    const pix = corpoDe(
      montar(
        null,
        entrada({ execucoes: legs(execucaoAmazon('Pix', '20.00', { cardBrand: 'Visa' })) }),
      ),
    );
    expect(pix.forma_de_pagamento).toBe(FORMA_PAGAMENTO.pix);
    expect(pix.cartao).toMatchObject({ tpIntegra: '2', bandeira: null });
    const cartao = corpoDe(
      montar(
        null,
        entrada({ execucoes: legs(execucaoAmazon('CreditCard', '20.00', { cardBrand: 'Visa' })) }),
      ),
    );
    expect(cartao.cartao).toMatchObject({ bandeira: BANDEIRA.visa });
    const boleto = corpoDe(
      montar(null, entrada({ execucoes: legs(execucaoAmazon('Boleto', '20.00')) })),
    );
    expect(boleto.cartao).toBeNull();
    const outro = montar(null, entrada({ execucoes: legs(execucaoAmazon('GC', '20.00')) }));
    expect(corpoDe(outro)).toMatchObject({
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: 'Amazon: GC',
      cartao: null,
    });
    expect(outro.incidentes).toEqual(['forma-pagamento-desconhecida']);
    // No execution at all on an approved order.
    const nenhuma = montar(null, entrada({ execucoes: [] }));
    expect(corpoDe(nenhuma)).toMatchObject({
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: DESCRICAO_FORMA_NAO_INFORMADA_AMAZON,
    });
    expect(nenhuma.incidentes).toContain('forma-pagamento-desconhecida');
  });

  it('★ a `Standard` leg ⇒ a 99 "não informada" pagamento and NO incidente; NEAR-MISS: `standard` still files forma-pagamento-desconhecida', () => {
    const padrao = montar(null, entrada({ execucoes: legs(execucaoAmazon('Standard', '20.00')) }));
    expect(corpoDe(padrao)).toMatchObject({
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: DESCRICAO_FORMA_NAO_INFORMADA_AMAZON,
      cartao: null,
      valor: 20,
    });
    expect(padrao.incidentes).toEqual([]);
    const quase = montar(null, entrada({ execucoes: legs(execucaoAmazon('standard', '20.00')) }));
    expect(corpoDe(quase)).toMatchObject({
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: 'Amazon: standard',
    });
    expect(quase.incidentes).toEqual(['forma-pagamento-desconhecida']);
  });

  it('★ the acquirer: a valid punctuated CNPJ ⇒ its 14 digits; a root, a CPF, one wrong digit ⇒ null + ONE count event, never the value', () => {
    const cnpj = gerarCnpj('112223330001');
    const ok = montar(
      null,
      entrada({
        execucoes: legs(
          execucaoAmazon('CreditCard', '20.00', {
            acquirerId: pontuarCnpj(cnpj),
            authorizationCode: ' 000123 ',
          }),
        ),
      }),
    );
    expect(corpoDe(ok).cartao).toMatchObject({ cnpj_instituicao: cnpj, cAut: '000123' });
    expect(ok.eventos).toEqual([]);
    const errado = `${cnpj.slice(0, 13)}${String((Number(cnpj[13]) + 1) % 10)}`;
    for (const recusado of [cnpj.slice(0, 8), gerarCpf(), errado]) {
      const r = montar(
        null,
        entrada({
          execucoes: legs(execucaoAmazon('CreditCard', '20.00', { acquirerId: recusado })),
        }),
      );
      expect(corpoDe(r).cartao).toMatchObject({ cnpj_instituicao: null });
      expect(r.eventos).toEqual(['cnpj-instituicao-recusado']);
      expect(JSON.stringify(r)).not.toContain(recusado);
    }
    // Absent is not refused (NEAR-MISS).
    expect(montar(null).eventos).toEqual([]);
  });

  it('★ PR 5-c1: a card brand the shared fold does not know ⇒ 99 + ONE count event, never the brand; a known one, a Pix leg or no brand ⇒ none', () => {
    const comMarca = (metodo: string, cardBrand?: string) =>
      montar(
        null,
        entrada({
          execucoes: legs(
            execucaoAmazon(metodo, '20.00', cardBrand === undefined ? {} : { cardBrand }),
          ),
        }),
      );
    // Amazon's CamelCase compound spelling (capture C1 shows `MasterCard`):
    // neither a BANDEIRA member name nor an alias once lower-cased. Only the
    // OBSERVED `AmericanExpress` has an alias; another compound stays unknown.
    for (const marca of ['DinersClub', 'AmericanExpressCard']) {
      const r = comMarca('CreditCard', marca);
      expect(corpoDe(r).cartao).toMatchObject({ bandeira: BANDEIRA.outros });
      expect(r.eventos).toEqual(['bandeira-desconhecida']);
      expect(JSON.stringify(r.eventos)).not.toContain(marca);
    }
    // NEAR-MISS: the real spellings (C1, and Amazon's `AmericanExpress`) are
    // known and count nothing.
    for (const [marca, bandeira] of [
      ['MasterCard', BANDEIRA.mastercard],
      ['Visa', BANDEIRA.visa],
      ['Elo', BANDEIRA.elo],
      ['AmericanExpress', BANDEIRA.american_express],
    ] as const) {
      const r = comMarca('CreditCard', marca);
      expect(corpoDe(r).cartao).toMatchObject({ bandeira });
      expect(r.eventos).toEqual([]);
    }
    // NEAR-MISS: a Pix leg never carries a brand, so an unknown one counts nothing;
    // neither does a card leg with no brand at all.
    expect(comMarca('Pix', 'DinersClub').eventos).toEqual([]);
    expect(comMarca('CreditCard').eventos).toEqual([]);
  });

  it('★ split legs ⇒ ONE document, the largest leg’s forma, pagamento-dividido; another array order ⇒ the SAME document', () => {
    const a = execucaoAmazon('CreditCard', '5.00', { authorizationCode: 'A1' });
    const b = execucaoAmazon('Pix', '15.00', { authorizationCode: 'B1' });
    const ab = montar(null, entrada({ execucoes: legs(a, b) }));
    const ba = montar(null, entrada({ execucoes: legs(b, a) }));
    expect(corpoDe(ab).forma_de_pagamento).toBe(FORMA_PAGAMENTO.pix);
    expect(ab).toEqual(ba);
    expect(ab.incidentes).toEqual(['pagamento-dividido']);
  });

  it('★ never a pagamento on a PENDING order, a reversal, or a cancellation with none stored', () => {
    expect(montar(null, entrada({ alvo: { tipo: 'manter' } })).escrita).toEqual({ tipo: 'nada' });
    expect(
      montar(
        null,
        entrada({
          alvo: { tipo: 'status', status: STATUS_PAGAMENTO.estornado },
          cancelamento: true,
        }),
      ).escrita,
    ).toEqual({ tipo: 'nada' });
    // A D17 block forbids every write, and files nothing.
    expect(montar(null, null)).toEqual({
      escrita: { tipo: 'nada' },
      statusFinal: null,
      incidentes: [],
      eventos: [],
    });
  });

  it('★ an approved create whose TOTAL cannot be read (valor null) ⇒ no pagamento, no status claimed, and pagamento-divergente — never a silent approved pedido without one', () => {
    const r = montar(
      null,
      entrada({
        valor: null,
        execucoes: legs(
          execucaoAmazon('CreditCard', '10.00', { acquirerId: '12345678' }),
          execucaoAmazon('Pix', '10.00'),
        ),
      }),
    );
    expect(r).toEqual({
      escrita: { tipo: 'nada' },
      statusFinal: null,
      // Nothing was written, so nothing about a written pagamento is filed.
      incidentes: ['pagamento-divergente'],
      eventos: [],
    });
    // NEAR-MISS: a readable total creates it.
    expect(montar(null, entrada()).escrita.tipo).toBe('criar');
    // And a target that creates nothing files nothing.
    expect(montar(null, entrada({ valor: null, alvo: { tipo: 'manter' } })).incidentes).toEqual([]);
  });

  it('★ PR 5-f: an approved read that is a possible reversal, leaving pago, with NO pagamento stored ⇒ nothing created, no status claimed, and pagamento-divergente; NEAR-MISS: a stored pagamento is kept with nothing filed, and a plain manter files nothing', () => {
    const reversao = { tipo: 'manter-reversao' } as const;
    expect(montar(null, entrada({ alvo: reversao, modoValor: 'manter' }))).toEqual({
      escrita: { tipo: 'nada' },
      statusFinal: null,
      incidentes: ['pagamento-divergente'],
      eventos: [],
    });
    // Whatever the executions say (a split, an unknown forma): nothing about a pagamento is filed but that.
    expect(
      montar(
        null,
        entrada({
          alvo: reversao,
          execucoes: legs(execucaoAmazon('Other', '10.00'), execucaoAmazon('Pix', '15.00')),
        }),
      ).incidentes,
    ).toEqual(['pagamento-divergente']);
    // NEAR-MISS: a stored pagamento stays exactly as it is, and nothing is filed.
    const guardado = corpoDe(montar(null, entrada()));
    for (const status of [STATUS_PAGAMENTO.aprovado, STATUS_PAGAMENTO.estornado]) {
      const r = montar(
        { ...guardado, status_pagamento: status },
        entrada({ alvo: reversao, modoValor: 'manter' }),
      );
      expect(r, String(status)).toEqual({
        escrita: { tipo: 'nada' },
        statusFinal: status,
        incidentes: [],
        eventos: [],
      });
    }
    // NEAR-MISS: a plain manter (PENDING, a reversal ending elsewhere) files nothing.
    expect(montar(null, entrada({ alvo: { tipo: 'manter' } })).incidentes).toEqual([]);
  });

  it('the money arm of pagamento-divergente rides the derived valor', () => {
    expect(montar(null, entrada({ valor: derivado(20, { divergente: true }) })).incidentes).toEqual(
      ['pagamento-divergente'],
    );
  });

  it('★ a discount Amazon paid: the pagamento is created at the TOTAL, no incidente, the event counted', () => {
    const r = montar(
      null,
      entrada({
        execucoes: legs(execucaoAmazon('Pix', '19.00')),
        valor: derivado(20, { cobertoPelaAmazon: true }),
      }),
    );
    expect(corpoDe(r)).toMatchObject({ valor: 20, forma_de_pagamento: FORMA_PAGAMENTO.pix });
    expect(r.incidentes).toEqual([]);
    expect(r.eventos).toEqual(['desconto-coberto-pela-amazon']);
    // NEAR-MISS: the same money on an order that is not live counts nothing.
    const manter = montar(
      null,
      entrada({
        alvo: { tipo: 'manter' },
        valor: derivado(20, { cobertoPelaAmazon: true }),
      }),
    );
    expect(manter.eventos).toEqual([]);
  });

  it('★ an excess Amazon kept: the pagamento is created at the TOTAL with the excess in juros, no incidente, the event counted', () => {
    const r = montar(
      null,
      entrada({
        execucoes: legs(execucaoAmazon('Standard', '20.60')),
        valor: derivado(20, { acrescimoRetidoPelaAmazon: true, juros: 0.6, restante: 20.6 }),
      }),
    );
    expect(corpoDe(r)).toMatchObject({
      valor: 20,
      juros: 0.6,
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
    });
    expect(r.incidentes).toEqual([]);
    expect(r.eventos).toEqual(['acrescimo-retido-pela-amazon']);
    // NEAR-MISS: the same money on an order that is not live counts nothing.
    const manter = montar(
      null,
      entrada({
        alvo: { tipo: 'manter' },
        valor: derivado(20, { acrescimoRetidoPelaAmazon: true, juros: 0.6, restante: 20.6 }),
      }),
    );
    expect(manter.eventos).toEqual([]);
    // NEAR-MISS: a payment that matches creates no juros.
    expect(corpoDe(montar(null)).juros).toBeNull();
  });
});

describe('the UPDATE', () => {
  const GUARDADO = {
    id: ORDER,
    forma_de_pagamento: FORMA_PAGAMENTO.cartao_credito,
    status_pagamento: STATUS_PAGAMENTO.aprovado,
    cartao: {
      tpIntegra: '2',
      bandeira: null,
      numeroCartao: null,
      cAut: null,
      cnpj_instituicao: null,
      tarifa: null,
      tarifaFixa: null,
      prazoRecebimento: null,
    },
    valor: 20,
    dataAprovacao: WATERMARK_US - 1,
    dataCadastro: WATERMARK_US - 1,
    dataCancelamento: null,
    lastProviderUpdate: WATERMARK_US - 1,
    ultimaModificacao: NOW_US - 1,
  };

  it('★ a discount Amazon paid on a stored pagamento: the valor stays the total, no incidente, the event counted', () => {
    const r = montar(
      { ...GUARDADO },
      entrada({ valor: derivado(20, { cobertoPelaAmazon: true }) }),
    );
    expect(r.escrita).toEqual({ tipo: 'nada' });
    expect(r.incidentes).toEqual([]);
    expect(r.eventos).toEqual(['desconto-coberto-pela-amazon']);
  });

  it('★ an unchanged order ⇒ NOTHING (an empty patch is never written; no stamp alone)', () => {
    expect(montar({ ...GUARDADO }).escrita).toEqual({ tipo: 'nada' });
  });

  it('★ a 99 never overwrites a stored known forma; a known one upgrades a stored 99 (NEAR-MISS pair)', () => {
    const pix = { ...GUARDADO, forma_de_pagamento: FORMA_PAGAMENTO.pix };
    const veio99 = montar(pix, entrada({ execucoes: legs(execucaoAmazon('GC', '20.00')) }));
    expect(veio99.escrita).toEqual({ tipo: 'nada' });
    expect(veio99.incidentes).toEqual([]);
    const migrado99 = {
      ...GUARDADO,
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: 'x',
      cartao: null,
    };
    const veioPix = patchDe(
      montar(migrado99, entrada({ execucoes: legs(execucaoAmazon('Pix', '20.00')) })),
    );
    expect(veioPix.forma_de_pagamento).toBe(FORMA_PAGAMENTO.pix);
    expect(veioPix.cartao).toMatchObject({ tpIntegra: '2', bandeira: null });
    // The 99's text goes with it: `xPag` lives only beside a 99.
    expect(veioPix.descricaoPagamento).toBeNull();
    expect(veioPix.lastProviderUpdate).toBe(WATERMARK_US);
    expect(veioPix.ultimaModificacao).toBe(NOW_US);
  });

  it('★ a stored 99 read again as `Standard` ⇒ NO incidente, its text rewritten to "não informada" once; NEAR-MISS: an unknown word on the same 99 still files it', () => {
    const guardado99 = {
      ...GUARDADO,
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: 'Amazon: Standard',
      cartao: null,
    };
    const padrao = montar(
      guardado99,
      entrada({ execucoes: legs(execucaoAmazon('Standard', '20.00')) }),
    );
    expect(padrao.incidentes).toEqual([]);
    expect(padrao.escrita).toMatchObject({
      tipo: 'atualizar',
      campos: ['descricaoPagamento'],
      patch: { descricaoPagamento: DESCRICAO_FORMA_NAO_INFORMADA_AMAZON },
    });
    // Already that text ⇒ nothing at all.
    const igual = montar(
      { ...guardado99, descricaoPagamento: DESCRICAO_FORMA_NAO_INFORMADA_AMAZON },
      entrada({ execucoes: legs(execucaoAmazon('Standard', '20.00')) }),
    );
    expect(igual.escrita).toEqual({ tipo: 'nada' });
    expect(igual.incidentes).toEqual([]);
    const outro = montar(
      guardado99,
      entrada({ execucoes: legs(execucaoAmazon('Other', '20.00')) }),
    );
    expect(outro.incidentes).toEqual(['forma-pagamento-desconhecida']);
  });

  it('★ Amazon names the card after a `Standard` 99 ⇒ forma 3 + the brand, and the 99 text cleared', () => {
    const guardado99 = {
      ...GUARDADO,
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      descricaoPagamento: 'Amazon: Standard',
      cartao: null,
    };
    const r = montar(
      guardado99,
      entrada({
        execucoes: legs(execucaoAmazon('CreditCard', '20.00', { cardBrand: 'MasterCard' })),
      }),
    );
    expect(r.incidentes).toEqual([]);
    expect(patchDe(r)).toMatchObject({
      forma_de_pagamento: FORMA_PAGAMENTO.cartao_credito,
      cartao: { bandeira: BANDEIRA.mastercard },
      descricaoPagamento: null,
    });
  });

  it('★ a stale 99 text beside a known forma Amazon confirms ⇒ ONLY that text cleared; NEAR-MISS: under a 99 leg the stored forma and its text are left alone', () => {
    // Upgraded before this rule: forma 3 kept "Amazon: Standard".
    const velho = { ...GUARDADO, descricaoPagamento: 'Amazon: Standard' };
    const r = montar(velho, entrada({ execucoes: legs(execucaoAmazon('CreditCard', '20.00')) }));
    expect(r.escrita).toMatchObject({
      tipo: 'atualizar',
      campos: ['descricaoPagamento'],
      patch: { descricaoPagamento: null },
    });
    // A 99 leg never touches a stored known forma (the operator's, maybe), nor its text.
    const sob99 = montar(velho, entrada({ execucoes: legs(execucaoAmazon('GC', '20.00')) }));
    expect(sob99.escrita).toEqual({ tipo: 'nada' });
    const sobPadrao = montar(
      velho,
      entrada({ execucoes: legs(execucaoAmazon('Standard', '20.00')) }),
    );
    expect(sobPadrao.escrita).toEqual({ tipo: 'nada' });
    // No text stored ⇒ nothing to clear.
    expect(
      montar(
        { ...GUARDADO, descricaoPagamento: null },
        entrada({ execucoes: legs(execucaoAmazon('CreditCard', '20.00')) }),
      ).escrita,
    ).toEqual({ tipo: 'nada' });
  });

  it('★ the card overlay, PER SUBFIELD: a stored non-null subfield is kept while a null one is filled (never a whole-block fill-once)', () => {
    const cnpjGuardado = gerarCnpj('998887770001');
    const cnpjNovo = gerarCnpj('112223330001');
    const guardado = {
      ...GUARDADO,
      forma_de_pagamento: FORMA_PAGAMENTO.pix,
      cartao: { ...GUARDADO.cartao, cnpj_instituicao: cnpjGuardado },
    };
    const p = patchDe(
      montar(
        guardado,
        entrada({
          execucoes: legs(
            execucaoAmazon('Pix', '20.00', { acquirerId: cnpjNovo, authorizationCode: 'AUT1' }),
          ),
        }),
      ),
    );
    expect(p.cartao).toMatchObject({ cnpj_instituicao: cnpjGuardado, cAut: 'AUT1' });
    // Nothing to fill ⇒ no write.
    const cheio = {
      ...guardado,
      cartao: { ...guardado.cartao, cAut: 'AUT0' },
    };
    expect(
      montar(
        cheio,
        entrada({
          execucoes: legs(
            execucaoAmazon('Pix', '20.00', { acquirerId: cnpjNovo, authorizationCode: 'AUT1' }),
          ),
        }),
      ).escrita,
    ).toEqual({ tipo: 'nada' });
  });

  it('★ ONE instrument per block: a known forma replacing a DIFFERENT stored one replaces the block whole (never another instrument’s brand, CNPJ or cAut), or drops it for a forma without one', () => {
    const cnpjCartao = gerarCnpj('998887770001');
    const cnpjPix = gerarCnpj('112223330001');
    const cartaoVisa = {
      ...GUARDADO.cartao,
      bandeira: BANDEIRA.visa,
      cAut: 'AUT-CARTAO',
      cnpj_instituicao: cnpjCartao,
    };
    const credito = { ...GUARDADO, cartao: cartaoVisa };
    const pix = patchDe(
      montar(
        credito,
        entrada({
          execucoes: legs(
            execucaoAmazon('Pix', '20.00', { acquirerId: cnpjPix, authorizationCode: 'AUT-PIX' }),
          ),
        }),
      ),
    );
    expect(pix.forma_de_pagamento).toBe(FORMA_PAGAMENTO.pix);
    expect(pix.cartao).toEqual({
      ...GUARDADO.cartao,
      bandeira: null,
      cAut: 'AUT-PIX',
      cnpj_instituicao: cnpjPix,
    });
    const boleto = patchDe(
      montar(credito, entrada({ execucoes: legs(execucaoAmazon('Boleto', '20.00')) })),
    );
    expect(boleto).toMatchObject({ forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario });
    expect(boleto.cartao).toBeNull();
    // The other direction: a stored Pix block never lends its cAut or CNPJ to a card.
    const guardadoPix = {
      ...GUARDADO,
      forma_de_pagamento: FORMA_PAGAMENTO.pix,
      cartao: { ...GUARDADO.cartao, cAut: 'PIXAUT', cnpj_instituicao: cnpjPix },
    };
    const veioCartao = patchDe(
      montar(
        guardadoPix,
        entrada({
          execucoes: legs(
            execucaoAmazon('CreditCard', '20.00', {
              cardBrand: 'Visa',
              authorizationCode: 'CCAUT',
            }),
          ),
        }),
      ),
    );
    expect(veioCartao.cartao).toEqual({
      ...GUARDADO.cartao,
      bandeira: BANDEIRA.visa,
      cAut: 'CCAUT',
      cnpj_instituicao: null,
    });
    // NEAR-MISS: the SAME instrument keeps the per-subfield overlay (operator-edit-wins).
    const mesmo = patchDe(
      montar(
        { ...credito, cartao: { ...cartaoVisa, cnpj_instituicao: null } },
        entrada({
          execucoes: legs(
            execucaoAmazon('CreditCard', '20.00', {
              cardBrand: 'Mastercard',
              acquirerId: cnpjPix,
              authorizationCode: 'OUTRO',
            }),
          ),
        }),
      ),
    );
    expect(mesmo.cartao).toEqual({ ...cartaoVisa, cnpj_instituicao: cnpjPix });
    // A forma without a block replacing another one without a block: nothing to drop.
    const outroSemBloco = { ...GUARDADO, forma_de_pagamento: FORMA_PAGAMENTO.outros, cartao: null };
    const p = patchDe(
      montar(outroSemBloco, entrada({ execucoes: legs(execucaoAmazon('Boleto', '20.00')) })),
    );
    expect(p.forma_de_pagamento).toBe(FORMA_PAGAMENTO.boleto_bancario);
    expect(Object.hasOwn(p, 'cartao')).toBe(false);
  });

  it('★ a stored 3/4/17 WITHOUT a block, kept under an unknown method, still gets the builder’s block (a missing one is cStat 391); a stored 15 gets none', () => {
    const semBloco = { ...GUARDADO, cartao: null };
    const p = patchDe(
      montar(
        semBloco,
        entrada({
          execucoes: legs(
            execucaoAmazon('Other', '20.00', { cardBrand: 'Visa', authorizationCode: 'X' }),
          ),
        }),
      ),
    );
    expect(Object.hasOwn(p, 'forma_de_pagamento')).toBe(false);
    // The builder's block for the KEPT forma, with no field of the unknown leg.
    expect(p.cartao).toEqual(GUARDADO.cartao);
    const boleto = montar(
      { ...semBloco, forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario },
      entrada({ execucoes: legs(execucaoAmazon('Other', '20.00')) }),
    );
    expect(boleto.escrita).toEqual({ tipo: 'nada' });
  });

  it('a stored card block the card schema would REWRITE is left alone', () => {
    const estranho = { ...GUARDADO, cartao: { ...GUARDADO.cartao, bandeira: 'zz' } };
    expect(
      montar(
        estranho,
        entrada({
          execucoes: legs(execucaoAmazon('CreditCard', '20.00', { authorizationCode: 'AUT1' })),
        }),
      ).escrita,
    ).toEqual({ tipo: 'nada' });
  });

  it('★ valor by mode: espelhar writes the derived one but a 0 never replaces a stored positive; preencher fills only a non-positive one; manter never touches it', () => {
    const v = (modoValor: EntradaPagamentoAmazon['modoValor'], valor: number, guardado: unknown) =>
      montar({ ...GUARDADO, valor: guardado }, entrada({ modoValor, valor: derivado(valor) }))
        .escrita;
    expect(v('espelhar', 25, 20)).toMatchObject({ tipo: 'atualizar', patch: { valor: 25 } });
    expect(v('espelhar', 0, 20)).toEqual({ tipo: 'nada' });
    expect(v('preencher', 25, 20)).toEqual({ tipo: 'nada' });
    expect(v('preencher', 25, 0)).toMatchObject({ patch: { valor: 25 } });
    expect(v('preencher', 25, 'x')).toMatchObject({ patch: { valor: 25 } });
    expect(v('manter', 25, 0)).toEqual({ tipo: 'nada' });
    // Centavos, never floats: a legacy 19.999999999999996 is 20.00.
    expect(v('espelhar', 20, 19.999999999999996)).toEqual({ tipo: 'nada' });
  });

  it('★ an excess Amazon kept, stored before 2026-12-17 as valor = Σ: corrected to the total with its juros under espelhar AND preencher; an operator’s amount never', () => {
    const retido = derivado(20, { acrescimoRetidoPelaAmazon: true, juros: 0.6, restante: 20.6 });
    const antigo = { ...GUARDADO, valor: 20.6, juros: null };
    for (const modoValor of ['espelhar', 'preencher'] as const) {
      const r = montar(antigo, entrada({ modoValor, valor: retido }));
      expect(patchDe(r), modoValor).toEqual({
        valor: 20,
        juros: 0.6,
        lastProviderUpdate: WATERMARK_US,
        ultimaModificacao: NOW_US,
      });
      expect(r.incidentes, modoValor).toEqual([]);
      expect(r.eventos, modoValor).toEqual(['acrescimo-retido-pela-amazon']);
    }
    // NEAR-MISS: under preencher an amount that is NOT our old Σ (an operator's
    // 20.59) stays, and no juros is written beside it.
    expect(
      montar({ ...antigo, valor: 20.59 }, entrada({ modoValor: 'preencher', valor: retido }))
        .escrita,
    ).toEqual({ tipo: 'nada' });
    // NEAR-MISS: the same stored Σ without the evidence (a plain divergence) stays.
    expect(
      montar(
        antigo,
        entrada({ modoValor: 'preencher', valor: derivado(20.6, { divergente: true }) }),
      ).escrita,
    ).toEqual({ tipo: 'nada' });
    // manter never touches either.
    expect(montar(antigo, entrada({ modoValor: 'manter', valor: retido })).escrita).toEqual({
      tipo: 'nada',
    });
    // Already corrected: an empty patch is never written.
    expect(
      montar({ ...GUARDADO, juros: 0.6 }, entrada({ modoValor: 'preencher', valor: retido }))
        .escrita,
    ).toEqual({ tipo: 'nada' });
  });

  it('★ juros rides the valor it was derived beside: espelhar mirrors it (back to null too); preencher fills only an empty one; never beside a valor the pagamento does not end at', () => {
    const comJuros = derivado(20, { acrescimoRetidoPelaAmazon: true, juros: 0.6, restante: 20.6 });
    const j = (
      modoValor: EntradaPagamentoAmazon['modoValor'],
      valor: ReturnType<typeof derivado>,
      guardado: Record<string, unknown>,
    ) => montar({ ...GUARDADO, ...guardado }, entrada({ modoValor, valor })).escrita;
    expect(j('espelhar', comJuros, {})).toEqual({
      tipo: 'atualizar',
      patch: { juros: 0.6, lastProviderUpdate: WATERMARK_US, ultimaModificacao: NOW_US },
      campos: ['juros'],
    });
    expect(j('espelhar', comJuros, { juros: 0.5 })).toMatchObject({ patch: { juros: 0.6 } });
    expect(j('espelhar', derivado(20), { juros: 0.6 })).toMatchObject({ patch: { juros: null } });
    expect(j('preencher', comJuros, {})).toMatchObject({ patch: { juros: 0.6 } });
    expect(j('preencher', comJuros, { juros: 0.5 })).toEqual({ tipo: 'nada' });
    expect(j('preencher', derivado(20), { juros: 0.6 })).toEqual({ tipo: 'nada' });
    // NEAR-MISS: the pagamento keeps another valor (an operator's 25 under
    // preencher) ⇒ no juros beside it, even with none stored.
    expect(j('preencher', comJuros, { valor: 25 })).toEqual({ tipo: 'nada' });
    expect(j('manter', comJuros, {})).toEqual({ tipo: 'nada' });
    // Centavos, never floats: a legacy 0.6000000000000001 is 0.60.
    expect(j('espelhar', comJuros, { juros: 0.6000000000000001 })).toEqual({ tipo: 'nada' });
  });

  it('★ CANCELLED on a stored aprovado ⇒ estornado + dataCancelamento (fill-once); the valor never touched', () => {
    const r = montar(
      { ...GUARDADO },
      entrada({
        alvo: { tipo: 'status', status: STATUS_PAGAMENTO.estornado },
        cancelamento: true,
        modoValor: 'manter',
        valor: derivado(0, { divergente: true }),
      }),
    );
    expect(patchDe(r)).toEqual({
      status_pagamento: STATUS_PAGAMENTO.estornado,
      dataCancelamento: WATERMARK_US,
      lastProviderUpdate: WATERMARK_US,
      ultimaModificacao: NOW_US,
    });
    expect(r.statusFinal).toBe(STATUS_PAGAMENTO.estornado);
    // Not live ⇒ no payment incidente on a cancellation.
    expect(r.incidentes).toEqual([]);
    // A stamp already there is kept.
    const jaCancelado = montar(
      { ...GUARDADO, status_pagamento: STATUS_PAGAMENTO.estornado, dataCancelamento: 7 },
      entrada({ alvo: { tipo: 'status', status: STATUS_PAGAMENTO.estornado }, cancelamento: true }),
    );
    expect(jaCancelado.escrita).toEqual({ tipo: 'nada' });
  });

  it('★ dataCancelamento never beside aprovado; dataAprovacao fill-once and never re-stamped', () => {
    const semDatas = { ...GUARDADO, dataAprovacao: null, dataCancelamento: null };
    const p = patchDe(montar(semDatas));
    expect(p.dataAprovacao).toBe(WATERMARK_US);
    expect(Object.hasOwn(p, 'dataCancelamento')).toBe(false);
    // A stored one is kept.
    expect(montar({ ...GUARDADO, dataAprovacao: 5 }).escrita).toEqual({ tipo: 'nada' });
  });

  it('★ estornado → aprovado (the pedido resurrected) only on a strictly newer clock, logged', () => {
    const estornado = { ...GUARDADO, status_pagamento: STATUS_PAGAMENTO.estornado };
    const novo = montar(estornado, entrada({ maisNovo: true }));
    expect(patchDe(novo).status_pagamento).toBe(STATUS_PAGAMENTO.aprovado);
    expect(novo.eventos).toEqual(['pagamento-ressuscitado']);
    expect(montar(estornado, entrada({ maisNovo: false })).escrita).toEqual({ tipo: 'nada' });
  });

  it('★ a resurrection clears dataCancelamento (never a cancellation stamp beside aprovado), so a LATER cancellation stamps its own clock', () => {
    const cancelado = {
      ...GUARDADO,
      status_pagamento: STATUS_PAGAMENTO.estornado,
      dataCancelamento: WATERMARK_US - 5,
    };
    const ressuscitado = patchDe(montar(cancelado, entrada({ maisNovo: true })));
    expect(ressuscitado).toMatchObject({
      status_pagamento: STATUS_PAGAMENTO.aprovado,
      dataCancelamento: null,
    });
    const reCancelado = patchDe(
      montar(
        { ...cancelado, ...ressuscitado },
        entrada({
          watermarkUs: WATERMARK_US + 9,
          alvo: { tipo: 'status', status: STATUS_PAGAMENTO.estornado },
          cancelamento: true,
          modoValor: 'manter',
        }),
      ),
    );
    expect(reCancelado.dataCancelamento).toBe(WATERMARK_US + 9);
    // NEAR-MISS: a resurrection over no stamp writes none.
    const semCarimbo = patchDe(
      montar({ ...cancelado, dataCancelamento: null }, entrada({ maisNovo: true })),
    );
    expect(Object.hasOwn(semCarimbo, 'dataCancelamento')).toBe(false);
  });

  it('★ an operator’s status is never moved, and nothing else of the pagamento is touched', () => {
    for (const status of [STATUS_PAGAMENTO.recusado, STATUS_PAGAMENTO.em_disputa]) {
      const r = montar(
        { ...GUARDADO, status_pagamento: status, forma_de_pagamento: FORMA_PAGAMENTO.outros },
        entrada({ valor: derivado(99, { divergente: true }) }),
      );
      expect(r.escrita).toEqual({ tipo: 'nada' });
      expect(r.statusFinal).toBe(status);
      expect(r.incidentes).toEqual([]);
    }
  });
});

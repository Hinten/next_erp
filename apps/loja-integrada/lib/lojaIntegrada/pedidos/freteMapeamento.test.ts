import { liPedidoSchema, type PedidoLi } from '@delfrance/integrations-loja-integrada';
import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  INTEGRACAO_FRETE,
  MODALIDADE_FRETE,
  MOTIVO_FRETE_NAO_SUPORTADO_LI,
  TIPO_AVISO,
  chaveDeAviso,
  freteDoPedidoSchema,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import type { RegistroDoMapaLi } from '../frete/mapaFrete';
import { dataLiParaMicros } from './dataLi';
import {
  CHAVES_FORMA_ENVIO_DE_OUTRO_ESCRITOR_LI,
  CHAVES_FORMA_ENVIO_LI,
  HORARIO_DE_CORTE_PADRAO_LI,
  codRastreioLi,
  decidirMapaLi,
  entidadeAvisoFreteLi,
  freteDeCriacaoLi,
  horarioDeCorteUtilizavelLi,
  mapearFreteLi,
  mesclarFreteLi,
  mesmoValorJsonLi,
  modalidadeFreteLi,
  prazoDespachoLiUs,
  rotearFreteLi,
  type AlvoLidoLi,
  type DecisaoMapaLi,
  type FreteMapeadoLi,
  type RoteamentoFreteLi,
} from './freteMapeamento';

const INT_FRETE_LI = 'lojaIntegrada-conta1';
const REF_LI = 'documents/int_frete/lojaIntegrada-conta1';
const PAC = { id: 141909, code: 'PAC', nome: 'Correios', tipo: 'PAC' };

/** A `mapa` row mapped (or not) to `uid`. */
function linha(idOriginal: string, uid: string | null, targetData: unknown = null) {
  return {
    nomeOriginal: 'Correios - PAC',
    idOriginal,
    observacao: 'Origem: Pedido 1',
    nomeTarget: null,
    targetData,
    integracaoUid: uid,
    targetTipoIntegracao: INTEGRACAO_FRETE.outros,
  };
}

const registro = (mapa: unknown[] | null): RegistroDoMapaLi => ({
  resultado: 'ja-presente',
  mapa,
  lidoEmUs: null,
});

function decidir(mapa: unknown[] | null, formaEnvio: unknown = PAC): DecisaoMapaLi {
  return decidirMapaLi({ intFreteLiId: INT_FRETE_LI, registro: registro(mapa), formaEnvio });
}

const alvo = (dados: Record<string, unknown> | null): AlvoLidoLi =>
  dados === null ? { existe: false, dados: null } : { existe: true, dados };

function rotear(decisao: DecisaoMapaLi, dados: Record<string, unknown> | null = null) {
  return rotearFreteLi({
    intFreteLiId: INT_FRETE_LI,
    decisao,
    alvo: decisao.tipo === 'mapeado' ? alvo(dados) : null,
  });
}

describe('the modalidade: CIF whenever the order carries freight', () => {
  it('freight > 0 on a conta set to FOB ⇒ CIF, and the override is reported (one WARNING)', () => {
    expect(modalidadeFreteLi(11.6, MODALIDADE_FRETE.fob)).toEqual({
      modalidade: MODALIDADE_FRETE.cif,
      sobrescrita: true,
    });
  });

  it('⚠️ NEAR-MISS: freight 0 on the same conta ⇒ the conta’s own FOB', () => {
    expect(modalidadeFreteLi(0, MODALIDADE_FRETE.fob)).toEqual({
      modalidade: MODALIDADE_FRETE.fob,
      sobrescrita: false,
    });
  });

  it('no conta setting ⇒ CIF either way, never an override', () => {
    expect(modalidadeFreteLi(10, null)).toEqual({
      modalidade: MODALIDADE_FRETE.cif,
      sobrescrita: false,
    });
    expect(modalidadeFreteLi(0, null)).toEqual({
      modalidade: MODALIDADE_FRETE.cif,
      sobrescrita: false,
    });
    expect(modalidadeFreteLi(10, MODALIDADE_FRETE.cif).sobrescrita).toBe(false);
  });
});

describe('the routing decision from the mapa', () => {
  it('the full key ⇒ the mapped target', () => {
    expect(decidir([linha('141909---PAC', 'me-1', { id: 2 })])).toEqual({
      tipo: 'mapeado',
      chave: '141909---PAC',
      alvoId: 'me-1',
      nomeOriginal: 'Correios - PAC',
      idServico: '2',
    });
  });

  it('⚠️ NEAR-MISS: the same id under another code is UNMAPPED (the key is the FULL `<id>---<code>`)', () => {
    expect(decidir([linha('141909---SEDEX', 'me-1')])).toEqual({
      tipo: 'nao-mapeado',
      chave: '141909---PAC',
    });
    expect(decidir([linha('141909---pac', 'me-1')]).tipo).toBe('nao-mapeado');
    expect(decidir([linha('141909---PAC ', 'me-1')]).tipo).toBe('nao-mapeado');
  });

  it('EQUAL pair: a numeric forma_envio id and its decimal string route to the same target', () => {
    const mapa = [linha('141909---PAC', 'me-1', { id: 2 })];
    expect(decidir(mapa, { ...PAC, id: '141909' })).toEqual(decidir(mapa, PAC));
  });

  it('EQUAL pair: a path-form integracaoUid names the same target as its bare id', () => {
    const bare = decidir([linha('141909---PAC', 'me-1')]);
    expect(decidir([linha('141909---PAC', 'int_frete/me-1')])).toEqual(bare);
    expect(decidir([linha('141909---PAC', 'documents/int_frete/me-1')])).toEqual(bare);
  });

  it('⚠️ NEAR-MISS: a longer target id is another target', () => {
    const d = decidir([linha('141909---PAC', 'me-12')]);
    expect(d.tipo === 'mapeado' && d.alvoId).toBe('me-12');
  });

  it('"mapped" is the uid, never the tipo: null or "" under any tipo is unmapped', () => {
    for (const uid of [null, '']) {
      const row = {
        ...linha('141909---PAC', uid),
        targetTipoIntegracao: INTEGRACAO_FRETE.melhorEnvios,
      };
      expect(decidir([row]).tipo, String(uid)).toBe('nao-mapeado');
    }
  });

  it('a pickup method (tipo null) still has a key', () => {
    const pickup = { id: 9001, code: 'retirar_pessoalmente', nome: 'Retirar', tipo: null };
    expect(decidir([linha('9001---retirar_pessoalmente', 'loja-1')], pickup)).toMatchObject({
      tipo: 'mapeado',
      alvoId: 'loja-1',
    });
  });

  it('no LI int_frete, an unkeyable method, a mapa that is not a list', () => {
    expect(decidirMapaLi({ intFreteLiId: null, registro: null, formaEnvio: PAC })).toEqual({
      tipo: 'sem-int-frete',
      chave: '141909---PAC',
    });
    expect(
      decidirMapaLi({
        intFreteLiId: INT_FRETE_LI,
        registro: { resultado: 'sem-int-frete', mapa: null, lidoEmUs: null },
        formaEnvio: PAC,
      }).tipo,
    ).toBe('sem-int-frete');
    expect(
      decidirMapaLi({
        intFreteLiId: INT_FRETE_LI,
        registro: { resultado: 'chave-invalida', mapa: null, lidoEmUs: null },
        formaEnvio: { ...PAC, id: '0141909' },
      }),
    ).toEqual({ tipo: 'sem-chave' });
    expect(
      decidirMapaLi({
        intFreteLiId: INT_FRETE_LI,
        registro: { resultado: 'mapa-invalido', mapa: null, lidoEmUs: null },
        formaEnvio: PAC,
      }),
    ).toEqual({ tipo: 'mapa-invalido', chave: '141909---PAC' });
    expect(decidir(null).tipo).toBe('nao-mapeado');
  });
});

describe('the routing, after the target read', () => {
  const mapeadoMe = decidir([linha('141909---PAC', 'me-1', { id: 2, name: 'PAC' })]);
  const semServico = decidir([linha('141909---PAC', 'me-1', null)]);

  it('an active Melhor Envio target with a service ⇒ the target, externalOptionId = the service id', () => {
    expect(rotear(mapeadoMe, { tipo: INTEGRACAO_FRETE.melhorEnvios, ativo: true })).toEqual({
      integracaoFreteOuterRef: 'documents/int_frete/me-1',
      externalOptionId: '2',
      aviso: { tipo: 'resolver', chave: '141909---PAC' },
      deliberado: false,
      dispensaEndereco: false,
    });
  });

  it('motoboy and retirada targets route without a service', () => {
    for (const tipo of [INTEGRACAO_FRETE.motoboy, INTEGRACAO_FRETE.retiradaNaLoja]) {
      expect(rotear(semServico, { tipo, ativo: true })).toMatchObject({
        integracaoFreteOuterRef: 'documents/int_frete/me-1',
        externalOptionId: null,
        aviso: { tipo: 'resolver' },
      });
    }
  });

  it('⚠️ the PICKUP verdict (`dispensaEndereco`) is the TARGET DOC’s tipo: an active retirada ⇒ true', () => {
    expect(rotear(semServico, { tipo: INTEGRACAO_FRETE.retiradaNaLoja, ativo: true })).toEqual({
      integracaoFreteOuterRef: 'documents/int_frete/me-1',
      externalOptionId: null,
      aviso: { tipo: 'resolver', chave: '141909---PAC' },
      deliberado: false,
      dispensaEndereco: true,
    });
    // The row's own targetTipoIntegracao never decides: a row saying Melhor Envio
    // whose target DOC is a retirada is a pickup.
    const rotuloMe = decidir([
      { ...linha('141909---PAC', 'me-1', null), targetTipoIntegracao: 'melhorEnvios' },
    ]);
    expect(
      rotear(rotuloMe, { tipo: INTEGRACAO_FRETE.retiradaNaLoja, ativo: true }).dispensaEndereco,
    ).toBe(true);
  });

  it('NEAR-MISS: every other routed or fallback target needs an endereço — dispensaEndereco is false', () => {
    // Routed carriers: a label ships to an address.
    for (const tipo of [INTEGRACAO_FRETE.motoboy, INTEGRACAO_FRETE.melhorEnvios]) {
      expect(rotear(mapeadoMe, { tipo, ativo: true }).dispensaEndereco, tipo).toBe(false);
    }
    // A row LABELLED retirada whose target doc is a motoboy is no pickup.
    const rotuloRetirada = decidir([
      { ...linha('141909---PAC', 'me-1', null), targetTipoIntegracao: 'retiradaNaLoja' },
    ]);
    expect(
      rotear(rotuloRetirada, { tipo: INTEGRACAO_FRETE.motoboy, ativo: true }).dispensaEndereco,
    ).toBe(false);
    // An INACTIVE or missing retirada target routes to the conta's LI doc: no pickup either.
    expect(
      rotear(semServico, { tipo: INTEGRACAO_FRETE.retiradaNaLoja, ativo: false }).dispensaEndereco,
    ).toBe(false);
    expect(rotear(semServico, null).dispensaEndereco).toBe(false);
    // fob/outros (deliberate), unmapped, no key, no LI doc.
    expect(rotear(semServico, { tipo: INTEGRACAO_FRETE.fob, ativo: true }).dispensaEndereco).toBe(
      false,
    );
    expect(rotear({ tipo: 'nao-mapeado', chave: 'k' }).dispensaEndereco).toBe(false);
    expect(rotear({ tipo: 'sem-chave' }).dispensaEndereco).toBe(false);
  });

  it('⚠️ a fob (or outros) target ⇒ the conta’s LI doc, NO aviso (deliberate)', () => {
    for (const tipo of [INTEGRACAO_FRETE.fob, INTEGRACAO_FRETE.outros]) {
      expect(rotear(semServico, { tipo, ativo: true })).toEqual({
        integracaoFreteOuterRef: REF_LI,
        externalOptionId: null,
        aviso: { tipo: 'resolver', chave: '141909---PAC' },
        deliberado: true,
        dispensaEndereco: false,
      });
    }
  });

  it('⚠️ NEAR-MISS: an INACTIVE Melhor Envio target ⇒ the LI doc + the aviso (alvo-inativo)', () => {
    expect(rotear(mapeadoMe, { tipo: INTEGRACAO_FRETE.melhorEnvios, ativo: false })).toEqual({
      integracaoFreteOuterRef: REF_LI,
      externalOptionId: null,
      aviso: {
        tipo: 'levantar',
        chave: '141909---PAC',
        motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.alvoInativo,
        formaEnvio: 'Correios - PAC',
      },
      deliberado: false,
      dispensaEndereco: false,
    });
  });

  it('a missing target, a Melhor Envio row with no service, another tipo ⇒ the LI doc + the aviso', () => {
    expect(rotear(mapeadoMe, null).aviso).toMatchObject({
      motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.alvoAusente,
    });
    expect(rotear(semServico, { tipo: INTEGRACAO_FRETE.melhorEnvios }).aviso).toMatchObject({
      motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.alvoSemServico,
    });
    for (const tipo of [
      INTEGRACAO_FRETE.mercadoLivre,
      INTEGRACAO_FRETE.lojaIntegrada,
      'xpto',
      undefined,
    ]) {
      const r = rotear(semServico, { tipo, ativo: true });
      expect(r.integracaoFreteOuterRef, String(tipo)).toBe(REF_LI);
      expect(r.aviso, String(tipo)).toMatchObject({
        motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.tipoNaoSuportado,
      });
    }
  });

  it('an absent `ativo` reads as active (the schema default)', () => {
    expect(rotear(mapeadoMe, { tipo: INTEGRACAO_FRETE.melhorEnvios }).integracaoFreteOuterRef).toBe(
      'documents/int_frete/me-1',
    );
  });

  it('unmapped / mapa-invalido ⇒ the LI doc, resolve; no key ⇒ the LI doc, nothing; no LI doc ⇒ null', () => {
    expect(rotear({ tipo: 'nao-mapeado', chave: 'k' })).toEqual({
      integracaoFreteOuterRef: REF_LI,
      externalOptionId: null,
      aviso: { tipo: 'resolver', chave: 'k' },
      deliberado: false,
      dispensaEndereco: false,
    });
    expect(rotear({ tipo: 'mapa-invalido', chave: 'k' }).aviso).toEqual({
      tipo: 'resolver',
      chave: 'k',
    });
    expect(rotear({ tipo: 'sem-chave' })).toMatchObject({
      integracaoFreteOuterRef: REF_LI,
      aviso: null,
    });
    expect(
      rotearFreteLi({
        intFreteLiId: null,
        decisao: { tipo: 'sem-int-frete', chave: 'k' },
        alvo: null,
      }),
    ).toEqual({
      integracaoFreteOuterRef: null,
      externalOptionId: null,
      aviso: { tipo: 'resolver', chave: 'k' },
      deliberado: false,
      dispensaEndereco: false,
    });
  });
});

describe('the aviso key is the digest of the full key', () => {
  const chave = (entidade: string) =>
    chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaFreteNaoSuportado, conta: 'conta1', entidade });

  it('⚠️ NEAR-MISS: `1---PAC.X` and `1---PAC_X` are TWO rows (the raw key would fold them)', () => {
    expect(chave('1---PAC.X')).toBe(chave('1---PAC_X'));
    expect(chave(entidadeAvisoFreteLi('1---PAC.X'))).not.toBe(
      chave(entidadeAvisoFreteLi('1---PAC_X')),
    );
  });

  it('EQUAL pair: a numeric id and its string are ONE row', () => {
    const a = decidir([], { id: 1, code: 'PAC' });
    const b = decidir([], { id: '1', code: 'PAC' });
    expect(a.tipo === 'nao-mapeado' && entidadeAvisoFreteLi(a.chave)).toBe(
      b.tipo === 'nao-mapeado' && entidadeAvisoFreteLi(b.chave),
    );
  });

  it('a very long code still fits a document id', () => {
    expect(() => chave(entidadeAvisoFreteLi(`1---${'x'.repeat(2000)}`))).not.toThrow();
  });
});

describe('the dispatch deadline: set on the pago rung only, from the approval', () => {
  /** A Tuesday, 2026-03-03 09:00 in São Paulo. */
  const terca9h = dataLiParaMicros('2026-03-03T09:00:00');
  /** The same Tuesday at 15:00. */
  const terca15h = dataLiParaMicros('2026-03-03T15:00:00');

  it('the noon rule: before noon ⇒ the same day; after ⇒ the next business day', () => {
    const cedo = prazoDespachoLiUs(null, terca9h);
    const tarde = prazoDespachoLiUs(null, terca15h);
    expect(cedo).not.toBeNull();
    expect(tarde).not.toBeNull();
    expect((tarde ?? 0) - (cedo ?? 0)).toBe(86_400 * 1_000_000);
  });

  it('the conta’s own cut-off wins over the noon rule', () => {
    const corte16h = [1, 2, 3, 4, 5].map((diaDaSemana) => ({
      diaDaSemana,
      horaDeCorte: 16,
      minutosDeCorte: 0,
    }));
    expect(prazoDespachoLiUs(corte16h, terca15h)).toBe(prazoDespachoLiUs(null, terca9h));
  });

  it('⚠️ a stored text-integer hour (`"16"`) is read by the SHARED rule: the conta’s same-day deadline, as every other surface reads it', () => {
    const corte16hTexto = [1, 2, 3, 4, 5].map((diaDaSemana) => ({
      diaDaSemana,
      horaDeCorte: '16',
      minutosDeCorte: 0,
    }));
    expect(prazoDespachoLiUs(corte16hTexto, terca15h)).toBe(prazoDespachoLiUs(null, terca9h));
    // NEAR-MISS: the noon rule would have put the same approval on the next day.
    expect(prazoDespachoLiUs(corte16hTexto, terca15h)).not.toBe(prazoDespachoLiUs(null, terca15h));
  });

  it('a row the shared rule cannot read (`"16h"`) is dropped there; none left ⇒ the noon rule', () => {
    const ilegivel = [1, 2, 3, 4, 5].map((diaDaSemana) => ({ diaDaSemana, horaDeCorte: '16h' }));
    expect(prazoDespachoLiUs(ilegivel, terca15h)).toBe(prazoDespachoLiUs(null, terca15h));
  });

  it('⚠️ rows without a cut-off hour are an unset schedule ⇒ the noon rule', () => {
    const vazios = [1, 2, 3, 4, 5, 6, 7].map((diaDaSemana) => ({ diaDaSemana, horaDeCorte: null }));
    expect(horarioDeCorteUtilizavelLi(vazios)).toBeNull();
    expect(prazoDespachoLiUs(vazios, terca15h)).toBe(prazoDespachoLiUs(null, terca15h));
    expect(horarioDeCorteUtilizavelLi('x')).toBeNull();
    expect(HORARIO_DE_CORTE_PADRAO_LI).toHaveLength(5);
  });

  it('no approval date ⇒ no deadline', () => {
    expect(prazoDespachoLiUs(null, null)).toBeNull();
  });
});

describe('the block', () => {
  function pedido(
    campos: Record<string, unknown> = {},
    envio: Record<string, unknown> = {},
  ): PedidoLi {
    return liPedidoSchema.parse({
      numero: 1,
      situacao: { codigo: 'pedido_pago' },
      data_modificacao: '2026-03-03T10:00:00',
      valor_envio: '11.60',
      envios: [
        {
          id: 555,
          objeto: null,
          prazo: 9,
          valor: '11.60',
          data_criacao: '2026-03-02T11:00:01.000001',
          forma_envio: PAC,
          ...envio,
        },
      ],
      ...campos,
    });
  }

  const ROTA: RoteamentoFreteLi = {
    integracaoFreteOuterRef: REF_LI,
    externalOptionId: null,
    aviso: null,
    deliberado: false,
    dispensaEndereco: false,
  };

  function mapear(
    p: PedidoLi,
    aprovado: number | null = dataLiParaMicros('2026-03-03T09:00:00'),
  ): FreteMapeadoLi {
    const r = mapearFreteLi({
      pedido: p,
      modalidadeConta: MODALIDADE_FRETE.fob,
      roteamento: ROTA,
      horarioDeCorteConta: null,
      dataAprovacaoUs: aprovado,
      enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
    });
    if (r === null) throw new Error('expected a block');
    return r;
  }

  it('maps envios[0]: id, raw forma_envio, null integração, rounded value, dates, the fiscal endereço', () => {
    const m = mapear(pedido());
    const criado = dataLiParaMicros('2026-03-02T11:00:01.000001') ?? 0;
    expect(m.base).toMatchObject({
      externalId: '555',
      externalOptionData: PAC,
      externalOptionIntegracao: null,
      integracaoFreteOuterRef: REF_LI,
      modalidade: MODALIDADE_FRETE.cif,
      valorCobrado: 11.6,
      codRastreio: null,
      timestamp: criado,
      dataPrevisaoEntrega: criado + 9 * 86_400 * 1_000_000,
      enderecoFreteOuterReference: 'documents/clientes/c1/enderecos/e1',
      clienteRecebedorOuterReference: null,
    });
    expect(m.modalidadeSobrescrita).toBe(true);
    expect(m.multiEnvio).toBe(false);
    expect(freteDoPedidoSchema.safeParse(freteDeCriacaoLi(m, ESTADO_PEDIDO.pago)).success).toBe(
      true,
    );
  });

  it('EQUAL pair: valor_envio and the shipment’s valor agree ⇒ that value, no divergence', () => {
    const m = mapear(pedido());
    expect(m.base.valorCobrado).toBe(11.6);
    expect(m.valorDivergente).toBe(false);
  });

  it('⚠️ NEAR-MISS: valor_envio > 0 with no shipment valor ⇒ the block STILL carries the freight (CIF, NF-e vFrete)', () => {
    for (const valor of [null, '']) {
      const m = mapear(pedido({}, { valor }));
      expect(m.base.valorCobrado, String(valor)).toBe(11.6);
      expect(m.base.modalidade, String(valor)).toBe(MODALIDADE_FRETE.cif);
      expect(m.valorDivergente, String(valor)).toBe(false);
    }
  });

  it('⚠️ NEAR-MISS: free shipping (valor_envio 0) beside a shipment valor > 0 ⇒ the ORDER’s 0, and the divergence is reported', () => {
    const m = mapear(pedido({ valor_envio: '0.00' }, { valor: '11.60' }));
    expect(m.base.valorCobrado).toBe(0);
    expect(m.base.modalidade).toBe(MODALIDADE_FRETE.fob);
    expect(m.valorDivergente).toBe(true);
  });

  it('no valor_envio: the shipment’s valor decides both the value and the modalidade', () => {
    const m = mapear(pedido({ valor_envio: null }));
    expect(m.base.valorCobrado).toBe(11.6);
    expect(m.base.modalidade).toBe(MODALIDADE_FRETE.cif);
    expect(m.valorDivergente).toBe(false);
  });

  it("⚠️ objeto '' ⇒ no tracking code", () => {
    expect(mapear(pedido({}, { objeto: '' })).base.codRastreio).toBeNull();
    expect(codRastreioLi('AB123456789BR')).toBe('AB123456789BR');
    expect(codRastreioLi('x'.repeat(201))).toBeNull();
  });

  it('no shipment ⇒ no block; a second shipment ⇒ reported (multi-envio), the first drives', () => {
    expect(
      mapearFreteLi({
        pedido: pedido({ envios: [] }),
        modalidadeConta: null,
        roteamento: ROTA,
        horarioDeCorteConta: null,
        dataAprovacaoUs: null,
        enderecoFiscalOuterRef: null,
      }),
    ).toBeNull();
    const dois = pedido({
      envios: [
        { id: 1, valor: '1.00', forma_envio: PAC },
        { id: 2, valor: '2.00', forma_envio: PAC },
      ],
    });
    const m = mapear(dois);
    expect(m.multiEnvio).toBe(true);
    expect(m.base.externalId).toBe('1');
  });

  it('create estado: pago + code ⇒ aguardandoPostagem; pago without ⇒ despachoAutorizado; else iniciado', () => {
    const comCodigo = mapear(pedido({}, { objeto: 'AB123456789BR' }));
    expect(freteDeCriacaoLi(comCodigo, ESTADO_PEDIDO.pago).estado).toBe(
      ESTADO_FRETE.aguardandoPostagem,
    );
    expect(freteDeCriacaoLi(mapear(pedido()), ESTADO_PEDIDO.pago).estado).toBe(
      ESTADO_FRETE.despachoAutorizado,
    );
    expect(
      freteDeCriacaoLi(mapear(pedido()), ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento).estado,
    ).toBe(ESTADO_FRETE.iniciado);
  });

  it('⚠️ a dead-sale create WITH a code ⇒ iniciado (never aguardandoPostagem), no deadline', () => {
    const m = mapear(pedido({}, { objeto: 'AB123456789BR' }));
    for (const morto of [ESTADO_PEDIDO.cancelado, ESTADO_PEDIDO.estornadoIntegralmente]) {
      const b = freteDeCriacaoLi(m, morto);
      expect(b.estado).toBe(ESTADO_FRETE.iniciado);
      expect(b.prazoDespacho).toBeNull();
    }
  });

  it('the deadline is on the block only at pago', () => {
    const m = mapear(pedido());
    expect(m.prazoDespachoSePagoUs).not.toBeNull();
    expect(freteDeCriacaoLi(m, ESTADO_PEDIDO.pago).prazoDespacho).toBe(m.prazoDespachoSePagoUs);
    expect(
      freteDeCriacaoLi(m, ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento).prazoDespacho,
    ).toBeNull();
  });
});

describe('the update merge: tracking outside the freeze, money inside it', () => {
  /** The paid order, shipped by `formaEnvio`. */
  function pedidoPagoCom(formaEnvio: unknown): PedidoLi {
    return liPedidoSchema.parse({
      numero: 1,
      situacao: { codigo: 'pedido_pago' },
      data_modificacao: '2026-03-03T10:00:00',
      valor_envio: '11.60',
      envios: [
        {
          id: 555,
          objeto: 'AB123456789BR',
          prazo: 9,
          valor: '11.60',
          data_criacao: '2026-03-02T11:00:01',
          forma_envio: formaEnvio,
        },
      ],
    });
  }
  const pedidoPago = pedidoPagoCom(PAC);
  /** The paid order's block, routed to an active Melhor Envio target. */
  function mapearPagoCom(formaEnvio: unknown): FreteMapeadoLi {
    return mapearFreteLi({
      pedido: pedidoPagoCom(formaEnvio),
      modalidadeConta: null,
      roteamento: {
        integracaoFreteOuterRef: 'documents/int_frete/me-1',
        externalOptionId: '2',
        aviso: null,
        deliberado: false,
        dispensaEndereco: false,
      },
      horarioDeCorteConta: null,
      dataAprovacaoUs: dataLiParaMicros('2026-03-03T09:00:00'),
      enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
    })!;
  }
  const m = mapearPagoCom(PAC);

  /** A stored block from an unpaid first import, then edited by an operator. */
  const armazenado = {
    ...freteDeCriacaoLi(
      {
        ...m,
        base: {
          ...m.base,
          codRastreio: null,
          integracaoFreteOuterRef: null,
          externalOptionId: null,
          enderecoFreteOuterReference: null,
        },
      },
      ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
    ),
    valorCobrado: 30,
    campoLegado: 'x',
  };

  it('⚠️ FROZEN: the operator’s valorCobrado is kept', () => {
    const r = mesclarFreteLi(armazenado, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
    expect(r?.bloco.valorCobrado).toBe(30);
  });

  it('⚠️ a FROZEN unpaid pedido still gets despachoAutorizado, prazoDespacho, codRastreio and the endereço when paid', () => {
    const r = mesclarFreteLi(armazenado, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
    expect(r?.bloco).toMatchObject({
      estado: ESTADO_FRETE.despachoAutorizado,
      prazoDespacho: m.prazoDespachoSePagoUs,
      codRastreio: 'AB123456789BR',
      enderecoFreteOuterReference: 'documents/clientes/c1/enderecos/e1',
      integracaoFreteOuterRef: 'documents/int_frete/me-1',
      externalOptionId: '2',
      campoLegado: 'x',
    });
    expect(r?.campos).not.toContain('valorCobrado');
  });

  it('NOT frozen: the money is refreshed from Loja Integrada', () => {
    const r = mesclarFreteLi(armazenado, m, { congelado: false, estadoPedido: ESTADO_PEDIDO.pago });
    expect(r?.bloco.valorCobrado).toBe(11.6);
    expect(r?.campos).toContain('valorCobrado');
  });

  it('fill-once: a stored tracking code, deadline or ref is never overwritten', () => {
    const preenchido = {
      ...armazenado,
      codRastreio: 'ERP0000',
      prazoDespacho: 1,
      integracaoFreteOuterRef: 'documents/int_frete/x',
    };
    const r = mesclarFreteLi(preenchido, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
    expect(r?.bloco).toMatchObject({
      codRastreio: 'ERP0000',
      prazoDespacho: 1,
      integracaoFreteOuterRef: 'documents/int_frete/x',
    });
    // ⚠️ …and the routed target's OPTION never lands beside another target's ref.
    expect(r?.bloco.externalOptionId).toBeNull();
    expect(r?.campos).not.toContain('externalOptionId');
  });

  it('⚠️ NEAR-MISS: a stored ref to the conta’s LI doc (an order first imported unmapped) keeps a null option', () => {
    const naConta = { ...armazenado, integracaoFreteOuterRef: REF_LI };
    const r = mesclarFreteLi(naConta, m, { congelado: false, estadoPedido: ESTADO_PEDIDO.pago });
    expect(r?.bloco.integracaoFreteOuterRef).toBe(REF_LI);
    expect(r?.bloco.externalOptionId).toBeNull();
  });

  it('EQUAL pair: a stored ref naming the SAME target (any ref form) takes the option', () => {
    for (const ref of ['documents/int_frete/me-1', 'int_frete/me-1']) {
      const mesmo = { ...armazenado, integracaoFreteOuterRef: ref };
      const r = mesclarFreteLi(mesmo, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
      expect(r?.bloco.externalOptionId, ref).toBe('2');
      expect(r?.bloco.integracaoFreteOuterRef, ref).toBe(ref);
    }
    // NEAR-MISS: a longer target id is another target.
    const outro = { ...armazenado, integracaoFreteOuterRef: 'documents/int_frete/me-12' };
    expect(
      mesclarFreteLi(outro, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago })?.bloco
        .externalOptionId,
    ).toBeNull();
  });

  it('unpaid: no promotion and no deadline', () => {
    const r = mesclarFreteLi(armazenado, m, {
      congelado: true,
      estadoPedido: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
    });
    expect(r?.bloco.estado).toBe(ESTADO_FRETE.iniciado);
    expect(r?.bloco.prazoDespacho).toBeNull();
  });

  it('the step-7 loop: a postado block re-imported with the same code and money ⇒ no change at all', () => {
    const postado = {
      ...freteDeCriacaoLi(m, ESTADO_PEDIDO.pago),
      estado: ESTADO_FRETE.postado,
      // Firestore may return the map's keys in another order.
      externalOptionData: { tipo: 'PAC', nome: 'Correios', code: 'PAC', id: 141909 },
    };
    expect(
      mesclarFreteLi(postado, m, { congelado: false, estadoPedido: ESTADO_PEDIDO.pago }),
    ).toBeNull();
  });

  it('an absent block is seeded only while not frozen', () => {
    expect(
      mesclarFreteLi(null, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago }),
    ).toBeNull();
    const r = mesclarFreteLi(undefined, m, { congelado: false, estadoPedido: ESTADO_PEDIDO.pago });
    expect(r?.campos).toEqual(['*']);
    expect(r?.bloco.estado).toBe(ESTADO_FRETE.aguardandoPostagem);
  });

  describe('⚠️ an EMPTY stored externalOptionData is refilled even under the freeze (owner decision, 2026-10-19)', () => {
    // Beside its own route a method stored empty is an import's "no route yet", and
    // keeping it frozen leaves the pedido without the key its label is routed by,
    // forever after any operator save. Beside a ref an operator moved, it may be the
    // operator's own clear (the pedido screen writes null) — the near-miss below.
    it('EQUAL: frozen, stored `null`, absent or `""` (the ref empty, filled by this merge) ⇒ the raw method is written, and named in the campos', () => {
      for (const vazio of [null, undefined, '']) {
        const bloco: Record<string, unknown> = { ...armazenado, externalOptionData: vazio };
        if (vazio === undefined) delete bloco.externalOptionData;
        const r = mesclarFreteLi(bloco, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
        expect(r?.bloco.externalOptionData, String(vazio)).toEqual(PAC);
        expect(r?.campos, String(vazio)).toContain('externalOptionData');
        // The rest of the frozen group stays the operator's.
        expect(r?.bloco.valorCobrado, String(vazio)).toBe(30);
      }
    });

    it('NEAR-MISS: frozen, a NON-empty stored method (another one, or an empty map) ⇒ kept, not named', () => {
      for (const valor of [{ id: 7, nome: 'Outra forma' }, {}]) {
        const bloco = { ...armazenado, externalOptionData: valor };
        const r = mesclarFreteLi(bloco, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
        expect(r?.bloco.externalOptionData, JSON.stringify(valor)).toEqual(valor);
        expect(r?.campos ?? [], JSON.stringify(valor)).not.toContain('externalOptionData');
      }
    });

    it('EQUAL: frozen, the stored ref names the ROUTED target (either stored form) ⇒ the empty method refills beside it', () => {
      for (const ref of ['documents/int_frete/me-1', 'int_frete/me-1']) {
        const bloco = { ...armazenado, integracaoFreteOuterRef: ref, externalOptionData: null };
        const r = mesclarFreteLi(bloco, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
        expect(r?.bloco.externalOptionData, ref).toEqual(PAC);
        expect(r?.bloco.integracaoFreteOuterRef, ref).toBe(ref);
      }
    });

    it('⚠️ NEAR-MISS: frozen, the stored ref names ANOTHER target — an operator re-routed it, and the web cleared the method — ⇒ the empty method stays empty', () => {
      // The pedido screen writes `externalOptionData: null` itself: on a change of
      // integração that had a quote, and on clearing the quote. A null beside a ref
      // the import did not route is an operator's, never "no route yet".
      for (const ref of ['documents/int_frete/motoboy-1', 'documents/int_frete/me-12']) {
        const bloco = {
          ...armazenado,
          integracaoFreteOuterRef: ref,
          externalOptionId: null,
          externalOptionData: null,
        };
        const r = mesclarFreteLi(bloco, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
        expect(r?.bloco.externalOptionData ?? null, ref).toBeNull();
        expect(r?.bloco.externalOptionId ?? null, ref).toBeNull();
        expect(r?.campos ?? [], ref).not.toContain('externalOptionData');
      }
    });

    it('NEAR-MISS: frozen, NO routed target (the conta has no Loja Integrada int_frete) ⇒ nothing to refill beside', () => {
      const semRota = mapearFreteLi({
        pedido: pedidoPago,
        modalidadeConta: null,
        roteamento: {
          integracaoFreteOuterRef: null,
          externalOptionId: null,
          aviso: null,
          deliberado: false,
          dispensaEndereco: false,
        },
        horarioDeCorteConta: null,
        dataAprovacaoUs: null,
        enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
      })!;
      expect(semRota.base.externalOptionData).toEqual(PAC);
      const r = mesclarFreteLi({ ...armazenado, externalOptionData: null }, semRota, {
        congelado: true,
        estadoPedido: ESTADO_PEDIDO.pago,
      });
      expect(r?.bloco.externalOptionData ?? null).toBeNull();
    });

    it('NEAR-MISS: the refill is externalOptionData’s alone — a frozen `null` valorCobrado or dataPrevisaoEntrega stays null', () => {
      const bloco = {
        ...armazenado,
        externalOptionData: PAC,
        valorCobrado: null,
        dataPrevisaoEntrega: null,
      };
      const r = mesclarFreteLi(bloco, m, { congelado: true, estadoPedido: ESTADO_PEDIDO.pago });
      expect(r?.bloco.valorCobrado ?? null).toBeNull();
      expect(r?.bloco.dataPrevisaoEntrega ?? null).toBeNull();
      expect(r?.campos ?? []).not.toContain('valorCobrado');
      expect(r?.campos ?? []).not.toContain('dataPrevisaoEntrega');
    });
  });

  describe('⚠️ a method REPLACED keeps the stored keys Loja Integrada does not own (the Melhor Envio agency)', () => {
    // A Melhor Envio label purchase writes `externalOptionData.agency`, and the next
    // purchase pre-fills its agency from it; the method around it is Loja Integrada's.
    const SEDEX = { id: 141909, code: 'SEDEX', nome: 'Correios', tipo: 'SEDEX' };
    const NAO_CONGELADO = { congelado: false, estadoPedido: ESTADO_PEDIDO.pago } as const;
    /** The block a create stored, after a label purchase wrote its agency beside the method. */
    const comAgencia = {
      ...freteDeCriacaoLi(m, ESTADO_PEDIDO.pago),
      externalOptionData: { ...PAC, agency: 42 },
    };

    it('the wire set is the shipping method’s declared fields', () => {
      expect([...CHAVES_FORMA_ENVIO_LI].sort()).toEqual(['code', 'id', 'nome', 'tipo']);
    });

    it('EQUAL: NOT frozen, the method CHANGED beside a stored agency ⇒ the new method is written AND the agency kept', () => {
      const r = mesclarFreteLi(comAgencia, mapearPagoCom(SEDEX), NAO_CONGELADO);
      expect(r?.bloco.externalOptionData).toEqual({ ...SEDEX, agency: 42 });
      expect(r?.campos).toContain('externalOptionData');
    });

    it('EQUAL: the step-7 loop beside a stored agency — the same method re-imported ⇒ no change at all', () => {
      const postado = {
        ...comAgencia,
        estado: ESTADO_FRETE.postado,
        // Firestore may return the map's keys in another order.
        externalOptionData: { agency: 42, tipo: 'PAC', nome: 'Correios', code: 'PAC', id: 141909 },
      };
      expect(mesclarFreteLi(postado, m, NAO_CONGELADO)).toBeNull();
    });

    it('⚠️ NEAR-MISS: a stored key IN the wire set is the old method’s ⇒ replaced by the new value, or dropped when the new method lacks it', () => {
      // `nome` stored otherwise ⇒ the new nome; `tipo` absent from the new method ⇒
      // gone with the old one; an undeclared key the new method carries ⇒ its new value.
      const antigo = {
        ...comAgencia,
        externalOptionData: { ...PAC, nome: 'Correios (antes)', extra: 'antes', agency: 42 },
      };
      const semTipo = { id: 141909, code: 'SEDEX', nome: 'Correios', extra: 'agora' };
      const r = mesclarFreteLi(antigo, mapearPagoCom(semTipo), NAO_CONGELADO);
      expect(r?.bloco.externalOptionData).toEqual({ ...semTipo, agency: 42 });
    });

    it('the keys another writer owns: the label purchase’s agency, never one of the wire set’s declared fields', () => {
      expect([...CHAVES_FORMA_ENVIO_DE_OUTRO_ESCRITOR_LI]).toEqual(['agency']);
      for (const chave of CHAVES_FORMA_ENVIO_DE_OUTRO_ESCRITOR_LI) {
        expect(CHAVES_FORMA_ENVIO_LI.has(chave), chave).toBe(false);
      }
    });

    it('⚠️ NEAR-MISS (a name collision): an incoming method that ALSO carries an `agency` never overwrites the stored one ⇒ the label’s agency kept', () => {
      // The passthrough wire schema keeps any key Loja Integrada sends; one named like the
      // label flow's would otherwise win, and every later re-import would flip it back.
      const r = mesclarFreteLi(comAgencia, mapearPagoCom({ ...SEDEX, agency: 7 }), NAO_CONGELADO);
      expect(r?.bloco.externalOptionData).toEqual({ ...SEDEX, agency: 42 });
    });

    it('EQUAL: the same method re-imported carrying an `agency` of its own beside a stored one ⇒ no change at all', () => {
      expect(
        mesclarFreteLi(comAgencia, mapearPagoCom({ ...PAC, agency: 7 }), NAO_CONGELADO),
      ).toBeNull();
    });

    it('NEAR-MISS: with NO agency stored, the incoming method’s `agency` is written as the raw method carries it', () => {
      const semAgencia = { ...comAgencia, externalOptionData: PAC };
      const r = mesclarFreteLi(semAgencia, mapearPagoCom({ ...SEDEX, agency: 7 }), NAO_CONGELADO);
      expect(r?.bloco.externalOptionData).toEqual({ ...SEDEX, agency: 7 });
    });

    it('EQUAL: an operator’s own key beside the method survives a replace, its value untouched', () => {
      const doOperador = { observacaoDoOperador: { texto: 'Conferir a agência', em: 7 } };
      const armazenado = {
        ...comAgencia,
        externalOptionData: { ...PAC, ...doOperador },
      };
      const r = mesclarFreteLi(armazenado, mapearPagoCom(SEDEX), NAO_CONGELADO);
      expect(r?.bloco.externalOptionData).toEqual({ ...SEDEX, ...doOperador });
    });

    it('NEAR-MISS: a stored method that is not a map (a text, a list) has no keys to keep ⇒ exactly the new method', () => {
      for (const valor of ['Correios', [7]]) {
        const r = mesclarFreteLi(
          { ...comAgencia, externalOptionData: valor },
          mapearPagoCom(SEDEX),
          NAO_CONGELADO,
        );
        expect(r?.bloco.externalOptionData, JSON.stringify(valor)).toEqual(SEDEX);
      }
    });

    it('a create, a seeded block and the empty refill have nothing stored to keep ⇒ exactly the raw method', () => {
      const novo = mapearPagoCom(SEDEX);
      expect(freteDeCriacaoLi(novo, ESTADO_PEDIDO.pago).externalOptionData).toEqual(SEDEX);
      expect(mesclarFreteLi(undefined, novo, NAO_CONGELADO)?.bloco.externalOptionData).toEqual(
        SEDEX,
      );
      const vazio = { ...comAgencia, externalOptionData: null };
      for (const congelado of [false, true]) {
        const r = mesclarFreteLi(vazio, novo, { congelado, estadoPedido: ESTADO_PEDIDO.pago });
        expect(r?.bloco.externalOptionData, String(congelado)).toEqual(SEDEX);
      }
    });

    it('NEAR-MISS: FROZEN, a stored method with an agency ⇒ kept whole, the new method not written', () => {
      const r = mesclarFreteLi(comAgencia, mapearPagoCom(SEDEX), {
        congelado: true,
        estadoPedido: ESTADO_PEDIDO.pago,
      });
      expect(r?.bloco.externalOptionData ?? comAgencia.externalOptionData).toEqual({
        ...PAC,
        agency: 42,
      });
      expect(r?.campos ?? []).not.toContain('externalOptionData');
    });
  });
});

describe('⚠️ an order with NO endereço: its freight amount, never a carrier route', () => {
  const ENDERECO = 'documents/clientes/c1/enderecos/e1';
  const REF_ME = 'documents/int_frete/me-1';
  const pedidoPago = liPedidoSchema.parse({
    numero: 1,
    situacao: { codigo: 'pedido_pago' },
    data_modificacao: '2026-03-03T10:00:00',
    valor_envio: '11.60',
    envios: [
      {
        id: 555,
        objeto: 'AB123456789BR',
        prazo: 9,
        valor: '11.60',
        data_criacao: '2026-03-02T11:00:01',
        forma_envio: PAC,
      },
    ],
  });
  const ROTA_ME: RoteamentoFreteLi = {
    integracaoFreteOuterRef: REF_ME,
    externalOptionId: '2',
    aviso: null,
    deliberado: false,
    dispensaEndereco: false,
  };
  /** Every field a label is quoted or bought from, empty. */
  const SEM_ROTA = {
    integracaoFreteOuterRef: null,
    externalOptionId: null,
    externalOptionIntegracao: null,
    externalOptionData: null,
  } as const;
  const CAMPOS_DA_ROTA = Object.keys(SEM_ROTA);

  function mapear(endereco: string | null): FreteMapeadoLi {
    const r = mapearFreteLi({
      pedido: pedidoPago,
      modalidadeConta: MODALIDADE_FRETE.fob,
      roteamento: ROTA_ME,
      horarioDeCorteConta: null,
      dataAprovacaoUs: dataLiParaMicros('2026-03-03T09:00:00'),
      enderecoFiscalOuterRef: endereco,
    });
    if (r === null) throw new Error('expected a block');
    return r;
  }

  it('⚠️ a PICKUP route needs no endereço: a retirada target with no endereço KEEPS its route (owner decision, 2026-10-19)', () => {
    const REF_RETIRADA = 'documents/int_frete/retirada-1';
    const r = mapearFreteLi({
      pedido: pedidoPago,
      modalidadeConta: MODALIDADE_FRETE.fob,
      roteamento: {
        integracaoFreteOuterRef: REF_RETIRADA,
        externalOptionId: null,
        aviso: null,
        deliberado: false,
        dispensaEndereco: true,
      },
      horarioDeCorteConta: null,
      dataAprovacaoUs: dataLiParaMicros('2026-03-03T09:00:00'),
      enderecoFiscalOuterRef: null,
    });
    expect(r?.base).toMatchObject({
      integracaoFreteOuterRef: REF_RETIRADA,
      externalOptionId: null,
      externalOptionIntegracao: null,
      externalOptionData: PAC,
      // No destination: nothing ships to an address.
      enderecoFreteOuterReference: null,
      valorCobrado: 11.6,
    });
  });

  it('NEAR-MISS: the same order on a carrier route (dispensaEndereco false) and no endereço ⇒ no route', () => {
    expect(mapear(null).base).toMatchObject(SEM_ROTA);
  });

  /** The block minus the route and its destination. */
  function semRotaNemDestino(bloco: Readonly<Record<string, unknown>>): Record<string, unknown> {
    return Object.fromEntries(
      Object.entries(bloco).filter(
        ([k]) => !CAMPOS_DA_ROTA.includes(k) && k !== 'enderecoFreteOuterReference',
      ),
    );
  }

  it('EQUAL: no endereço ⇒ the route is empty, and the amount, the modalidade and every other field are the block an endereço gets', () => {
    const sem = mapear(null);
    const com = mapear(ENDERECO);
    expect(sem.base).toMatchObject({ ...SEM_ROTA, enderecoFreteOuterReference: null });
    expect(sem.base.valorCobrado).toBe(11.6);
    expect(sem.base.modalidade).toBe(MODALIDADE_FRETE.cif);
    expect(semRotaNemDestino(sem.base)).toEqual(semRotaNemDestino(com.base));
    expect(sem.prazoDespachoSePagoUs).toBe(com.prazoDespachoSePagoUs);
    expect(sem.modalidadeSobrescrita).toBe(true);
    // A create still parses, with the freight estado and the tracking code.
    const criado = freteDeCriacaoLi(sem, ESTADO_PEDIDO.pago);
    expect(freteDoPedidoSchema.safeParse(criado).success).toBe(true);
    expect(criado).toMatchObject({
      ...SEM_ROTA,
      valorCobrado: 11.6,
      codRastreio: 'AB123456789BR',
      estado: ESTADO_FRETE.aguardandoPostagem,
    });
  });

  it('NEAR-MISS: an endereço present ⇒ the route as routed', () => {
    expect(mapear(ENDERECO).base).toMatchObject({
      integracaoFreteOuterRef: REF_ME,
      externalOptionId: '2',
      externalOptionIntegracao: null,
      externalOptionData: PAC,
      enderecoFreteOuterReference: ENDERECO,
    });
  });

  it('a STORED route (an operator’s, or an earlier import’s) and no endereço now ⇒ never cleared nor overwritten, frozen or not', () => {
    const doOperador = {
      integracaoFreteOuterRef: 'documents/int_frete/me-9',
      externalOptionId: '7',
      externalOptionIntegracao: null,
      externalOptionData: { id: 7, nome: 'Escolha do operador' },
    };
    const daImportacao = {
      integracaoFreteOuterRef: REF_ME,
      externalOptionId: '2',
      externalOptionIntegracao: null,
      externalOptionData: { ...PAC, nome: 'Correios (antes)' },
    };
    for (const rota of [doOperador, daImportacao]) {
      const armazenado = { ...freteDeCriacaoLi(mapear(null), ESTADO_PEDIDO.pago), ...rota };
      for (const congelado of [false, true]) {
        const r = mesclarFreteLi(armazenado, mapear(null), {
          congelado,
          estadoPedido: ESTADO_PEDIDO.pago,
        });
        const rotulo = `${rota.externalOptionId} congelado=${String(congelado)}`;
        expect(r?.bloco ?? armazenado, rotulo).toMatchObject(rota);
        for (const campo of CAMPOS_DA_ROTA) expect(r?.campos ?? [], rotulo).not.toContain(campo);
      }
    }
  });

  it('a stored EMPTY route and the endereço present now ⇒ the route filled, the block as a create writes it', () => {
    const vazio = freteDeCriacaoLi(mapear(null), ESTADO_PEDIDO.pago);
    const r = mesclarFreteLi(vazio, mapear(ENDERECO), {
      congelado: false,
      estadoPedido: ESTADO_PEDIDO.pago,
    });
    expect(r?.bloco).toEqual(freteDeCriacaoLi(mapear(ENDERECO), ESTADO_PEDIDO.pago));
    // FROZEN: the refs fill outside the freeze, and the EMPTY raw method is
    // refilled too — beside the very route this merge fills.
    const f = mesclarFreteLi(vazio, mapear(ENDERECO), {
      congelado: true,
      estadoPedido: ESTADO_PEDIDO.pago,
    });
    expect(f?.bloco).toMatchObject({
      integracaoFreteOuterRef: REF_ME,
      externalOptionId: '2',
      enderecoFreteOuterReference: ENDERECO,
      externalOptionData: PAC,
    });
  });

  it('an ABSENT block and no endereço ⇒ seeded with the amount and no route', () => {
    const r = mesclarFreteLi(null, mapear(null), {
      congelado: false,
      estadoPedido: ESTADO_PEDIDO.pago,
    });
    expect(r?.campos).toEqual(['*']);
    expect(r?.bloco).toMatchObject({ ...SEM_ROTA, valorCobrado: 11.6 });
  });
});

describe('the default Volume: on create, and fill-once on update (outside the freeze)', () => {
  /** A Volume as `volumePadrao` builds one. Invented values. */
  const VOLUME = {
    quantidade: 1,
    especie: 'Pacote',
    marca: null,
    numero: null,
    pesoBruto: 0.5,
    pesoLiquido: 0.45,
    dimensoes: { altura: 6, largura: 25, comprimento: 19 },
    lacres: null,
  };
  const OUTRO = { ...VOLUME, pesoBruto: 3, pesoLiquido: 2.7 };

  const pedido = liPedidoSchema.parse({
    numero: 1,
    situacao: { codigo: 'pedido_pago' },
    data_modificacao: '2026-03-03T10:00:00',
    valor_envio: '11.60',
    envios: [
      {
        id: 555,
        objeto: null,
        prazo: 9,
        valor: '11.60',
        data_criacao: '2026-03-02T11:00:01',
        forma_envio: PAC,
      },
    ],
  });

  function mapear(
    volumes: readonly (typeof VOLUME)[] | null | undefined,
    endereco: string | null = 'documents/clientes/c1/enderecos/e1',
  ): FreteMapeadoLi {
    return mapearFreteLi({
      pedido,
      modalidadeConta: null,
      roteamento: {
        integracaoFreteOuterRef: 'documents/int_frete/me-1',
        externalOptionId: '31',
        aviso: null,
        deliberado: false,
        dispensaEndereco: false,
      },
      horarioDeCorteConta: null,
      dataAprovacaoUs: dataLiParaMicros('2026-03-03T09:00:00'),
      enderecoFiscalOuterRef: endereco,
      ...(volumes === undefined ? {} : { volumes }),
    })!;
  }

  /** A stored paid block that already holds everything else this order brings. */
  const armazenado = (volumes: unknown) => ({
    ...freteDeCriacaoLi(mapear(null), ESTADO_PEDIDO.pago),
    volumes,
  });
  const pago = { congelado: false, estadoPedido: ESTADO_PEDIDO.pago };

  it('a CREATE writes the volume, a valid block under the pedido schema', () => {
    const bloco = freteDeCriacaoLi(mapear([VOLUME]), ESTADO_PEDIDO.pago);
    expect(bloco.volumes).toEqual([VOLUME]);
    expect(freteDoPedidoSchema.parse(bloco).volumes).toEqual([VOLUME]);
  });

  it('the package is not the route: an order with no endereço keeps its volume', () => {
    const m = mapear([VOLUME], null);
    expect(m.base.integracaoFreteOuterRef).toBeNull();
    expect(m.base.volumes).toEqual([VOLUME]);
  });

  it('EQUAL pair: none built, absent and an empty list all map to `null`', () => {
    expect(mapear(null).base.volumes).toBeNull();
    expect(mapear(undefined).base.volumes).toBeNull();
    expect(mapear([]).base.volumes).toBeNull();
  });

  it('the block holds a COPY: mutating the input never reaches it', () => {
    const entrada = [{ ...VOLUME }];
    const m = mapear(entrada);
    entrada[0]!.pesoBruto = 99;
    expect(m.base.volumes).toEqual([VOLUME]);
  });

  it('an update FILLS a volume stored `null` or absent — and nothing else moves', () => {
    for (const vazio of [null, undefined]) {
      const r = mesclarFreteLi(armazenado(vazio), mapear([VOLUME]), pago);
      expect(r?.campos).toEqual(['volumes']);
      expect(r?.bloco.volumes).toEqual([VOLUME]);
    }
  });

  it('⚠️ fills under the FREEZE too: a shipment needs a package, a paid pedido cannot take one by hand', () => {
    const r = mesclarFreteLi(armazenado(null), mapear([VOLUME]), {
      congelado: true,
      estadoPedido: ESTADO_PEDIDO.pago,
    });
    expect(r?.campos).toEqual(['volumes']);
  });

  it('⚠️ NEAR-MISS: a stored list is never replaced — another volume, or an empty list', () => {
    expect(mesclarFreteLi(armazenado([OUTRO]), mapear([VOLUME]), pago)).toBeNull();
    expect(mesclarFreteLi(armazenado([]), mapear([VOLUME]), pago)).toBeNull();
  });

  it('⚠️ NEAR-MISS: nothing built (the stored block already had one) never clears or writes', () => {
    expect(mesclarFreteLi(armazenado(null), mapear(null), pago)).toBeNull();
    expect(mesclarFreteLi(armazenado([OUTRO]), mapear(null), pago)?.bloco.volumes).toBeUndefined();
  });

  it('a SEEDED block (none stored) carries the volume like a create', () => {
    const r = mesclarFreteLi(null, mapear([VOLUME]), pago);
    expect(r?.campos).toEqual(['*']);
    expect(r?.bloco.volumes).toEqual([VOLUME]);
  });
});

describe('mesmoValorJsonLi: strict structural equality', () => {
  it('EQUAL pair: the same keys in another order', () => {
    expect(mesmoValorJsonLi({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
  });

  it('⚠️ NEAR-MISS: no coercion, null is not absent, arrays keep their order', () => {
    expect(mesmoValorJsonLi({ id: 1 }, { id: '1' })).toBe(false);
    expect(mesmoValorJsonLi({ a: null }, {})).toBe(false);
    expect(mesmoValorJsonLi({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(mesmoValorJsonLi([1, 2], [2, 1])).toBe(false);
    expect(mesmoValorJsonLi([], {})).toBe(false);
    expect(mesmoValorJsonLi(null, {})).toBe(false);
  });
});

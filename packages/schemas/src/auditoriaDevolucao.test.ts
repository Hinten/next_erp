import { describe, expect, it } from 'vitest';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  CHAVE_AUDITORIA_DEVOLUCAO,
  ESCOPO_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  type AuditoriaDevolucao,
  type EscopoAuditoriaDevolucao,
  ROTAS_AUDITORIA_DEVOLUCAO,
  PAGADOR_FRETE_DEVOLUCAO,
  SITUACAO_PREVIA_REPUTACAO,
  SITUACAO_PREVIA_TARIFAS,
  STATUS_AUDITORIA_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  aplicarConferenciaAuditoria,
  auditoriaDevolucaoInicial,
  auditoriaDevolucaoSchema,
  auditoriaTemImpacto,
  canalAuditoriaDaIntegracao,
  incidenteAuditoriaDevolucaoInicial,
  conferenciaEhMaisNova,
  entradaIdDoIncidenteAuditoria,
  idIncidenteAuditoriaDevolucao,
  lerAuditoriaDevolucao,
  linhasDevolvidas,
  pedidoAuditoriaDevolucaoSchema,
  pedidoConsultaDevolucaoSchema,
  repeticaoDosValores,
  respostaAuditoriaDevolucaoSchema,
  respostaConsultaDevolucaoSchema,
} from './auditoriaDevolucao';
import { ORIGEM_INCIDENTE, incidenteSchema } from './pedido/collection/incidente';
import { INTEGRACAO_TIPO } from './integracao';

const STUB = auditoriaDevolucaoInicial({
  canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
  entradaId: 'entradaAbc123',
  integracaoId: 'contaMl1',
  criadaEmUs: 1_765_000_000_000_000,
});

describe('canalAuditoriaDaIntegracao', () => {
  it('maps the two audited channels', () => {
    expect(canalAuditoriaDaIntegracao(INTEGRACAO_TIPO.mercadoLivre)).toBe('mercadoLivre');
    expect(canalAuditoriaDaIntegracao(INTEGRACAO_TIPO.shopee)).toBe('shopee');
  });

  it('answers null for every other tipo — Amazon is phase 2 — and for garbage', () => {
    expect(canalAuditoriaDaIntegracao(INTEGRACAO_TIPO.amazon)).toBeNull();
    expect(canalAuditoriaDaIntegracao(INTEGRACAO_TIPO.lojaIntegrada)).toBeNull();
    expect(canalAuditoriaDaIntegracao(INTEGRACAO_TIPO.tiktok)).toBeNull();
    expect(canalAuditoriaDaIntegracao('1')).toBeNull();
    expect(canalAuditoriaDaIntegracao(undefined)).toBeNull();
  });
});

describe('idIncidenteAuditoriaDevolucao', () => {
  it('is deterministic and round-trips', () => {
    const id = idIncidenteAuditoriaDevolucao('entradaAbc123');
    expect(id).toBe('auditoria-devolucao-entradaAbc123');
    expect(entradaIdDoIncidenteAuditoria(id)).toBe('entradaAbc123');
  });

  it('refuses a value that would fork the path or is padded — nothing is repaired', () => {
    expect(idIncidenteAuditoriaDevolucao('a/b')).toBeNull();
    expect(idIncidenteAuditoriaDevolucao(' entrada')).toBeNull();
    expect(idIncidenteAuditoriaDevolucao('')).toBeNull();
    expect(idIncidenteAuditoriaDevolucao(42)).toBeNull();
  });

  it('does not read another incidente id as an audit', () => {
    expect(entradaIdDoIncidenteAuditoria('shopee-devolucao-2411280EDT4JRV5')).toBeNull();
    expect(entradaIdDoIncidenteAuditoria('auditoria-devolucao-')).toBeNull();
  });
});

describe('auditoriaDevolucaoInicial', () => {
  it('is a pendente stub, due for a check right away, that the strict schema accepts', () => {
    expect(STUB.status).toBe(STATUS_AUDITORIA_DEVOLUCAO.pendente);
    expect(STUB.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(STUB.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    expect(STUB.proximaConferenciaEm).toBe(STUB.criadaEmUs);
    expect(STUB.conferidoEmUs).toBeNull();
    expect(auditoriaDevolucaoSchema.parse(STUB)).toEqual(STUB);
  });
});

describe('auditoriaDevolucaoSchema', () => {
  it('refuses a negative or fractional amount — centavos are positive integers', () => {
    const comItem = (valorCentavos: number) => ({
      ...STUB,
      tarifas: {
        ...STUB.tarifas,
        itens: [
          { codigo: 'reverse_shipping_fee', descricao: null, valorCentavos, fonte: 'escrow' },
        ],
      },
    });
    expect(auditoriaDevolucaoSchema.safeParse(comItem(1590)).success).toBe(true);
    expect(auditoriaDevolucaoSchema.safeParse(comItem(-1590)).success).toBe(false);
    expect(auditoriaDevolucaoSchema.safeParse(comItem(15.9)).success).toBe(false);
  });

  it('strips keys it does not know', () => {
    const parsed = auditoriaDevolucaoSchema.parse({ ...STUB, extra: 'x' });
    expect(parsed).not.toHaveProperty('extra');
  });
});

describe('auditoriaTemImpacto', () => {
  const com = (tarifas: string, reputacao: string) => ({
    tarifas: { ...STUB.tarifas, veredito: tarifas as never },
    reputacao: { ...STUB.reputacao, veredito: reputacao as never },
  });

  it('is true for a charge, a reputation hit or a reputation risk', () => {
    expect(auditoriaTemImpacto(com('cobradas', 'naoAfetada'))).toBe(true);
    expect(auditoriaTemImpacto(com('nenhuma', 'afetada'))).toBe(true);
    expect(auditoriaTemImpacto(com('nenhuma', 'emRisco'))).toBe(true);
  });

  it('is false for clean, pending and UNKNOWN answers — unknown is never a charge', () => {
    expect(auditoriaTemImpacto(com('nenhuma', 'naoAfetada'))).toBe(false);
    expect(auditoriaTemImpacto(com('pendente', 'pendente'))).toBe(false);
    expect(auditoriaTemImpacto(com('desconhecido', 'desconhecido'))).toBe(false);
  });
});

describe('lerAuditoriaDevolucao', () => {
  it('reads a valid block', () => {
    expect(lerAuditoriaDevolucao(STUB)).toEqual(STUB);
  });

  it('reads a verdict or status from a NEWER backend as desconhecido / pendente, not as a failure', () => {
    const lido = lerAuditoriaDevolucao({
      ...STUB,
      status: 'arquivada',
      tarifas: { ...STUB.tarifas, veredito: 'parcialmenteCobradas' },
      reputacao: { ...STUB.reputacao, veredito: 'excluida' },
    });
    expect(lido?.status).toBe('pendente');
    expect(lido?.tarifas.veredito).toBe('desconhecido');
    expect(lido?.reputacao.veredito).toBe('desconhecido');
  });

  it('answers null for a non-object or a block without its identity', () => {
    expect(lerAuditoriaDevolucao(null)).toBeNull();
    expect(lerAuditoriaDevolucao('x')).toBeNull();
    expect(lerAuditoriaDevolucao({ ...STUB, entradaId: undefined })).toBeNull();
    expect(lerAuditoriaDevolucao({ ...STUB, canal: 'amazon' })).toBeNull();
  });
});

describe('aplicarConferenciaAuditoria', () => {
  const DIA = 24 * 60 * 60 * 1_000_000;
  const T0 = STUB.criadaEmUs;
  const final = {
    tarifas: {
      veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas,
      totalCentavos: 0,
      itens: [
        { codigo: 'reverse_shipping_fee', descricao: null, valorCentavos: 1590, fonte: 'escrow' },
        {
          codigo: 'Return Handling Fee deduction',
          descricao: null,
          valorCentavos: 1000,
          fonte: 'escrow',
        },
      ],
      estornadas: [],
      motivo: null,
    },
    reputacao: {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada,
      prazoUs: null,
      detalhes: [],
      motivo: null,
    },
    referencias: { claimIds: [], returnSns: ['R1'], orderIds: ['O1'] },
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
    motivoIndisponivel: null,
    temDevolucao: true,
  };

  const semDados = {
    tarifas: { ...final.tarifas, veredito: 'desconhecido' as const, itens: [] },
    reputacao: { ...final.reputacao, veredito: 'desconhecido' as const },
  };

  it('concludes a final answer, sums the charges exactly and keeps identity and ciente', () => {
    const anterior = { ...STUB, cienteEm: 7 };
    const out = aplicarConferenciaAuditoria(anterior, final, T0 + DIA);
    expect(out.status).toBe('concluida');
    expect(out.proximaConferenciaEm).toBeNull();
    expect(out.tarifas.totalCentavos).toBe(2590);
    expect(out.tentativas).toBe(1);
    expect(out.conferidoEmUs).toBe(T0 + DIA);
    expect(out.cienteEm).toBe(7);
    expect(out.entradaId).toBe(STUB.entradaId);
    expect(auditoriaDevolucaoSchema.parse(out)).toEqual(out);
  });

  it('keeps a pending half pending, on the backoff', () => {
    const r = { ...final, tarifas: { ...final.tarifas, veredito: 'pendente' as const } };
    const um = aplicarConferenciaAuditoria(STUB, r, T0);
    expect(um.status).toBe('pendente');
    expect(um.proximaConferenciaEm).toBe(T0 + DIA);
    const dois = aplicarConferenciaAuditoria(um, r, T0 + DIA);
    expect(dois.proximaConferenciaEm).toBe(T0 + 3 * DIA);
  });

  it('retries an unknown read caused by a channel error, but not one caused by a permission', () => {
    const erro = {
      ...final,
      tarifas: { ...final.tarifas, veredito: 'desconhecido' as const, motivo: 'erro-do-canal' },
    };
    expect(aplicarConferenciaAuditoria(STUB, erro, T0).status).toBe('pendente');
    const semPermissao = {
      ...final,
      tarifas: {
        ...final.tarifas,
        veredito: 'desconhecido' as const,
        motivo: 'sem-permissao-faturamento',
      },
    };
    expect(aplicarConferenciaAuditoria(STUB, semPermissao, T0).status).toBe('concluida');
  });

  it('looks again right after an emRisco deadline when that comes before the backoff', () => {
    const prazo = T0 + 2 * 60 * 60 * 1_000_000;
    const r = {
      ...final,
      reputacao: { ...final.reputacao, veredito: 'emRisco' as const, prazoUs: prazo },
    };
    const out = aplicarConferenciaAuditoria(STUB, r, T0);
    expect(out.status).toBe('pendente');
    expect(out.proximaConferenciaEm).toBe(prazo + 60 * 60 * 1_000_000);
  });

  it('expires a still-pending audit once the window has closed', () => {
    const r = { ...final, tarifas: { ...final.tarifas, veredito: 'pendente' as const } };
    const out = aplicarConferenciaAuditoria(STUB, r, T0 + 60 * DIA);
    expect(out.status).toBe('expirada');
    expect(out.proximaConferenciaEm).toBeNull();
    // Near-miss: one microsecond earlier is still inside the window.
    expect(aplicarConferenciaAuditoria(STUB, r, T0 + 60 * DIA - 1).status).toBe('pendente');
  });

  it('marks an audit that cannot run as indisponivel with its code', () => {
    const out = aplicarConferenciaAuditoria(
      STUB,
      { ...final, motivoIndisponivel: 'pedido-nao-importado' },
      T0,
    );
    expect(out.status).toBe('indisponivel');
    expect(out.motivoIndisponivel).toBe('pedido-nao-importado');
    expect(out.proximaConferenciaEm).toBeNull();
  });

  it.each(['conta-desconectada', 'erro-do-canal'])(
    'keeps re-checking through a transient %s, recording the code',
    (motivo) => {
      const out = aplicarConferenciaAuditoria(STUB, { ...final, motivoIndisponivel: motivo }, T0);
      expect(out.status).toBe('pendente');
      expect(out.motivoIndisponivel).toBe(motivo);
      expect(out.proximaConferenciaEm).toBe(T0 + DIA);
      // ...and still expires once the window has closed.
      const tarde = aplicarConferenciaAuditoria(
        STUB,
        { ...final, motivoIndisponivel: motivo },
        T0 + 60 * DIA,
      );
      expect(tarde.status).toBe('expirada');
    },
  );

  it('keeps the last verdict read through an outage, and clears the code on recovery', () => {
    const lido = aplicarConferenciaAuditoria(STUB, final, T0);
    expect(lido.tarifas.veredito).toBe('cobradas');
    const fora = aplicarConferenciaAuditoria(
      lido,
      { ...final, ...semDados, motivoIndisponivel: 'conta-desconectada' },
      T0 + DIA,
    );
    expect(fora.tarifas).toEqual(lido.tarifas);
    expect(fora.reputacao).toEqual(lido.reputacao);
    expect(fora.conferidoEmUs).toBe(T0 + DIA);
    const volta = aplicarConferenciaAuditoria(fora, final, T0 + 2 * DIA);
    expect(volta.motivoIndisponivel).toBeNull();
    expect(volta.status).toBe('concluida');
  });
});

describe('aplicarConferenciaAuditoria — ONE half whose read failed', () => {
  const DIA = 24 * 60 * 60 * 1_000_000;
  const T0 = STUB.criadaEmUs;
  const item = { codigo: 'CXD', descricao: null, valorCentavos: 4095, fonte: 'billing' };
  const lido = {
    tarifas: { ...STUB.tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas, itens: [item] },
    reputacao: { ...STUB.reputacao, veredito: VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada },
    referencias: { claimIds: [], returnSns: [], orderIds: ['O1'] },
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
    motivoIndisponivel: null,
    temDevolucao: true,
  };
  const tarifasFalhou = (motivo: string | null) => ({
    ...lido,
    tarifas: { ...STUB.tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido, motivo },
  });

  it('keeps the charge already found, records the failure and tries again', () => {
    const antes = aplicarConferenciaAuditoria(STUB, lido, T0);
    const out = aplicarConferenciaAuditoria(antes, tarifasFalhou('erro-do-canal'), T0 + DIA);
    expect(out.tarifas).toEqual(antes.tarifas);
    expect(out.tarifas.totalCentavos).toBe(4095);
    expect(out.status).toBe('pendente');
    expect(out.motivoIndisponivel).toBe('erro-do-canal');
    expect(auditoriaTemImpacto(out)).toBe(true);
    // Recovery clears the code and concludes again.
    const volta = aplicarConferenciaAuditoria(out, lido, T0 + 2 * DIA);
    expect(volta.status).toBe('concluida');
    expect(volta.motivoIndisponivel).toBeNull();
  });

  const comReputacao = (veredito: AuditoriaDevolucao['reputacao']['veredito'], over = {}) => ({
    ...lido,
    reputacao: { ...STUB.reputacao, veredito, ...over },
  });

  it('a WAITING half with a failed read keeps the impact too; without one it replaces it', () => {
    const antes = aplicarConferenciaAuditoria(STUB, comReputacao('afetada'), T0);
    const nova = (motivo: string | null) => ({
      ...comReputacao('pendente', { motivo }),
      tarifas: { ...STUB.tarifas, motivo },
    });
    const falhou = aplicarConferenciaAuditoria(antes, nova('erro-do-canal'), T0 + DIA);
    expect(falhou.tarifas).toEqual(antes.tarifas);
    expect(falhou.reputacao).toEqual(antes.reputacao);
    expect(falhou.motivoIndisponivel).toBe('erro-do-canal');
    const leu = aplicarConferenciaAuditoria(antes, nova(null), T0 + DIA);
    expect(leu.tarifas.veredito).toBe('pendente');
    expect(leu.reputacao.veredito).toBe('pendente');
    expect(leu.motivoIndisponivel).toBeNull();
  });

  it.each([
    ['afetada', 'emRisco', 'afetada'],
    ['emRisco', 'pendente', 'emRisco'],
    ['emRisco', 'afetada', 'afetada'],
    ['naoAfetada', 'pendente', 'pendente'],
  ] as const)('with a failed read, %s then %s stores %s', (de, para, fica) => {
    const prazoUs = T0 + 5 * DIA;
    const antes = aplicarConferenciaAuditoria(STUB, comReputacao(de, { prazoUs }), T0);
    const out = aplicarConferenciaAuditoria(
      antes,
      comReputacao(para, { prazoUs: prazoUs + 1, motivo: 'erro-do-canal' }),
      T0 + DIA,
    );
    expect(out.reputacao.veredito).toBe(fica);
  });

  it('a waiting fee half is kept over another waiting one only for the charges it holds', () => {
    const espera = (itens: (typeof item)[], motivo: string | null = null) => ({
      ...lido,
      tarifas: { ...STUB.tarifas, itens, motivo },
    });
    const comItem = aplicarConferenciaAuditoria(STUB, espera([item]), T0);
    const depois = aplicarConferenciaAuditoria(comItem, espera([], 'erro-do-canal'), T0 + DIA);
    expect(depois.tarifas.itens).toEqual([item]);
    const vazia = aplicarConferenciaAuditoria(STUB, espera([]), T0);
    expect(
      aplicarConferenciaAuditoria(vazia, espera([], 'erro-do-canal'), T0 + DIA).motivoIndisponivel,
    ).toBeNull();
  });

  it('keeps an emRisco half and its deadline', () => {
    const prazoUs = T0 + 2 * DIA;
    const antes = aplicarConferenciaAuditoria(
      STUB,
      { ...lido, reputacao: { ...lido.reputacao, veredito: 'emRisco' as const, prazoUs } },
      T0,
    );
    const out = aplicarConferenciaAuditoria(
      antes,
      {
        ...lido,
        reputacao: {
          ...STUB.reputacao,
          veredito: 'desconhecido' as const,
          motivo: 'erro-do-canal',
        },
      },
      T0 + DIA,
    );
    expect(out.reputacao.veredito).toBe('emRisco');
    expect(out.proximaConferenciaEm).toBe(prazoUs + 60 * 60 * 1_000_000);
  });

  it('NEAR MISS: a reassurance is never kept over a failed read', () => {
    const antes = aplicarConferenciaAuditoria(
      STUB,
      { ...lido, tarifas: { ...STUB.tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.nenhuma } },
      T0,
    );
    const falhou = {
      ...STUB.reputacao,
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      motivo: 'erro-do-canal',
    };
    const out = aplicarConferenciaAuditoria(
      antes,
      { ...tarifasFalhou('erro-do-canal'), reputacao: falhou },
      T0 + DIA,
    );
    expect(out.tarifas.veredito).toBe('desconhecido');
    expect(out.reputacao.veredito).toBe('desconhecido');
    expect(out.status).toBe('pendente');
  });

  it('a waiting half is kept, unless the failed check itself found a charge', () => {
    const antes = aplicarConferenciaAuditoria(STUB, { ...lido, tarifas: STUB.tarifas }, T0);
    const semItens = aplicarConferenciaAuditoria(antes, tarifasFalhou('erro-do-canal'), T0 + DIA);
    expect(semItens.tarifas.veredito).toBe('pendente');
    const falha = tarifasFalhou('erro-do-canal');
    const comItens = aplicarConferenciaAuditoria(
      antes,
      { ...falha, tarifas: { ...falha.tarifas, itens: [item] } },
      T0 + DIA,
    );
    expect(comItens.tarifas.veredito).toBe('desconhecido');
    expect(comItens.tarifas.itens).toEqual([item]);
  });

  it('an emRisco whose deadline passed is not kept', () => {
    const antes = aplicarConferenciaAuditoria(
      STUB,
      {
        ...lido,
        reputacao: { ...lido.reputacao, veredito: 'emRisco' as const, prazoUs: T0 + DIA },
      },
      T0,
    );
    const out = aplicarConferenciaAuditoria(
      antes,
      {
        ...lido,
        reputacao: {
          ...STUB.reputacao,
          veredito: 'desconhecido' as const,
          motivo: 'erro-do-canal',
        },
      },
      T0 + DIA,
    );
    expect(out.reputacao.veredito).toBe('desconhecido');
  });

  it('a check inside the hour after an emRisco deadline still looks again right after it', () => {
    const MIN = 60 * 1_000_000;
    const r = {
      ...lido,
      reputacao: { ...lido.reputacao, veredito: 'emRisco' as const, prazoUs: T0 - 30 * MIN },
    };
    expect(aplicarConferenciaAuditoria(STUB, r, T0).proximaConferenciaEm).toBe(T0 + 30 * MIN);
    // Past that hour it is an ordinary backoff again.
    expect(aplicarConferenciaAuditoria(STUB, r, T0 + 31 * MIN).proximaConferenciaEm).toBe(
      T0 + 31 * MIN + DIA,
    );
  });

  it('NEAR MISS: a permission refusal or a plain "did not say" DOES replace the verdict', () => {
    const antes = aplicarConferenciaAuditoria(STUB, lido, T0);
    for (const motivo of ['sem-permissao-faturamento', null]) {
      const out = aplicarConferenciaAuditoria(antes, tarifasFalhou(motivo), T0 + DIA);
      expect(out.tarifas.veredito).toBe('desconhecido');
      expect(out.motivoIndisponivel).toBeNull();
    }
  });

  it('NEAR MISS: a never-checked stub has no verdict to keep', () => {
    const out = aplicarConferenciaAuditoria(STUB, tarifasFalhou('erro-do-canal'), T0);
    expect(out.tarifas.veredito).toBe('desconhecido');
    expect(out.motivoIndisponivel).toBeNull();
  });
});

describe('previa', () => {
  const DIA = 24 * 60 * 60 * 1_000_000;
  const T0 = STUB.criadaEmUs;
  const comPrevia = {
    tarifas: {
      ...STUB.tarifas,
      previa: {
        situacao: SITUACAO_PREVIA_TARIFAS.retendo,
        lidaEmUs: T0,
        cobradoCentavos: 0,
        retidoCentavos: 175,
        statusDevolucao: 'ACCEPTED',
        pagadorFrete: PAGADOR_FRETE_DEVOLUCAO.marketplace,
        reembolsoDebitado: true,
        repasseCentavos: -175,
      },
    },
    reputacao: {
      ...STUB.reputacao,
      previa: { situacao: SITUACAO_PREVIA_REPUTACAO.naoListada, lidaEmUs: T0 },
    },
    referencias: { claimIds: [], returnSns: [], orderIds: [] },
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.venda,
    motivoIndisponivel: null,
    temDevolucao: true,
  };

  it('is stored with its half, and is no impact and no part of the total', () => {
    const out = aplicarConferenciaAuditoria(STUB, comPrevia, T0);
    expect(auditoriaDevolucaoSchema.parse(out)).toEqual(out);
    expect(out.tarifas.previa?.retidoCentavos).toBe(175);
    expect(out.tarifas.totalCentavos).toBe(0);
    expect(auditoriaTemImpacto(out)).toBe(false);
  });

  it('keeps its own reading time through an outage, and goes away with the final verdict', () => {
    const antes = aplicarConferenciaAuditoria(STUB, comPrevia, T0);
    const fora = aplicarConferenciaAuditoria(
      antes,
      { ...comPrevia, tarifas: STUB.tarifas, motivoIndisponivel: 'erro-do-canal' },
      T0 + DIA,
    );
    expect(fora.conferidoEmUs).toBe(T0 + DIA);
    expect(fora.tarifas.previa?.lidaEmUs).toBe(T0);
    const final = aplicarConferenciaAuditoria(
      fora,
      { ...comPrevia, tarifas: { ...STUB.tarifas, veredito: 'nenhuma' as const } },
      T0 + 2 * DIA,
    );
    expect(final.tarifas.previa ?? null).toBeNull();
  });

  it.each([
    ['garbage', 'x'],
    ['a situacao from a newer backend', { ...comPrevia.tarifas.previa, situacao: 'nova' }],
    ['a fractional amount', { ...comPrevia.tarifas.previa, retidoCentavos: 1.5 }],
  ])('%s reads as null and never costs the rest of the audit', (_nome, previa) => {
    const lido = lerAuditoriaDevolucao({
      ...STUB,
      cienteEm: 7,
      tarifas: { ...STUB.tarifas, veredito: 'cobradas', previa },
    });
    expect(lido?.tarifas.previa).toBeNull();
    expect(lido?.tarifas.veredito).toBe('cobradas');
    expect(lido?.cienteEm).toBe(7);
  });
});

describe('conferenciaEhMaisNova', () => {
  it('accepts the first check, and only strictly newer ones after it', () => {
    expect(conferenciaEhMaisNova(STUB, 1)).toBe(true);
    expect(conferenciaEhMaisNova(undefined, 1)).toBe(true);
    const conferido = { ...STUB, conferidoEmUs: 100 };
    expect(conferenciaEhMaisNova(conferido, 101)).toBe(true);
    expect(conferenciaEhMaisNova(conferido, 100)).toBe(false);
    expect(conferenciaEhMaisNova(conferido, 99)).toBe(false);
  });
});

describe('wire contract', () => {
  it('accepts plain doc ids and refuses anything that could fork a path or carry extra keys', () => {
    const ok = { integracaoId: 'conta1', pedidoOrigemId: 'abc', entradaId: 'def' };
    expect(pedidoAuditoriaDevolucaoSchema.safeParse(ok).success).toBe(true);
    expect(pedidoAuditoriaDevolucaoSchema.safeParse({ ...ok, entradaId: 'a/b' }).success).toBe(
      false,
    );
    expect(pedidoAuditoriaDevolucaoSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('reads the answer tolerantly and refuses an unreadable block', () => {
    const r = respostaAuditoriaDevolucaoSchema.safeParse({
      auditoria: { ...STUB, tarifas: { ...STUB.tarifas, veredito: 'novo' } },
    });
    expect(r.success && r.data.auditoria.tarifas.veredito).toBe('desconhecido');
    expect(respostaAuditoriaDevolucaoSchema.safeParse({ auditoria: null }).success).toBe(false);
  });

  it('the consulta names a sale only — an entradaId is refused, not ignored', () => {
    const ok = { integracaoId: 'conta1', pedidoOrigemId: 'abc' };
    expect(pedidoConsultaDevolucaoSchema.safeParse(ok).success).toBe(true);
    expect(pedidoConsultaDevolucaoSchema.safeParse({ ...ok, entradaId: 'def' }).success).toBe(
      false,
    );
    expect(pedidoConsultaDevolucaoSchema.safeParse({ ...ok, pedidoOrigemId: 'a/b' }).success).toBe(
      false,
    );
  });

  it('reads a consulta tolerantly too', () => {
    const consulta = {
      canal: STUB.canal,
      tarifas: { ...STUB.tarifas, veredito: 'novo' },
      reputacao: { ...STUB.reputacao, veredito: 'novo' },
      referencias: STUB.referencias,
      motivoIndisponivel: null,
      conferidoEmUs: 1,
    };
    const r = respostaConsultaDevolucaoSchema.parse({ consulta });
    expect(r.consulta.tarifas.veredito).toBe('desconhecido');
    expect(r.consulta.reputacao.veredito).toBe('desconhecido');
    // Absent is "could not tell", never a yes.
    expect(r.consulta.temDevolucao).toBeNull();
    expect(respostaConsultaDevolucaoSchema.safeParse({ consulta: null }).success).toBe(false);
  });

  it('never stores `temDevolucao`', () => {
    const r = { ...STUB, temDevolucao: true, escopo: null };
    expect(aplicarConferenciaAuditoria(STUB, r, STUB.criadaEmUs)).not.toHaveProperty(
      'temDevolucao',
    );
  });

  it('names the routes of each audited channel, on that channel', () => {
    expect(ROTAS_AUDITORIA_DEVOLUCAO.mercadoLivre.consulta).toMatch(
      /^\/api\/marketplace\/mercado-livre\/.*\/consulta$/,
    );
    expect(ROTAS_AUDITORIA_DEVOLUCAO.shopee.consulta).toMatch(
      /^\/api\/marketplace\/shopee\/.*\/consulta$/,
    );
    expect(ROTAS_AUDITORIA_DEVOLUCAO.mercadoLivre.auditoria).toMatch(
      /^\/api\/marketplace\/mercado-livre\//,
    );
    expect(ROTAS_AUDITORIA_DEVOLUCAO.shopee.ciente).toMatch(
      /^\/api\/marketplace\/shopee\/.*\/ciente$/,
    );
  });
});

describe('escopo — what the verdicts cover', () => {
  const { pedidos, venda } = ESCOPO_AUDITORIA_DEVOLUCAO;
  const T0 = STUB.criadaEmUs;
  const resultado = (escopo: EscopoAuditoriaDevolucao | null, falhou = false) => ({
    tarifas: falhou
      ? {
          ...STUB.tarifas,
          veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
          motivo: MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
        }
      : { ...STUB.tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas },
    reputacao: STUB.reputacao,
    referencias: STUB.referencias,
    escopo,
    motivoIndisponivel: null,
    temDevolucao: true,
  });

  it('comes from the check, and an outage keeps the one of the verdicts it keeps', () => {
    const lida = aplicarConferenciaAuditoria(STUB, resultado(pedidos), T0);
    expect(lida.escopo).toBe(pedidos);
    const fora = aplicarConferenciaAuditoria(
      lida,
      { ...resultado(null), motivoIndisponivel: MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada },
      T0 + 1,
    );
    expect(fora.escopo).toBe(pedidos);
  });

  it.each([
    [pedidos, pedidos, pedidos],
    [venda, pedidos, venda],
    [null, pedidos, null],
    [pedidos, venda, venda],
  ])('a kept half checked under %s beside a new one under %s: %s', (antes, depois, esperado) => {
    const anterior = {
      ...aplicarConferenciaAuditoria(STUB, resultado(pedidos), T0),
      escopo: antes,
    };
    const nova = aplicarConferenciaAuditoria(anterior, resultado(depois, true), T0 + 1);
    expect(nova.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(nova.escopo).toBe(esperado);
  });

  it('an audit stored before it, or with a value this build does not know, stays readable', () => {
    const { escopo: _escopo, ...antiga } = { ...STUB, cienteEm: 7 };
    expect(lerAuditoriaDevolucao(antiga)).toMatchObject({ escopo: null, cienteEm: 7 });
    expect(lerAuditoriaDevolucao({ ...antiga, escopo: 'item' })).toMatchObject({
      escopo: null,
      cienteEm: 7,
    });
  });
});

describe('linhasDevolvidas', () => {
  const linha = {
    produtoUid: 'p1',
    ensureUniqueId: 'u1',
    mktplaceId: 'MLB1',
    sku: 'SKU-1',
    nomeDeVenda: 'Camiseta',
    quantidade: 2,
  };

  it('flattens the buckets and keeps what the matching and the screen need', () => {
    expect(linhasDevolvidas({ p1: [linha], NONE: [{ quantidade: 1 }] })).toEqual([
      {
        produtoUid: 'p1',
        ensureUniqueId: 'u1',
        mktplaceId: 'MLB1',
        sku: 'SKU-1',
        nome: 'Camiseta',
        quantidade: 2,
      },
      {
        produtoUid: null,
        ensureUniqueId: null,
        mktplaceId: null,
        sku: null,
        nome: null,
        quantidade: 1,
      },
    ]);
  });

  it('takes a missing produtoUid from the map key, never over a stored one', () => {
    const semUid = { ...linha, produtoUid: undefined };
    expect(
      linhasDevolvidas({ p7: [semUid, { ...linha, produtoUid: 'p1' }], NONE: [semUid] }).map(
        (l) => l.produtoUid,
      ),
    ).toEqual(['p7', 'p1', null]);
  });

  it('drops the lines the form kept at zero, and anything that is not a line', () => {
    expect(
      linhasDevolvidas({
        p1: [{ ...linha, quantidade: 0 }, null, 'x', { ...linha, quantidade: '1' }],
        p2: 'nada',
        p3: null,
      }),
    ).toEqual([]);
  });

  it.each([null, undefined, [], [linha], 'x', 3])('answers [] for %j', (itens) => {
    expect(linhasDevolvidas(itens)).toEqual([]);
  });
});

describe('repeticaoDosValores', () => {
  const lida = (entradaId: string, over: Partial<AuditoriaDevolucao> = {}): AuditoriaDevolucao => ({
    ...STUB,
    entradaId,
    conferidoEmUs: 1_765_000_000_000_000,
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
    referencias: { claimIds: [], returnSns: [], orderIds: ['101'] },
    ...over,
  });
  const noPedido = (id: string) => ({
    referencias: { claimIds: [], returnSns: [], orderIds: ['100', id] },
  });
  const venda = { escopo: ESCOPO_AUDITORIA_DEVOLUCAO.venda };

  it('two audits that read one same order repeat its amounts', () => {
    const a = lida('a');
    const b = lida('b', noPedido('101'));
    expect(repeticaoDosValores(a, { devolucoes: 2, auditorias: [a, b] })).toBe('pedidos');
    expect(repeticaoDosValores(b, { devolucoes: 2, auditorias: [a, b] })).toBe('pedidos');
  });

  it('NEAR MISS: disjoint orders, or only itself in the list, repeat nothing', () => {
    const a = lida('a');
    const b = lida('b', noPedido('102'));
    expect(repeticaoDosValores(a, { devolucoes: 2, auditorias: [a, b] })).toBeNull();
    expect(repeticaoDosValores(a, { devolucoes: 2, auditorias: [a] })).toBeNull();
  });

  it('a sibling that answered for the whole sale repeats ours, whatever orders it lists', () => {
    const a = lida('a');
    const daVenda = lida('b', { ...venda, ...noPedido('102') });
    expect(repeticaoDosValores(a, { devolucoes: 2, auditorias: [a, daVenda] })).toBe('pedidos');
    const semLer = { ...daVenda, conferidoEmUs: null };
    expect(repeticaoDosValores(a, { devolucoes: 2, auditorias: [a, semLer] })).toBeNull();
  });

  it.each([
    ['two devoluções', 2, [], 'venda'],
    ['another audit, though the count is behind', 1, [lida('b')], 'venda'],
    ['a single devolução', 1, [], null],
  ])('an answer for the whole sale, with %s', (_, devolucoes, auditorias, esperado) => {
    expect(repeticaoDosValores(lida('a', venda), { devolucoes, auditorias })).toBe(esperado);
  });

  it('an older audit without `escopo` answered for the whole sale', () => {
    const antiga = lida('a', {
      escopo: null,
      tarifas: { ...STUB.tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas },
    });
    expect(repeticaoDosValores(antiga, { devolucoes: 2, auditorias: [] })).toBe('venda');
  });

  it.each([
    ['never checked', { conferidoEmUs: null }],
    ['unavailable', { status: STATUS_AUDITORIA_DEVOLUCAO.indisponivel }],
    [
      'only a first check that failed',
      {
        tarifas: { ...STUB.tarifas, veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido },
        reputacao: { ...STUB.reputacao, veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido },
      },
    ],
  ])('says nothing when there are no amounts: %s', (_, over) => {
    const a = lida('a', { ...venda, ...over });
    expect(repeticaoDosValores(a, { devolucoes: 3, auditorias: [a, lida('b')] })).toBeNull();
  });
});

describe('incidenteAuditoriaDevolucaoInicial', () => {
  it('is a valid, non-blocking incidente carrying the pending stub', () => {
    const doc = incidenteAuditoriaDevolucaoInicial({
      canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
      entradaId: 'ent1',
      integracaoId: 'conta1',
      agoraUs: 1_765_000_000_000_000,
    });
    const parsed = incidenteSchema.parse(doc) as Record<string, unknown>;
    expect(parsed.origem).toBe(ORIGEM_INCIDENTE.outros);
    expect(parsed.subtipo).toBe('auditoria-devolucao');
    expect(parsed.externalId).toBe('ent1');
    const bloco = lerAuditoriaDevolucao(parsed[CHAVE_AUDITORIA_DEVOLUCAO]);
    expect(bloco?.status).toBe('pendente');
    expect(bloco?.proximaConferenciaEm).toBe(1_765_000_000_000_000);
    expect(bloco?.conferidoEmUs).toBeNull();
  });
});

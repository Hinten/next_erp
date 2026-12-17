import { describe, expect, it } from 'vitest';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  CHAVE_AUDITORIA_DEVOLUCAO,
  ROTAS_AUDITORIA_DEVOLUCAO,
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
  pedidoAuditoriaDevolucaoSchema,
  respostaAuditoriaDevolucaoSchema,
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
    motivoIndisponivel: null,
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

  it('names one route pair per audited channel, on that channel', () => {
    expect(ROTAS_AUDITORIA_DEVOLUCAO.mercadoLivre.auditoria).toMatch(
      /^\/api\/marketplace\/mercado-livre\//,
    );
    expect(ROTAS_AUDITORIA_DEVOLUCAO.shopee.ciente).toMatch(
      /^\/api\/marketplace\/shopee\/.*\/ciente$/,
    );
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

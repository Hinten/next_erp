import { describe, expect, it } from 'vitest';
import {
  ALL_DOMAINS,
  CONTROLE_IA_COLLECTION_PATH,
  MODO_ATENDIMENTO_IA,
  configAtendimentoIaMeta,
  configAtendimentoIaParaEditar,
  configAtendimentoIaSchema,
  faltaParaLigarIa,
  INTEGRACAO_TIPO,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  promptAtendimentoIaSchema,
  controleIaSchema,
  conversaMeta,
  conversaSchema,
  lerConfigAtendimentoIa,
  limitesAtendimentoIaSchema,
  mensagemMeta,
  mensagemSchema,
  motivoTransferenciaIaSchema,
  resumoSessaoIaSchema,
  turnoIaMeta,
  turnoIaSchema,
  versaoPromptIaMeta,
} from './index';

describe('configAtendimentoIaParaEditar', () => {
  it('drops only the broken field, and says so', () => {
    const raw = { ativo: true, temperatura: 'quente', revisao: 7, campoAntigo: 1 };
    expect(configAtendimentoIaParaEditar(raw)).toMatchObject({
      quebrada: true,
      config: { ativo: true, temperatura: 0.3, revisao: 7 },
    });
    expect(configAtendimentoIaParaEditar({ ...raw, temperatura: 1 })).toMatchObject({
      quebrada: false,
      config: { temperatura: 1 },
    });
    expect(configAtendimentoIaParaEditar(undefined)).toEqual({
      quebrada: false,
      config: configAtendimentoIaSchema.parse({}),
    });
  });
});

it('lists what an account needs before the AI can work on it', () => {
  const conta = {
    tipo: INTEGRACAO_TIPO.whatsapp,
    ativo: true,
    wa_id: '1',
    tabelaNormalOuterRef: 'documents/listaDePrecos/a',
    depositoOuterRef: 'documents/depositos/a',
    operacaoOuterRef: 'documents/operacoes/a',
  };
  expect(faltaParaLigarIa(conta)).toEqual([]);
  expect(faltaParaLigarIa({ ...conta, tabelaNormalOuterRef: null, ativo: false })).toEqual([
    'conta inativa',
    'sem lista de preços',
  ]);
  expect(faltaParaLigarIa({ ...conta, tipo: INTEGRACAO_TIPO.balcao })).toHaveLength(1);
});

it('ships a default prompt that fits its own limits', () => {
  expect(promptAtendimentoIaSchema.parse(PROMPT_PADRAO_ATENDIMENTO_IA)).toEqual(
    PROMPT_PADRAO_ATENDIMENTO_IA,
  );
});

describe('lerConfigAtendimentoIa', () => {
  it('is null for a missing document', () => {
    expect(lerConfigAtendimentoIa(undefined)).toBeNull();
    expect(lerConfigAtendimentoIa(null)).toBeNull();
  });

  it('is off, account by account, unless somebody turned it on', () => {
    const vazia = lerConfigAtendimentoIa({ contas: { c1: {} } });
    expect(vazia?.ativo).toBe(false);
    expect(vazia?.contas.c1?.modo).toBe('desligada');
    expect(vazia?.limites).toEqual(limitesAtendimentoIaSchema.parse({}));
  });

  it.each([
    { ativo: true, temperatura: 'quente' },
    { ativo: true, contas: { c1: { modo: 'turbo' } } },
    { ativo: true, limites: { turnosPorDia: 0 } },
    { ativo: 'true' },
  ])('is null, never half-read, for a broken document: %j', (raw) => {
    expect(lerConfigAtendimentoIa(raw)).toBeNull();
  });

  it('gives every reader its own defaults', () => {
    const a = configAtendimentoIaSchema.parse({});
    a.contas.c1 = { modo: MODO_ATENDIMENTO_IA.automatica, percentual: 100 };
    a.limites.palavrasParaHumano.push('x');
    expect(configAtendimentoIaSchema.parse({}).contas).toEqual({});
    expect(configAtendimentoIaSchema.parse({}).limites.palavrasParaHumano).toEqual([]);
  });
});

describe('who may write', () => {
  it('leaves only the pause to the browser', () => {
    expect(conversaMeta.serverOwnedFields).toContain('atendimentoIa');
    expect(conversaMeta.serverOwnedFields).not.toContain('iaPausadaEm');
    expect(mensagemMeta.serverOwnedFields).toContain('autorIa');
    for (const meta of [configAtendimentoIaMeta, versaoPromptIaMeta, turnoIaMeta])
      expect(meta.serverOwned).toBe(true);
  });

  it('keeps the control document out of the rules, so clients are denied', () => {
    expect(ALL_DOMAINS.map((d) => d.meta.collectionPath)).not.toContain(
      CONTROLE_IA_COLLECTION_PATH,
    );
  });
});

describe('existing documents', () => {
  it('a conversa and a mensagem without the new fields stay without a session', () => {
    expect(conversaSchema.parse({})).not.toHaveProperty('atendimentoIa');
    expect(conversaSchema.parse({}).iaPausadaEm).toBeNull();
    expect(mensagemSchema.parse({})).not.toHaveProperty('autorIa');
  });
});

describe('shapes', () => {
  it('names every reason a person is called', () => {
    const labels = motivoTransferenciaIaSchema.meta()?.labels as Record<string, string>;
    expect(Object.keys(labels).sort()).toEqual([...motivoTransferenciaIaSchema.options].sort());
  });

  it('refuses a summary long enough to carry instructions', () => {
    expect(resumoSessaoIaSchema.safeParse({ intencao: 'a'.repeat(201) }).success).toBe(false);
    expect(resumoSessaoIaSchema.parse({ intencao: 'orçamento' })).toEqual({
      intencao: 'orçamento',
      produtos: [],
      pendencia: null,
    });
  });

  it('keeps the expiry a real date: a number would never expire', () => {
    const turno = {
      sessaoId: 's',
      seq: 1,
      modo: 'sombra',
      estado: 'gerando',
      versaoPrompt: 0,
      modelo: 'm',
      criadoEm: 1_800_000_000_000,
    };
    const expiraEm = new Date(1_800_000_000_000);
    expect(turnoIaSchema.parse({ ...turno, expiraEm }).expiraEm).toBe(expiraEm);
    expect(turnoIaSchema.safeParse({ ...turno, expiraEm: 1_800_000_000_000 }).success).toBe(false);
  });

  it('starts a control document with nothing pending', () => {
    expect(controleIaSchema.parse({ sessaoId: 's', versaoPrompt: 0, modelo: 'm' })).toMatchObject({
      seq: 0,
      seqAtendida: 0,
      prazoTurno: null,
      lease: null,
    });
  });
});

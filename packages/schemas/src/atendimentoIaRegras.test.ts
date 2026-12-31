import { describe, expect, it } from 'vitest';
import type { AutorIa } from './atendimentoIa';
import { MODO_ATENDIMENTO_IA, STATUS_SESSAO_IA, TIPO_MENSAGEM_IA } from './atendimentoIa';
import {
  VALIDADE_RESPOSTA_IA_MS,
  bloqueioEnvioAviso,
  bloqueioEnvioResposta,
  bloqueioRespostaSozinha,
  bloqueioSugestao,
  bloqueioTurno,
  comEsperaDePessoa,
  esperaPessoaDesde,
  modoEfetivo,
  type ContextoEnvioIa,
  type ConversaParaIa,
} from './atendimentoIaRegras';
import { lerConfigAtendimentoIa, type ConfigAtendimentoIa } from './configAtendimentoIa';
import {
  ESTADO_CONVERSA,
  ORIGEM_CONVERSA,
  estadoConversaSchema,
  origemConversaSchema,
} from './conversa';
import { ESTADO_TURNO_IA } from './turnoIa';

const AGORA = 1_800_000_000_000;
const { desligada, sombra, sugestao, automatica } = MODO_ATENDIMENTO_IA;

function config(modo: string = automatica, extra: object = {}): ConfigAtendimentoIa {
  const lida = lerConfigAtendimentoIa({ ativo: true, contas: { conta1: { modo } }, ...extra });
  if (!lida) throw new Error('fixture inválida');
  return lida;
}

const sessao = {
  sessaoId: 's1',
  status: STATUS_SESSAO_IA.ativa,
  modo: automatica,
  motivo: null,
  resumo: null,
  iniciadoEm: AGORA - 60_000,
  aguardandoPessoaDesde: null,
} as const satisfies NonNullable<ConversaParaIa['atendimentoIa']>;

function conversa(extra: Partial<ConversaParaIa> = {}): ConversaParaIa {
  return {
    atendimentoIa: sessao,
    clienteOuterRef: 'documents/clientes/c1',
    estadoConversa: ESTADO_CONVERSA.naoRespondido,
    iaPausadaEm: null,
    integracaoOuterRef: 'documents/integracao/conta1',
    origem: ORIGEM_CONVERSA.whatsapp,
    ...extra,
  };
}

const resposta: AutorIa = {
  sessaoId: 's1',
  seq: 3,
  turnoId: 't1',
  versaoPrompt: 1,
  clienteId: 'c1',
  tipo: TIPO_MENSAGEM_IA.resposta,
};
const aviso: AutorIa = { ...resposta, tipo: TIPO_MENSAGEM_IA.aviso };

function envio(extra: Partial<ContextoEnvioIa> = {}): ContextoEnvioIa {
  return {
    config: config(),
    conversa: conversa(),
    controle: { sessaoId: 's1', seq: 3 },
    autor: resposta,
    criadaEm: AGORA - 1_000,
    agora: AGORA,
    ...extra,
  };
}
const envioAviso = (extra: Partial<ContextoEnvioIa> = {}) =>
  envio({
    autor: aviso,
    conversa: conversa({
      atendimentoIa: { ...sessao, status: STATUS_SESSAO_IA.aguardandoHumano },
    }),
    ...extra,
  });

describe('modoEfetivo', () => {
  it.each([
    [automatica, automatica, automatica],
    // Turned down: at once.
    [sombra, automatica, sombra],
    [sugestao, automatica, sugestao],
    [desligada, automatica, desligada],
    // Turned up: only from the next session.
    [automatica, sombra, sombra],
    [automatica, sugestao, sugestao],
    [sugestao, sombra, sombra],
    [automatica, desligada, desligada],
  ])('account %s, session %s → %s', (conta, inicial, esperado) => {
    expect(
      modoEfetivo({
        config: config(conta),
        conversa: conversa({ atendimentoIa: { ...sessao, modo: inicial } }),
      }),
    ).toBe(esperado);
  });

  it('gives an open session its mode back when the account is lowered and raised', () => {
    const modos = [automatica, sombra, automatica].map((modo) =>
      modoEfetivo({ config: config(modo), conversa: conversa() }),
    );
    expect(modos).toEqual([automatica, sombra, automatica]);
  });

  it.each<[string, ConfigAtendimentoIa | null, Partial<ConversaParaIa>]>([
    ['no settings', null, {}],
    ['master switch off', config(automatica, { ativo: false }), {}],
    ['an account nobody configured', config(), { integracaoOuterRef: 'documents/integracao/x' }],
    ['an account named like an inherited key', config(), { integracaoOuterRef: 'toString' }],
    ['no account', config(), { integracaoOuterRef: null }],
    ['no session', config(), { atendimentoIa: null }],
    ['a conversa from before the attendant', config(), { atendimentoIa: undefined }],
    ['another channel', config(), { origem: ORIGEM_CONVERSA.mercadoLivrePedido }],
  ])('is off with %s', (_, cfg, extra) => {
    expect(modoEfetivo({ config: cfg, conversa: conversa(extra) })).toBe(desligada);
  });

  it('is off with a mode it does not know, on either side', () => {
    // `parseRead` hands back the raw document, so this can really arrive.
    const estranho = 'turbo' as typeof automatica;
    const cfg = config();
    expect(
      modoEfetivo({
        config: cfg,
        conversa: conversa({ atendimentoIa: { ...sessao, modo: estranho } }),
      }),
    ).toBe(desligada);
    cfg.contas.conta1 = { modo: estranho, percentual: 100 };
    expect(modoEfetivo({ config: cfg, conversa: conversa() })).toBe(desligada);
  });

  it('reads the account id from any form of the ref', () => {
    expect(
      modoEfetivo({
        config: config(),
        conversa: conversa({ integracaoOuterRef: 'integracao/conta1' }),
      }),
    ).toBe(automatica);
  });
});

describe('bloqueioTurno', () => {
  it.each([sombra, sugestao, automatica])('allows mode %s', (modo) => {
    expect(bloqueioTurno({ config: config(modo), conversa: conversa() })).toBeNull();
  });

  it('allows it with a person attending', () => {
    const atendida = conversa({ estadoConversa: ESTADO_CONVERSA.emResposta, iaPausadaEm: AGORA });
    expect(bloqueioTurno({ config: config(sugestao), conversa: atendida })).toBeNull();
  });

  it('covers every estado', () => {
    const abertos = estadoConversaSchema.options
      .map((o) => o.value)
      .filter(
        (estadoConversa) =>
          bloqueioTurno({ config: config(), conversa: conversa({ estadoConversa }) }) === null,
      );
    expect(abertos).toEqual([
      ESTADO_CONVERSA.naoRespondido,
      ESTADO_CONVERSA.emResposta,
      ESTADO_CONVERSA.emEspera,
      ESTADO_CONVERSA.emTransferencia,
    ]);
  });

  it.each(origemConversaSchema.options.filter((o) => o !== ORIGEM_CONVERSA.whatsapp))(
    'refuses origem %s',
    (origem) => {
      expect(bloqueioTurno({ config: config(), conversa: conversa({ origem }) })).toBe(
        'outroCanal',
      );
    },
  );

  it.each([STATUS_SESSAO_IA.aguardandoHumano, STATUS_SESSAO_IA.encerrada])(
    'refuses a session that is %s',
    (status) => {
      expect(
        bloqueioTurno({
          config: config(),
          conversa: conversa({ atendimentoIa: { ...sessao, status } }),
        }),
      ).toBe('sessaoParada');
    },
  );

  it('says when there is no session and when it is off', () => {
    expect(bloqueioTurno({ config: config(), conversa: conversa({ atendimentoIa: null }) })).toBe(
      'semSessao',
    );
    expect(bloqueioTurno({ config: null, conversa: conversa() })).toBe('desligada');
  });
});

describe('bloqueioRespostaSozinha', () => {
  it('allows the automatic mode with nobody attending', () => {
    expect(bloqueioRespostaSozinha({ config: config(), conversa: conversa() })).toBeNull();
  });

  it.each([sombra, sugestao])('refuses mode %s, where a turn is still allowed', (modo) => {
    const ctx = { config: config(modo), conversa: conversa() };
    expect(bloqueioTurno(ctx)).toBeNull();
    expect(bloqueioRespostaSozinha(ctx)).toBe('modoNaoResponde');
  });

  it.each<[string, Partial<ConversaParaIa>]>([
    ['a person entered', { estadoConversa: ESTADO_CONVERSA.emResposta }],
    ['a person put it on hold', { estadoConversa: ESTADO_CONVERSA.emEspera }],
    // Entered and left: `naoRespondido` again, and only the stamp remembers.
    ['a person took it and left', { iaPausadaEm: AGORA }],
    ['the stamp is 0, from a computer with a broken clock', { iaPausadaEm: 0 }],
  ])('refuses when %s', (_, extra) => {
    expect(bloqueioRespostaSozinha({ config: config(), conversa: conversa(extra) })).toBe(
      'pessoaAtendendo',
    );
  });

  it('allows a conversa stored before the stamp existed', () => {
    const { iaPausadaEm: _, ...antiga } = conversa();
    expect(
      bloqueioRespostaSozinha({ config: config(), conversa: antiga as ConversaParaIa }),
    ).toBeNull();
  });

  it('refuses whatever refuses the turn', () => {
    expect(bloqueioRespostaSozinha({ config: null, conversa: conversa() })).toBe('desligada');
  });
});

describe('bloqueioEnvioResposta', () => {
  it('allows the answer to the last message', () => {
    expect(bloqueioEnvioResposta(envio())).toBeNull();
  });

  it.each<[string, Partial<ContextoEnvioIa>, string]>([
    ['a newer customer message', { controle: { sessaoId: 's1', seq: 4 } }, 'mensagemNova'],
    ['a seq ahead of the count', { controle: { sessaoId: 's1', seq: 2 } }, 'mensagemNova'],
    ['no control document', { controle: null }, 'outraSessao'],
    ['a control of another session', { controle: { sessaoId: 's2', seq: 3 } }, 'outraSessao'],
    [
      'a new session on the conversa',
      { conversa: conversa({ atendimentoIa: { ...sessao, sessaoId: 's2' } }) },
      'outraSessao',
    ],
    [
      'the customer switched',
      { conversa: conversa({ clienteOuterRef: 'documents/clientes/c2' }) },
      'outroCliente',
    ],
    ['the customer unlinked', { conversa: conversa({ clienteOuterRef: null }) }, 'outroCliente'],
    ['a person entering', { conversa: conversa({ iaPausadaEm: AGORA }) }, 'pessoaAtendendo'],
    ['the switch turned off', { config: config(automatica, { ativo: false }) }, 'desligada'],
    ['the mode turned down', { config: config(sugestao) }, 'modoNaoResponde'],
    ['a handoff text', { autor: aviso }, 'tipoErrado'],
    ['an answer two minutes old', { criadaEm: AGORA - VALIDADE_RESPOSTA_IA_MS }, 'vencida'],
    ['a stamp far in the future', { criadaEm: AGORA + VALIDADE_RESPOSTA_IA_MS }, 'vencida'],
    ['no readable time', { criadaEm: Number.NaN }, 'vencida'],
  ])('refuses %s', (_, extra, motivo) => {
    expect(bloqueioEnvioResposta(envio(extra))).toBe(motivo);
  });

  it('allows one just under two minutes old', () => {
    expect(
      bloqueioEnvioResposta(envio({ criadaEm: AGORA - VALIDADE_RESPOSTA_IA_MS + 1 })),
    ).toBeNull();
  });
});

describe('bloqueioEnvioAviso', () => {
  it('allows it once the session waits for a person, where an answer is refused', () => {
    expect(bloqueioEnvioAviso(envioAviso())).toBeNull();
    expect(bloqueioEnvioResposta({ ...envioAviso(), autor: resposta })).toBe('sessaoParada');
  });

  it('allows it late, and after a newer message', () => {
    expect(
      bloqueioEnvioAviso(
        envioAviso({ criadaEm: AGORA - 3_600_000, controle: { sessaoId: 's1', seq: 9 } }),
      ),
    ).toBeNull();
  });

  const parada = { ...sessao, status: STATUS_SESSAO_IA.aguardandoHumano };
  it.each<[string, Partial<ContextoEnvioIa>, string]>([
    ['an answer', { autor: resposta }, 'tipoErrado'],
    ['shadow mode', { config: config(sombra) }, 'modoNaoResponde'],
    ['suggestion mode', { config: config(sugestao) }, 'modoNaoResponde'],
    ['the switch turned off', { config: null }, 'desligada'],
    ['no session', { conversa: conversa({ atendimentoIa: null }) }, 'semSessao'],
    [
      'an ended session',
      { conversa: conversa({ atendimentoIa: { ...sessao, status: STATUS_SESSAO_IA.encerrada } }) },
      'naoAguardaPessoa',
    ],
    ['a session still active', { conversa: conversa() }, 'naoAguardaPessoa'],
    [
      'a status it does not know',
      {
        conversa: conversa({
          atendimentoIa: { ...sessao, status: 'pausada' as typeof STATUS_SESSAO_IA.ativa },
        }),
      },
      'naoAguardaPessoa',
    ],
    [
      'another session',
      { conversa: conversa({ atendimentoIa: { ...parada, sessaoId: 's2' } }) },
      'outraSessao',
    ],
    [
      'a person who already entered',
      {
        conversa: conversa({
          atendimentoIa: parada,
          estadoConversa: ESTADO_CONVERSA.emResposta,
        }),
      },
      'pessoaAtendendo',
    ],
    [
      'the customer switched',
      { conversa: conversa({ atendimentoIa: parada, clienteOuterRef: 'documents/clientes/c2' }) },
      'outroCliente',
    ],
  ])('refuses %s', (_, extra, motivo) => {
    expect(bloqueioEnvioAviso(envioAviso(extra))).toBe(motivo);
  });
});

describe('bloqueioSugestao', () => {
  const turno = { sessaoId: 's1', estado: ESTADO_TURNO_IA.sugerido };

  it('does not mind who attends, nor a person having taken the conversa', () => {
    for (const estadoConversa of [ESTADO_CONVERSA.naoRespondido, ESTADO_CONVERSA.emResposta])
      expect(bloqueioSugestao(conversa({ estadoConversa, iaPausadaEm: AGORA }), turno)).toBeNull();
  });

  it.each<[string, Partial<ConversaParaIa>, object]>([
    ['outroCanal', { origem: ORIGEM_CONVERSA.mercadoLivrePedido }, {}],
    ['semSessao', { atendimentoIa: null }, {}],
    ['outraSessao', {}, { sessaoId: 's0' }],
    [
      'sessaoParada',
      { atendimentoIa: { ...sessao, status: STATUS_SESSAO_IA.aguardandoHumano } },
      {},
    ],
    ['conversaFechada', { estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado }, {}],
    ['semSugestao', {}, { estado: ESTADO_TURNO_IA.publicado }],
    ['semSugestao', {}, { estado: ESTADO_TURNO_IA.sombra }],
  ])('%s', (motivo, extraConversa, extraTurno) => {
    expect(bloqueioSugestao(conversa(extraConversa), { ...turno, ...extraTurno })).toBe(motivo);
  });
});

describe('the wait for a person', () => {
  it('counts from the first thing that waited, and never in shadow mode', () => {
    const esperando = comEsperaDePessoa({ ...sessao, modo: sugestao }, AGORA);
    expect(esperando.aguardandoPessoaDesde).toBe(AGORA);
    expect(comEsperaDePessoa(esperando, AGORA + 1).aguardandoPessoaDesde).toBe(AGORA);
    expect(comEsperaDePessoa({ ...sessao, modo: sombra }, AGORA).aguardandoPessoaDesde).toBeNull();
  });

  it('ends for the queue as soon as a person enters', () => {
    const atendimentoIa = { ...sessao, aguardandoPessoaDesde: AGORA };
    expect(esperaPessoaDesde(conversa({ atendimentoIa }))).toBe(AGORA);
    expect(esperaPessoaDesde(conversa())).toBeNull();
    for (const estadoConversa of [
      ESTADO_CONVERSA.emResposta,
      ESTADO_CONVERSA.atendimentoFinalizado,
    ])
      expect(esperaPessoaDesde(conversa({ atendimentoIa, estadoConversa }))).toBeNull();
  });
});

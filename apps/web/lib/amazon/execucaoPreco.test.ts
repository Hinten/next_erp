import { describe, expect, it } from 'vitest';
import { FirebaseError } from 'firebase/app';
import type { z } from 'zod';
import {
  AMOSTRA_REDUCAO_PRECO_AMAZON_REGEX,
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_PRECO_AMAZON,
  DECISAO_EXECUCAO_PRECO_AMAZON,
  ESTADO_LOTE_RESUMO_PRECO_AMAZON,
  ESTADO_VEZ_FEED_AMAZON,
  FASE_EXECUCAO_PRECO_AMAZON,
  decisaoExecucaoPrecoAmazonSchema,
  estadoLoteResumoPrecoAmazonSchema,
  faseExecucaoPrecoAmazonSchema,
  motivoFimExecucaoPrecoAmazonSchema,
  resumoExecucaoPrecoAmazonSchema,
  type DecisaoExecucaoPrecoAmazon,
  type EstadoLoteResumoPrecoAmazon,
  type ResumoExecucaoPrecoAmazon,
} from '@delfrance/schemas';

import { INTERVALO_JOB_MS } from '@/lib/marketplace/contaJobs/cadencia';

import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  MENSAGENS_CODIGO_ERRO_AMAZON,
} from './erros';
import {
  AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON,
  AVISO_CANCELADA_OUTRA_EXECUCAO_PRECO_AMAZON,
  AVISO_CANCELAMENTO_SEM_EFEITO_PRECO_AMAZON,
  AVISO_NADA_A_INTERROMPER_PRECO_AMAZON,
  AVISO_OUTRA_EXECUCAO_EM_CURSO_PRECO_AMAZON,
  INTERVALO_ESPERA_PRECO_AMAZON_MS,
  JANELA_RETOMADA_PRECO_AMAZON_MS,
  MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
  MENSAGEM_CANCELAMENTO_TEMPO_ESGOTADO_PRECO_AMAZON,
  MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON,
  MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON,
  MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
  MENSAGEM_INICIO_TEMPO_ESGOTADO_PRECO_AMAZON,
  MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON,
  MENSAGEM_SESSAO_PRECO_AMAZON,
  MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON,
  MOTIVO_INICIO_OCUPADO_PRECO_AMAZON,
  MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON,
  ROTULO_DECISAO_EXECUCAO_PRECO_AMAZON,
  ROTULO_ESTADO_LOTE_PRECO_AMAZON,
  ROTULO_FASE_EXECUCAO_PRECO_AMAZON,
  ROTULO_MOTIVO_FIM_EXECUCAO_PRECO_AMAZON,
  avisoDoCancelamentoPrecoAmazon,
  bloqueioDoInicioPrecoAmazon,
  descreverFalhaCancelamentoPrecoAmazon,
  descreverFalhaStatusPrecoAmazon,
  desfechoDaFalhaAoIniciarPrecoAmazon,
  ehChamadasDesligadasAmazon,
  intervaloStatusPrecoAmazon,
  lerAmostraReducaoPrecoAmazon,
  podeConfirmarReducaoEmMassa,
  podeOferecerCancelar,
} from './execucaoPreco';

/**
 * The pure rules of the conta's price-run section: the polling cadence, the
 * Cancelar and mass-decrease gates, the labels and the failure copy. Every
 * guard has its near miss beside it. The summaries are PARSED through the
 * contract, so every count default is in them and an impossible shape fails
 * here instead of passing.
 */

const AGORA = 1_764_000_000_000;
const HORA = 3_600_000;

type Lote = ResumoExecucaoPrecoAmazon['lotes'][number];

/** What the route sends, before the contract fills the count defaults. */
type EntradaResumo = z.input<typeof resumoExecucaoPrecoAmazonSchema>;

function lote(indice: number, estado: EstadoLoteResumoPrecoAmazon): Lote {
  return {
    indice,
    execucaoIdLote: `exec-falsa-${String(indice)}`,
    parteInicial: indice,
    partes: 1,
    itens: 10,
    estado,
    motivoSemEnvio: null,
  };
}

function resumo(over: Partial<EntradaResumo> = {}): ResumoExecucaoPrecoAmazon {
  return resumoExecucaoPrecoAmazonSchema.parse({
    execucaoId: 'exec-falsa',
    fase: FASE_EXECUCAO_PRECO_AMAZON.concluida,
    motivo: null,
    baixarPreco: false,
    confirmarReducaoEmMassa: false,
    decisao: DECISAO_EXECUCAO_PRECO_AMAZON.nada,
    contagens: {},
    amostraReducoes: [],
    iniciadaEmMs: AGORA - HORA,
    progressoEmMs: AGORA - HORA,
    esperaLotesAteMs: null,
    parada: false,
    lotes: [],
    feedEmCurso: null,
    ...over,
  });
}

const FEED = { estado: ESTADO_VEZ_FEED_AMAZON.enviado, idadeMs: 30_000 } as const;

describe('intervaloStatusPrecoAmazon', () => {
  it.each([FASE_EXECUCAO_PRECO_AMAZON.paginando, FASE_EXECUCAO_PRECO_AMAZON.decidindo])(
    'a live run (%s) that is not stalled polls at the job cadence',
    (fase) => {
      expect(intervaloStatusPrecoAmazon(resumo({ fase, decisao: null }))).toBe(INTERVALO_JOB_MS);
      expect(INTERVALO_JOB_MS).toBe(3_000);
    },
  );

  it('⚠️ NEAR MISS — the same live run, STALLED, stops polling (the next start click re-kicks it)', () => {
    expect(
      intervaloStatusPrecoAmazon(
        resumo({ fase: FASE_EXECUCAO_PRECO_AMAZON.paginando, decisao: null, parada: true }),
      ),
    ).toBe(false);
  });

  it('a stalled live run stops polling even with a batch pending and a feed in flight', () => {
    expect(
      intervaloStatusPrecoAmazon(
        resumo({
          fase: FASE_EXECUCAO_PRECO_AMAZON.decidindo,
          decisao: null,
          parada: true,
          lotes: [lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente)],
          feedEmCurso: FEED,
        }),
      ),
    ).toBe(false);
  });

  it('an ended run with a PENDING batch polls once a minute', () => {
    expect(
      intervaloStatusPrecoAmazon(
        resumo({
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
          lotes: [
            lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.concluido),
            lote(1, ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente),
          ],
        }),
      ),
    ).toBe(INTERVALO_ESPERA_PRECO_AMAZON_MS);
    expect(INTERVALO_ESPERA_PRECO_AMAZON_MS).toBe(60_000);
  });

  it('⚠️ NEAR MISS — an ended run whose batch is `sem-desfecho`, with no feed in flight, stops', () => {
    expect(
      intervaloStatusPrecoAmazon(
        resumo({
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
          lotes: [lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.semDesfecho)],
          feedEmCurso: null,
        }),
      ),
    ).toBe(false);
  });

  it('a CANCELLED run with a feed still in flight polls once a minute (the feed ends on its own)', () => {
    expect(
      intervaloStatusPrecoAmazon(
        resumo({ fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada, feedEmCurso: FEED }),
      ),
    ).toBe(INTERVALO_ESPERA_PRECO_AMAZON_MS);
  });

  it.each([
    FASE_EXECUCAO_PRECO_AMAZON.concluida,
    FASE_EXECUCAO_PRECO_AMAZON.cancelada,
    FASE_EXECUCAO_PRECO_AMAZON.truncada,
    FASE_EXECUCAO_PRECO_AMAZON.falhou,
  ])('an ended run (%s) with nothing in flight does not poll', (fase) => {
    expect(intervaloStatusPrecoAmazon(resumo({ fase }))).toBe(false);
  });

  it('no run at all (the coded 404) does not poll', () => {
    expect(intervaloStatusPrecoAmazon(null)).toBe(false);
  });

  it('⭐ inside the re-kick window, a live run still read STALLED keeps the job cadence', () => {
    const parada = resumo({
      fase: FASE_EXECUCAO_PRECO_AMAZON.paginando,
      decisao: null,
      parada: true,
    });
    expect(intervaloStatusPrecoAmazon(parada, true)).toBe(INTERVALO_JOB_MS);
    // The near miss: the same run outside the window is not polled.
    expect(intervaloStatusPrecoAmazon(parada, false)).toBe(false);
    expect(JANELA_RETOMADA_PRECO_AMAZON_MS).toBe(300_000);
  });

  it('⚠️ NEAR MISS — the re-kick window changes nothing for an ended run or for no run', () => {
    expect(intervaloStatusPrecoAmazon(resumo(), true)).toBe(false);
    expect(intervaloStatusPrecoAmazon(null, true)).toBe(false);
    expect(
      intervaloStatusPrecoAmazon(
        resumo({ fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada, feedEmCurso: FEED }),
        true,
      ),
    ).toBe(INTERVALO_ESPERA_PRECO_AMAZON_MS);
  });
});

describe('podeOferecerCancelar — a superset of what the backend cancels', () => {
  it.each([FASE_EXECUCAO_PRECO_AMAZON.paginando, FASE_EXECUCAO_PRECO_AMAZON.decidindo])(
    'a live run (%s) is offered, stalled or not',
    (fase) => {
      expect(podeOferecerCancelar(resumo({ fase, decisao: null }))).toBe(true);
      expect(podeOferecerCancelar(resumo({ fase, decisao: null, parada: true }))).toBe(true);
    },
  );

  it('⭐ a concluded `tarefas` run decided 3 hours ago is STILL offered (no time window copied here)', () => {
    expect(
      podeOferecerCancelar(
        resumo({
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.tarefas,
          iniciadaEmMs: AGORA - 3 * HORA,
          progressoEmMs: AGORA - 3 * HORA,
        }),
      ),
    ).toBe(true);
  });

  it('a concluded `canario` run decided 1 hour ago is offered', () => {
    expect(podeOferecerCancelar(resumo({ decisao: DECISAO_EXECUCAO_PRECO_AMAZON.canario }))).toBe(
      true,
    );
  });

  it('a concluded `lotes` run is offered, even with every batch ended', () => {
    expect(
      podeOferecerCancelar(
        resumo({
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
          lotes: [lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.concluido)],
        }),
      ),
    ).toBe(true);
  });

  it.each([
    DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa,
    DECISAO_EXECUCAO_PRECO_AMAZON.nada,
    DECISAO_EXECUCAO_PRECO_AMAZON.dryRun,
  ])('⚠️ NEAR MISS — a concluded `%s` run (it sent nothing) is NOT offered', (decisao) => {
    expect(podeOferecerCancelar(resumo({ decisao }))).toBe(false);
  });

  it('a concluded run with a PENDING batch is offered whatever its decision', () => {
    expect(
      podeOferecerCancelar(
        resumo({
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa,
          lotes: [lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente)],
        }),
      ),
    ).toBe(true);
  });

  it('⚠️ NEAR MISS — a CANCELLED run with a feed in flight is NOT offered (a feed is never a reason)', () => {
    expect(
      podeOferecerCancelar(
        resumo({
          fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
          feedEmCurso: FEED,
        }),
      ),
    ).toBe(false);
  });

  it.each([
    FASE_EXECUCAO_PRECO_AMAZON.cancelada,
    FASE_EXECUCAO_PRECO_AMAZON.truncada,
    FASE_EXECUCAO_PRECO_AMAZON.falhou,
  ])('a `%s` run is never offered, even with a pending batch and a sending decision', (fase) => {
    expect(
      podeOferecerCancelar(
        resumo({
          fase,
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.tarefas,
          lotes: [lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente)],
        }),
      ),
    ).toBe(false);
  });
});

describe('podeConfirmarReducaoEmMassa', () => {
  it('a concluded run stopped by the mass decrease is offered', () => {
    expect(
      podeConfirmarReducaoEmMassa(
        resumo({ decisao: DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa }),
      ),
    ).toBe(true);
  });

  it('⚠️ NEAR MISS — a concluded `lotes` run is not', () => {
    expect(
      podeConfirmarReducaoEmMassa(resumo({ decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes })),
    ).toBe(false);
  });

  it('⚠️ NEAR MISS — a CANCELLED run carrying that decision is not', () => {
    expect(
      podeConfirmarReducaoEmMassa(
        resumo({
          fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
          decisao: DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa,
        }),
      ),
    ).toBe(false);
  });

  it('no run is not', () => {
    expect(podeConfirmarReducaoEmMassa(null)).toBe(false);
  });
});

describe("bloqueioDoInicioPrecoAmazon — the rail's button, disabled exactly where the old one was", () => {
  const livre = { clientePronto: true, desligada: false, ocupado: false };

  it('⚠️ NEAR MISS — a ready client, calls on, nothing in flight: no refusal', () => {
    expect(bloqueioDoInicioPrecoAmazon(livre)).toBeNull();
  });

  it.each([
    [{ ...livre, clientePronto: false }, MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON],
    [{ ...livre, desligada: true }, MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON],
    [{ ...livre, ocupado: true }, MOTIVO_INICIO_OCUPADO_PRECO_AMAZON],
  ])('each one alone refuses, with its reason (%o)', (estado, motivo) => {
    expect(bloqueioDoInicioPrecoAmazon(estado)).toBe(motivo);
  });

  it('several at once name the first: no client, then the switch, then the busy conta', () => {
    expect(
      bloqueioDoInicioPrecoAmazon({ clientePronto: false, desligada: true, ocupado: true }),
    ).toBe(MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON);
    expect(bloqueioDoInicioPrecoAmazon({ ...livre, desligada: true, ocupado: true })).toBe(
      MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON,
    );
  });

  it("the switch's reason is the card's own alert title", () => {
    expect(MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON).toBe('Atualização de preços indisponível');
  });
});

describe('the labels', () => {
  it.each([
    ['fase', faseExecucaoPrecoAmazonSchema.options, ROTULO_FASE_EXECUCAO_PRECO_AMAZON],
    ['decisao', decisaoExecucaoPrecoAmazonSchema.options, ROTULO_DECISAO_EXECUCAO_PRECO_AMAZON],
    ['estado do lote', estadoLoteResumoPrecoAmazonSchema.options, ROTULO_ESTADO_LOTE_PRECO_AMAZON],
    ['motivo', motivoFimExecucaoPrecoAmazonSchema.options, ROTULO_MOTIVO_FIM_EXECUCAO_PRECO_AMAZON],
  ] as const)(
    'every %s member has its own non-empty label, and no label is shared',
    (_nome, membros, rotulos) => {
      const textos = (membros as readonly string[]).map(
        (m) => (rotulos as Readonly<Record<string, string>>)[m],
      );
      expect(Object.keys(rotulos).sort()).toEqual([...membros].sort());
      for (const t of textos) expect(t?.trim()).not.toBe('');
      expect(new Set(textos).size).toBe(textos.length);
    },
  );

  it('a pending batch reads as waiting for Amazon, never as an end', () => {
    expect(ROTULO_ESTADO_LOTE_PRECO_AMAZON[ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente]).toBe(
      'Aguardando o resultado da Amazon',
    );
  });

  it('the decisions that send nothing say so', () => {
    const naoEnviam: readonly DecisaoExecucaoPrecoAmazon[] = [
      DECISAO_EXECUCAO_PRECO_AMAZON.dryRun,
      DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa,
    ];
    for (const d of naoEnviam) {
      expect(ROTULO_DECISAO_EXECUCAO_PRECO_AMAZON[d]).toMatch(/nada foi enviado/);
    }
  });
});

describe('lerAmostraReducaoPrecoAmazon', () => {
  it('splits `sku:before>after` into its parts', () => {
    expect(lerAmostraReducaoPrecoAmazon('SKU-AZUL-P:100>80')).toEqual({
      sku: 'SKU-AZUL-P',
      antes: 100,
      depois: 80,
    });
  });

  it('keeps a SKU that itself holds `:` and `>` whole: only the last two numbers are prices', () => {
    expect(lerAmostraReducaoPrecoAmazon('KIT:A>B:199.9>19.99')).toEqual({
      sku: 'KIT:A>B',
      antes: 199.9,
      depois: 19.99,
    });
  });

  it('reads an exponent rendering as the number it is', () => {
    expect(lerAmostraReducaoPrecoAmazon('SKU:1e+21>5')).toEqual({
      sku: 'SKU',
      antes: 1e21,
      depois: 5,
    });
  });

  it.each(['SKU-SEM-PRECO', 'SKU:100', ':100>80', 'SKU:1.2.3>4', 'SKU:100>-5'])(
    '⚠️ NEAR MISS — `%s` is not the grammar (or not a number) ⇒ null, never a made-up price',
    (entrada) => {
      expect(lerAmostraReducaoPrecoAmazon(entrada)).toBeNull();
    },
  );

  it('every entry it reads also satisfies the contract grammar', () => {
    for (const e of ['SKU-AZUL-P:100>80', 'KIT:A>B:199.9>19.99', 'SKU:1e+21>5']) {
      expect(AMOSTRA_REDUCAO_PRECO_AMAZON_REGEX.test(e)).toBe(true);
    }
  });
});

const DESLIGADA = new AmazonBackendError(
  'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração).',
  503,
  CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
);

describe("the section's own switch-off copy", () => {
  it('is recognised by its code on any status', () => {
    expect(ehChamadasDesligadasAmazon(DESLIGADA)).toBe(true);
  });

  it('⚠️ NEAR MISS — a codeless 503 is not the switch', () => {
    expect(ehChamadasDesligadasAmazon(new AmazonBackendError('x', 503, null))).toBe(false);
    expect(ehChamadasDesligadasAmazon(new AmazonRedeError())).toBe(false);
  });

  it('⭐ is NOT the conta panel\'s sentence (never "nem salvo")', () => {
    expect(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON).not.toBe(
      MENSAGENS_CODIGO_ERRO_AMAZON[CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS],
    );
    expect(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON).not.toMatch(/nem salvo/i);
    expect(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON).toMatch(/atualização de preços/);
  });

  it('the STATUS sentence (shown on mount) never claims what a click did', () => {
    expect(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON).not.toMatch(/foi iniciada|registrado/);
    expect(MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON).toMatch(/^Nenhuma atualização/);
    expect(MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON).toMatch(
      /^O cancelamento não foi registrado/,
    );
    for (const frase of [
      MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
      MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
    ]) {
      expect(frase).not.toBe(MENSAGENS_CODIGO_ERRO_AMAZON[CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS]);
      expect(frase).not.toMatch(/nem salvo/i);
    }
  });
});

describe('descreverFalhaStatusPrecoAmazon (TOTAL)', () => {
  it('the switch ⇒ the section copy, not retryable', () => {
    expect(descreverFalhaStatusPrecoAmazon(DESLIGADA)).toEqual({
      mensagem: MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON,
      repetivel: false,
    });
  });

  it('a codeless 503 ⇒ retryable status copy', () => {
    const f = descreverFalhaStatusPrecoAmazon(new AmazonBackendError('x', 503, null));
    expect(f.repetivel).toBe(true);
    expect(f.mensagem).toMatch(/HTTP 503/);
  });

  it("a conta the backend does not know ⇒ the backend's sentence, not retryable", () => {
    const f = descreverFalhaStatusPrecoAmazon(
      new AmazonBackendError(
        'Conta da Amazon não encontrada, ou inativa.',
        404,
        CODIGO_ERRO_PRECO_AMAZON.CONTA_NAO_ENCONTRADA,
      ),
    );
    expect(f).toEqual({
      mensagem: 'Conta da Amazon não encontrada, ou inativa.',
      repetivel: false,
    });
  });

  it('our deadline ⇒ its own fixed sentence; the network ⇒ its sentence; both retryable', () => {
    expect(descreverFalhaStatusPrecoAmazon(new AmazonTempoEsgotadoError())).toEqual({
      mensagem: 'O backend da Amazon não respondeu a tempo.',
      repetivel: true,
    });
    expect(descreverFalhaStatusPrecoAmazon(new AmazonRedeError())).toEqual({
      mensagem: 'Não foi possível contatar o backend da Amazon.',
      repetivel: true,
    });
  });

  it('a token failure ⇒ the session copy; anything else ⇒ a neutral sentence, not retryable', () => {
    expect(
      descreverFalhaStatusPrecoAmazon(new FirebaseError('auth/network-request-failed', 'x'))
        .mensagem,
    ).toBe(MENSAGEM_SESSAO_PRECO_AMAZON);
    expect(descreverFalhaStatusPrecoAmazon(new TypeError('x'))).toEqual({
      mensagem: 'Não foi possível consultar a atualização de preços desta conta.',
      repetivel: false,
    });
  });
});

describe('desfechoDaFalhaAoIniciarPrecoAmazon', () => {
  it('⭐ a 409 run-in-progress ATTACHES — never a failure', () => {
    expect(
      desfechoDaFalhaAoIniciarPrecoAmazon(
        new AmazonBackendError(
          'Já em andamento.',
          409,
          CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO,
          [],
          null,
          'exec-falsa',
        ),
      ),
    ).toEqual({ tipo: 'anexada' });
  });

  it('⚠️ NEAR MISS — another price code on a 409 status is a failure with its sentence', () => {
    expect(
      desfechoDaFalhaAoIniciarPrecoAmazon(
        new AmazonBackendError('Corpo inválido.', 409, CODIGO_ERRO_PRECO_AMAZON.CORPO_INVALIDO),
      ),
    ).toEqual({ tipo: 'falha', mensagem: 'Corpo inválido.' });
  });

  it('503 `enfileiramento-incerto` ⇒ its own copy', () => {
    expect(
      desfechoDaFalhaAoIniciarPrecoAmazon(
        new AmazonBackendError(
          'x',
          503,
          CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
          [],
          'enfileiramento-incerto',
          'exec-falsa',
        ),
      ),
    ).toEqual({ tipo: 'falha', mensagem: MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON });
  });

  it('⚠️ NEAR MISS — 503 `fila-desligada` ⇒ a DIFFERENT copy (nothing was claimed)', () => {
    expect(
      desfechoDaFalhaAoIniciarPrecoAmazon(
        new AmazonBackendError(
          'x',
          503,
          CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
          [],
          'fila-desligada',
        ),
      ),
    ).toEqual({ tipo: 'falha', mensagem: MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON });
    expect(MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON).not.toBe(
      MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON,
    );
  });

  it("an unknown `motivo` ⇒ the backend's own sentence", () => {
    expect(
      desfechoDaFalhaAoIniciarPrecoAmazon(
        new AmazonBackendError(
          'Fila cheia.',
          503,
          CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
          [],
          'fila-nova',
        ),
      ),
    ).toEqual({ tipo: 'falha', mensagem: 'Fila cheia.' });
  });

  it("the switch ⇒ the START's own copy, never the conta panel's", () => {
    expect(desfechoDaFalhaAoIniciarPrecoAmazon(DESLIGADA)).toEqual({
      tipo: 'falha',
      mensagem: MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
    });
  });

  it('a verifyCaller family ⇒ the session copy; a codeless answer ⇒ the status copy', () => {
    const sessao = desfechoDaFalhaAoIniciarPrecoAmazon(
      new AmazonBackendError('x', 401, 'auth/id-token-expired'),
    );
    expect(sessao.tipo === 'falha' && sessao.mensagem).toMatch(/não aceitou sua sessão/);
    const http = desfechoDaFalhaAoIniciarPrecoAmazon(new AmazonBackendError('x', 403, null));
    expect(http.tipo === 'falha' && http.mensagem).toMatch(/permissão/);
  });

  it('an unreadable 2xx is narrowed BEFORE its parent and says to check the status', () => {
    const r = desfechoDaFalhaAoIniciarPrecoAmazon(
      new AmazonRespostaInvalidaError('O backend respondeu sem um corpo JSON.', 202, []),
    );
    expect(r).toEqual({
      tipo: 'falha',
      mensagem: 'O backend respondeu sem um corpo JSON. Confira a situação da atualização abaixo.',
    });
  });

  it('our deadline is narrowed BEFORE the network: the run may have been claimed', () => {
    expect(desfechoDaFalhaAoIniciarPrecoAmazon(new AmazonTempoEsgotadoError())).toEqual({
      tipo: 'falha',
      mensagem: MENSAGEM_INICIO_TEMPO_ESGOTADO_PRECO_AMAZON,
    });
    expect(desfechoDaFalhaAoIniciarPrecoAmazon(new AmazonRedeError())).toEqual({
      tipo: 'falha',
      mensagem:
        'Falha de rede ao contatar o backend da Amazon. Confira a situação da atualização abaixo.',
    });
  });

  it('a token failure ⇒ the session copy', () => {
    expect(
      desfechoDaFalhaAoIniciarPrecoAmazon(new FirebaseError('auth/network-request-failed', 'x')),
    ).toEqual({ tipo: 'falha', mensagem: MENSAGEM_SESSAO_PRECO_AMAZON });
  });
});

describe('descreverFalhaCancelamentoPrecoAmazon', () => {
  it("a conta with no run ⇒ the backend's own sentence", () => {
    expect(
      descreverFalhaCancelamentoPrecoAmazon(
        new AmazonBackendError(
          'Nenhuma atualização de preços encontrada para esta conta.',
          404,
          CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA,
        ),
      ),
    ).toBe('Nenhuma atualização de preços encontrada para esta conta.');
  });

  it('our deadline ⇒ "may have been recorded", narrowed before the network', () => {
    expect(descreverFalhaCancelamentoPrecoAmazon(new AmazonTempoEsgotadoError())).toBe(
      MENSAGEM_CANCELAMENTO_TEMPO_ESGOTADO_PRECO_AMAZON,
    );
    expect(descreverFalhaCancelamentoPrecoAmazon(new AmazonRedeError())).toBe(
      'Falha de rede ao contatar o backend da Amazon.',
    );
  });

  it("the switch ⇒ the CANCEL's own copy, never the start's", () => {
    expect(descreverFalhaCancelamentoPrecoAmazon(DESLIGADA)).toBe(
      MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
    );
    expect(MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON).not.toBe(
      MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON,
    );
  });

  it('⭐ an unreadable 2xx is narrowed BEFORE its parent: the cancel may have been recorded', () => {
    expect(
      descreverFalhaCancelamentoPrecoAmazon(
        new AmazonRespostaInvalidaError('O backend respondeu sem um corpo JSON.', 200, []),
      ),
    ).toBe('O backend respondeu sem um corpo JSON. Confira a situação da atualização abaixo.');
  });

  it('⚠️ NEAR MISS — a codeless 403 is the status copy, with no "confira a situação"', () => {
    const texto = descreverFalhaCancelamentoPrecoAmazon(new AmazonBackendError('x', 403, null));
    expect(texto).toMatch(/permissão/);
    expect(texto).not.toMatch(/Confira a situação/);
  });

  it('a token failure ⇒ the session copy', () => {
    expect(
      descreverFalhaCancelamentoPrecoAmazon(new FirebaseError('auth/network-request-failed', 'x')),
    ).toBe(MENSAGEM_SESSAO_PRECO_AMAZON);
  });
});

describe('avisoDoCancelamentoPrecoAmazon — the answer read against the run on the card', () => {
  const MOSTRADA = 'exec-falsa';

  it('`cancelada`, the run on the card ⇒ cancelled', () => {
    expect(
      avisoDoCancelamentoPrecoAmazon(
        { execucaoId: MOSTRADA, fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada },
        MOSTRADA,
      ),
    ).toEqual({ cor: 'green', texto: AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON });
  });

  it('⭐ NEAR MISS — `cancelada`, ANOTHER run ⇒ says the cancelled run is not the one on screen', () => {
    expect(
      avisoDoCancelamentoPrecoAmazon(
        { execucaoId: 'exec-outra', fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada },
        MOSTRADA,
      ),
    ).toEqual({ cor: 'yellow', texto: AVISO_CANCELADA_OUTRA_EXECUCAO_PRECO_AMAZON });
  });

  it.each([FASE_EXECUCAO_PRECO_AMAZON.paginando, FASE_EXECUCAO_PRECO_AMAZON.decidindo])(
    '⭐ a LIVE phase (%s) of another run ⇒ nothing cancelled, never "já tinha terminado"',
    (fase) => {
      const aviso = avisoDoCancelamentoPrecoAmazon({ execucaoId: 'exec-outra', fase }, MOSTRADA);
      expect(aviso).toEqual({ cor: 'yellow', texto: AVISO_OUTRA_EXECUCAO_EM_CURSO_PRECO_AMAZON });
      expect(aviso.texto).not.toBe(AVISO_NADA_A_INTERROMPER_PRECO_AMAZON);
    },
  );

  it('a live phase of the SAME run ⇒ nothing cancelled, never "another run"', () => {
    expect(
      avisoDoCancelamentoPrecoAmazon(
        { execucaoId: MOSTRADA, fase: FASE_EXECUCAO_PRECO_AMAZON.paginando },
        MOSTRADA,
      ),
    ).toEqual({ cor: 'yellow', texto: AVISO_CANCELAMENTO_SEM_EFEITO_PRECO_AMAZON });
  });

  it.each([
    FASE_EXECUCAO_PRECO_AMAZON.concluida,
    FASE_EXECUCAO_PRECO_AMAZON.truncada,
    FASE_EXECUCAO_PRECO_AMAZON.falhou,
  ])('an ended phase (%s) ⇒ there was nothing left to stop', (fase) => {
    expect(avisoDoCancelamentoPrecoAmazon({ execucaoId: MOSTRADA, fase }, MOSTRADA)).toEqual({
      cor: 'blue',
      texto: AVISO_NADA_A_INTERROMPER_PRECO_AMAZON,
    });
  });

  it('no run on the card ⇒ never "another run"', () => {
    expect(
      avisoDoCancelamentoPrecoAmazon(
        { execucaoId: 'exec-outra', fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada },
        null,
      ),
    ).toEqual({ cor: 'green', texto: AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON });
  });
});

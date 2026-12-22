import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import {
  MelhorEnvioHttpError,
  MelhorEnvioReauthRequiredError,
  type Order,
} from '@delfrance/integrations-freight-br';

import { MelhorEnvioContaNotConfiguredError } from './melhorEnvioErrors';
import {
  MelhorEnvioRemoteStateUnavailableError,
  processMelhorEnvioNotification,
  type MelhorEnvioProcessDeps,
  type MelhorEnvioProcessOutcome,
  type PedidoMatch,
} from './notificacao';
import {
  ESTADOS_FRETE_RASTREAVEIS,
  LIMITE_CANDIDATOS,
  LOTE_RASTREIO,
  decidirRastreio,
  rastrearEtiquetasPendentes,
  type CandidatoRastreio,
  type RastreioPeriodicoDeps,
} from './rastreioPeriodico';

const db = { __fake: 'db' } as unknown as Firestore;

function candidato(over: Partial<CandidatoRastreio> = {}): CandidatoRastreio {
  return {
    pedidoId: 'pedido-1',
    labelId: 'label-1',
    estado: 'aguardandoPostagem',
    codRastreio: null,
    intFreteId: 'int-me',
    ...over,
  };
}

function applied(pedidoId: string, estado: string): MelhorEnvioProcessOutcome {
  return {
    kind: 'applied',
    detail: 'estado-atualizado',
    pedidoId,
    estado,
    providerStatusEfetivo: 'posted',
  };
}

function deps(over: Partial<RastreioPeriodicoDeps> = {}): RastreioPeriodicoDeps {
  return {
    listarCandidatos: vi.fn(async () => []),
    consultarRastreio: vi.fn(async () => ({})),
    aplicar: vi.fn(async () => applied('pedido-1', 'postado')),
    ...over,
  };
}

function failedPrecondition(): Error {
  return Object.assign(new Error('stale'), { code: 9 });
}

describe('ESTADOS_FRETE_RASTREAVEIS', () => {
  it('keeps the legacy estadosVerificarRastreio list and no terminal or pre-label state', () => {
    expect([...ESTADOS_FRETE_RASTREAVEIS].sort()).toEqual(
      [
        'postado',
        'recebidoPelaTransportadora',
        'aCaminho',
        'tentandoRealizarEntrega',
        'falhaNaEntrega',
        'enderecoNaoEncontrado',
        'objetoExtraviado',
        'aCaminhoDoRemetente',
        'aguardandoPostagem',
        'checkFinalizado',
        'empacotado',
        'suspenso',
      ].sort(),
    );
    for (const fora of ['entregue', 'cancelado', 'devolvido', 'despachoAutorizado']) {
      expect(ESTADOS_FRETE_RASTREAVEIS).not.toContain(fora);
    }
  });

  it('stays within the 30-value limit of a Firestore `in` filter', () => {
    expect(ESTADOS_FRETE_RASTREAVEIS.length).toBeLessThanOrEqual(30);
  });
});

describe('decidirRastreio', () => {
  it('applies a posted label still stored as aguardandoPostagem', () => {
    expect(decidirRastreio(candidato(), { status: 'posted', tracking: 'AB123BR' })).toEqual({
      acao: 'aplicar',
      providerStatus: 'posted',
      tracking: 'AB123BR',
    });
  });

  it('applies a delivered label stored as postado', () => {
    expect(
      decidirRastreio(candidato({ estado: 'postado', codRastreio: 'AB123BR' }), {
        status: 'delivered',
        tracking: 'AB123BR',
      }),
    ).toMatchObject({ acao: 'aplicar', providerStatus: 'delivered' });
  });

  it('treats received and posted as the same freight state (the shared fold)', () => {
    const stored = candidato({ estado: 'postado', codRastreio: 'AB123BR' });
    expect(decidirRastreio(stored, { status: 'received', tracking: 'AB123BR' })).toEqual({
      acao: 'ignorar',
      motivo: 'sem-alteracao',
    });
  });

  it('near-miss: the same state with a NEW tracking code is still a change', () => {
    const stored = candidato({ estado: 'postado', codRastreio: 'AB123BR' });
    expect(decidirRastreio(stored, { status: 'posted', tracking: 'AB124BR' })).toMatchObject({
      acao: 'aplicar',
    });
  });

  it('never treats a missing tracking code as a change that erases the stored one', () => {
    const stored = candidato({ estado: 'postado', codRastreio: 'AB123BR' });
    expect(decidirRastreio(stored, { status: 'posted', tracking: null })).toEqual({
      acao: 'ignorar',
      motivo: 'sem-alteracao',
    });
    expect(decidirRastreio(stored, { status: 'posted', tracking: '' })).toEqual({
      acao: 'ignorar',
      motivo: 'sem-alteracao',
    });
  });

  it('skips a label not posted yet (released, pending) as nao-postada', () => {
    for (const status of ['released', 'pending']) {
      expect(decidirRastreio(candidato(), { status })).toEqual({
        acao: 'ignorar',
        motivo: 'nao-postada',
      });
    }
  });

  it('keeps sem-status-mapeado for a status it does not know, near-misses included', () => {
    for (const status of ['generated', 'Released', 'pending ', 'expired', null, '']) {
      expect(decidirRastreio(candidato(), { status })).toEqual({
        acao: 'ignorar',
        motivo: 'sem-status-mapeado',
      });
    }
  });

  it('skips a label absent from the answer, and an entry that is not an object', () => {
    expect(decidirRastreio(candidato(), undefined)).toEqual({ acao: 'ignorar', motivo: 'ausente' });
    expect(decidirRastreio(candidato(), 'posted')).toEqual({
      acao: 'ignorar',
      motivo: 'resposta-invalida',
    });
    expect(decidirRastreio(candidato(), { status: 7 })).toEqual({
      acao: 'ignorar',
      motivo: 'resposta-invalida',
    });
  });

  it('never moves a terminal state, even when the listing raced a delivery', () => {
    expect(
      decidirRastreio(candidato({ estado: 'entregue' }), { status: 'posted', tracking: 'X' }),
    ).toEqual({ acao: 'ignorar', motivo: 'estado-terminal' });
  });
});

describe('rastrearEtiquetasPendentes', () => {
  it('asks for the listing bounded by LIMITE_CANDIDATOS and flags a full page', async () => {
    const lista = Array.from({ length: LIMITE_CANDIDATOS }, (_, i) =>
      candidato({ pedidoId: `p-${i}`, labelId: `l-${i}` }),
    );
    const d = deps({ listarCandidatos: vi.fn(async () => lista) });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(d.listarCandidatos).toHaveBeenCalledWith(db, LIMITE_CANDIDATOS);
    expect(result.limiteAtingido).toBe(true);
    expect(result.candidatos).toBe(LIMITE_CANDIDATOS);
  });

  it('applies only the changed labels, through the webhook payload shape', async () => {
    const d = deps({
      listarCandidatos: vi.fn(async () => [
        candidato({ pedidoId: 'p-1', labelId: 'l-1' }),
        candidato({ pedidoId: 'p-2', labelId: 'l-2', estado: 'postado', codRastreio: 'T2' }),
        candidato({ pedidoId: 'p-3', labelId: 'l-3' }),
      ]),
      consultarRastreio: vi.fn(async () => ({
        'l-1': { status: 'posted', tracking: 'T1' },
        'l-2': { status: 'posted', tracking: 'T2' },
        'l-3': { status: 'released', tracking: null },
      })),
      aplicar: vi.fn(async () => applied('p-1', 'postado')),
    });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(d.consultarRastreio).toHaveBeenCalledTimes(1);
    expect(d.consultarRastreio).toHaveBeenCalledWith(db, 'int-me', ['l-1', 'l-2', 'l-3']);
    expect(d.aplicar).toHaveBeenCalledTimes(1);
    expect(d.aplicar).toHaveBeenCalledWith(db, {
      labelId: 'l-1',
      event: null,
      providerStatus: 'posted',
      tracking: 'T1',
    });
    expect(result.consultados).toBe(3);
    expect(result.aplicados).toEqual([
      { pedidoId: 'p-1', labelId: 'l-1', de: 'aguardandoPostagem', para: 'postado' },
    ]);
    expect(result.contagem).toEqual({
      'applied:estado-atualizado': 1,
      'sem-alteracao': 1,
      'nao-postada': 1,
    });
  });

  it('groups by integration and splits each group into LOTE_RASTREIO batches', async () => {
    const lista = [
      ...Array.from({ length: LOTE_RASTREIO + 1 }, (_, i) =>
        candidato({ pedidoId: `a-${i}`, labelId: `la-${i}`, intFreteId: 'int-a' }),
      ),
      candidato({ pedidoId: 'b-0', labelId: 'lb-0', intFreteId: 'int-b' }),
    ];
    const d = deps({ listarCandidatos: vi.fn(async () => lista) });

    const result = await rastrearEtiquetasPendentes(db, d);

    const chamadas = vi.mocked(d.consultarRastreio).mock.calls;
    expect(chamadas.map(([, id, labels]) => [id, labels.length])).toEqual([
      ['int-a', LOTE_RASTREIO],
      ['int-a', 1],
      ['int-b', 1],
    ]);
    expect(result.consultados).toBe(LOTE_RASTREIO + 2);
    expect(result.contagem).toEqual({ ausente: LOTE_RASTREIO + 2 });
  });

  it('skips a repeated label and a pedido with no int_frete reference', async () => {
    const d = deps({
      listarCandidatos: vi.fn(async () => [
        candidato({ pedidoId: 'p-1', labelId: 'l-1' }),
        candidato({ pedidoId: 'p-copia', labelId: 'l-1' }),
        candidato({ pedidoId: 'p-2', labelId: 'l-2', intFreteId: null }),
      ]),
    });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(d.consultarRastreio).toHaveBeenCalledWith(db, 'int-me', ['l-1']);
    expect(result.contagem).toMatchObject({
      'label-repetida': 1,
      'integracao-ausente-ou-invalida': 1,
    });
  });

  it('skips every label of an integration that is not Melhor Envio, without a failure', async () => {
    const lista = Array.from({ length: LOTE_RASTREIO + 5 }, (_, i) =>
      candidato({ pedidoId: `p-${i}`, labelId: `l-${i}`, intFreteId: 'int-li' }),
    );
    const d = deps({
      listarCandidatos: vi.fn(async () => lista),
      consultarRastreio: vi.fn(async () => {
        throw new MelhorEnvioContaNotConfiguredError(
          'Integração int-li não é do tipo Melhor Envio.',
        );
      }),
    });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(d.consultarRastreio).toHaveBeenCalledTimes(1);
    expect(d.aplicar).not.toHaveBeenCalled();
    expect(result.falhas).toEqual([]);
    expect(result.contagem).toEqual({ 'integracao-nao-melhor-envio': LOTE_RASTREIO + 5 });
  });

  it('reports an account that must reconnect and moves on to the next integration', async () => {
    const d = deps({
      listarCandidatos: vi.fn(async () => [
        candidato({ pedidoId: 'p-1', labelId: 'l-1', intFreteId: 'int-a' }),
        candidato({ pedidoId: 'p-2', labelId: 'l-2', intFreteId: 'int-b' }),
      ]),
      consultarRastreio: vi.fn(async (_db, intFreteId: string) => {
        if (intFreteId === 'int-a')
          throw new MelhorEnvioReauthRequiredError('refresh_failed', 'reconectar');
        return { 'l-2': { status: 'posted', tracking: 'T2' } };
      }),
    });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(result.falhas).toEqual([
      { intFreteId: 'int-a', motivo: 'oauth-reconectar', mensagem: 'reconectar' },
    ]);
    expect(d.aplicar).toHaveBeenCalledTimes(1);
    expect(result.contagem['oauth-reconectar']).toBe(1);
  });

  it('counts a failed batch and still runs the next batch of the same integration', async () => {
    const lista = Array.from({ length: LOTE_RASTREIO + 1 }, (_, i) =>
      candidato({ pedidoId: `p-${i}`, labelId: `l-${i}` }),
    );
    let chamada = 0;
    const d = deps({
      listarCandidatos: vi.fn(async () => lista),
      consultarRastreio: vi.fn(async () => {
        chamada += 1;
        if (chamada === 1) throw new MelhorEnvioHttpError('bad gateway', 502, null, 'tracking');
        return { [`l-${LOTE_RASTREIO}`]: { status: 'posted', tracking: 'T' } };
      }),
    });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(d.consultarRastreio).toHaveBeenCalledTimes(2);
    expect(result.falhas).toHaveLength(1);
    expect(result.falhas[0]).toMatchObject({ intFreteId: 'int-me', motivo: 'erro-consulta' });
    expect(result.contagem['erro-consulta']).toBe(LOTE_RASTREIO);
    expect(d.aplicar).toHaveBeenCalledTimes(1);
  });

  it('treats an answer that is not a map as a failure, and an empty array as no entries', async () => {
    const lista = [candidato()];
    const naoMapa = await rastrearEtiquetasPendentes(
      db,
      deps({
        listarCandidatos: vi.fn(async () => lista),
        consultarRastreio: vi.fn(async () => 'x'),
      }),
    );
    expect(naoMapa.falhas[0]?.motivo).toBe('resposta-invalida');

    const vazio = await rastrearEtiquetasPendentes(
      db,
      deps({
        listarCandidatos: vi.fn(async () => lista),
        consultarRastreio: vi.fn(async () => []),
      }),
    );
    expect(vazio.falhas).toEqual([]);
    expect(vazio.contagem).toEqual({ ausente: 1 });

    const listaNaoVazia = await rastrearEtiquetasPendentes(
      db,
      deps({
        listarCandidatos: vi.fn(async () => lista),
        consultarRastreio: vi.fn(async () => [{ status: 'posted' }]),
      }),
    );
    expect(listaNaoVazia.falhas[0]?.motivo).toBe('resposta-invalida');
  });

  it('leaves a lost precondition or a not-yet-actionable label to the next tick', async () => {
    const d = deps({
      listarCandidatos: vi.fn(async () => [
        candidato({ pedidoId: 'p-1', labelId: 'l-1' }),
        candidato({ pedidoId: 'p-2', labelId: 'l-2' }),
        candidato({ pedidoId: 'p-3', labelId: 'l-3' }),
      ]),
      consultarRastreio: vi.fn(async () => ({
        'l-1': { status: 'posted' },
        'l-2': { status: 'posted' },
        'l-3': { status: 'posted' },
      })),
      aplicar: vi.fn(async (_db, payload) => {
        if (payload.labelId === 'l-1') throw failedPrecondition();
        if (payload.labelId === 'l-2') throw new MelhorEnvioRemoteStateUnavailableError('pending');
        return applied('p-3', 'postado');
      }),
    });

    const result = await rastrearEtiquetasPendentes(db, d);

    expect(d.aplicar).toHaveBeenCalledTimes(3);
    expect(result.contagem).toEqual({
      conflito: 1,
      'estado-remoto-indisponivel': 1,
      'applied:estado-atualizado': 1,
    });
  });

  it('rethrows an unexpected failure from the listing, the batch or the write', async () => {
    const boom = new TypeError('boom');
    await expect(
      rastrearEtiquetasPendentes(
        db,
        deps({ listarCandidatos: vi.fn(async () => Promise.reject(boom)) }),
      ),
    ).rejects.toBe(boom);
    await expect(
      rastrearEtiquetasPendentes(
        db,
        deps({
          listarCandidatos: vi.fn(async () => [candidato()]),
          consultarRastreio: vi.fn(async () => Promise.reject(boom)),
        }),
      ),
    ).rejects.toBe(boom);
    await expect(
      rastrearEtiquetasPendentes(
        db,
        deps({
          listarCandidatos: vi.fn(async () => [candidato()]),
          consultarRastreio: vi.fn(async () => ({ 'label-1': { status: 'posted' } })),
          aplicar: vi.fn(async () => Promise.reject(boom)),
        }),
      ),
    ).rejects.toBe(boom);
  });
});

describe('rastrearEtiquetasPendentes through the real webhook write path', () => {
  /**
   * The case that motivated the port: labels bought and posted BEFORE the
   * webhook was registered, so Melhor Envio never sent their `posted` event.
   */
  it('moves a label posted before the webhook existed to postado, with its tracking code', async () => {
    const pedidos = new Map<string, PedidoMatch>([
      [
        'label-antes-do-webhook',
        {
          id: 'pedido-antes',
          updateTime: Timestamp.fromMillis(1_000),
          data: {
            freteInicial: {
              estado: 'aguardandoPostagem',
              codRastreio: null,
              printLabelId: 'label-antes-do-webhook',
              integracaoFreteOuterRef: 'documents/int_frete/int-me',
            },
          },
        },
      ],
    ]);
    const updatePedido = vi.fn<MelhorEnvioProcessDeps['updatePedido']>(async () => {});
    const processDeps: MelhorEnvioProcessDeps = {
      findPedidoByLabel: vi.fn(async (_db, labelId) => pedidos.get(labelId) ?? null),
      loadCurrentLabel: vi.fn(
        async (): Promise<Order> => ({
          id: 'label-antes-do-webhook',
          status: 'posted',
          tracking: 'AA000000001BR',
        }),
      ),
      updatePedido,
    };

    const result = await rastrearEtiquetasPendentes(db, {
      listarCandidatos: vi.fn(async () => [
        candidato({ pedidoId: 'pedido-antes', labelId: 'label-antes-do-webhook' }),
      ]),
      consultarRastreio: vi.fn(async () => ({
        'label-antes-do-webhook': { status: 'posted', tracking: 'AA000000001BR' },
      })),
      aplicar: (database, payload) =>
        processMelhorEnvioNotification(database, payload, processDeps),
    });

    expect(updatePedido).toHaveBeenCalledTimes(1);
    expect(updatePedido).toHaveBeenCalledWith(db, pedidos.get('label-antes-do-webhook'), {
      'freteInicial.estado': 'postado',
      'freteInicial.codRastreio': 'AA000000001BR',
    });
    expect(result.aplicados).toEqual([
      {
        pedidoId: 'pedido-antes',
        labelId: 'label-antes-do-webhook',
        de: 'aguardandoPostagem',
        para: 'postado',
      },
    ]);
    expect(result.contagem).toEqual({ 'applied:estado-e-rastreio-atualizados': 1 });
  });
});

/**
 * The expired-link check's queue (2026-12-17). The tasks emulator ignores
 * `scheduleTime` (firebase-tools#8254), so the schedule is pinned HERE, against
 * the SDK seam: the instant handed to `enqueue`, its clamp, the task id, and how
 * an already-existing task and the valves read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseAppError } from 'firebase-admin/app';
import { FirebaseFunctionsError } from 'firebase-admin/functions';
import type { Firestore } from 'firebase-admin/firestore';
import { MissingRegionError } from '@delfrance/core/region';

const h = vi.hoisted(() => ({
  enqueue: vi.fn(async (_payload: unknown, _opts?: unknown) => {}),
  taskQueue: vi.fn(),
  liberar: vi.fn(),
}));

vi.mock('firebase-admin/functions', async (importActual) => {
  const actual = await importActual<typeof import('firebase-admin/functions')>();
  return { ...actual, getFunctions: () => ({ taskQueue: h.taskQueue }) };
});
vi.mock('../firebase/admin', () => ({ getAdminApp: () => ({ __app: true }) }));
vi.mock('./links/linkStore', () => ({ liberarPedidoComLinksExpirados: h.liberar }));

const {
  AGENDAMENTO_MAXIMO_MS,
  MERCADO_PAGO_LINK_EXPIRADO_QUEUE,
  createAgendadorLinkExpirado,
  ehFalhaDeAgendamento,
  idTarefaLinkExpirado,
  instanteDeAgendamento,
  modoLinkExpirado,
  processarVerificacaoLinkExpirado,
} = await import('./linkExpiradoTasks');

const AGORA = Date.UTC(2026, 11, 17, 12, 0, 0);
const DIA = 86_400_000;
const db = {} as Firestore;

function jaExiste(): FirebaseFunctionsError {
  return new FirebaseFunctionsError({
    code: 'task-already-exists',
    message: 'A task with ID x already exists',
    httpResponse: { status: 409, headers: {}, data: { error: { status: 'ALREADY_EXISTS' } } },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.taskQueue.mockReturnValue({ enqueue: h.enqueue });
  vi.stubEnv('MERCADO_PAGO_TASKS_DISABLED', '');
  vi.stubEnv('MERCADO_PAGO_TASKS_REGION', 'southamerica-east1');
  vi.stubEnv('MERCADO_PAGO_LINK_EXPIRADO_MODO', 'ativo');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the schedule', () => {
  it('never schedules past Cloud Tasks’ 30-day limit', () => {
    expect(AGENDAMENTO_MAXIMO_MS).toBeLessThan(30 * DIA);
    // The worst a link can ask for: 29 days + the rest of today + the 5-min grace.
    expect(instanteDeAgendamento(AGORA + 30 * DIA + 5 * 60_000, AGORA)).toBe(
      AGORA + AGENDAMENTO_MAXIMO_MS,
    );
  });

  it('keeps an instant inside the limit exactly, one ms past it is clamped', () => {
    const limite = AGORA + AGENDAMENTO_MAXIMO_MS;
    expect(instanteDeAgendamento(limite, AGORA)).toBe(limite);
    expect(instanteDeAgendamento(limite + 1, AGORA)).toBe(limite);
    expect(instanteDeAgendamento(AGORA + 3 * DIA, AGORA)).toBe(AGORA + 3 * DIA);
  });

  it('names one task per pedido and batch, in Cloud Tasks’ id alphabet', () => {
    expect(idTarefaLinkExpirado('LGSYqKNCdcl9MhhWFt0A', 'LINK0000000000000001')).toBe(
      'linkexp-LGSYqKNCdcl9MhhWFt0A-LINK0000000000000001',
    );
    expect(idTarefaLinkExpirado('a/b', 'c.d')).toBe('linkexp-a_b-c_d');
    expect(idTarefaLinkExpirado('p', 'g1')).not.toBe(idTarefaLinkExpirado('p', 'g2'));
  });
});

describe('createAgendadorLinkExpirado', () => {
  const payload = { pedidoId: 'ped1', verificarEmMs: AGORA + 3 * DIA };

  it('enqueues onto the region-qualified queue, at the check instant, NAMED', async () => {
    const r = await createAgendadorLinkExpirado().agendar(payload, {
      agoraMs: AGORA,
      id: 'linkexp-ped1-g1',
    });
    expect(r).toBe('agendado');
    expect(h.taskQueue).toHaveBeenCalledWith(
      `locations/southamerica-east1/functions/${MERCADO_PAGO_LINK_EXPIRADO_QUEUE}`,
    );
    expect(h.enqueue).toHaveBeenCalledWith(payload, {
      scheduleTime: new Date(AGORA + 3 * DIA),
      id: 'linkexp-ped1-g1',
    });
  });

  it('enqueues UNNAMED when asked (the handler’s re-enqueue), with no id key at all', async () => {
    await createAgendadorLinkExpirado().agendar(payload, { agoraMs: AGORA, id: null });
    expect(h.enqueue.mock.calls[0]![1]).toEqual({ scheduleTime: new Date(AGORA + 3 * DIA) });
  });

  it('answers ja-agendado when a NAMED task already exists', async () => {
    h.enqueue.mockRejectedValueOnce(jaExiste());
    await expect(
      createAgendadorLinkExpirado().agendar(payload, { agoraMs: AGORA, id: 'linkexp-ped1-g1' }),
    ).resolves.toBe('ja-agendado');
  });

  it('near-miss: the same 409 on an UNNAMED enqueue is rethrown, never read as scheduled', async () => {
    const erro = jaExiste();
    h.enqueue.mockRejectedValueOnce(erro);
    await expect(
      createAgendadorLinkExpirado().agendar(payload, { agoraMs: AGORA, id: null }),
    ).rejects.toBe(erro);
  });

  it('rethrows any other refusal', async () => {
    const erro = new FirebaseFunctionsError({ code: 'permission-denied', message: 'no' });
    h.enqueue.mockRejectedValueOnce(erro);
    await expect(
      createAgendadorLinkExpirado().agendar(payload, { agoraMs: AGORA, id: 'x' }),
    ).rejects.toBe(erro);
  });

  it('schedules nothing under MERCADO_PAGO_TASKS_DISABLED=1', async () => {
    vi.stubEnv('MERCADO_PAGO_TASKS_DISABLED', '1');
    await expect(
      createAgendadorLinkExpirado().agendar(payload, { agoraMs: AGORA, id: 'x' }),
    ).resolves.toBe('desligado');
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('REFUSES with no region configured (no default region)', async () => {
    vi.stubEnv('MERCADO_PAGO_TASKS_REGION', undefined);
    vi.stubEnv('FUNCTIONS_REGION', undefined);
    await expect(
      createAgendadorLinkExpirado().agendar(payload, { agoraMs: AGORA, id: 'x' }),
    ).rejects.toBeInstanceOf(MissingRegionError);
  });
});

describe('ehFalhaDeAgendamento', () => {
  it('names the transport’s failures and nothing else', () => {
    expect(ehFalhaDeAgendamento(jaExiste())).toBe(true);
    expect(ehFalhaDeAgendamento(new MissingRegionError('no region', ['X']))).toBe(true);
    expect(
      ehFalhaDeAgendamento(new FirebaseAppError({ code: 'app/x', message: 'x' }) as unknown),
    ).toBe(true);
    expect(ehFalhaDeAgendamento(new TypeError('bug'))).toBe(false);
    expect(ehFalhaDeAgendamento(new Error('plain'))).toBe(false);
  });
});

describe('modoLinkExpirado', () => {
  it.each([
    ['ativo', 'ativo'],
    ['simulacao', 'simulacao'],
    ['desligado', 'desligado'],
    [undefined, 'desligado'],
    ['', 'desligado'],
    [' ativo', 'desligado'],
    ['ATIVO', 'desligado'],
    ['1', 'desligado'],
  ] as const)('%j reads as %s', (bruto, esperado) => {
    vi.stubEnv('MERCADO_PAGO_LINK_EXPIRADO_MODO', bruto);
    expect(modoLinkExpirado()).toBe(esperado);
  });
});

describe('processarVerificacaoLinkExpirado', () => {
  const agendar = vi.fn(async () => 'agendado' as const);
  const deps = (agoraMs = AGORA) => ({ agoraMs, agendador: { agendar } });

  it('runs the release in the valve’s mode once the check instant has come', async () => {
    h.liberar.mockResolvedValue({ kind: 'liberado', simulacao: false });
    const r = await processarVerificacaoLinkExpirado(
      db,
      { pedidoId: 'ped1', verificarEmMs: AGORA },
      deps(),
    );
    expect(r).toEqual({ kind: 'liberado', simulacao: false });
    expect(h.liberar).toHaveBeenCalledWith(db, { pedidoId: 'ped1', agoraMs: AGORA, modo: 'ativo' });
    expect(agendar).not.toHaveBeenCalled();
  });

  it('passes simulacao through', async () => {
    vi.stubEnv('MERCADO_PAGO_LINK_EXPIRADO_MODO', 'simulacao');
    h.liberar.mockResolvedValue({ kind: 'liberado', simulacao: true });
    await processarVerificacaoLinkExpirado(db, { pedidoId: 'ped1', verificarEmMs: AGORA }, deps());
    expect(h.liberar.mock.calls[0]![1]).toMatchObject({ modo: 'simulacao' });
  });

  it('reads nothing with the valve off', async () => {
    vi.stubEnv('MERCADO_PAGO_LINK_EXPIRADO_MODO', undefined);
    const r = await processarVerificacaoLinkExpirado(
      db,
      { pedidoId: 'ped1', verificarEmMs: AGORA },
      deps(),
    );
    expect(r).toEqual({ kind: 'desligado' });
    expect(h.liberar).not.toHaveBeenCalled();
  });

  it('re-enqueues, UNNAMED, a task that fired early (the 30-day clamp); one ms early still counts', async () => {
    const payload = { pedidoId: 'ped1', verificarEmMs: AGORA + 1 };
    const r = await processarVerificacaoLinkExpirado(db, payload, deps());
    expect(r).toEqual({ kind: 'reagendado', verificarEmMs: AGORA + 1 });
    expect(agendar).toHaveBeenCalledWith(payload, { agoraMs: AGORA, id: null });
    expect(h.liberar).not.toHaveBeenCalled();
  });

  it('drops a payload it cannot read, before the valve', async () => {
    for (const dados of [null, {}, { pedidoId: '', verificarEmMs: AGORA }, { pedidoId: 'p' }]) {
      expect(await processarVerificacaoLinkExpirado(db, dados, deps())).toEqual({
        kind: 'payloadInvalido',
      });
    }
    expect(h.liberar).not.toHaveBeenCalled();
  });

  it('lets a Firestore failure THROW, so Cloud Tasks retries', async () => {
    const queda = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    h.liberar.mockRejectedValue(queda);
    await expect(
      processarVerificacaoLinkExpirado(db, { pedidoId: 'ped1', verificarEmMs: AGORA }, deps()),
    ).rejects.toBe(queda);
  });
});

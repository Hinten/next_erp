import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';

const originalFunctionsRegion = process.env.FUNCTIONS_REGION;
process.env.FUNCTIONS_REGION = 'us-central1';

const sweeps = vi.hoisted(() => ({
  hot: vi.fn(async () => ({ processed: 1, outcomes: { done: 1 }, errors: [] })),
  deferred: vi.fn(async () => ({
    processed: 2,
    outcomes: { deferred: 2 },
    errors: [{ docId: 'row-1', message: 'still blocked' }],
  })),
}));

vi.mock('../../lib/freight/notificacao', () => ({
  MELHOR_ENVIO_NOTIFICATION_QUEUE: 'processMelhorEnvioNotification',
  reprocessNotifications: sweeps.hot,
  reprocessDeferredNotifications: sweeps.deferred,
}));
const poll = vi.hoisted(() => ({
  run: vi.fn(async () => ({
    candidatos: 3,
    consultados: 3,
    limiteAtingido: false,
    contagem: { 'applied:estado-atualizado': 1, 'sem-alteracao': 2 } as Record<string, number>,
    aplicados: [{ pedidoId: 'p-1', labelId: 'l-1', de: 'aguardandoPostagem', para: 'postado' }],
    falhas: [] as { intFreteId: string; motivo: string; mensagem: string }[],
  })),
}));
vi.mock('../../lib/freight/rastreioPeriodico', () => ({
  rastrearEtiquetasPendentes: poll.run,
}));
vi.mock('./processNotification', () => ({ processMelhorEnvioNotification: vi.fn() }));
vi.mock('./lib/admin', () => ({ getDb: () => ({ __fake: 'db' }) }));
vi.mock('@delfrance/data/admin/cache', () => ({
  readCacheMark: vi.fn(() => ({ mark: true })),
  readCacheDelta: vi.fn(() => ({ hits: 1, misses: 0, loads: 0 })),
}));

const { reprocessMelhorEnvioNotifications, rastrearEtiquetasMelhorEnvio } = await import('./index');

afterAll(() => {
  process.env.FUNCTIONS_REGION = originalFunctionsRegion;
});

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
});

describe('reprocessMelhorEnvioNotifications', () => {
  it('binds exactly the OAuth secrets and a sequential-label timeout', () => {
    const endpoint = (
      reprocessMelhorEnvioNotifications as unknown as { __endpoint: Record<string, unknown> }
    ).__endpoint;
    const names = (endpoint.secretEnvironmentVariables as { key?: string }[] | undefined)?.map(
      (secret) => secret.key,
    );
    expect(names).toEqual(['MELHOR_ENVIO_CLIENT_ID', 'MELHOR_ENVIO_CLIENT_SECRET']);
    expect(endpoint.timeoutSeconds).toBe(540);
  });

  it('runs every ten minutes — a warm instance, and an interval longer than the timeout so ticks never overlap', () => {
    const endpoint = (
      reprocessMelhorEnvioNotifications as unknown as { __endpoint: Record<string, unknown> }
    ).__endpoint;
    expect(endpoint.scheduleTrigger).toMatchObject({
      schedule: 'every 10 minutes',
      timeZone: 'America/Sao_Paulo',
    });
    expect(10 * 60).toBeGreaterThan(Number(endpoint.timeoutSeconds));
  });

  it('runs and logs the hot and deferred lanes separately', async () => {
    await (
      reprocessMelhorEnvioNotifications as unknown as { run(event: unknown): Promise<void> }
    ).run({});

    expect(sweeps.hot).toHaveBeenCalledTimes(1);
    expect(sweeps.deferred).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenNthCalledWith(
      1,
      '[melhor-envio] hot reprocess sweep',
      expect.objectContaining({
        processed: 1,
        outcomes: { done: 1 },
        readCache: expect.anything(),
      }),
    );
    expect(info).toHaveBeenNthCalledWith(
      2,
      '[melhor-envio] deferred reprocess sweep',
      expect.objectContaining({
        processed: 2,
        outcomes: { deferred: 2 },
        readCache: expect.anything(),
      }),
    );
    expect(warn).toHaveBeenCalledWith(
      '[melhor-envio] deferred reprocess sweep had per-doc failures',
      { errors: [{ docId: 'row-1', message: 'still blocked' }] },
    );
  });
});

describe('rastrearEtiquetasMelhorEnvio', () => {
  it('binds exactly the OAuth secrets, one instance and the sweep timeout', () => {
    const endpoint = (
      rastrearEtiquetasMelhorEnvio as unknown as { __endpoint: Record<string, unknown> }
    ).__endpoint;
    const names = (endpoint.secretEnvironmentVariables as { key?: string }[] | undefined)?.map(
      (secret) => secret.key,
    );
    expect(names).toEqual(['MELHOR_ENVIO_CLIENT_ID', 'MELHOR_ENVIO_CLIENT_SECRET']);
    expect(endpoint.timeoutSeconds).toBe(540);
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.scheduleTrigger).toMatchObject({
      schedule: 'every 30 minutes',
      timeZone: 'America/Sao_Paulo',
    });
  });

  it('logs one summary per tick and warns only when something needs attention', async () => {
    const run = (rastrearEtiquetasMelhorEnvio as unknown as { run(event: unknown): Promise<void> })
      .run;
    await run({});

    expect(poll.run).toHaveBeenCalledWith({ __fake: 'db' });
    expect(info).toHaveBeenCalledWith(
      '[melhor-envio] tracking poll',
      expect.objectContaining({
        candidatos: 3,
        consultados: 3,
        contagem: { 'applied:estado-atualizado': 1, 'sem-alteracao': 2 },
        aplicados: [{ pedidoId: 'p-1', labelId: 'l-1', de: 'aguardandoPostagem', para: 'postado' }],
      }),
    );
    expect(warn).not.toHaveBeenCalled();

    poll.run.mockResolvedValueOnce({
      candidatos: 1,
      consultados: 0,
      limiteAtingido: false,
      contagem: { 'oauth-reconectar': 1 },
      aplicados: [],
      falhas: [{ intFreteId: 'int-a', motivo: 'oauth-reconectar', mensagem: 'reconectar' }],
    });
    await run({});
    expect(warn).toHaveBeenCalledWith('[melhor-envio] tracking poll needs attention', {
      falhas: [{ intFreteId: 'int-a', motivo: 'oauth-reconectar', mensagem: 'reconectar' }],
      limiteAtingido: false,
    });
  });
});

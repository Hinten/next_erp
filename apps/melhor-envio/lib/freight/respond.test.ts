import { describe, expect, it, vi } from 'vitest';
import {
  MelhorEnvioError,
  MelhorEnvioHttpError,
  MelhorEnvioLabelTerminalError,
  MelhorEnvioNetworkError,
  MelhorEnvioReauthRequiredError,
  MelhorEnvioSchemaError,
  MelhorEnvioTimeoutError,
  MelhorEnvioValidationError,
} from '@delfrance/integrations-freight-br';
import { FREIGHT_CODIGO_ME_TIMEOUT } from '@delfrance/integrations-freight-br/http-client';
import { ehTempoEsgotadoNoGateway } from '@delfrance/core/wire';

import { MelhorEnvioConfigError, MelhorEnvioContaNotConfiguredError } from './melhorEnvioErrors';
import {
  isMelhorEnvioError,
  linhaRecusaMelhorEnvio,
  melhorEnvioErrorResponse,
  resumirCamposRecusa,
  TAG_LOG_RECUSA_MELHOR_ENVIO,
} from './respond';

/**
 * The refusal is ONE call with ONE single-line JSON string — what Cloud Run
 * files as one `jsonPayload` entry. Returns the parsed object.
 */
function linhaUnicaDeLog(warn: { mock: { calls: unknown[][] } }): unknown {
  expect(warn.mock.calls).toHaveLength(1);
  const [args] = warn.mock.calls;
  expect(args).toHaveLength(1);
  const [linha] = args as [unknown];
  expect(typeof linha).toBe('string');
  expect(linha as string).not.toContain('\n');
  return JSON.parse(linha as string) as unknown;
}

async function responder(
  err: Parameters<typeof melhorEnvioErrorResponse>[0],
  contexto?: Parameters<typeof melhorEnvioErrorResponse>[1],
) {
  const res = melhorEnvioErrorResponse(err, contexto);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('melhorEnvioErrorResponse', () => {
  it('a Melhor Envio timeout is a CODED 504 ME_TIMEOUT, carrying the step and its budget (#1679)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const err = new MelhorEnvioTimeoutError('lento', { operacao: 'checkout', timeoutMs: 60_000 });
    expect(isMelhorEnvioError(err)).toBe(true);
    const { status, body } = await responder(err);
    // The money-unknown path leaves a server-side trace, not only a 504.
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[melhor-envio]'), {
      operacao: 'checkout',
      timeoutMs: 60_000,
    });
    warn.mockRestore();
    expect(status).toBe(504);
    expect(body).toEqual({
      error: 'lento',
      code: FREIGHT_CODIGO_ME_TIMEOUT,
      operacao: 'checkout',
      timeoutMs: 60_000,
    });
    // ⚠️ The browser must read this as OUR answer, never as the platform's
    // gateway giving up — that is what the code is for.
    expect(ehTempoEsgotadoNoGateway(status, body)).toBe(false);
  });

  it('near-miss: a plain network failure stays a 502 without a code', async () => {
    const { status, body } = await responder(new MelhorEnvioNetworkError('offline'));
    expect(status).toBe(502);
    expect(body).toEqual({ error: 'offline' });
  });

  it('the bare base error stays a 502 without a code', async () => {
    const { status, body } = await responder(new MelhorEnvioError('algo novo'));
    expect(status).toBe(502);
    expect(body).toEqual({ error: 'algo novo' });
  });

  it('a Melhor Envio 422 is logged with its fields and the route context, and the body is unchanged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const err = new MelhorEnvioValidationError(
      'Os dados fornecidos são inválidos.',
      { 'volumes.0.weight': ['Peso acima do limite do serviço.'], 'to.document': ['a', 'b'] },
      { raw: 'corpo bruto que não deve ir ao log' },
    );
    const { status, body } = await responder(err, {
      rota: 'comprar',
      pedidoId: 'pedido-teste',
      etapa: 'add-to-cart',
    });
    expect(linhaUnicaDeLog(warn)).toEqual({
      rota: 'comprar',
      pedidoId: 'pedido-teste',
      etapa: 'add-to-cart',
      mensagem: 'Os dados fornecidos são inválidos.',
      campos: { 'volumes.0.weight': 'Peso acima do limite do serviço.', 'to.document': 'a | b' },
      severity: 'WARNING',
      message: TAG_LOG_RECUSA_MELHOR_ENVIO,
    });
    // The raw response body never reaches the log.
    expect(JSON.stringify(warn.mock.calls)).not.toContain('corpo bruto');
    warn.mockRestore();
    expect(status).toBe(422);
    expect(body).toEqual({ error: err.message, errors: err.errors });
  });

  it('a 422 without context still logs, with null context fields', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await responder(new MelhorEnvioValidationError('x', {}, {}));
    expect(linhaUnicaDeLog(warn)).toEqual({
      rota: null,
      pedidoId: null,
      etapa: null,
      mensagem: 'x',
      campos: {},
      severity: 'WARNING',
      message: TAG_LOG_RECUSA_MELHOR_ENVIO,
    });
    warn.mockRestore();
  });

  it('a field can never overwrite the severity or the tag a query filters on', () => {
    expect(JSON.parse(linhaRecusaMelhorEnvio({ message: 'x', severity: 'DEBUG' }))).toEqual({
      message: TAG_LOG_RECUSA_MELHOR_ENVIO,
      severity: 'WARNING',
    });
  });

  it.each([
    [new MelhorEnvioHttpError('x', 500, {})],
    [new MelhorEnvioReauthRequiredError('no_token', 'x')],
    [new MelhorEnvioSchemaError('x', [])],
  ])('near-miss: a non-422 error (%s) does not write the refusal line', async (err) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await responder(err, { rota: 'comprar', pedidoId: 'pedido-teste', etapa: 'checkout' });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    [new MelhorEnvioConfigError('sem credenciais'), 500, undefined],
    [new MelhorEnvioContaNotConfiguredError('int-1'), 404, undefined],
    [new MelhorEnvioReauthRequiredError('no_token', 'x'), 409, 'ME_REAUTH'],
    [new MelhorEnvioLabelTerminalError('canceled', 'x'), 409, 'ME_LABEL_TERMINAL'],
    [new MelhorEnvioValidationError('x', {}, {}), 422, undefined],
    [new MelhorEnvioHttpError('x', 500, {}), 502, undefined],
    [new MelhorEnvioSchemaError('x', []), 502, undefined],
  ])('the existing arms are unchanged: %s → %i', async (err, status, code) => {
    const r = await responder(err);
    expect(r.status).toBe(status);
    expect(r.body.code).toBe(code);
  });
});

describe('resumirCamposRecusa', () => {
  it('caps the field count at 20 and each message at 200 characters', () => {
    const errors: Record<string, string[]> = {};
    for (let i = 0; i < 25; i += 1) errors[`campo${String(i)}`] = ['m'];
    errors.campo0 = ['x'.repeat(250)];
    const resumo = resumirCamposRecusa(errors);
    expect(Object.keys(resumo)).toHaveLength(20);
    expect(resumo.campo0).toBe(`${'x'.repeat(200)}…`);
    expect(resumo.campo24).toBeUndefined();
  });

  it('near-miss: a message of exactly 200 characters is kept whole', () => {
    expect(resumirCamposRecusa({ a: ['y'.repeat(200)] })).toEqual({ a: 'y'.repeat(200) });
  });
});

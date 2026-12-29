import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreValidationError,
  mlClaimReturnSchema,
  mlClaimSchema,
  type MlClaimReturn,
} from '@delfrance/integrations-mercado-livre';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  codigosDaDevolucao,
  importarCodigosDevolucao,
  podeTerDevolucao,
  registrarCodigosDevolucao,
} from './claimDevolucao';

const claim = (over: Record<string, unknown> = {}) =>
  mlClaimSchema.parse({
    id: 9000001,
    type: 'mediations',
    resource_id: 2000000000000101,
    resource: 'order',
    date_created: '2026-12-01T10:00:00.000-03:00',
    ...over,
  });
const devolucao = (...shipments: Record<string, unknown>[]): MlClaimReturn =>
  mlClaimReturnSchema.parse({ id: 1, shipments });

/** One incidente doc; `armazenado: null` ⇒ it does not exist. */
function fakeDb(armazenado: Record<string, unknown> | null) {
  const update = vi.fn(async (_patch: Record<string, unknown>) => {});
  const caminhos: string[] = [];
  const db = {
    collection: (path: string) => ({
      doc: (id: string) => {
        caminhos.push(`${path}/${id}`);
        return {
          get: async () => ({
            exists: armazenado !== null,
            get: (campo: string) => armazenado?.[campo],
          }),
          update,
        };
      },
    }),
  } as unknown as Firestore;
  return { db, update, caminhos };
}
const ALVO = { pedidoId: 'ped-1', incidenteId: 'inc-1' };

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('podeTerDevolucao', () => {
  it.each([
    ['the list names a return', { related_entities: ['return'] }, true],
    ['ML did not send the list', {}, true],
    ['the list is empty', { related_entities: [] }, false],
    ['the list names only something else', { related_entities: ['returns_history'] }, false],
    ['the claim IS a return, list or not', { type: 'return', related_entities: [] }, true],
    ['the claim is an exchange', { type: 'change', related_entities: [] }, true],
  ])('%s', (_caso, over, esperado) => {
    expect(podeTerDevolucao(claim(over))).toBe(esperado);
  });
});

describe('codigosDaDevolucao', () => {
  it('keeps both codes of every shipment, triage included, each once', () => {
    expect(
      codigosDaDevolucao(
        devolucao(
          { shipment_id: 40000000001, tracking_number: 'ab123456789br', type: 'return' },
          { shipment_id: 40000000002, tracking_number: null, type: 'return_from_triage' },
          { shipment_id: 40000000001, tracking_number: '40000000001', type: 'return' },
        ),
      ),
      // Upper case: the search normalises the typed code the same way.
    ).toEqual(['40000000001', 'AB123456789BR', '40000000002']);
  });

  it('keeps an unknown carrier code as it came, case included', () => {
    expect(codigosDaDevolucao(devolucao({ tracking_number: ' xYz-9 ' }))).toEqual(['xYz-9']);
  });

  it('answers none when no shipment has a code', () => {
    expect(codigosDaDevolucao(devolucao({ shipment_id: null, tracking_number: '  ' }))).toEqual([]);
    expect(codigosDaDevolucao(devolucao())).toEqual([]);
  });
});

describe('registrarCodigosDevolucao', () => {
  it('ADDS only the codes the incidente lacks, and touches no other field', async () => {
    const { db, update, caminhos } = fakeDb({ codigosDevolucao: ['a'] });
    expect(await registrarCodigosDevolucao(db, { ...ALVO, codigos: ['a', 'b'] })).toBe('gravado');
    expect(caminhos[0]).toBe('pedidos/ped-1/incidentes/inc-1');
    expect(update).toHaveBeenCalledExactlyOnceWith({
      codigosDevolucao: FieldValue.arrayUnion('b'),
    });
  });

  it.each([[{}], [{ codigosDevolucao: null }]])('starts the list on %o', async (armazenado) => {
    const { db, update } = fakeDb(armazenado);
    expect(await registrarCodigosDevolucao(db, { ...ALVO, codigos: ['a'] })).toBe('gravado');
    expect(update).toHaveBeenCalledOnce();
  });

  it('writes nothing when every code is already there', async () => {
    const { db, update } = fakeDb({ codigosDevolucao: ['b', 'a'] });
    expect(await registrarCodigosDevolucao(db, { ...ALVO, codigos: ['a', 'b'] })).toBe(
      'sem-mudanca',
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('never creates an incidente', async () => {
    const { db, update } = fakeDb(null);
    expect(await registrarCodigosDevolucao(db, { ...ALVO, codigos: ['a'] })).toBe('sem-incidente');
    expect(update).not.toHaveBeenCalled();
  });
});

describe('importarCodigosDevolucao', () => {
  const importar = async (getClaimReturns: ReturnType<typeof vi.fn>, over = {}) => {
    const { db, update } = fakeDb({});
    await importarCodigosDevolucao(
      { db, api: { getClaimReturns } as never },
      { claim: claim(over), ...ALVO },
    );
    return update;
  };

  it('saves what ML answers', async () => {
    const ler = vi.fn(async () => devolucao({ shipment_id: 40000000001 }));
    const update = await importar(ler);
    expect(ler).toHaveBeenCalledExactlyOnceWith(9000001);
    expect(update).toHaveBeenCalledWith({ codigosDevolucao: FieldValue.arrayUnion('40000000001') });
  });

  it('spends no ML call on a claim that says it has no return', async () => {
    const ler = vi.fn();
    await importar(ler, { related_entities: [] });
    expect(ler).not.toHaveBeenCalled();
  });

  it('a 404 (no return) and a return without codes write nothing', async () => {
    expect(await importar(vi.fn(async () => null))).not.toHaveBeenCalled();
    expect(await importar(vi.fn(async () => devolucao({})))).not.toHaveBeenCalled();
  });

  it.each([
    ['400', new MercadoLivreHttpError('x', 400, {})],
    ['403', new MercadoLivreHttpError('x', 403, {})],
    ['a body that does not parse', new MercadoLivreValidationError('x', [])],
  ])('%s is logged and skipped: a retry cannot fix it', async (_caso, erro) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await importar(vi.fn().mockRejectedValue(erro))).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([
    ['429', new MercadoLivreHttpError('x', 429, {})],
    ['408', new MercadoLivreHttpError('x', 408, {})],
    ['500', new MercadoLivreHttpError('x', 500, {})],
    ['503', new MercadoLivreHttpError('x', 503, {})],
    ['a network failure', new MercadoLivreNetworkError('x')],
    ['a bug', new TypeError('x')],
  ])('%s propagates, so the queue runs the delivery again', async (_caso, erro) => {
    await expect(importar(vi.fn().mockRejectedValue(erro))).rejects.toBe(erro);
  });
});

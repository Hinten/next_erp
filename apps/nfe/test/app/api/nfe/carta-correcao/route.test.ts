/**
 * Route tests for POST /api/nfe/carta-correcao — the HTTP contract of the CC-e
 * reservation (#1676). vi.mock auth + runtime + the orchestrator service, so
 * only the route's mapping is under test:
 *   - 200 carries `reused` through from the service
 *   - 409 `CCE_EM_ANDAMENTO` + nSeqEvento — BEFORE the generic CC-e 422 arm
 *   - 422 `CCE_SEQUENCIA_OCUPADA` + cStat 573 + nSeqEventoSefazMax
 *   - a plain SEFAZ rejection keeps its 422 with no code
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/nfe/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/auth')>();
  return { ...actual, verifyCaller: vi.fn() };
});
vi.mock('@/lib/nfe/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/runtime')>();
  return { ...actual, getNFeRuntime: vi.fn(() => ({})) };
});
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: vi.fn(() => ({})) }));
vi.mock('@/lib/nfe/tasks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/tasks')>();
  return { ...actual, createTaskScheduler: vi.fn(() => ({})) };
});
vi.mock('@/lib/nfe/orchestrator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/orchestrator')>();
  return { ...actual, cartaCorrecaoService: vi.fn() };
});

import { verifyCaller } from '@/lib/nfe/auth';
import {
  cartaCorrecaoService,
  NFeCartaCorrecaoError,
  NFeCceEmAndamentoError,
  NFeCceSequenciaOcupadaError,
} from '@/lib/nfe/orchestrator';

import { POST } from '../../../../../app/api/nfe/carta-correcao/route';

const TEXTO = 'Correcao do peso bruto informado no campo de transporte da nota';

function req(body: unknown = { pedidoId: 'PED-1', nfeId: 's1', xCorrecao: TEXTO }): Request {
  return new Request('http://localhost/api/nfe/carta-correcao', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(verifyCaller).mockResolvedValue({ caller: { uid: 'u-1', permissions: '0xff' } });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/nfe/carta-correcao', () => {
  it('200 carries `reused` through', async () => {
    vi.mocked(cartaCorrecaoService).mockResolvedValue({
      pedidoId: 'PED-1',
      nfeId: 's1',
      nSeqEvento: 2,
      cStat: '135',
      xMotivo: 'Evento registrado e vinculado a NF-e',
      nProt: '135260000000002',
      accepted: true,
      pending: false,
      reused: true,
      cceId: 'cce-02-0',
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reused: true, nSeqEvento: 2, cceId: 'cce-02-0' });
  });

  it('409 CCE_EM_ANDAMENTO with the sequence in flight — not the generic CC-e 422', async () => {
    vi.mocked(cartaCorrecaoService).mockRejectedValue(
      new NFeCceEmAndamentoError('Carta de correção nº 3 em envio à SEFAZ.', 3),
    );
    const res = await POST(req());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'Carta de correção nº 3 em envio à SEFAZ.',
      code: 'CCE_EM_ANDAMENTO',
      nSeqEvento: 3,
    });
  });

  it('422 CCE_SEQUENCIA_OCUPADA with cStat 573 and the highest sequence SEFAZ holds', async () => {
    vi.mocked(cartaCorrecaoService).mockRejectedValue(
      new NFeCceSequenciaOcupadaError(
        'A SEFAZ já tem uma carta de correção na sequência 1 com outro texto.',
        'Rejeicao: Duplicidade de Evento',
        1,
        3,
      ),
    );
    const res = await POST(req());
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: 'A SEFAZ já tem uma carta de correção na sequência 1 com outro texto.',
      cStat: '573',
      xMotivo: 'Rejeicao: Duplicidade de Evento',
      code: 'CCE_SEQUENCIA_OCUPADA',
      nSeqEvento: 1,
      nSeqEventoSefazMax: 3,
    });
  });

  it('a plain SEFAZ rejection keeps its 422 with no code', async () => {
    vi.mocked(cartaCorrecaoService).mockRejectedValue(
      new NFeCartaCorrecaoError('rejeitada', '240', 'Irregularidade fiscal'),
    );
    const res = await POST(req());
    expect(res.status).toBe(422);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ cStat: '240', xMotivo: 'Irregularidade fiscal' });
    expect(body.code).toBeUndefined();
  });
});

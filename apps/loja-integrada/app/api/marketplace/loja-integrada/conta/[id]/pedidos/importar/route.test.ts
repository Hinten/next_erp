import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM, PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE } from '@delfrance/auth';
import {
  CODIGO_ERRO_PEDIDO_MANUAL_LI,
  COLECAO_PEDIDOS_MANUAIS_LI,
  STATUS_PEDIDO_MANUAL_LI,
  TIPO_TAREFA_PEDIDO_MANUAL_LI,
} from '@delfrance/schemas';
import { FakeDb, asDb } from '@/lib/lojaIntegrada/testing/fakeDb';
import { falhaDoApp, falhaDoFunctions } from '@/lib/lojaIntegrada/testing/falhaDeEnfileiramento';
import { seedConta } from '@/lib/lojaIntegrada/testing/fixtures';
import { POST } from './route';
import { GET } from './[solicitacaoId]/route';

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  adminDb: vi.fn(),
  enqueue: vi.fn<(_dados: unknown, _opcoes: { id: string }) => Promise<void>>(),
  taskQueue: vi.fn(),
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.auth }),
  getAdminFirestore: h.adminDb,
  getAdminApp: () => ({ name: 'test' }),
}));
vi.mock('firebase-admin/functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/functions')>()),
  getFunctions: () => ({ taskQueue: h.taskQueue }),
}));

const ID = '1ab4a591-4d63-4e29-b917-d659fc8a7684';
const CONTA = 'conta-li';
const OUTRA_CONTA = 'outra-conta-li';
const PATH = `${COLECAO_PEDIDOS_MANUAIS_LI}/${ID}`;
const AUTH = { authorization: 'Bearer token-teste' };
const BODY = { solicitacaoId: ID, numero: '123' };
let db: FakeDb;

function post(corpo: unknown = BODY, id = CONTA, headers = AUTH) {
  return POST(
    new Request('http://localhost', { method: 'POST', headers, body: JSON.stringify(corpo) }),
    { params: Promise.resolve({ id }) },
  );
}

function get(id = CONTA) {
  return GET(new Request('http://localhost', { headers: AUTH }), {
    params: Promise.resolve({ id, solicitacaoId: ID }),
  });
}

beforeEach(() => {
  db = new FakeDb();
  seedConta(db, CONTA);
  seedConta(db, OUTRA_CONTA);
  h.auth.mockResolvedValue({
    uid: 'operador',
    permissions: PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE.toString(),
  });
  h.adminDb.mockReturnValue(asDb(db));
  h.enqueue.mockResolvedValue(undefined);
  h.taskQueue.mockReturnValue({ enqueue: h.enqueue });
  vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', 'on');
  vi.stubEnv('LOJA_INTEGRADA_TASKS_DISABLED', undefined);
  vi.stubEnv('LOJA_INTEGRADA_TASKS_REGION', 'southamerica-east1');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('manual order import routes', () => {
  it('validates permission, number, switches and account before enqueueing', async () => {
    h.auth.mockResolvedValueOnce({
      uid: 'operador',
      permissions: PERM.integracao.write.toString(),
    });
    expect((await post()).status).toBe(403);
    expect((await post({ ...BODY, numero: '1e3' })).status).toBe(400);
    vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', 'off');
    expect((await post()).status).toBe(503);
    expect(h.adminDb).not.toHaveBeenCalled();
    vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', 'on');
    expect((await post(BODY, 'conta-ausente')).status).toBe(404);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(db.ler(PATH)).toBeUndefined();
  });

  it('reuses the named task after Cloud Tasks loses an enqueue response', async () => {
    h.enqueue.mockRejectedValueOnce(falhaDoApp('network-timeout'));
    const falhou = await post();
    expect(falhou.status).toBe(503);
    expect(await falhou.json()).toMatchObject({
      code: CODIGO_ERRO_PEDIDO_MANUAL_LI.filaIndisponivel,
    });
    h.enqueue.mockRejectedValueOnce(falhaDoFunctions('task-already-exists', 409));
    const repetido = await post();
    expect(repetido.status).toBe(202);
    expect(await repetido.json()).toEqual({ solicitacaoId: ID });
    const task = { tipo: TIPO_TAREFA_PEDIDO_MANUAL_LI, solicitacaoId: ID };
    const opcoes = { id: `pedido-manual-${ID}` };
    expect(h.taskQueue).toHaveBeenCalledWith(
      'locations/southamerica-east1/functions/filaLeituraLojaIntegrada',
    );
    expect(h.enqueue.mock.calls).toEqual([
      [task, opcoes],
      [task, opcoes],
    ]);
    expect((await post({ ...BODY, numero: '124' })).status).toBe(409);
    expect(db.ler(PATH)).toMatchObject({
      numero: '123',
      uid: 'operador',
      expiraEm: expect.any(Date),
    });
  });

  it('returns the status only to the submitting user and account', async () => {
    expect((await post()).status).toBe(202);
    const propria = await get();
    expect(propria.status).toBe(200);
    expect(await propria.json()).toEqual({
      status: STATUS_PEDIDO_MANUAL_LI.pendente,
      criadoEmMs: expect.any(Number),
    });
    expect((await get(OUTRA_CONTA)).status).toBe(404);
    h.auth.mockResolvedValue({
      uid: 'outro-operador',
      permissions: PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE.toString(),
    });
    expect((await get()).status).toBe(404);
    expect((await post()).status).toBe(409);
    expect(h.enqueue).toHaveBeenCalledTimes(1);
  });
});

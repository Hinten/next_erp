import { beforeEach, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { PERM } from '@delfrance/auth';

const h = vi.hoisted(() => ({ verifyCaller: vi.fn(), mudar: vi.fn() }));
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => 'db' }));
vi.mock('@/lib/auth/verifyCaller', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/verifyCaller')>()),
  verifyCaller: h.verifyCaller,
}));
const {
  ConfigIaConflitoError,
  ConfigIaRecusadaError,
  IaIndisponivelError,
  publicarPromptIaSchema,
} = await import('./config');
const { mudarConfigIa } = await import('./rotaConfig');

const pedir = (body: string) =>
  mudarConfigIa(
    new Request('http://localhost:3008/api/whatsapp/ia/publicar', { method: 'POST', body }),
    publicarPromptIaSchema,
    h.mudar,
  );
const OK = JSON.stringify({ revisao: 1, nota: 'x' });

beforeEach(() => {
  h.verifyCaller.mockReset().mockResolvedValue({ caller: { uid: 'u1' } });
  h.mudar.mockReset().mockResolvedValue({ numero: 2 });
});

it('changes the settings in the name of the caller', async () => {
  const res = await pedir(OK);
  expect([res.status, await res.json()]).toEqual([200, { numero: 2 }]);
  expect(h.verifyCaller).toHaveBeenCalledWith(expect.anything(), PERM.integracao.write);
  expect(h.mudar).toHaveBeenCalledWith('db', 'u1', { revisao: 1, nota: 'x', restaurar: null });
});

it('stops a caller without permission before reading anything', async () => {
  h.verifyCaller.mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) });
  expect((await pedir(OK)).status).toBe(403);
  expect(h.mudar).not.toHaveBeenCalled();
});

it('answers 400 to a bad body', async () => {
  expect((await pedir('{')).status).toBe(400);
  expect((await pedir('{"nota":"x"}')).status).toBe(400);
  expect(h.mudar).not.toHaveBeenCalled();
});

it('tells a conflict from a refusal, and hides neither a bug nor its own', async () => {
  h.mudar.mockRejectedValueOnce(new ConfigIaConflitoError());
  const conflito = await pedir(OK);
  expect(conflito.status).toBe(409);
  expect(await conflito.json()).toMatchObject({ code: 'IA_CONFIG_CONFLITO' });
  h.mudar.mockRejectedValueOnce(new ConfigIaRecusadaError('Sem rascunho.'));
  const recusa = await pedir(OK);
  expect([recusa.status, await recusa.json()]).toEqual([400, { error: 'Sem rascunho.' }]);
  h.mudar.mockRejectedValueOnce(new IaIndisponivelError('Demorou.'));
  expect((await pedir(OK)).status).toBe(503);
  h.mudar.mockRejectedValueOnce(new TypeError('bug'));
  await expect(pedir(OK)).rejects.toThrow('bug');
});

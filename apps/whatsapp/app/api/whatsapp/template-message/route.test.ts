import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { WhatsAppHttpError } from '@delfrance/integrations-whatsapp-cloud-api';

// Authentication and the shared sender are seams. Validation, the recipient
// comparison and outbox transaction run here; outbound.test exercises the claim.
const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  dispatch: vi.fn(),
  messageRef: vi.fn(),
  list: vi.fn(),
  conta: { tipo: 6, phoneNumberId: 'p1', waba_id: '123' },
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminFirestore: () => ({
    runTransaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({ get: h.get, create: h.create, update: h.update }),
  }),
}));
vi.mock('@delfrance/data/admin/collections', async (importActual) => {
  const actual = await importActual<typeof import('@delfrance/data/admin/collections')>();
  return {
    ...actual,
    conversaCollection: {
      ...actual.conversaCollection,
      docRef: () => ({ id: 'c1', get: () => h.get() }),
    },
    integracaoCollection: { ...actual.integracaoCollection, docRef: () => ({ id: 'conta1' }) },
    mensagemCollection: { ...actual.mensagemCollection, docRef: h.messageRef },
  };
});
vi.mock('@/lib/auth/verifyCaller', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/verifyCaller')>()),
  verifyCaller: h.verifyCaller,
}));
vi.mock('@/lib/whatsapp/outbound', () => ({ dispatchOutbound: h.dispatch }));
vi.mock('@/lib/whatsapp/whatsapp', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/whatsapp/whatsapp')>()),
  loadWhatsappContext: async () => ({
    conta: h.conta,
    buildClient: async () => ({ listStaticTemplates: h.list }),
  }),
}));
const { POST } = await import('./route');
const { GET } = await import('../templates/route');
const get = () => GET(new Request('http://localhost:3008/api/whatsapp/templates?conversaId=c1'));

const DESTINO = {
  tipo: 'bsuid',
  valor: 'BR.customer.identity',
  identidadeId: 'identity-1',
  revision: 3,
  ultimaMensagemEm: 1700000000000,
};
const template = { id: 't1', name: 'continuidade', language: 'es', content: '¿Continuamos?' };
const BODY = {
  conversaId: 'c1',
  whatsappIntegracaoId: 'conta1',
  whatsappDestino: DESTINO,
  modelo: { id: template.id, nome: template.name, versao: '' },
};
const CONVERSA = {
  origem: 'whatsapp',
  integracaoOuterRef: 'documents/integracao/conta1',
  clienteOuterRef: 'documents/clientes/cliente-1',
  whatsappDestino: DESTINO,
};
function postReq(body: unknown = BODY): Request {
  return new Request('http://localhost:3008/api/whatsapp/template-message', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  h.verifyCaller.mockResolvedValue({ caller: { uid: 'u1' } });
  h.conta.waba_id = '123';
  h.get.mockImplementation(async (ref?: { id: string }) => ({
    exists: true,
    data: () => (ref?.id === 'conta1' ? h.conta : CONVERSA),
  }));
  h.list.mockResolvedValue([template]);
  h.messageRef.mockReturnValue({ id: 'outbox-doc' });
  h.create.mockReturnValue(undefined);
  h.dispatch.mockResolvedValue({ kind: 'sent', wamid: 'wamid.TEMPLATE' });
  const catalog = await (await get()).json();
  BODY.modelo.versao = catalog.modelos[0].versao;
  vi.clearAllMocks();
});

describe('GET /api/whatsapp/templates', () => {
  it('scopes the catalog to the WABA and sorts Brazilian Portuguese first', async () => {
    h.list.mockResolvedValue([
      template,
      { ...template, id: 't2', language: 'pt_BR', content: 'Oi' },
    ]);
    const res = await get();
    expect(h.list).toHaveBeenCalledWith('123', undefined);
    expect(await res.json()).toEqual({
      modelos: [
        {
          id: 't2',
          nome: template.name,
          idioma: 'pt_BR',
          conteudo: 'Oi',
          versao: expect.any(String),
        },
        { ...BODY.modelo, idioma: 'es', conteudo: template.content },
      ],
    });
  });
  it('denies catalog access before fetching templates', async () => {
    h.verifyCaller.mockResolvedValue({ error: new NextResponse(null, { status: 403 }) });
    expect((await get()).status).toBe(403);
    expect(h.list).not.toHaveBeenCalled();
  });
  it('explains missing WABA configuration', async () => {
    h.conta.waba_id = '';
    const res = await get();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toContain('WABA');
    expect(h.list).not.toHaveBeenCalled();
  });
  it('explains the missing template management permission', async () => {
    h.list.mockRejectedValueOnce(
      new WhatsAppHttpError('listStaticTemplates', 400, JSON.stringify({ error: { code: 200 } })),
    );
    const res = await get();
    expect((await res.json()).error).toContain('whatsapp_business_management');
  });
});

describe('POST /api/whatsapp/template-message', () => {
  it('persists the accepted BSUID and operator in the outbox before dispatching the shared sender', async () => {
    h.dispatch.mockImplementation(async () => {
      expect(h.create).toHaveBeenCalledTimes(1);
      return { kind: 'sent', wamid: 'wamid.TEMPLATE' };
    });
    const res = await POST(postReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, enviado: true, messageId: 'wamid.TEMPLATE' });
    expect(h.list).toHaveBeenCalledWith('123', template.name);
    const messageId = h.messageRef.mock.calls[0]![2];
    // A person spoke to the customer: the AI does not answer alone.
    expect(h.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'c1' }), {
      iaPausadaEm: expect.any(Number),
    });
    expect(h.create).toHaveBeenCalledWith(
      { id: 'outbox-doc' },
      expect.objectContaining({
        estadoEnvio: 1,
        mid: null,
        tipo: 'c',
        whatsappTemplate: template.name,
        whatsappTemplateIdioma: 'es',
        whatsappTemplateWabaId: '123',
        conteudo: template.content,
        whatsappDestino: DESTINO,
        whatsappIntegracaoId: 'conta1',
        user_id: 'u1',
        usarioMensagemOuterRef: 'documents/usuarios/u1',
        clienteMensagemOuterRef: null,
      }),
    );
    expect(h.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      'c1',
      messageId,
      expect.objectContaining({ whatsappDestino: DESTINO }),
    );
  });

  it.each([
    {},
    { ...BODY, modelo: undefined },
    { conversaId: 'c1' },
    { ...BODY, whatsappDestino: null },
    { ...BODY, conversaId: 'chat/c1' },
  ])('rejects incomplete or invalid recipient snapshots: %j', async (body) => {
    expect((await POST(postReq(body))).status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { exists: false, data: () => undefined },
    { exists: true, data: () => ({ ...CONVERSA, origem: 'site' }) },
    { exists: true, data: () => ({ ...CONVERSA, whatsappDestino: { ...DESTINO, revision: 4 } }) },
    {
      exists: true,
      data: () => ({ ...CONVERSA, integracaoOuterRef: 'documents/integracao/another' }),
    },
  ])('refuses a missing or changed conversation before creating the outbox', async (snapshot) => {
    h.get.mockResolvedValue(snapshot);
    const res = await POST(postReq());
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('WA_DESTINO_CONFLITO');
    expect(h.create).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('propagates authorization denial without reading or writing conversation data', async () => {
    h.verifyCaller.mockResolvedValue({ error: new NextResponse(null, { status: 403 }) });
    expect((await POST(postReq())).status).toBe(403);
    expect(h.get).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    [],
    [{ ...template, content: 'Alterado' }],
    [{ ...template, id: 'outra-conta' }],
    [{ ...template, language: 'pt_BR' }],
  ])('rejects a revoked or changed selection %#', async (...items) => {
    h.list.mockResolvedValue(items);
    expect((await POST(postReq())).status).toBe(409);
    expect(h.create).not.toHaveBeenCalled();
  });
  it('rejects a different account even if the template looks identical', async () => {
    h.conta.waba_id = '999';
    expect((await POST(postReq())).status).toBe(409);
    expect(h.create).not.toHaveBeenCalled();
  });
  it('rechecks the recipient after the catalog lookup', async () => {
    h.list.mockImplementationOnce(async () => {
      h.get.mockResolvedValue({
        exists: true,
        data: () => ({ ...CONVERSA, whatsappDestino: { ...DESTINO, revision: 4 } }),
      });
      return [template];
    });
    expect((await POST(postReq())).status).toBe(409);
    expect(h.create).not.toHaveBeenCalled();
  });
  it('rechecks the WABA inside the transaction after the catalog lookup', async () => {
    h.list.mockImplementationOnce(async () => {
      h.get.mockImplementation(async (ref: { id: string }) => ({
        exists: true,
        data: () => (ref.id === 'conta1' ? { ...h.conta, waba_id: '456' } : CONVERSA),
      }));
      return [template];
    });
    expect((await POST(postReq())).status).toBe(409);
    expect(h.create).not.toHaveBeenCalled();
  });
  it('never sends if persisting the outbox fails', async () => {
    h.create.mockImplementation(() => {
      throw new Error('firestore unavailable');
    });
    await expect(POST(postReq())).rejects.toThrow('firestore unavailable');
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('returns the send failure while preserving the already accepted outbox', async () => {
    h.dispatch.mockResolvedValue({ kind: 'error', reason: 'Token ausente' });
    const res = await POST(postReq());
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Token ausente', code: 'WA_TEMPLATE_SEND_FAILED' });
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it('returns the outbox id when another dispatcher already claimed the message', async () => {
    h.dispatch.mockResolvedValue({ kind: 'skipped', reason: 'claimed' });
    const res = await POST(postReq());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      enviado: false,
      messageId: h.messageRef.mock.calls[0]![2],
    });
  });
});

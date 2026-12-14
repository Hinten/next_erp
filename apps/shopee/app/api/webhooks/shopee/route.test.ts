import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { ZodError, z } from 'zod';

/**
 * Mocked: the admin Firestore handle, the Cloud Tasks scheduler and the channel
 * adapter (whose `parseNotificationBody` has its own suite — here it is a seam,
 * so the ladder can be driven exit by exit). The SIGNATURE verifier runs REAL:
 * every 401/503 below is produced by the same code a live push meets.
 */
const h = vi.hoisted(() => ({
  enqueue: vi.fn(async (_p: unknown) => {}),
  persist: vi.fn(async () => {}),
  parse: vi.fn((raw: unknown) => raw as Record<string, unknown> | null),
}));

vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({ __db: true }) }));

vi.mock('@/lib/shopee/shopeeTasks', () => ({
  createShopeeTaskScheduler: () => ({ enqueue: h.enqueue }),
}));

vi.mock('@/lib/shopee/notificacoes/notificacao', async (importOriginal) => ({
  // ⚠️ Partial, and only for `mensagemDoErro`: the structural read of a
  // failure's message moved into that module (the lost-push sweep needs the
  // same one), and it is a pure helper the route's own behaviour depends on —
  // stubbing it would make the persisted `erro` string this suite asserts a
  // fiction. The two Firestore-touching exports stay mocked.
  ...(await importOriginal<typeof import('@/lib/shopee/notificacoes/notificacao')>()),
  parseNotificationBody: (raw: unknown) => h.parse(raw),
  persistNotificationFailure: (...args: unknown[]) => h.persist(...(args as [])),
}));

const { POST, __resetContadorDeEntregasParaTestes } = await import('./route');

/**
 * Invented — never a real credential. TWO keys, deliberately different: a live
 * Shopee app signs its pushes with the console's Push Partner Key, which is NOT
 * the partner key that signs API calls (BR production answered 401 on
 * 2026-12-13 while the url matched byte for byte). Equal values here would let
 * a regression back to the API key pass every test in this file.
 */
const CHAVE_PUSH = 'chave-de-push-de-teste-nao-e-credencial';
const CHAVE_API = 'chave-de-api-de-teste-nao-e-credencial';
const CALLBACK = 'https://erp.example/api/webhooks/shopee';

const CORPO = '{"code":1,"timestamp":1660616278,"data":{"shop_id":987654}}';
const PAYLOAD = {
  code: 1,
  shopId: 987654,
  timestamp: 1_660_616_278_000,
  data: { shop_id: 987654 },
};

function assinar(body: string, url = CALLBACK, chave = CHAVE_PUSH): string {
  return createHmac('sha256', chave).update(`${url}|${body}`, 'utf8').digest('hex');
}

function push(body: string, header: string | null = assinar(body)): Request {
  return new Request(CALLBACK, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      ...(header == null ? {} : { authorization: header }),
    },
  });
}

/** A 2xx answer must carry a ZERO-LENGTH body, or Shopee counts it as FAILED. */
async function esperarCorpoVazio(res: Response): Promise<void> {
  expect(res.body).toBeNull();
  expect(await res.text()).toBe('');
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetContadorDeEntregasParaTestes();
  h.parse.mockImplementation(() => PAYLOAD);
  vi.stubEnv('SHOPEE_PARTNER_ID', '1000001');
  vi.stubEnv('SHOPEE_PARTNER_KEY', CHAVE_API);
  vi.stubEnv('SHOPEE_PUSH_PARTNER_KEY', CHAVE_PUSH);
  vi.stubEnv('SHOPEE_PUSH_CALLBACK_URL', CALLBACK);
  vi.stubEnv('SHOPEE_SANDBOX', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/webhooks/shopee — o caminho feliz', () => {
  it('responde 204 e enfileira o payload', async () => {
    const res = await POST(push(CORPO));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
    expect(h.enqueue).toHaveBeenCalledWith(PAYLOAD);
    expect(h.persist).not.toHaveBeenCalled();
  });

  // ⚠️ O corpo entra no HMAC byte a byte. Um `JSON.stringify(JSON.parse(raw))`
  // mudaria espaços e ordem de chaves e quebraria a verificação — este corpo
  // tem espaçamento que nenhum re-serializador reproduziria.
  it('verifica os bytes EXATOS recebidos, sem re-serializar', async () => {
    const cru = '{ "code" : 1 ,  "timestamp":1660616278 }';
    const res = await POST(push(cru));
    expect(res.status).toBe(204);
    expect(h.enqueue).toHaveBeenCalledTimes(1);
  });

  it('um corpo vazio ainda é verificado e acked', async () => {
    const res = await POST(push(''));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
  });
});

describe('as três saídas 2xx respondem corpo VAZIO', () => {
  it('feliz', async () => {
    await esperarCorpoVazio(await POST(push(CORPO)));
  });

  it('body não-parseável (SyntaxError)', async () => {
    const res = await POST(push('nao é json'));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('envelope sem push_code (parse devolve null)', async () => {
    h.parse.mockReturnValue(null);
    const res = await POST(push('{"sem":"code"}'));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
  });
});

describe('a porta da assinatura', () => {
  it('assinatura errada ⇒ 401, ZERO enqueues e ZERO escritas', async () => {
    const res = await POST(push(CORPO, assinar('{"code":2}')));
    expect(res.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
    expect(h.parse).not.toHaveBeenCalled();
  });

  it('header ausente ⇒ 401', async () => {
    const res = await POST(push(CORPO, null));
    expect(res.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('assinatura de outra chave ⇒ 401', async () => {
    const res = await POST(push(CORPO, assinar(CORPO, CALLBACK, 'outra-chave-de-teste')));
    expect(res.status).toBe(401);
  });

  // ⚠️ A URL configurada entra byte a byte na base string. Uma barra final a
  // mais na configuração muda o digest e reprova um push legítimo — é por isso
  // que `shopeePushCallbackUrl()` não normaliza, e é isso que o log das
  // primeiras entregas existe para revelar em produção.
  it('uma barra final na URL configurada muda o digest ⇒ 401', async () => {
    vi.stubEnv('SHOPEE_PUSH_CALLBACK_URL', `${CALLBACK}/`);
    const res = await POST(push(CORPO, assinar(CORPO, CALLBACK)));
    expect(res.status).toBe(401);

    // …e o push assinado COM a barra passa, provando que só a URL mudou.
    const ok = await POST(push(CORPO, assinar(CORPO, `${CALLBACK}/`)));
    expect(ok.status).toBe(204);
  });

  it('SHOPEE_PUSH_PARTNER_KEY ausente ⇒ 503, sem enfileirar', async () => {
    vi.stubEnv('SHOPEE_PUSH_PARTNER_KEY', '');
    const res = await POST(push(CORPO));
    expect(res.status).toBe(503);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
  });

  it('SHOPEE_PUSH_CALLBACK_URL ausente ⇒ 503, sem enfileirar', async () => {
    vi.stubEnv('SHOPEE_PUSH_CALLBACK_URL', '');
    const res = await POST(push(CORPO));
    expect(res.status).toBe(503);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('503 vence 401: não configurado responde 503 mesmo sem header', async () => {
    vi.stubEnv('SHOPEE_PUSH_PARTNER_KEY', '   ');
    const res = await POST(push(CORPO, null));
    expect(res.status).toBe(503);
  });
});

/**
 * ⚠️ A live Shopee app signs its pushes with the console's **Live Push Partner
 * Key**, a DIFFERENT value from the partner key that signs API calls. BR
 * production proved it on 2026-12-13: the console's Verify push answered 401
 * while the configured url equalled the registered one byte for byte. These
 * four cases pin the key choice from both sides, and the no-fallback rule.
 */
describe('a chave do push é SHOPEE_PUSH_PARTNER_KEY, nunca SHOPEE_PARTNER_KEY', () => {
  it('um push assinado com a chave de PUSH ⇒ 204 e enfileira', async () => {
    const res = await POST(push(CORPO, assinar(CORPO, CALLBACK, CHAVE_PUSH)));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
    expect(h.enqueue).toHaveBeenCalledWith(PAYLOAD);
  });

  // O 401 de produção, reproduzido: URL idêntica, chave errada.
  it('um push assinado com a chave de API (SHOPEE_PARTNER_KEY) ⇒ 401, ZERO enqueues', async () => {
    const res = await POST(push(CORPO, assinar(CORPO, CALLBACK, CHAVE_API)));
    expect(res.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.persist).not.toHaveBeenCalled();
  });

  // ⚠️ SEM fallback. Assinado com a chave de API de propósito: um fallback para
  // SHOPEE_PARTNER_KEY aceitaria este push (204), e é exatamente esse silêncio
  // que o 503 existe para impedir — o log tem de nomear a variável que falta.
  it('SHOPEE_PUSH_PARTNER_KEY ausente ⇒ 503 nomeando-a, mesmo com SHOPEE_PARTNER_KEY presente', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('SHOPEE_PUSH_PARTNER_KEY', '');
    const res = await POST(push(CORPO, assinar(CORPO, CALLBACK, CHAVE_API)));
    expect(res.status).toBe(503);
    expect(h.enqueue).not.toHaveBeenCalled();

    const linha = errorSpy.mock.calls.find((c) => String(c[0]).includes('não configurada'));
    expect(linha?.[1]).toEqual({ variavel: 'SHOPEE_PUSH_PARTNER_KEY' });
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(CHAVE_API);
  });

  // Verificar e enfileirar não precisam da config da API: quem lê
  // SHOPEE_PARTNER_ID/KEY é a função despachada, nas chamadas à Shopee.
  it('o receptor não lê a config da API: SHOPEE_PARTNER_ID e SHOPEE_PARTNER_KEY ausentes ⇒ ainda 204', async () => {
    vi.stubEnv('SHOPEE_PARTNER_ID', '');
    vi.stubEnv('SHOPEE_PARTNER_KEY', '');
    const res = await POST(push(CORPO));
    expect(res.status).toBe(204);
    expect(h.enqueue).toHaveBeenCalledWith(PAYLOAD);
  });
});

describe('falha de enqueue', () => {
  it('persiste para o sweep e AINDA responde 204', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('SHOPEE_TASKS_DISABLED=1'));
    const res = await POST(push(CORPO));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
    expect(h.persist).toHaveBeenCalledTimes(1);
    const [, payload, erro] = h.persist.mock.calls[0]! as unknown as [unknown, unknown, string];
    expect(payload).toEqual(PAYLOAD);
    expect(erro).toContain('enqueue falhou');
  });

  it('um ZodError no persist é descartado (204), não um 5xx', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('transporte fora do ar'));
    h.persist.mockRejectedValueOnce(new ZodError([]));
    const res = await POST(push(CORPO));
    expect(res.status).toBe(204);
    await esperarCorpoVazio(res);
  });

  // ⚠️ A ÚNICA saída não-2xx do caminho de persistência. Um erro transitório do
  // Firestore é genuinamente retentável, e a Shopee reentrega em +5 min.
  it('um erro transitório no persist é RELANÇADO (5xx ⇒ reentrega)', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('transporte fora do ar'));
    const transitorio = new Error('14 UNAVAILABLE');
    h.persist.mockRejectedValueOnce(transitorio);
    await expect(POST(push(CORPO))).rejects.toBe(transitorio);
  });

  it('um ZodError real produzido por um schema também é descartado', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('transporte fora do ar'));
    const real = z.object({ code: z.number() }).safeParse({ code: 'x' });
    h.persist.mockRejectedValueOnce(real.error);
    const res = await POST(push(CORPO));
    expect(res.status).toBe(204);
  });
});

describe('o log das primeiras entregas', () => {
  /** Só as linhas do log de entrega — o 401 e o body ilegível também usam warn. */
  function entregas(spy: { mock: { calls: unknown[][] } }): [string, Record<string, unknown>][] {
    return spy.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('entrega recebida'),
    ) as unknown as [string, Record<string, unknown>][];
  }

  it('registra URL configurada vs recebida e no MÁXIMO 8 caracteres de cada digest', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const header = assinar(CORPO);
    await POST(push(CORPO, header));

    expect(entregas(warnSpy)).toHaveLength(1);
    const [, meta] = entregas(warnSpy)[0]!;
    expect(meta.urlConfigurada).toBe(CALLBACK);
    expect(meta.urlRecebida).toBe(CALLBACK);
    expect(meta.assinaturaOk).toBe(true);
    expect(meta.bytes).toBe(Buffer.byteLength(CORPO, 'utf8'));
    expect(String(meta.digestRecebido)).toHaveLength(8);
    expect(String(meta.digestEsperado)).toHaveLength(8);
    // O NOME da variável da chave, nunca o valor.
    expect(meta.chaveDeAssinatura).toBe('SHOPEE_PUSH_PARTNER_KEY');

    // ⚠️ Nem o corpo, nem o header inteiro, nem nenhuma das duas chaves.
    const serializado = JSON.stringify(entregas(warnSpy)[0]);
    expect(serializado).not.toContain('987654');
    expect(serializado).not.toContain(header);
    expect(serializado).not.toContain(CHAVE_PUSH);
    expect(serializado).not.toContain(CHAVE_API);
  });

  // ⚠️ `bytes` descreve os BYTES que entraram no HMAC (`update(base, 'utf8')`),
  // não as unidades UTF-16 da string. Um corpo acentuado é o quase-erro: se o
  // campo voltar a ser `raw.length`, os dois números divergem aqui.
  it('conta os BYTES UTF-8 do corpo, não os caracteres', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const acentuado = '{"code":1,"timestamp":1660616278,"data":{"nome":"Camisetão"}}';
    await POST(push(acentuado));

    const [, meta] = entregas(warnSpy)[0]!;
    expect(meta.bytes).toBe(Buffer.byteLength(acentuado, 'utf8'));
    expect(meta.bytes).not.toBe(acentuado.length);
  });

  it('para de registrar depois de 5 entregas válidas', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 7; i += 1) await POST(push(CORPO));
    expect(entregas(warnSpy)).toHaveLength(5);
  });

  // Um descasamento é sempre registrado — é exatamente nele que a resposta
  // sobre QUAL URL a Shopee assina está escondida.
  it('registra TODO descasamento, mesmo depois do limite', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 5; i += 1) await POST(push(CORPO));
    warnSpy.mockClear();
    await POST(push(CORPO, assinar('{"outro":1}')));
    expect(entregas(warnSpy)).toHaveLength(1);
    const [, meta] = entregas(warnSpy)[0]!;
    expect(meta.assinaturaOk).toBe(false);
  });
});

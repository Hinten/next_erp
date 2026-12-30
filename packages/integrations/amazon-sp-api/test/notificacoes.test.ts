import { afterEach, describe, expect, it } from 'vitest';

import { type ChamadaAmazon, criarClienteSpApi, URL_BASE_SP_API } from '../src/client';
import {
  AmazonAuthError,
  AmazonConfigError,
  AmazonHttpError,
  AmazonSchemaError,
} from '../src/errors';
import { criarClienteEscritaSpApi } from '../src/escrita';
import {
  ESCOPO_NOTIFICACOES_LWA,
  type EscopoSemConcessaoLwa,
  trocarCredenciaisCliente,
  URL_TOKEN_LWA,
} from '../src/lwa';
import {
  ARN_FILA_SQS_AMAZON_REGEX,
  arnFilaSqsAmazonValido,
  assinaturaComFiltroAmazon,
  CAMINHO_ASSINATURAS,
  CAMINHO_DESTINOS,
  criarAssinaturaAmazon,
  criarDestinoSqsAmazon,
  destinosDaFilaAmazon,
  ehTipoNotificacaoAmazon,
  lerAssinaturaAmazon,
  listarDestinosAmazon,
  OPERACAO_CRIAR_ASSINATURA,
  OPERACAO_CRIAR_DESTINO,
  OPERACAO_LER_ASSINATURA,
  OPERACAO_LER_DESTINOS,
  type TipoNotificacaoAmazon,
} from '../src/notificacoes';
import { tokenRefresh200 } from './_fixtures/sandbox';
import {
  ACCESS_TOKEN,
  CLIENT_ID,
  CLIENT_SECRET,
  falha,
  json,
  mockFetch,
  requisicao,
  SEGREDOS,
  textosDoErro,
  USER_AGENT,
} from './_helpers/mockFetch';

/** A synthetic ARN: a made-up account, never a real one. */
const ARN = 'arn:aws:sqs:us-east-1:000000000000:amazon-relay-notificacoes';
const ARN_DLQ = 'arn:aws:sqs:us-east-1:000000000000:amazon-relay-notificacoes-dlq';
const ID_DESTINO = '00000000-0000-4000-8000-000000000001';

function leitor(fetch: typeof globalThis.fetch) {
  const eventos: ChamadaAmazon[] = [];
  const c = criarClienteSpApi({
    obterCredencial: () => ({ accessToken: ACCESS_TOKEN, ref: 'sem-concessao' }),
    userAgent: USER_AGENT,
    fetch,
    gerarCorrelationId: () => 'corr-1',
    agora: () => 1_000,
    onChamada: (e) => eventos.push(e),
  });
  return { c, eventos };
}

function escritor(fetch: typeof globalThis.fetch) {
  const eventos: ChamadaAmazon[] = [];
  const c = criarClienteEscritaSpApi({
    obterCredencial: () => ({ accessToken: ACCESS_TOKEN, ref: 'ref-A' }),
    userAgent: USER_AGENT,
    fetch,
    gerarCorrelationId: () => 'corr-1',
    agora: () => 1_000,
    onChamada: (e) => eventos.push(e),
  });
  return { c, eventos };
}

/** Every request a test made: the LWA form POST, a body-less GET or a JSON POST to SP-API. */
const vistas: { url: URL; init: RequestInit }[] = [];
function registrar(f: { mock: { calls: unknown[][] } }): void {
  for (let i = 0; i < f.mock.calls.length; i++) {
    const { url, init } = requisicao(f as Parameters<typeof requisicao>[0], i);
    vistas.push({ url, init });
  }
}
afterEach(() => {
  for (const { url, init } of vistas) {
    const lwa = `${url.origin}${url.pathname}` === URL_TOKEN_LWA && init.method === 'POST';
    const spApi =
      url.origin === URL_BASE_SP_API && (init.method === 'GET' || init.method === 'POST');
    expect(lwa || spApi, url.href).toBe(true);
  }
  vistas.length = 0;
});

describe('trocarCredenciaisCliente (the grantless exchange)', () => {
  const trocar = (fetch: typeof globalThis.fetch, escopo: EscopoSemConcessaoLwa) =>
    trocarCredenciaisCliente({
      aplicacao: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET },
      escopo,
      ref: 'sem-concessao',
      userAgent: USER_AGENT,
      fetch,
      gerarCorrelationId: () => 'corr-lwa',
      agora: () => 5_000,
    });

  it('sends ONE form POST with exactly grant_type, scope, client_id and client_secret', async () => {
    const f = mockFetch(() => json(tokenRefresh200));
    const t = await trocar(f, ESCOPO_NOTIFICACOES_LWA);
    registrar(f);
    expect(f).toHaveBeenCalledTimes(1);
    const { url, formulario } = requisicao(f);
    expect(url.href).toBe(URL_TOKEN_LWA);
    expect(Object.fromEntries(formulario)).toEqual({
      grant_type: 'client_credentials',
      scope: 'sellingpartnerapi::notifications',
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    });
    // A refresh token echoed by the answer is never handed back.
    expect(Object.keys(t)).not.toContain('refreshToken');
    expect(t.accessToken).toBe(ACCESS_TOKEN);
  });

  it('near miss: a scope smuggled through a cast is NOT sent — the form reads the constant', async () => {
    const f = mockFetch(() => json(tokenRefresh200));
    await trocar(f, 'sellingpartnerapi::migration' as EscopoSemConcessaoLwa);
    registrar(f);
    expect(requisicao(f).formulario.get('scope')).toBe(ESCOPO_NOTIFICACOES_LWA);
  });

  it('an invalid_client is an AmazonAuthError, and nothing secret rides the error', async () => {
    const f = mockFetch(() => json({ error: 'invalid_client', error_description: 'x' }, 401));
    const err = await falha(trocar(f, ESCOPO_NOTIFICACOES_LWA));
    registrar(f);
    expect(err).toBeInstanceOf(AmazonAuthError);
    for (const t of textosDoErro(err)) for (const s of SEGREDOS) expect(t).not.toContain(s);
  });

  it('a client secret with a trailing newline is refused before anything is sent', async () => {
    const f = mockFetch(() => json(tokenRefresh200));
    const err = await falha(
      trocarCredenciaisCliente({
        aplicacao: { clientId: CLIENT_ID, clientSecret: `${CLIENT_SECRET}\n` },
        escopo: ESCOPO_NOTIFICACOES_LWA,
        ref: 'sem-concessao',
        userAgent: USER_AGENT,
        fetch: f,
      }),
    );
    expect(err).toBeInstanceOf(AmazonConfigError);
    expect((err as AmazonConfigError).motivo).toBe('credencial-lwa');
    expect(f).not.toHaveBeenCalled();
  });
});

describe('the closed inputs', () => {
  it('the SQS ARN: a standard queue passes; its near misses do not', () => {
    expect(arnFilaSqsAmazonValido(ARN)).toBe(true);
    expect(arnFilaSqsAmazonValido(ARN_DLQ)).toBe(true); // the grammar; the APP refuses the DLQ
    expect(arnFilaSqsAmazonValido('arn:aws:sqs:sa-east-1:000000000000:fila_1')).toBe(true);
    for (const quase of [
      `${ARN}.fifo`, // FIFO: SP-API does not deliver to it
      `${ARN} `, // a pasted trailing space
      ARN.replace('000000000000', '00000000000'), // 11-digit account
      ARN.replace('arn:aws:', 'arn:aws-cn:'), // another partition
      ARN.replace(':sqs:', ':sns:'), // another service
      'https://sqs.us-east-1.amazonaws.com/000000000000/amazon-relay-notificacoes', // the URL, not the ARN
      '',
      null,
    ]) {
      expect(arnFilaSqsAmazonValido(quase), String(quase)).toBe(false);
    }
    expect(ARN_FILA_SQS_AMAZON_REGEX.flags).toBe('');
  });

  it('the notification type: the two subscribed types exactly, no fold', () => {
    expect(ehTipoNotificacaoAmazon('ORDER_CHANGE')).toBe(true);
    expect(ehTipoNotificacaoAmazon('FEED_PROCESSING_FINISHED')).toBe(true);
    for (const quase of [
      'order_change',
      'ORDER_STATUS_CHANGE',
      'ORDER_CHANGE ',
      'ANY_OFFER_CHANGED',
    ]) {
      expect(ehTipoNotificacaoAmazon(quase), quase).toBe(false);
    }
  });
});

describe('listarDestinosAmazon + destinosDaFilaAmazon', () => {
  const destino = (arn: string | null, id = ID_DESTINO) => ({
    name: 'amazon-relay-notificacoes',
    destinationId: id,
    resource: arn === null ? { eventBridge: { name: 'x' } } : { sqs: { arn } },
  });

  it('ONE GET to the destinations path, no query; an absent payload reads as empty', async () => {
    const f = mockFetch(() => json({ payload: [destino(ARN)] }));
    const { c, eventos } = leitor(f);
    const destinos = await listarDestinosAmazon(c);
    registrar(f);
    const { url, init } = requisicao(f);
    expect(url.pathname).toBe(CAMINHO_DESTINOS);
    expect(url.search).toBe('');
    expect(init.method).toBe('GET');
    expect(destinos).toHaveLength(1);
    expect(eventos.map((e) => e.operacao)).toEqual([OPERACAO_LER_DESTINOS]);

    const vazio = mockFetch(() => json({}));
    expect(await listarDestinosAmazon(leitor(vazio).c)).toEqual([]);
    registrar(vazio);
  });

  it('the queue is matched EXACTLY: the DLQ, an EventBridge one and a near-miss ARN are not it', () => {
    const destinos = [
      destino(ARN_DLQ, 'dlq'),
      destino(null, 'eb'),
      destino(`${ARN}2`, 'outra'),
      destino(ARN, 'certa'),
    ];
    expect(destinosDaFilaAmazon(destinos, ARN).map((d) => d.destinationId)).toEqual(['certa']);
    expect(destinosDaFilaAmazon(destinos, ARN.toUpperCase())).toEqual([]);
  });

  it('a destination without its id is a schema failure', async () => {
    const f = mockFetch(() => json({ payload: [{ name: 'x', resource: { sqs: { arn: ARN } } }] }));
    expect(await falha(listarDestinosAmazon(leitor(f).c))).toBeInstanceOf(AmazonSchemaError);
    registrar(f);
  });
});

describe('criarDestinoSqsAmazon', () => {
  it('ONE JSON POST whose body is exactly { name, resourceSpecification: { sqs: { arn } } }', async () => {
    const f = mockFetch(() =>
      json({ payload: { name: 'n', destinationId: ID_DESTINO, resource: { sqs: { arn: ARN } } } }),
    );
    const { c, eventos } = escritor(f);
    const r = await criarDestinoSqsAmazon(c, { nome: 'amazon-relay-notificacoes', arnFila: ARN });
    registrar(f);
    const { url, init } = requisicao(f);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe(CAMINHO_DESTINOS);
    expect(JSON.parse(String(init.body))).toEqual({
      name: 'amazon-relay-notificacoes',
      resourceSpecification: { sqs: { arn: ARN } },
    });
    expect(r.dados.payload.destinationId).toBe(ID_DESTINO);
    expect(eventos.map((e) => e.operacao)).toEqual([OPERACAO_CRIAR_DESTINO]);
  });

  it('a FIFO ARN or an empty name is refused before anything is sent', async () => {
    const f = mockFetch(() => json({}));
    const { c } = escritor(f);
    for (const entrada of [
      { nome: 'n', arnFila: `${ARN}.fifo` },
      { nome: '', arnFila: ARN },
      { nome: 'com espaço', arnFila: ARN },
    ]) {
      const err = await falha(criarDestinoSqsAmazon(c, entrada));
      expect(err).toBeInstanceOf(AmazonConfigError);
      expect((err as AmazonConfigError).motivo).toBe('notificacao');
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('a 409 is the write client’s AmazonHttpError, sent once', async () => {
    const f = mockFetch(() => json({ errors: [{ code: 'Conflict', message: 'm' }] }, 409));
    const err = await falha(criarDestinoSqsAmazon(escritor(f).c, { nome: 'n', arnFila: ARN }));
    registrar(f);
    expect(err).toBeInstanceOf(AmazonHttpError);
    expect((err as AmazonHttpError).status).toBe(409);
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('lerAssinaturaAmazon', () => {
  it('ONE GET to /subscriptions/<type>?payloadVersion=<the table’s>, for each type', async () => {
    for (const [tipo, versao] of [
      ['ORDER_CHANGE', '1.0'],
      ['FEED_PROCESSING_FINISHED', '2020-09-04'],
    ] as const) {
      const f = mockFetch(() =>
        json({
          payload: { subscriptionId: 's', payloadVersion: versao, destinationId: ID_DESTINO },
        }),
      );
      const { c, eventos } = leitor(f);
      const a = await lerAssinaturaAmazon(c, tipo);
      registrar(f);
      const { url, init } = requisicao(f);
      expect(init.method).toBe('GET');
      expect(url.pathname).toBe(`${CAMINHO_ASSINATURAS}/${tipo}`);
      expect([...url.searchParams]).toEqual([['payloadVersion', versao]]);
      expect(a?.destinationId).toBe(ID_DESTINO);
      expect(eventos.map((e) => e.operacao)).toEqual([OPERACAO_LER_ASSINATURA]);
    }
  });

  it('a 404 is “no subscription” (null); a 403 is NOT (the client’s error)', async () => {
    const nenhuma = mockFetch(() => json({ errors: [{ code: 'NotFound', message: 'm' }] }, 404));
    expect(await lerAssinaturaAmazon(leitor(nenhuma).c, 'ORDER_CHANGE')).toBeNull();
    registrar(nenhuma);
    const semPapel = mockFetch(() =>
      json({ errors: [{ code: 'Unauthorized', message: 'm' }] }, 403),
    );
    expect(await falha(lerAssinaturaAmazon(leitor(semPapel).c, 'ORDER_CHANGE'))).toBeInstanceOf(
      AmazonAuthError,
    );
    registrar(semPapel);
  });

  it('a type outside the closed set is refused before anything is sent', async () => {
    const f = mockFetch(() => json({}));
    const err = await falha(
      lerAssinaturaAmazon(leitor(f).c, 'ANY_OFFER_CHANGED' as TipoNotificacaoAmazon),
    );
    expect(err).toBeInstanceOf(AmazonConfigError);
    expect(f).not.toHaveBeenCalled();
  });

  it('a processingDirective is kept exactly as Amazon answered it', async () => {
    const diretiva = {
      eventFilter: { eventFilterType: 'ORDER_CHANGE', orderChangeTypes: ['BuyerRequestedChange'] },
    };
    const f = mockFetch(() =>
      json({
        payload: {
          subscriptionId: 's',
          payloadVersion: '1.0',
          destinationId: ID_DESTINO,
          processingDirective: diretiva,
        },
      }),
    );
    const a = await lerAssinaturaAmazon(leitor(f).c, 'ORDER_CHANGE');
    registrar(f);
    expect(a?.processingDirective).toEqual(diretiva);
  });
});

describe('assinaturaComFiltroAmazon', () => {
  const base = { subscriptionId: 's', payloadVersion: '1.0', destinationId: ID_DESTINO };

  it.each([
    [
      'an eventFilter',
      { eventFilter: { eventFilterType: 'ORDER_CHANGE', orderChangeTypes: ['OrderStatusChange'] } },
    ],
    ['a filterExpression', { filterExpression: 'has(x) && x == 1' }],
    // Coarse on purpose: a filter listing every change type still needs a person's reading.
    [
      'a filter listing every change type',
      {
        eventFilter: {
          eventFilterType: 'ORDER_CHANGE',
          orderChangeTypes: ['BuyerRequestedChange', 'DeliveryTipChange', 'OrderStatusChange'],
        },
      },
    ],
    ['an empty object', {}],
  ])('%s is a filter', (_c, processingDirective) => {
    expect(assinaturaComFiltroAmazon({ ...base, processingDirective })).toBe(true);
  });

  it('NEAR-MISS: an absent or null directive is NOT a filter', () => {
    expect(assinaturaComFiltroAmazon(base)).toBe(false);
    expect(assinaturaComFiltroAmazon({ ...base, processingDirective: null })).toBe(false);
    expect(assinaturaComFiltroAmazon({ ...base, processingDirective: undefined })).toBe(false);
  });
});

describe('criarAssinaturaAmazon', () => {
  it('ONE JSON POST whose body is exactly { payloadVersion, destinationId }, the version from the table', async () => {
    const f = mockFetch(() =>
      json({ payload: { subscriptionId: 's', payloadVersion: '1.0', destinationId: ID_DESTINO } }),
    );
    const { c, eventos } = escritor(f);
    const r = await criarAssinaturaAmazon(c, { tipo: 'ORDER_CHANGE', destinationId: ID_DESTINO });
    registrar(f);
    const { url, init } = requisicao(f);
    expect(init.method).toBe('POST');
    expect(url.pathname).toBe(`${CAMINHO_ASSINATURAS}/ORDER_CHANGE`);
    expect(url.search).toBe('');
    expect(JSON.parse(String(init.body))).toEqual({
      payloadVersion: '1.0',
      destinationId: ID_DESTINO,
    });
    expect(r.dados.payload.subscriptionId).toBe('s');
    expect(eventos.map((e) => e.operacao)).toEqual([OPERACAO_CRIAR_ASSINATURA]);
  });

  it('a destination id with a space, or a type outside the set, is refused before anything is sent', async () => {
    const f = mockFetch(() => json({}));
    const { c } = escritor(f);
    for (const entrada of [
      { tipo: 'ORDER_CHANGE' as const, destinationId: `${ID_DESTINO} ` },
      { tipo: 'ORDER_CHANGE' as const, destinationId: '' },
      { tipo: 'order_change' as TipoNotificacaoAmazon, destinationId: ID_DESTINO },
    ]) {
      const err = await falha(criarAssinaturaAmazon(c, entrada));
      expect(err).toBeInstanceOf(AmazonConfigError);
      expect((err as AmazonConfigError).motivo).toBe('notificacao');
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('a 2xx without the subscription is a schema failure (it MAY have landed: the caller re-reads)', async () => {
    const f = mockFetch(() => json({}));
    expect(
      await falha(
        criarAssinaturaAmazon(escritor(f).c, { tipo: 'ORDER_CHANGE', destinationId: ID_DESTINO }),
      ),
    ).toBeInstanceOf(AmazonSchemaError);
    registrar(f);
  });
});

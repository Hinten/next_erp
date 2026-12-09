import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { criarClienteSpApi, URL_BASE_SP_API } from '../src/client';
import { lerDefinicaoProdutoAmazon, PARENTESCO_DEFINICAO } from '../src/definicoes';
import {
  baixarEsquemaDefinicaoAmazon,
  MAX_ESQUEMA_DEFINICAO_BYTES,
  type OpcoesDownloadDefinicao,
} from '../src/documentoDefinicao';
import { AmazonDocumentoDefinicaoError, type MotivoDocumentoDefinicao } from '../src/errors';
import { PRAZO_AMAZON_MS } from '../src/prazos';
import {
  ACCESS_TOKEN,
  falha,
  json,
  observar,
  textosDoErro,
  USER_AGENT,
} from './_helpers/mockFetch';

/*
 * Every document here is built IN the test: never a real Amazon schema, never a
 * file on disk. The bucket and the signature are invented.
 */

const URL_NEUTRA = 'https://example-bucket.s3.amazonaws.com/esquema.json?X-Amz-Signature=0000';

const ESQUEMA = { type: 'object', properties: { campo_teste: { type: 'array', maxItems: 1 } } };

const bytes = (s: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(s);

type ArgsFetch = Parameters<typeof globalThis.fetch>;

/** Every document request this file's scripted fetches saw. */
const vistas: ArgsFetch[] = [];

/** A scripted `fetch`: every call recorded, a fresh `Response` per call. */
function roteiro(resposta: (...args: ArgsFetch) => Response | Promise<Response>) {
  return vi.fn(async (...args: ArgsFetch) => {
    vistas.push(args);
    return resposta(...args);
  });
}

function hrefDe(input: ArgsFetch[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

afterEach(() => {
  // Every request was a header-free GET to an object-storage host, never a redirect follower.
  const fora = vistas.filter(
    ([input, init]) =>
      !new URL(hrefDe(input)).hostname.endsWith('.amazonaws.com') ||
      Object.keys(init ?? {}).some((k) => !['method', 'redirect', 'signal'].includes(k)) ||
      init?.method !== 'GET' ||
      init.redirect !== 'error',
  );
  vistas.length = 0;
  expect(fora).toEqual([]);
});

const responde = (corpo: BodyInit | null, init: ResponseInit = {}) =>
  roteiro(() => new Response(corpo, init));

const okEsquema = () => responde(JSON.stringify(ESQUEMA));

const baixar = (fetch: typeof globalThis.fetch, url = URL_NEUTRA) =>
  baixarEsquemaDefinicaoAmazon(url, { fetch });

async function motivoDe(p: Promise<unknown>): Promise<MotivoDocumentoDefinicao> {
  const err = await falha(p);
  if (err instanceof AmazonDocumentoDefinicaoError) return err.motivo;
  throw err;
}

/** A body served one chunk per pull, counting pulls, with a `cancel` spy. */
function corpoEmPedacos(pedacos: readonly Uint8Array[]) {
  let puxados = 0;
  const cancelar = vi.fn();
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const p = pedacos[puxados];
        puxados += 1;
        if (p === undefined) controller.close();
        else controller.enqueue(p);
      },
      cancel: cancelar,
    },
    { highWaterMark: 0 },
  );
  return { stream, cancelar, puxados: () => puxados };
}

/** A JSON object of exactly `total` bytes, its one string padded with `letra`. */
function jsonDe(total: number, letra = 'x'): Uint8Array<ArrayBuffer> {
  const cheio = bytes(`{"a":"${letra.repeat((total - 8) / bytes(letra).length)}"}`);
  expect(cheio).toHaveLength(total);
  return cheio;
}

describe('baixarEsquemaDefinicaoAmazon: the URL', () => {
  it.each([
    ['the suffix as a subdomain of a foreign host', 'https://amazonaws.com.evil.test/x.json'],
    ['http:', 'http://example-bucket.s3.amazonaws.com/x.json'],
    ['a port', 'https://example-bucket.s3.amazonaws.com:8443/x.json'],
    ['userinfo', 'https://user:pw@example-bucket.s3.amazonaws.com/x.json'],
    ['the model’s own sandbox link', 'https://schema-url'],
    ['empty', ''],
  ])('★ %s is refused BEFORE fetch (url-invalida)', async (_caso, url) => {
    const f = okEsquema();
    expect(await motivoDe(baixar(f, url))).toBe('url-invalida');
    expect(f).not.toHaveBeenCalled();
  });

  it.each([URL_NEUTRA, 'https://x.s3.sa-east-1.amazonaws.com/x.json?X-Amz-Signature=0000'])(
    '★ NEAR-MISS: %s is fetched',
    async (url) => {
      const f = okEsquema();
      expect((await baixar(f, url)).esquema).toEqual(ESQUEMA);
      expect(f).toHaveBeenCalledTimes(1);
      expect(hrefDe(f.mock.calls[0]?.[0] ?? '')).toBe(url);
    },
  );
});

describe('baixarEsquemaDefinicaoAmazon: the request', () => {
  it('★ the access token of the SP-API client never reaches the document request', async () => {
    const pedidos: ArgsFetch[] = [];
    // ONE fetch for both calls, as the app wires it.
    const f = vi.fn(async (...args: ArgsFetch) => {
      pedidos.push(args);
      if (!hrefDe(args[0]).startsWith(URL_BASE_SP_API)) return json(ESQUEMA);
      return json({
        productType: 'LUGGAGE',
        schema: { link: { resource: URL_NEUTRA }, checksum: 'checksum-teste==' },
      });
    });
    const leitor = criarClienteSpApi({
      obterCredencial: () => ({ accessToken: ACCESS_TOKEN, ref: 'ref-A' }),
      userAgent: USER_AGENT,
      fetch: f,
    });
    const { dados } = await lerDefinicaoProdutoAmazon(leitor, {
      tipoProduto: 'LUGGAGE',
      parentesco: PARENTESCO_DEFINICAO.nenhum,
      sellerId: 'SELLER-TESTE',
    });
    await baixar(f, dados.schema.link.resource);

    const [spApi, documento] = pedidos;
    // Anti-vacuity: the first request does carry the token.
    expect(JSON.stringify(spApi?.[1])).toContain(ACCESS_TOKEN);
    expect(hrefDe(documento?.[0] ?? '')).toBe(URL_NEUTRA);
    expect(documento?.[1]).not.toHaveProperty('headers');
    expect(JSON.stringify(documento)).not.toContain(ACCESS_TOKEN);
  });

  it('★ a redirect is never followed: fetch refuses it (TypeError) → rede', async () => {
    const f = roteiro((_input, init) => {
      if (init?.redirect === 'error') throw new TypeError('fetch failed');
      return json(ESQUEMA);
    });
    expect(await motivoDe(baixar(f))).toBe('rede');
    // ONE request: a network failure is never tried again here.
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('a missing fetch is a TypeError, never a retryable motivo', async () => {
    // @ts-expect-error — `fetch` is REQUIRED: there is no global default.
    const semFetch: OpcoesDownloadDefinicao = {};
    const err = await falha(baixarEsquemaDefinicaoAmazon(URL_NEUTRA, semFetch));
    expect(err).toBeInstanceOf(TypeError);
    expect(err).not.toBeInstanceOf(AmazonDocumentoDefinicaoError);
    for (const t of textosDoErro(err)) expect(t).not.toMatch(/amazonaws|X-Amz/i);
  });
});

describe('baixarEsquemaDefinicaoAmazon: the answer', () => {
  it('★ the parsed object and the size in BYTES, and no copy of the text', async () => {
    const texto = '{ "título": "é" }\n';
    expect(await baixar(responde(texto))).toEqual({
      esquema: { título: 'é' },
      bytes: texto.length + 2,
    });
  });

  it.each<[number, MotivoDocumentoDefinicao]>([
    [403, 'expirado'],
    [400, 'http'],
    [401, 'http'],
    [404, 'http'],
    [429, 'http'],
    [500, 'http'],
    [206, 'http'],
  ])('★ HTTP %i → %s with its status, the body cancelled unread', async (status, motivo) => {
    const { stream, cancelar, puxados } = corpoEmPedacos([bytes(JSON.stringify(ESQUEMA))]);
    const err = await falha(baixar(responde(stream, { status })));
    expect(err).toBeInstanceOf(AmazonDocumentoDefinicaoError);
    expect(err).toMatchObject({ motivo, status });
    expect(cancelar).toHaveBeenCalledTimes(1);
    expect(puxados()).toBe(0);
  });

  it('NEAR-MISS: a refused answer with no body keeps its motivo (never rede)', async () => {
    expect(await motivoDe(baixar(responde(null, { status: 403 })))).toBe('expirado');
  });

  it.each<[string, BodyInit | null]>([
    ['an array', '[{"a":1}]'],
    ['null', 'null'],
    ['a string', '"text"'],
    ['a number', '7'],
    ['HTML', '<html><body>erro</body></html>'],
    ['an empty body', null],
    ['a cut document', '{"a":1'],
    ['malformed UTF-8 inside a string', new Uint8Array([...bytes('{"a":"'), 0xff, 0x22, 0x7d])],
  ])('★ a 200 body that is %s → json-invalido', async (_caso, corpo) => {
    expect(await motivoDe(baixar(responde(corpo)))).toBe('json-invalido');
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['an empty object', '{}', {}],
    ['a multi-byte character', '{"a":"é"}', { a: 'é' }],
    ['a byte order mark before the object', '﻿{"a":1}', { a: 1 }],
  ])('NEAR-MISS: %s is read', async (_caso, corpo, esquema) => {
    expect((await baixar(responde(corpo))).esquema).toEqual(esquema);
  });
});

describe('baixarEsquemaDefinicaoAmazon: the size cap', () => {
  const MAX = MAX_ESQUEMA_DEFINICAO_BYTES;

  it('★ exactly 4 MiB passes', async () => {
    expect(MAX).toBe(4 * 1024 * 1024);
    const r = await baixar(responde(jsonDe(MAX)));
    expect(r.bytes).toBe(MAX);
    expect(r.esquema.a).toHaveLength(MAX - 8);
  });

  it('★ NEAR-MISS: one byte more is grande-demais, cancelled on the chunk that passes it', async () => {
    const cheio = jsonDe(MAX + 1);
    const { stream, cancelar, puxados } = corpoEmPedacos([
      cheio.subarray(0, MAX),
      cheio.subarray(MAX),
      bytes(' '),
    ]);
    expect(await motivoDe(baixar(responde(stream)))).toBe('grande-demais');
    expect(cancelar).toHaveBeenCalledTimes(1);
    expect(puxados()).toBe(2);
  });

  it('★ the cap counts BYTES, not characters: a two-byte text of half the length is refused', async () => {
    const cheio = jsonDe(MAX + 2, 'é');
    expect(new TextDecoder().decode(cheio).length).toBeLessThan(MAX);
    expect(await motivoDe(baixar(responde(cheio)))).toBe('grande-demais');
    expect((await baixar(responde(jsonDe(MAX, 'é')))).bytes).toBe(MAX);
  });

  it('★ a false Content-Length decides nothing, small or large', async () => {
    const pequeno = { headers: { 'content-length': '10' } };
    expect(await motivoDe(baixar(responde(jsonDe(MAX + 1), pequeno)))).toBe('grande-demais');
    const enorme = { headers: { 'content-length': String(MAX * 10) } };
    expect((await baixar(responde(JSON.stringify(ESQUEMA), enorme))).esquema).toEqual(ESQUEMA);
  });
});

describe('baixarEsquemaDefinicaoAmazon: the ladder', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Accepts the connection and never answers; rejects with the signal's reason on abort. */
  const nuncaResponde = () =>
    roteiro(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );

  /** 200 headers, then a body that stalls until the signal aborts. */
  const travaNoCorpo = () =>
    roteiro((_input, init) => {
      const corpo = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes('{"a":'));
          init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason), {
            once: true,
          });
        },
      });
      return new Response(corpo);
    });

  it.each([
    ['no answer at all', nuncaResponde],
    ['a body that stalls', travaNoCorpo],
  ])('★ %s: pending 1 ms before 20 s, cut at 20 s → prazo, timer released', async (_c, criar) => {
    expect(PRAZO_AMAZON_MS.documento).toBe(20_000);
    const { estado, pronto } = observar(baixar(criar()));
    await vi.advanceTimersByTimeAsync(PRAZO_AMAZON_MS.documento - 1);
    expect(estado.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pronto;
    expect(estado.valor).toBeInstanceOf(AmazonDocumentoDefinicaoError);
    expect(estado.valor).toMatchObject({ motivo: 'prazo', status: null, cause: undefined });
    for (const t of textosDoErro(estado.valor)) expect(t).not.toMatch(/amazonaws|X-Amz/i);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('★ the caller’s abort is rethrown as itself, even a TypeError: before the call and mid-flight', async () => {
    const antes = AbortSignal.abort(new TypeError('motivo do chamador'));
    const f = okEsquema();
    await expect(baixarEsquemaDefinicaoAmazon(URL_NEUTRA, { fetch: f, sinal: antes })).rejects.toBe(
      antes.reason,
    );
    expect(f).not.toHaveBeenCalled();

    const durante = new AbortController();
    const p = baixarEsquemaDefinicaoAmazon(URL_NEUTRA, {
      fetch: nuncaResponde(),
      sinal: durante.signal,
    });
    durante.abort(new TypeError('cancelado'));
    await expect(p).rejects.toBe(durante.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('★ our own refusal comes before the deadline AND before the caller’s abort', async () => {
    const chamador = new AbortController();
    // Too large at once; the stream's cancel ends only after the 20 s.
    const corpo = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(jsonDe(MAX_ESQUEMA_DEFINICAO_BYTES + 1));
      },
      cancel: () =>
        new Promise<void>((pronto) => {
          setTimeout(pronto, PRAZO_AMAZON_MS.documento + 2);
        }),
    });
    const { estado, pronto } = observar(
      baixarEsquemaDefinicaoAmazon(URL_NEUTRA, {
        fetch: responde(corpo),
        sinal: chamador.signal,
      }),
    );
    await vi.advanceTimersByTimeAsync(PRAZO_AMAZON_MS.documento + 1);
    // Anti-vacuity: the deadline has fired, and the download is still open.
    expect(estado.settled).toBe(false);
    chamador.abort(new RangeError('cancelado'));
    await vi.advanceTimersByTimeAsync(1);
    await pronto;
    expect(estado.valor).toBeInstanceOf(AmazonDocumentoDefinicaoError);
    expect(estado.valor).toMatchObject({ motivo: 'grande-demais' });
  });

  it('★ the deadline comes before a caller’s abort that arrives after it', async () => {
    const chamador = new AbortController();
    // Rejects 10 ms AFTER the signal aborts: room for the caller to abort too.
    const lento = roteiro(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            setTimeout(() => reject(init.signal?.reason), 10);
          });
        }),
    );
    const { estado, pronto } = observar(
      baixarEsquemaDefinicaoAmazon(URL_NEUTRA, { fetch: lento, sinal: chamador.signal }),
    );
    await vi.advanceTimersByTimeAsync(PRAZO_AMAZON_MS.documento);
    expect(estado.settled).toBe(false);
    chamador.abort(new RangeError('cancelado'));
    await vi.advanceTimersByTimeAsync(10);
    await pronto;
    expect(estado.valor).toBeInstanceOf(AmazonDocumentoDefinicaoError);
    expect(estado.valor).toMatchObject({ motivo: 'prazo' });
  });

  it('a TypeError from the stream mid-body → rede; anything else is rethrown as itself', async () => {
    const quebra = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes('{"a":'));
        controller.error(new TypeError('terminated'));
      },
    });
    expect(await motivoDe(baixar(responde(quebra)))).toBe('rede');
    const estranho = new RangeError('outra coisa');
    const f = roteiro(() => {
      throw estranho;
    });
    await expect(baixar(f)).rejects.toBe(estranho);
  });
});

describe('★ no download error carries the URL, its host, a query value or a document byte', () => {
  const HOST = 'sentinela-host.s3.amazonaws.com';
  const URL_SENTINELA = `https://${HOST}/SENTINELA/x.json?X-Amz-Signature=SENTINELA-ASSINATURA`;

  it.each<[MotivoDocumentoDefinicao, string, () => typeof globalThis.fetch]>([
    ['url-invalida', URL_SENTINELA.replace('https:', 'http:'), okEsquema],
    ['expirado', URL_SENTINELA, () => responde(URL_SENTINELA, { status: 403 })],
    ['http', URL_SENTINELA, () => responde(URL_SENTINELA, { status: 500 })],
    ['grande-demais', URL_SENTINELA, () => responde(jsonDe(MAX_ESQUEMA_DEFINICAO_BYTES + 1))],
    ['json-invalido', URL_SENTINELA, () => responde(URL_SENTINELA)],
    [
      'rede',
      URL_SENTINELA,
      () =>
        roteiro(() => {
          // A platform error that names the host: it must not ride the error.
          throw new TypeError(`getaddrinfo ENOTFOUND ${HOST} ${URL_SENTINELA}`);
        }),
    ],
  ])('%s', async (motivo, url, criar) => {
    const err = await falha(baixar(criar(), url));
    expect(err).toBeInstanceOf(AmazonDocumentoDefinicaoError);
    expect(err).toMatchObject({ motivo, cause: undefined, refCredencial: null });
    for (const t of textosDoErro(err)) {
      expect(t).not.toMatch(/sentinela|amazonaws|X-Amz/i);
    }
  });
});

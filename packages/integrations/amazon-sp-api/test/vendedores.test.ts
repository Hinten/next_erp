import { afterEach, describe, expect, it } from 'vitest';

import {
  type ChamadaAmazon,
  criarClienteSpApi,
  MARKETPLACE_ID_BR,
  URL_BASE_SP_API,
} from '../src/client';
import { AmazonAuthError, AmazonSchemaError } from '../src/errors';
import {
  CAMINHO_PARTICIPACOES,
  lerParticipacoesAmazon,
  OPERACAO_PARTICIPACOES,
  participacoesAmazonSchema,
  participaDoMarketplaceBr,
} from '../src/vendedores';
import { participacoes200 } from './_fixtures/sandbox';
import {
  ACCESS_TOKEN,
  falha,
  json,
  mockFetch,
  requisicao,
  USER_AGENT,
  verificarFormaDasRequisicoesSpApi,
} from './_helpers/mockFetch';

afterEach(verificarFormaDasRequisicoesSpApi);

function leitor(fetch: typeof globalThis.fetch) {
  const eventos: ChamadaAmazon[] = [];
  const c = criarClienteSpApi({
    obterCredencial: () => ({ accessToken: ACCESS_TOKEN, ref: 'ref-A' }),
    userAgent: USER_AGENT,
    fetch,
    gerarCorrelationId: () => 'corr-1',
    agora: () => 1_000,
    onChamada: (e) => eventos.push(e),
  });
  return { c, eventos };
}

/** Brazil's row, as the model shapes one (the store name dropped, as the fixture does). */
const linhaBr = (isParticipating: unknown, hasSuspendedListings: unknown = false) => ({
  marketplace: { id: MARKETPLACE_ID_BR, countryCode: 'BR', name: 'Amazon.com.br' },
  participation: { isParticipating, hasSuspendedListings },
});

describe('lerParticipacoesAmazon', () => {
  it('sends ONE GET to exactly the model path, with no query, and parses the sandbox 200', async () => {
    const f = mockFetch(() => json(participacoes200));
    const { c, eventos } = leitor(f);
    const r = await lerParticipacoesAmazon(c);

    expect(f).toHaveBeenCalledTimes(1);
    const { url, init } = requisicao(f);
    expect(url.origin).toBe(URL_BASE_SP_API);
    expect(url.pathname).toBe(CAMINHO_PARTICIPACOES);
    expect(url.search).toBe('');
    expect(init.method).toBe('GET');
    expect(r.dados.payload?.[0]?.marketplace?.id).toBe('ATVPDKIKX0DER');
    expect(eventos.map((e) => e.operacao)).toEqual([OPERACAO_PARTICIPACOES]);
  });

  it('a 403 (a missing role) is the client’s AmazonAuthError, as-is', async () => {
    const f = mockFetch(() => json({ errors: [{ code: 'Unauthorized', message: 'm' }] }, 403));
    const err = await falha(lerParticipacoesAmazon(leitor(f).c));
    expect(err).toBeInstanceOf(AmazonAuthError);
    expect((err as AmazonAuthError).status).toBe(403);
  });

  it('a payload that is not an array is a schema failure, never a guess', async () => {
    const f = mockFetch(() => json({ payload: { marketplace: { id: MARKETPLACE_ID_BR } } }));
    expect(await falha(lerParticipacoesAmazon(leitor(f).c))).toBeInstanceOf(AmazonSchemaError);
  });
});

describe('participaDoMarketplaceBr', () => {
  const ler = (corpo: unknown) => participaDoMarketplaceBr(participacoesAmazonSchema.parse(corpo));

  it('participa: Brazil listed with isParticipating exactly true', () => {
    expect(ler({ payload: [linhaBr(true, true)] })).toEqual({
      br: 'participa',
      anunciosSuspensos: true,
    });
    expect(ler({ payload: [linhaBr(true)] }).anunciosSuspensos).toBe(false);
  });

  it('the sandbox example (a US store only) is ausente: another store never counts', () => {
    expect(ler(participacoes200)).toEqual({ br: 'ausente', anunciosSuspensos: null });
  });

  it('nao-participa: Brazil listed, isParticipating false or missing', () => {
    expect(ler({ payload: [linhaBr(false)] }).br).toBe('nao-participa');
    expect(
      ler({ payload: [{ marketplace: { id: MARKETPLACE_ID_BR }, participation: null }] }).br,
    ).toBe('nao-participa');
  });

  it('the id is compared EXACTLY: a case fold or a stray space is another store', () => {
    for (const id of [MARKETPLACE_ID_BR.toLowerCase(), ` ${MARKETPLACE_ID_BR}`]) {
      expect(ler({ payload: [{ ...linhaBr(true), marketplace: { id } }] }).br).toBe('ausente');
    }
  });

  it('no payload at all, or an empty one, is ausente', () => {
    expect(ler({}).br).toBe('ausente');
    expect(ler({ payload: [] }).br).toBe('ausente');
    expect(ler({ payload: null }).br).toBe('ausente');
  });

  it('two Brazil rows: any participating one wins', () => {
    expect(ler({ payload: [linhaBr(false), linhaBr(true)] }).br).toBe('participa');
  });
});

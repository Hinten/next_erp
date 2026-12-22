/**
 * `clienteDefinicoes.ts`: the definition answered WITHOUT its pre-signed link, and the download
 * places (two at once, a third answered `ocupado` at once, and every exit — a value, a throw, an
 * abort before or during the download — releases its place). Every link and schema here is
 * invented.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  AmazonDocumentoDefinicaoError,
  type DefinicaoProdutoAmazon,
} from '@delfrance/integrations-amazon-sp-api';

import {
  DOWNLOADS_DEFINICAO_OCUPADOS,
  MAX_DOWNLOADS_DEFINICAO_SIMULTANEOS,
  comVagaDeDownloadDefinicao,
  downloadsDefinicaoEmCurso,
  separarLinkDaDefinicao,
} from './clienteDefinicoes';

const LINK = 'https://bucket-teste.s3.amazonaws.com/esquema?X-Amz-Signature=0000';

const DEFINICAO: DefinicaoProdutoAmazon = {
  productType: 'TIPO_TESTE',
  schema: { link: { resource: LINK }, checksum: 'AbC+/teste==' },
  displayName: null,
  productTypeVersion: null,
  propertyGroups: {},
};

type OpcoesDownload = Parameters<ReturnType<typeof separarLinkDaDefinicao>['baixarEsquema']>[0];

/** The download of {@link DEFINICAO}'s schema, as the service reaches it. */
const baixar = (opcoes: OpcoesDownload) => separarLinkDaDefinicao(DEFINICAO).baixarEsquema(opcoes);

/** A `fetch` that answers only when the request's signal aborts (then rejects with its reason). */
const fetchQueEspera: typeof globalThis.fetch = (_url, init) =>
  new Promise<Response>((_resolve, reject) => {
    const sinal = init?.signal;
    sinal?.addEventListener('abort', () => {
      reject(sinal.reason);
    });
  });

afterEach(() => {
  expect(downloadsDefinicaoEmCurso()).toBe(0);
});

describe('the download places', () => {
  it('two at once; a third is answered `ocupado` at once, running nothing', async () => {
    expect(MAX_DOWNLOADS_DEFINICAO_SIMULTANEOS).toBe(2);
    let soltar = (): void => undefined;
    const portao = new Promise<void>((r) => {
      soltar = r;
    });
    const rodou: number[] = [];
    const vaga = (n: number) =>
      comVagaDeDownloadDefinicao(async () => {
        rodou.push(n);
        await portao;
        return n;
      });
    const a = vaga(1);
    const b = vaga(2);
    expect(downloadsDefinicaoEmCurso()).toBe(2);
    expect(await vaga(3)).toBe(DOWNLOADS_DEFINICAO_OCUPADOS);
    expect(rodou).toEqual([1, 2]);
    soltar();
    expect(await Promise.all([a, b])).toEqual([1, 2]);
    // The places are free again.
    expect(await comVagaDeDownloadDefinicao(() => Promise.resolve('de novo'))).toBe('de novo');
  });

  it('★ a throw releases its place', async () => {
    await expect(
      comVagaDeDownloadDefinicao(() =>
        baixar({ fetch: () => Promise.resolve(new Response('x', { status: 500 })) }),
      ),
    ).rejects.toBeInstanceOf(AmazonDocumentoDefinicaoError);
    expect(downloadsDefinicaoEmCurso()).toBe(0);
  });

  it('★ an abort BEFORE the download releases its place, and is rethrown as itself', async () => {
    const controle = new AbortController();
    controle.abort(new DOMException('cancelado', 'AbortError'));
    await expect(
      comVagaDeDownloadDefinicao(() => baixar({ fetch: fetchQueEspera, sinal: controle.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('★ an abort DURING the download releases its place', async () => {
    const controle = new AbortController();
    const p = comVagaDeDownloadDefinicao(() =>
      baixar({ fetch: fetchQueEspera, sinal: controle.signal }),
    );
    expect(downloadsDefinicaoEmCurso()).toBe(1);
    controle.abort(new DOMException('cancelado', 'AbortError'));
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('the download reads the definition’s link, with no header, and answers the parsed schema', async () => {
    const pedidos: { url: string; init: RequestInit | undefined }[] = [];
    const r = await baixar({
      fetch: (url, init) => {
        pedidos.push({ url: String(url), init });
        return Promise.resolve(new Response('{"type":"object"}'));
      },
    });
    expect(r).toEqual({ esquema: { type: 'object' }, bytes: 17 });
    expect(pedidos.map((p) => p.url)).toEqual([LINK]);
    expect(pedidos[0]?.init?.headers).toBeUndefined();
  });
});

describe('the pre-signed link stays in this module', () => {
  it('★ the definition answered holds the checksum and every other field, never the link', () => {
    const { definicao } = separarLinkDaDefinicao(DEFINICAO);
    expect(definicao).toEqual({
      productType: 'TIPO_TESTE',
      schema: { checksum: 'AbC+/teste==' },
      displayName: null,
      productTypeVersion: null,
      propertyGroups: {},
    });
    expect(JSON.stringify(definicao)).not.toContain('X-Amz-Signature');
    expect(JSON.stringify(definicao)).not.toContain('bucket-teste');
  });
});

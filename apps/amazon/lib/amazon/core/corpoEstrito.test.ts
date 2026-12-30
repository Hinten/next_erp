/** The strict body read: the bound, the JSON, the schema, and what a refusal may name. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CAMINHO_DO_CORPO, CHAVE_SEM_NOME, lerCorpoEstrito } from './corpoEstrito';

const MAX = 64;
const schema = z.object({ conta: z.string(), itens: z.array(z.string()).optional() }).strict();

const pedido = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request('http://localhost/teste', {
    method: 'POST',
    headers,
    body,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit);

const ler = (body: BodyInit | null, max = 1024, headers?: Record<string, string>) =>
  lerCorpoEstrito(pedido(body, headers), schema, max);

const recusado = (...issues: string[]) => ({ ok: false, issues });

describe('★ the body', () => {
  it('a valid one comes back as the schema gives it', async () => {
    expect(await ler('{"conta":"a","itens":["x"]}')).toEqual({
      ok: true,
      corpo: { conta: 'a', itens: ['x'] },
    });
  });

  it('★ exactly the bound is read; NEAR-MISS: one byte more is refused', async () => {
    const comBytes = (n: number) => {
      const vazio = '{"conta":""}';
      return `{"conta":"${'x'.repeat(n - vazio.length)}"}`;
    };
    expect((await ler(comBytes(MAX), MAX)).ok).toBe(true);
    expect(await ler(comBytes(MAX + 1), MAX)).toEqual(recusado(CAMINHO_DO_CORPO));
  });

  it('★ the bound counts BYTES: a text under it in characters is refused', async () => {
    const texto = `{"conta":"${'ç'.repeat(40)}"}`;
    expect(texto.length).toBeLessThan(MAX);
    expect(await ler(texto, MAX)).toEqual(recusado(CAMINHO_DO_CORPO));
  });

  it('a stream with no declared length stops at the bound', async () => {
    let puxados = 0;
    let cancelado = false;
    const fluxo = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          puxados += 1;
          c.enqueue(new Uint8Array(MAX));
        },
        cancel() {
          cancelado = true;
        },
      },
      { highWaterMark: 0 },
    );
    expect(await ler(fluxo, MAX)).toEqual(recusado(CAMINHO_DO_CORPO));
    expect(puxados).toBe(2);
    expect(cancelado).toBe(true);
  });

  it('★ a body DECLARED too large is refused before its first byte; NEAR-MISS: declared at the bound, it is read', async () => {
    const texto = '{"conta":"a"}';
    const fluxo = () => {
      let puxados = 0;
      const corpo = new ReadableStream<Uint8Array>(
        {
          pull(c) {
            puxados += 1;
            c.enqueue(new TextEncoder().encode(texto));
            c.close();
          },
        },
        { highWaterMark: 0 },
      );
      return { corpo, puxados: () => puxados };
    };
    const grande = fluxo();
    expect(await ler(grande.corpo, MAX, { 'content-length': String(MAX + 1) })).toEqual(
      recusado(CAMINHO_DO_CORPO),
    );
    expect(grande.puxados()).toBe(0);
    const cabe = fluxo();
    expect(await ler(cabe.corpo, MAX, { 'content-length': String(MAX) })).toEqual({
      ok: true,
      corpo: { conta: 'a' },
    });
  });

  it.each<[string, BodyInit | null]>([
    ['no body', null],
    ['an empty body', ''],
    ['a text that is not JSON', 'conta=a'],
    ['a cut JSON', '{"conta":"a"'],
    ['null', 'null'],
    ['a list', '[{"conta":"a"}]'],
    ['a string', '"conta"'],
  ])('%s ⇒ the whole body is named', async (_c, corpo) => {
    expect(await ler(corpo)).toEqual(recusado(CAMINHO_DO_CORPO));
  });

  it('★ a stream that breaks is thrown as it is, never answered as a bad body', async () => {
    const erro = new Error('conexão caiu');
    const fluxo = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(erro);
      },
    });
    await expect(ler(fluxo)).rejects.toBe(erro);
  });
});

describe('★ what a refusal names: field paths, never a value', () => {
  it('each path once, sorted, an item by its position', async () => {
    const r = await ler('{"itens":["x",1,2]}');
    expect(r).toEqual(recusado('conta', 'itens.1', 'itens.2'));
  });

  it('★ an unknown key is named only when it reads as a name; NEAR-MISSES are masked', async () => {
    expect(await ler('{"conta":"a","extra_Key":1}')).toEqual(recusado('extra_Key'));
    for (const chave of ['SKU-1', 'com espaço', 'chave1', '', 'x'.repeat(33), 'ação']) {
      const r = await ler(JSON.stringify({ conta: 'a', [chave]: 1 }));
      expect(r, chave).toEqual(recusado(CHAVE_SEM_NOME));
    }
    expect(await ler(JSON.stringify({ conta: 'a', ['x'.repeat(32)]: 1 }))).toEqual(
      recusado('x'.repeat(32)),
    );
  });

  it('★ sorted: not in the order the schema found them', async () => {
    expect(await ler('{"itens":[1],"z":1,"b":2}')).toEqual(recusado('b', 'conta', 'itens.0', 'z'));
  });

  it('★ a key inside the body is held to the same rule: of a record, or an unknown one', async () => {
    const aninhado = z
      .object({
        linhas: z.record(z.string(), z.number()).optional(),
        item: z.object({ a: z.number() }).strict().optional(),
      })
      .strict();
    const r = (corpo: unknown) => lerCorpoEstrito(pedido(JSON.stringify(corpo)), aninhado, 1024);
    expect(await r({ linhas: { 'SKU-1': 'x', cor: 'y' } })).toEqual(
      recusado(`linhas.${CHAVE_SEM_NOME}`, 'linhas.cor'),
    );
    expect(await r({ item: { a: 1, 'SKU-1': 1, extra: 1 } })).toEqual(
      recusado(`item.${CHAVE_SEM_NOME}`, 'item.extra'),
    );
  });

  it('several masked keys are one entry', async () => {
    expect(await ler('{"conta":"a","SKU-1":1,"SKU-2":2,"b":3}')).toEqual(
      recusado(CHAVE_SEM_NOME, 'b'),
    );
  });

  it('★ a refused VALUE is not in the answer', async () => {
    const r = await ler('{"conta":{"valor-plantado":1},"itens":"valor-plantado"}');
    expect(r).toEqual(recusado('conta', 'itens'));
  });
});

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { fetchDeEgressoShopee } from './egressoShopee';

/**
 * The static-egress transport (#1531), driven against a REAL proxy on loopback.
 *
 * A fake dispatcher would prove only that a dispatcher was passed; what has to
 * hold is that the request actually REACHES the proxy, that an `https://`
 * target crosses it as a CONNECT tunnel (so TLS stays end to end and the proxy
 * never sees the `access_token`), and that the package's two body shapes —
 * JSON and the multipart `FormData` of `upload_image` / `upload_invoice_doc` —
 * survive the hop from Node's built-in classes into the npm undici copy.
 * Nothing here leaves the machine: the HTTPS case is refused BY the proxy.
 */

interface Registro {
  readonly tipo: 'connect' | 'absoluta';
  readonly alvo: string;
}

let proxy: Server;
let alvo: Server;
let proxyUrl: string;
let alvoOrigem: string;
let registros: Registro[] = [];

/** The proxy refuses a CONNECT to this authority, as tinyproxy's filter would. */
const AUTORIDADE_RECUSADA = 'openplatform.shopee.com.br:443';

function corpoDe(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const partes: Buffer[] = [];
    req.on('data', (c: Buffer) => partes.push(c));
    req.on('end', () => resolve(Buffer.concat(partes)));
    req.on('error', reject);
  });
}

function ouvir(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

beforeAll(async () => {
  // The target: echoes what arrived, so a test can assert the body made it.
  alvo = createServer((req, res) => {
    void corpoDe(req).then((corpo) => {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          metodo: req.method,
          caminho: req.url,
          tipo: req.headers['content-type'] ?? null,
          corpo: corpo.toString('utf8'),
        }),
      );
    });
  });
  const portaAlvo = await ouvir(alvo);
  alvoOrigem = `http://127.0.0.1:${portaAlvo}`;

  proxy = createServer((req, res) => {
    // Absolute-form request (an undici that does not tunnel plain http).
    registros.push({ tipo: 'absoluta', alvo: new URL(req.url ?? '').host });
    void corpoDe(req).then(async (corpo) => {
      const resposta = await fetch(req.url ?? '', {
        method: req.method ?? 'GET',
        headers: { 'content-type': req.headers['content-type'] ?? 'text/plain' },
        ...(corpo.length > 0 ? { body: new Uint8Array(corpo) } : {}),
      });
      res.statusCode = resposta.status;
      res.end(await resposta.text());
    });
  });
  proxy.on('connect', (req: IncomingMessage, cliente: Socket, cabeca: Buffer) => {
    const autoridade = req.url ?? '';
    registros.push({ tipo: 'connect', alvo: autoridade });
    if (autoridade === AUTORIDADE_RECUSADA) {
      cliente.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const [host, porta] = autoridade.split(':');
    const servidor = connect(Number(porta), host, () => {
      cliente.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      servidor.write(cabeca);
      servidor.pipe(cliente);
      cliente.pipe(servidor);
    });
    servidor.on('error', () => cliente.destroy());
    cliente.on('error', () => servidor.destroy());
  });
  proxyUrl = `http://127.0.0.1:${await ouvir(proxy)}`;
});

afterAll(async () => {
  await new Promise<void>((r) => proxy.close(() => r()));
  await new Promise<void>((r) => alvo.close(() => r()));
});

afterEach(() => {
  registros = [];
  vi.unstubAllGlobals();
});

describe('fetchDeEgressoShopee — sem proxy', () => {
  it('lê globalThis.fetch na HORA da chamada, não na construção', async () => {
    // Late binding is what keeps `vi.stubGlobal('fetch', …)` in every other
    // suite and the capture script's guard working: the package's old default
    // was `c.fetch ?? globalThis.fetch`, read per client.
    const transporte = fetchDeEgressoShopee(null);
    const falso = vi.fn(async () => new Response('stub'));
    vi.stubGlobal('fetch', falso);

    const resposta = await transporte('https://openplatform.shopee.com.br/x');

    expect(await resposta.text()).toBe('stub');
    expect(falso).toHaveBeenCalledOnce();
  });
});

describe('fetchDeEgressoShopee — com proxy', () => {
  it('a requisição ATRAVESSA o proxy e chega ao alvo', async () => {
    const transporte = fetchDeEgressoShopee(proxyUrl);

    const resposta = await transporte(`${alvoOrigem}/api/v2/shop/get_shop_info?x=1`);

    expect(resposta.status).toBe(200);
    expect((await resposta.json()) as unknown).toMatchObject({
      metodo: 'GET',
      caminho: '/api/v2/shop/get_shop_info?x=1',
    });
    expect(registros).toHaveLength(1);
    expect(registros[0]?.alvo).toBe(new URL(alvoOrigem).host);
  });

  // NEAR-MISS do caso acima: sem proxy, o MESMO pedido não passa por ele. Sem
  // este par, um transporte que ignorasse o proxy também "chegaria ao alvo".
  it('sem proxy, o mesmo pedido NÃO passa pelo proxy', async () => {
    const transporte = fetchDeEgressoShopee(null);

    const resposta = await transporte(`${alvoOrigem}/api/v2/shop/get_shop_info`);

    expect(resposta.status).toBe(200);
    expect(registros).toHaveLength(0);
  });

  it('um alvo https vira túnel CONNECT: o proxy vê só host:porta', async () => {
    // The proxy refuses this authority, so nothing reaches Shopee — and the
    // refusal surfaces as a rejected fetch, which the package turns into its
    // `ShopeeNetworkError` like any other transport failure.
    const transporte = fetchDeEgressoShopee(proxyUrl);

    await expect(
      transporte(
        `https://${AUTORIDADE_RECUSADA.replace(':443', '')}/api/v2/public/get_shops_by_partner?access_token=segredo`,
      ),
    ).rejects.toBeInstanceOf(TypeError);

    expect(registros).toEqual([{ tipo: 'connect', alvo: AUTORIDADE_RECUSADA }]);
    expect(JSON.stringify(registros)).not.toContain('segredo');
  });

  it('preserva método, cabeçalhos e corpo JSON', async () => {
    const transporte = fetchDeEgressoShopee(proxyUrl);

    const resposta = await transporte(`${alvoOrigem}/api/v2/product/update_stock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: 7 }),
    });

    expect((await resposta.json()) as unknown).toMatchObject({
      metodo: 'POST',
      tipo: 'application/json',
      corpo: '{"item_id":7}',
    });
  });

  it('preserva um FormData multipart do Node (upload_image / upload_invoice_doc)', async () => {
    // The package builds the multipart body with Node's BUILT-IN FormData/Blob
    // and lets fetch write the boundary; here the npm undici copy serialises it.
    const transporte = fetchDeEgressoShopee(proxyUrl);
    const form = new FormData();
    form.append('image', new Blob(['conteudo-da-imagem'], { type: 'image/png' }), 'foto.png');

    const resposta = await transporte(`${alvoOrigem}/api/v2/media_space/upload_image`, {
      method: 'POST',
      body: form,
    });

    const eco = (await resposta.json()) as unknown as { tipo: string; corpo: string };
    expect(eco.tipo).toMatch(/^multipart\/form-data; boundary=/);
    expect(eco.corpo).toContain('conteudo-da-imagem');
    expect(eco.corpo).toContain('filename="foto.png"');
  });

  it('recusa um Request: o pacote passa sempre uma URL', async () => {
    const transporte = fetchDeEgressoShopee(proxyUrl);

    await expect(transporte(new Request(`${alvoOrigem}/x`))).rejects.toBeInstanceOf(TypeError);
    expect(registros).toHaveLength(0);
  });

  it('reaproveita o agente da mesma URL e cria outro para uma URL diferente', () => {
    const a = fetchDeEgressoShopee(proxyUrl);

    expect(fetchDeEgressoShopee(proxyUrl)).toBe(a);
    expect(fetchDeEgressoShopee('http://127.0.0.1:1')).not.toBe(a);
  });
});

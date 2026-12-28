/**
 * The read-only capture of the return audit's real responses — every guarantee
 * the script makes, pinned over a STUBBED `fetch` and an in-memory Firestore and
 * filesystem. Nothing here reaches Mercado Livre or a real project: every id,
 * name, token and amount is a MOCK.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreReauthRequiredError,
  createMercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';
import { integracaoCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  INTEGRACAO_TIPO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ORIGEM_INCIDENTE,
  STATUS_AUDITORIA_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';

import { MercadoLivreConfigError } from '../core/mercadoLivre';
import { construirResultadoAuditoriaMl } from './auditoria';
import { lerEntradaAuditoriaMl } from './auditoriaLeitura';
import {
  ArgumentoInvalidoError,
  ArquivoRecusadoError,
  AlvoDaCapturaRecusadoError,
  CAUSA_FALHA_DE_REDE,
  CAUSA_REDIRECIONAMENTO,
  ENTRADA_DA_CAPTURA,
  FS_DA_GRAVACAO,
  HOST_DA_CAPTURA,
  MODELOS_DA_CAPTURA,
  RequisicaoBloqueadaNaCapturaError,
  agruparTentativas,
  carregarAlvoDaCaptura,
  causaDaFalhaDeRede,
  conferirEsquema,
  criarApiDaCaptura,
  criarFetchGuardado,
  criarPastaExclusiva,
  criarSessaoDeCaptura,
  descreverErroCaptura,
  executarCapturaAuditoria,
  exigirCaminhosDaCaptura,
  gravarSemSobrescrever,
  manifestoDasRequisicoes,
  modeloDoCaminho,
  montarRelatorio,
  nomeDoArquivoDaResposta,
  parseArgsCapturaAuditoria,
  requisicaoPermitidaNaCaptura,
  urlDaRequisicao,
  bytesDeJson,
  type DepsDoCaminho,
  type OperacoesDeGravacao,
} from './capturaAuditoriaCli';

/* -------------------------------------------------------------------------- */
/*                                   fakes                                     */
/* -------------------------------------------------------------------------- */

const INTEGRACAO = 'int-ml-1';
const PEDIDO = 'ped-origem-1';
const ORDER_A = '2000000000000101';
const ORDER_B = '2000000000000102';
const PACK = '2000000000000500';
const CLAIM_BUSCADA = 9000001;
const CLAIM_DO_INCIDENTE = 9000002;

/** Values that must NEVER reach a printed line. */
const NOME_FALSO = 'Fulana Comprador de Tal';
const TOKEN_FALSO = 'APP_USR-0000-TOKEN-FALSO-SEGREDO';
const RUA_FALSA = 'Rua Inventada 123';

const PEDIDOS = pedidoCollection.resolvePath({});
const INTEGRACOES = integracaoCollection.resolvePath({});

/** Firestore double: `collection(p).get()` lists, `collection(p).doc(id).get()` reads. */
function fakeDb(colecoes: Record<string, Record<string, Record<string, unknown>>>): Firestore {
  return {
    collection: (p: string) => ({
      get: async () => ({
        docs: Object.entries(colecoes[p] ?? {}).map(([id, data]) => ({ id, data: () => data })),
      }),
      doc: (id: string) => ({
        get: async () => {
          const data = colecoes[p]?.[id];
          return { exists: data !== undefined, data: () => data };
        },
      }),
    }),
  } as unknown as Firestore;
}

function dbDoCenario(): Firestore {
  return fakeDb({
    [PEDIDOS]: {
      [PEDIDO]: {
        numero: PACK,
        integracaoPedidoOuterRef: `documents/integracao/${INTEGRACAO}`,
        clienteNome: NOME_FALSO,
      },
    },
    [INTEGRACOES]: { [INTEGRACAO]: { tipo: INTEGRACAO_TIPO.mercadoLivre } },
    [`${PEDIDOS}/${PEDIDO}/orderML`]: { [ORDER_B]: {}, [ORDER_A]: {} },
    [`${PEDIDOS}/${PEDIDO}/incidentes`]: {
      i1: {
        origem: ORIGEM_INCIDENTE.pedidoMercadoLivre,
        externalId: String(CLAIM_DO_INCIDENTE),
      },
    },
  });
}

/** A system error as Node throws it: `code`, `errno`, `syscall`. */
function erroDeSistema(code: string, syscall: string): Error {
  return Object.assign(new Error(code), { code, errno: -1, syscall });
}

/** The writer's steps over a Map — exclusive create and link refuse with EEXIST. */
function fsEmMemoria(): OperacoesDeGravacao & {
  readonly arquivos: Map<string, Uint8Array>;
  readonly pastas: Set<string>;
} {
  const arquivos = new Map<string, Uint8Array>();
  const pastas = new Set<string>();
  const abertos = new Map<number, string>();
  let proximo = 3;
  return {
    arquivos,
    pastas,
    criarPasta: (c) => {
      if (pastas.has(c)) throw erroDeSistema('EEXIST', 'mkdir');
      pastas.add(c);
    },
    criarExclusivo: (c) => {
      if (arquivos.has(c)) throw erroDeSistema('EEXIST', 'open');
      arquivos.set(c, new Uint8Array());
      const fd = proximo++;
      abertos.set(fd, c);
      return fd;
    },
    escrever: (fd, bytes) => {
      arquivos.set(abertos.get(fd) ?? '?', bytes.slice());
    },
    fechar: (fd) => {
      abertos.delete(fd);
    },
    vincular: (de, para) => {
      if (arquivos.has(para)) throw erroDeSistema('EEXIST', 'link');
      arquivos.set(para, arquivos.get(de) ?? new Uint8Array());
    },
    remover: (c) => {
      arquivos.delete(c);
    },
  };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function claimWire(id: number, resourceId: string) {
  return {
    id,
    resource_id: Number(resourceId),
    resource: 'order',
    status: 'closed',
    type: 'mediations',
    date_created: '2026-12-01T10:00:00.000-03:00',
    players: [{ role: 'complainant', type: 'buyer', user_id: 123, nickname: NOME_FALSO }],
  };
}

/**
 * Mercado Livre, as the audit meets it — every one of the six paths, including a
 * reputation 403, two 404s and a billing 403 (no "Faturamento" permission), with
 * buyer-shaped values and the token planted in bodies the report must not echo.
 */
async function mercadoLivreFalso(input: string | URL | Request): Promise<Response> {
  const u = new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
  );
  const p = u.pathname;
  if (p === '/post-purchase/v1/claims/search') {
    const order = u.searchParams.get('order_id');
    return json({
      paging: { total: order === ORDER_A ? 1 : 0 },
      data: order === ORDER_A ? [claimWire(CLAIM_BUSCADA, ORDER_A)] : [],
    });
  }
  if (p === `/post-purchase/v1/claims/${String(CLAIM_DO_INCIDENTE)}`) {
    return json(claimWire(CLAIM_DO_INCIDENTE, ORDER_B));
  }
  if (p === `/post-purchase/v1/claims/${String(CLAIM_BUSCADA)}/affects-reputation`) {
    return json({ affects_reputation: 'not_affected' });
  }
  if (p === `/post-purchase/v1/claims/${String(CLAIM_DO_INCIDENTE)}/affects-reputation`) {
    return json({ message: `sem acesso para ${NOME_FALSO}`, error: 'forbidden', status: 403 }, 403);
  }
  if (p === `/post-purchase/v2/claims/${String(CLAIM_BUSCADA)}/returns`) {
    return json({
      id: 777001,
      status: 'delivered',
      status_money: 'refunded',
      shipments: [{ shipment_id: 1, status: 'delivered', type: 'return' }],
      destination: { name: NOME_FALSO, address: RUA_FALSA },
    });
  }
  if (p === `/post-purchase/v1/claims/${String(CLAIM_BUSCADA)}/charges/return-cost`) {
    return json({ amount: 0, currency_id: 'BRL' });
  }
  if (p.endsWith('/returns') || p.endsWith('/return-cost')) {
    return json({ message: 'not found', error: 'not_found', status: 404 }, 404);
  }
  if (p === '/billing/integration/group/ML/order/details') {
    return json(
      { message: `token ${TOKEN_FALSO} sem permissão`, error: 'forbidden', status: 403 },
      403,
    );
  }
  return json({ error: 'not_found' }, 404);
}

interface Chamada {
  readonly metodo: string;
  readonly url: URL;
  readonly redirect: RequestRedirect | undefined;
  readonly autorizacao: string | null;
}

function fetchGravado(): { readonly fetch: typeof fetch; readonly chamadas: Chamada[] } {
  const chamadas: Chamada[] = [];
  const f: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    chamadas.push({
      metodo: (init?.method ?? 'GET').toUpperCase(),
      url,
      redirect: init?.redirect,
      autorizacao: new Headers(init?.headers).get('authorization'),
    });
    return mercadoLivreFalso(input);
  };
  return { fetch: f, chamadas };
}

/* -------------------------------------------------------------------------- */
/*                                  arguments                                  */
/* -------------------------------------------------------------------------- */

const ARGV_OK = [
  '--project',
  'meu-projeto-1',
  '--integracao',
  INTEGRACAO,
  '--pedido',
  PEDIDO,
  '--pasta',
  'C:\\capturas',
  '--nome',
  'devolucao-1',
];

describe('parseArgsCapturaAuditoria', () => {
  it('parses the five required flags, in either spelling', () => {
    expect(parseArgsCapturaAuditoria(ARGV_OK)).toEqual({
      kind: 'capturar',
      args: {
        projectId: 'meu-projeto-1',
        integracaoId: INTEGRACAO,
        pedidoId: PEDIDO,
        pasta: 'C:\\capturas',
        nome: 'devolucao-1',
      },
    });
    const inline = parseArgsCapturaAuditoria([
      '--project=meu-projeto-1',
      `--integracao=${INTEGRACAO}`,
      `--pedido=${PEDIDO}`,
      '--pasta=/tmp/x',
      '--nome=a',
    ]);
    expect(inline.kind).toBe('capturar');
  });

  it('--help wins over everything, even malformed args', () => {
    expect(parseArgsCapturaAuditoria(['--bogus', '--help'])).toEqual({ kind: 'ajuda' });
    expect(parseArgsCapturaAuditoria(['-h'])).toEqual({ kind: 'ajuda' });
  });

  it.each([
    ['--project', /--project <id> é obrigatório/],
    ['--integracao', /--integracao <id> é obrigatório/],
    ['--pedido', /--pedido <id> é obrigatório/],
    ['--pasta', /--pasta <pasta> é obrigatório/],
    ['--nome', /--nome <rótulo> é obrigatório/],
  ])('refuses a missing %s', (flag, mensagem) => {
    const i = ARGV_OK.indexOf(flag);
    const argv = [...ARGV_OK.slice(0, i), ...ARGV_OK.slice(i + 2)];
    expect(() => parseArgsCapturaAuditoria(argv)).toThrow(mensagem);
  });

  it('refuses unknown flags, loose values, repeats and the pnpm separator — without echoing values', () => {
    expect(() => parseArgsCapturaAuditoria([...ARGV_OK, '--dry-run'])).toThrow(
      /Opção desconhecida: --dry-run/,
    );
    const solto = (): unknown => parseArgsCapturaAuditoria([...ARGV_OK, TOKEN_FALSO]);
    expect(solto).toThrow(ArgumentoInvalidoError);
    expect(solto).not.toThrow(new RegExp(TOKEN_FALSO));
    expect(() => parseArgsCapturaAuditoria([...ARGV_OK, '--nome', 'b'])).toThrow(/duas vezes/);
    expect(() => parseArgsCapturaAuditoria(['--', ...ARGV_OK])).toThrow(/Separador "--"/);
    expect(() => parseArgsCapturaAuditoria(['--project', '--integracao', 'x'])).toThrow(
      /--project exige um valor/,
    );
    expect(() =>
      parseArgsCapturaAuditoria([...ARGV_OK.slice(0, -2), '--unknown=segredo']),
    ).not.toThrow(/segredo/);
  });

  it('refuses malformed values', () => {
    const com = (flag: string, valor: string): string[] => {
      const argv = [...ARGV_OK];
      argv[argv.indexOf(flag) + 1] = valor;
      return argv;
    };
    expect(() => parseArgsCapturaAuditoria(com('--project', 'X'))).toThrow(/--project/);
    expect(() => parseArgsCapturaAuditoria(com('--pedido', 'a/b'))).toThrow(/--pedido/);
    expect(() => parseArgsCapturaAuditoria(com('--integracao', '..'))).toThrow(/--integracao/);
    expect(() => parseArgsCapturaAuditoria(com('--nome', '../fora'))).toThrow(/--nome/);
    expect(() => parseArgsCapturaAuditoria(com('--nome', 'Maiuscula'))).toThrow(/--nome/);
  });
});

/* -------------------------------------------------------------------------- */
/*                                the path guards                              */
/* -------------------------------------------------------------------------- */

describe('exigirCaminhosDaCaptura', () => {
  const w = path.win32;
  function deps(
    existentes: readonly string[],
    links: Readonly<Record<string, string>> = {},
  ): DepsDoCaminho {
    const set = new Set(existentes.map((c) => c.toLowerCase()));
    return {
      caminhos: w,
      existe: (c) => set.has(c.toLowerCase()),
      realpath: (c) => links[c] ?? c,
      tipo: (c) => (set.has(c.toLowerCase()) ? 'diretorio' : 'ausente'),
    };
  }

  it('accepts an existing folder outside every checkout and names the new subfolder', () => {
    expect(
      exigirCaminhosDaCaptura({ pasta: 'C:\\capturas', nome: 'dev-1' }, deps(['C:\\capturas'])),
    ).toEqual({ pasta: 'C:\\capturas', destino: 'C:\\capturas\\dev-1' });
  });

  it('refuses a folder inside a clone (.git folder) or a worktree (.git file), at any depth', () => {
    const d = deps(['C:\\repo', 'C:\\repo\\.git', 'C:\\repo\\out', 'C:\\repo\\out\\a']);
    expect(() => exigirCaminhosDaCaptura({ pasta: 'C:\\repo\\out\\a', nome: 'x' }, d)).toThrow(
      /dentro de um checkout \(C:\\repo\)/,
    );
  });

  it('refuses a junction from outside INTO a checkout (the real path is walked too)', () => {
    const d = deps(['C:\\link', 'C:\\repo', 'C:\\repo\\pnpm-workspace.yaml'], {
      'C:\\link': 'C:\\repo\\x',
    });
    expect(() => exigirCaminhosDaCaptura({ pasta: 'C:\\link', nome: 'x' }, d)).toThrow(
      /através de um link ou junção/,
    );
  });

  it('a sibling whose NAME starts like the checkout is not inside it', () => {
    const d = deps(['C:\\repo', 'C:\\repo\\.git', 'C:\\repo-capturas']);
    expect(() =>
      exigirCaminhosDaCaptura({ pasta: 'C:\\repo-capturas', nome: 'x' }, d),
    ).not.toThrow();
  });

  it('refuses a relative, missing or non-folder --pasta, and an existing <pasta>/<nome>', () => {
    expect(() => exigirCaminhosDaCaptura({ pasta: 'capturas', nome: 'x' }, deps([]))).toThrow(
      /ABSOLUTO/,
    );
    expect(() => exigirCaminhosDaCaptura({ pasta: 'C:\\nada', nome: 'x' }, deps([]))).toThrow(
      /não existe/,
    );
    const arquivo: DepsDoCaminho = { ...deps(['C:\\f']), tipo: () => 'outro' };
    expect(() => exigirCaminhosDaCaptura({ pasta: 'C:\\f', nome: 'x' }, arquivo)).toThrow(
      /não é uma pasta/,
    );
    expect(() =>
      exigirCaminhosDaCaptura(
        { pasta: 'C:\\capturas', nome: 'x' },
        deps(['C:\\capturas', 'C:\\capturas\\x']),
      ),
    ).toThrow(/já existe/);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the writer                                 */
/* -------------------------------------------------------------------------- */

describe('gravarSemSobrescrever', () => {
  const bytes = new TextEncoder().encode('{"a":1}');

  it('writes the bytes under the final name and leaves no partial', () => {
    const fs = fsEmMemoria();
    expect(gravarSemSobrescrever('/c/x.json', bytes, fs)).toEqual({
      salvo: true,
      codigo: null,
      parcialRestante: null,
    });
    expect(new TextDecoder().decode(fs.arquivos.get('/c/x.json'))).toBe('{"a":1}');
    expect([...fs.arquivos.keys()]).toEqual(['/c/x.json']);
  });

  it('NEVER overwrites: an existing file is reported EEXIST and left byte-identical', () => {
    const fs = fsEmMemoria();
    const original = new TextEncoder().encode('original');
    fs.arquivos.set('/c/x.json', original);
    expect(gravarSemSobrescrever('/c/x.json', bytes, fs)).toEqual({
      salvo: false,
      codigo: 'EEXIST',
      parcialRestante: null,
    });
    expect(fs.arquivos.get('/c/x.json')).toBe(original);
    expect(fs.arquivos.has('/c/x.json.parcial')).toBe(false);
  });

  it('a failed write is REPORTED with its code, not thrown; a bug is rethrown', () => {
    const fs = {
      ...fsEmMemoria(),
      escrever: () => {
        throw erroDeSistema('ENOSPC', 'write');
      },
    };
    expect(gravarSemSobrescrever('/c/y.json', bytes, fs)).toMatchObject({
      salvo: false,
      codigo: 'ENOSPC',
    });
    const comBug = {
      ...fsEmMemoria(),
      escrever: () => {
        throw new TypeError('bug');
      },
    };
    expect(() => gravarSemSobrescrever('/c/z.json', bytes, comBug)).toThrow(TypeError);
  });

  it('over the REAL filesystem: exclusive create + hard link refuse to overwrite', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'captura-auditoria-'));
    try {
      const destino = path.join(dir, 'x.json');
      expect(gravarSemSobrescrever(destino, bytes, FS_DA_GRAVACAO).salvo).toBe(true);
      const segunda = gravarSemSobrescrever(
        destino,
        new TextEncoder().encode('outro'),
        FS_DA_GRAVACAO,
      );
      expect(segunda).toMatchObject({ salvo: false, codigo: 'EEXIST' });
      expect(readFileSync(destino, 'utf8')).toBe('{"a":1}');
      const pasta = path.join(dir, 'sub');
      criarPastaExclusiva(pasta, FS_DA_GRAVACAO);
      expect(() => criarPastaExclusiva(pasta, FS_DA_GRAVACAO)).toThrow(ArquivoRecusadoError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                                   naming                                    */
/* -------------------------------------------------------------------------- */

describe('nomeDoArquivoDaResposta', () => {
  it('only a 200 takes the bare name; every other status is in the name', () => {
    expect(nomeDoArquivoDaResposta(1, 'claims-search', 200)).toBe('01-claims-search.json');
    expect(nomeDoArquivoDaResposta(7, 'billing-order-details', 403)).toBe(
      '07-billing-order-details.403.json',
    );
    expect(nomeDoArquivoDaResposta(3, 'claim', 206)).toBe('03-claim.206.json');
    expect(nomeDoArquivoDaResposta(12, 'claim-returns-v2', 404)).toBe(
      '12-claim-returns-v2.404.json',
    );
  });

  it('is unique per request (the sequence) and deterministic', () => {
    const nomes = [1, 2, 3].map((s) => nomeDoArquivoDaResposta(s, 'claim', 200));
    expect(new Set(nomes).size).toBe(3);
    expect(nomeDoArquivoDaResposta(2, 'claim', 200)).toBe(nomes[1]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the guard                                  */
/* -------------------------------------------------------------------------- */

describe('the network guard', () => {
  const base = `https://${HOST_DA_CAPTURA}`;

  it('the host is the production API host', () => {
    expect(HOST_DA_CAPTURA).toBe('api.mercadolibre.com');
  });

  const ocorrencias = (): { bloqueios: string[]; falhasDeRede: string[] } => ({
    bloqueios: [],
    falhasDeRede: [],
  });

  it('lets an audit GET through, with redirect: error', async () => {
    const interno = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => json({}));
    const o = ocorrencias();
    const guardado = criarFetchGuardado(interno, o);
    await guardado(`${base}/post-purchase/v1/claims/123/affects-reputation`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${TOKEN_FALSO}` },
    });
    expect(interno).toHaveBeenCalledTimes(1);
    expect(interno.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', method: 'GET' });
    expect(o).toEqual({ bloqueios: [], falhasDeRede: [] });
  });

  it.each([
    ['POST', `${base}/post-purchase/v1/claims/search`],
    ['PUT', `${base}/billing/integration/group/ML/order/details`],
    ['GET', `${base}/oauth/token`],
    ['GET', `${base}/orders/2000000000000101`],
    ['GET', `${base}/post-purchase/v1/claims/abc`],
    ['GET', `${base}/post-purchase/v1/claims/1/messages`],
    ['GET', 'https://api.mercadolibre.com.evil.example/post-purchase/v1/claims/search'],
    ['GET', 'https://auth.mercadolivre.com.br/post-purchase/v1/claims/search'],
    ['GET', 'http://api.mercadolibre.com/post-purchase/v1/claims/search'],
    ['GET', 'https://api.mercadolibre.com:8443/post-purchase/v1/claims/search'],
    ['GET', 'https://u:p@api.mercadolibre.com/post-purchase/v1/claims/search'],
  ])('refuses %s %s — naming method, host and path only', async (metodo, url) => {
    expect(requisicaoPermitidaNaCaptura(url, metodo)).toBe(false);
    const interno = vi.fn(async () => json({}));
    const o = ocorrencias();
    const { bloqueios } = o;
    const guardado = criarFetchGuardado(interno, o);
    const comConsulta = `${url}?access_token=${TOKEN_FALSO}&order_id=1`;
    const promessa = guardado(comConsulta, { method: metodo });
    await expect(promessa).rejects.toThrow(RequisicaoBloqueadaNaCapturaError);
    await promessa.catch((err: unknown) => {
      if (!(err instanceof RequisicaoBloqueadaNaCapturaError)) throw err;
      expect(err.message).not.toContain(TOKEN_FALSO);
      expect(err.message).not.toContain('?');
      expect(err.message).toContain(metodo);
    });
    expect(interno).not.toHaveBeenCalled();
    expect(bloqueios).toHaveLength(1);
    expect(bloqueios[0]).not.toContain(TOKEN_FALSO);
  });

  it('defence in depth: an injected fetch that resolves a redirected response is refused', async () => {
    const redirecionada = json({});
    Object.defineProperty(redirecionada, 'redirected', { value: true });
    const o = ocorrencias();
    const guardado = criarFetchGuardado(async () => redirecionada, o);
    await expect(guardado(`${base}/post-purchase/v1/claims/search?order_id=1`)).rejects.toThrow(
      /redirecionada/,
    );
    expect(o.bloqueios).toHaveLength(1);
  });

  it('a REAL fetch rejects a redirect under redirect: error — recorded as a network failure, by cause code', async () => {
    // The shape undici produces (verified against a loopback 302): a TypeError
    // whose cause is an Error 'unexpected redirect'. Never `redirected: true`.
    const redirecionamento = new TypeError('fetch failed', {
      cause: new Error('unexpected redirect'),
    });
    const conexao = new TypeError('fetch failed', {
      cause: Object.assign(new Error(`connect ${TOKEN_FALSO}`), { code: 'ECONNRESET' }),
    });
    expect(causaDaFalhaDeRede(redirecionamento)).toBe(CAUSA_REDIRECIONAMENTO);
    expect(causaDaFalhaDeRede(conexao)).toBe('ECONNRESET');
    expect(causaDaFalhaDeRede(new TypeError('fetch failed'))).toBe(CAUSA_FALHA_DE_REDE);

    const o = ocorrencias();
    const guardado = criarFetchGuardado(async () => {
      throw redirecionamento;
    }, o);
    await expect(
      guardado(`${base}/post-purchase/v1/claims/${String(CLAIM_BUSCADA)}?x=${TOKEN_FALSO}`),
    ).rejects.toBe(redirecionamento);
    expect(o.falhasDeRede).toEqual([
      `GET /post-purchase/v1/claims/{id} — ${CAUSA_REDIRECIONAMENTO}`,
    ]);
    expect(o.bloqueios).toEqual([]);

    // Anything that is not a fetch TypeError passes through unrecorded (rule 6).
    const o2 = ocorrencias();
    const bug = new RangeError('bug');
    const comBug = criarFetchGuardado(async () => {
      throw bug;
    }, o2);
    await expect(comBug(`${base}/post-purchase/v1/claims/search`)).rejects.toBe(bug);
    expect(o2.falhasDeRede).toEqual([]);
  });

  it('the allow-list is exactly the six reader paths', () => {
    expect(MODELOS_DA_CAPTURA.map((m) => m.modelo)).toEqual([
      '/post-purchase/v1/claims/search',
      '/post-purchase/v1/claims/{id}',
      '/post-purchase/v1/claims/{id}/affects-reputation',
      '/post-purchase/v2/claims/{id}/returns',
      '/post-purchase/v1/claims/{id}/charges/return-cost',
      '/billing/integration/group/ML/order/details',
    ]);
    expect(modeloDoCaminho('/post-purchase/v1/claims/search')?.nome).toBe('claims-search');
    expect(modeloDoCaminho('/post-purchase/v1/claims/1')?.nome).toBe('claim');
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the target                                 */
/* -------------------------------------------------------------------------- */

describe('carregarAlvoDaCaptura', () => {
  it('builds the audit target from the raw origin pedido', async () => {
    const alvo = await carregarAlvoDaCaptura(dbDoCenario(), INTEGRACAO, PEDIDO);
    expect(alvo).toMatchObject({
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      integracaoId: INTEGRACAO,
      pedidoOrigemId: PEDIDO,
      entradaId: ENTRADA_DA_CAPTURA,
      numeroPedido: PACK,
    });
  });

  it('refuses a missing pedido, another conta, and a conta that is not Mercado Livre', async () => {
    await expect(carregarAlvoDaCaptura(dbDoCenario(), INTEGRACAO, 'nada')).rejects.toThrow(
      AlvoDaCapturaRecusadoError,
    );
    await expect(carregarAlvoDaCaptura(dbDoCenario(), 'int-outra', PEDIDO)).rejects.toThrow(
      /não foi importado/,
    );
    const shopee = fakeDb({
      [PEDIDOS]: { [PEDIDO]: { integracaoPedidoOuterRef: `documents/integracao/${INTEGRACAO}` } },
      [INTEGRACOES]: { [INTEGRACAO]: { tipo: INTEGRACAO_TIPO.shopee } },
    });
    await expect(carregarAlvoDaCaptura(shopee, INTEGRACAO, PEDIDO)).rejects.toThrow(
      /não é uma conta do Mercado Livre/,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                        end to end over a stubbed fetch                      */
/* -------------------------------------------------------------------------- */

async function capturar(
  opcoes: {
    /** Wraps the stubbed ML — to make it reject, or answer a drifted body. */
    readonly envolver?: (f: typeof fetch) => typeof fetch;
  } = {},
) {
  const db = dbDoCenario();
  const fs = fsEmMemoria();
  const destino = '/capturas/dev-1';
  criarPastaExclusiva(destino, fs);
  const real = fetchGravado();
  const sessao = criarSessaoDeCaptura({
    fetchReal: opcoes.envolver ? opcoes.envolver(real.fetch) : real.fetch,
    destino,
    gravar: (a, b) => gravarSemSobrescrever(a, b, fs),
    caminhos: path.posix,
  });
  const api = criarApiDaCaptura({
    fetch: sessao.fetch,
    getAccessToken: async () => TOKEN_FALSO,
    invalidateAccessToken: () => undefined,
    // The client's own retries stay ON (as in production) — only their sleep is zeroed.
    retryDelayMs: () => 0,
  });
  const alvo = await carregarAlvoDaCaptura(db, INTEGRACAO, PEDIDO);
  const agoraUs = 1_766_000_000_000_000;
  const veredito = await executarCapturaAuditoria({ db, api, alvo, agoraUs });
  const gravacaoDoVeredito = gravarSemSobrescrever(
    path.posix.join(destino, 'veredito.json'),
    bytesDeJson(veredito),
    fs,
  );
  const gravacaoDoManifesto = gravarSemSobrescrever(
    path.posix.join(destino, 'requisicoes.json'),
    bytesDeJson(manifestoDasRequisicoes(sessao.registros)),
    fs,
  );
  const relatorio = montarRelatorio({
    destino,
    registros: sessao.registros,
    bloqueios: sessao.bloqueios,
    falhasDeRede: sessao.falhasDeRede,
    veredito,
    gravacaoDoVeredito,
    gravacaoDoManifesto,
  });
  return { db, fs, destino, real, sessao, alvo, veredito, relatorio };
}

/** Values that must never reach a printed line, whatever the scenario. */
const PROIBIDOS_NO_RELATORIO = [
  NOME_FALSO,
  TOKEN_FALSO,
  RUA_FALSA,
  ORDER_A,
  ORDER_B,
  PACK,
  String(CLAIM_BUSCADA),
  String(CLAIM_DO_INCIDENTE),
  'access_token',
  'https://',
];

describe('the capture, end to end (real reader + builder over a stubbed fetch)', () => {
  it('makes exactly the reader requests — all GET, redirect: error, bearer token — and nothing else', async () => {
    const { real, sessao } = await capturar();
    const feitas = real.chamadas.map((c) => `${c.metodo} ${c.url.pathname}${c.url.search}`);
    expect(feitas).toEqual([
      `GET /post-purchase/v1/claims/search?order_id=${ORDER_A}&limit=30`,
      `GET /post-purchase/v1/claims/search?order_id=${ORDER_B}&limit=30`,
      `GET /post-purchase/v1/claims/${String(CLAIM_DO_INCIDENTE)}`,
      `GET /post-purchase/v2/claims/${String(CLAIM_BUSCADA)}/returns`,
      `GET /post-purchase/v1/claims/${String(CLAIM_BUSCADA)}/affects-reputation`,
      `GET /post-purchase/v1/claims/${String(CLAIM_BUSCADA)}/charges/return-cost`,
      `GET /post-purchase/v2/claims/${String(CLAIM_DO_INCIDENTE)}/returns`,
      `GET /post-purchase/v1/claims/${String(CLAIM_DO_INCIDENTE)}/affects-reputation`,
      `GET /post-purchase/v1/claims/${String(CLAIM_DO_INCIDENTE)}/charges/return-cost`,
      `GET /billing/integration/group/ML/order/details?order_ids=${ORDER_A}%2C${ORDER_B}`,
    ]);
    for (const c of real.chamadas) {
      expect(c.url.host).toBe(HOST_DA_CAPTURA);
      expect(c.redirect).toBe('error');
      expect(c.autorizacao).toBe(`Bearer ${TOKEN_FALSO}`);
    }
    // Every allow-listed path is one the reader really reaches.
    const modelos = new Set(sessao.registros.map((r) => r.modelo.modelo));
    expect([...modelos].sort()).toEqual(MODELOS_DA_CAPTURA.map((m) => m.modelo).sort());
    expect(sessao.bloqueios).toEqual([]);
  });

  it('the same requests as the reader over a plain, unguarded client', async () => {
    const plano = fetchGravado();
    const api = createMercadoLivreApi({
      getAccessToken: async () => TOKEN_FALSO,
      fetch: plano.fetch,
    });
    await lerEntradaAuditoriaMl(
      dbDoCenario(),
      api,
      await carregarAlvoDaCaptura(dbDoCenario(), INTEGRACAO, PEDIDO),
    );
    const { real } = await capturar();
    expect(real.chamadas.map((c) => c.url.href)).toEqual(plano.chamadas.map((c) => c.url.href));
  });

  it('writes each body VERBATIM, one status-suffixed file per request — the 403s and 404s too', async () => {
    const { fs, destino, sessao } = await capturar();
    expect(sessao.registros.map((r) => path.posix.basename(r.arquivo))).toEqual([
      '01-claims-search.json',
      '02-claims-search.json',
      '03-claim.json',
      '04-claim-returns-v2.json',
      '05-claim-affects-reputation.json',
      '06-claim-return-cost.json',
      '07-claim-returns-v2.404.json',
      '08-claim-affects-reputation.403.json',
      '09-claim-return-cost.404.json',
      '10-billing-order-details.403.json',
    ]);
    for (const r of sessao.registros) {
      expect(r.gravacao.salvo).toBe(true);
      const esperado = await (
        await mercadoLivreFalso(
          `https://${HOST_DA_CAPTURA}${r.caminho}?${new URLSearchParams(r.consulta).toString()}`,
        )
      ).text();
      expect(new TextDecoder().decode(fs.arquivos.get(r.arquivo))).toBe(esperado);
    }
    expect([...fs.arquivos.keys()].every((k) => k.startsWith(`${destino}/`))).toBe(true);
    expect([...fs.arquivos.keys()].some((k) => k.endsWith('.parcial'))).toBe(false);
  });

  it('veredito.json is the builder output for the same reads, and the fold over it', async () => {
    const { fs, destino, veredito } = await capturar();
    const plano = fetchGravado();
    const api = createMercadoLivreApi({
      getAccessToken: async () => TOKEN_FALSO,
      fetch: plano.fetch,
    });
    const entrada = await lerEntradaAuditoriaMl(
      dbDoCenario(),
      api,
      await carregarAlvoDaCaptura(dbDoCenario(), INTEGRACAO, PEDIDO),
    );
    const esperado = construirResultadoAuditoriaMl(entrada);

    const gravado = JSON.parse(
      new TextDecoder().decode(fs.arquivos.get(`${destino}/veredito.json`)),
    ) as unknown;
    expect(gravado).toEqual(JSON.parse(JSON.stringify(veredito)));
    expect((gravado as { resultado: unknown }).resultado).toEqual(
      JSON.parse(JSON.stringify(esperado)),
    );

    // The billing 403 is DATA: the fee half says why, it never reads "nenhuma".
    expect(veredito.resultado.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(veredito.resultado.tarifas.motivo).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento,
    );
    expect(veredito.resultado.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(veredito.blocoQueSeriaGravado.status).toBe(STATUS_AUDITORIA_DEVOLUCAO.concluida);
  });

  it('the report is value-free, explains the 403s, and closes with the hand-off note', async () => {
    const { relatorio, sessao } = await capturar();
    const texto = relatorio.linhas.join('\n');
    for (const proibido of [
      NOME_FALSO,
      TOKEN_FALSO,
      RUA_FALSA,
      ORDER_A,
      ORDER_B,
      PACK,
      String(CLAIM_BUSCADA),
      String(CLAIM_DO_INCIDENTE),
      'access_token',
      '?',
      'https://',
    ]) {
      expect(texto).not.toContain(proibido);
    }
    expect(texto).toContain('faturamento: 403 → app sem a permissão Faturamento (error=forbidden)');
    expect(texto).toContain('reputação: 403 → app sem permissão');
    expect(texto).toContain('/post-purchase/v1/claims/{id}/affects-reputation  403');
    expect(texto).toContain('10-billing-order-details.403.json');
    expect(texto).toContain('tarifas.veredito ....... desconhecido');
    expect(texto).toContain('tarifas.motivo ......... sem-permissao-faturamento');
    expect(texto).toContain('status ................. concluida');
    expect(texto).toContain('reputacao.motivo ....... sem-permissao-metricas');
    expect(texto).toMatch(/Mande-me SÓ o caminho da pasta/);
    expect(texto).toMatch(/Não cole os arquivos numa issue/);
    expect(texto).not.toContain('REJEITADO');
    expect(texto).not.toContain('Sem resposta');
    // Every 2xx body met the client's schema; no non-2xx line claims one.
    const esquemas = sessao.registros.map((r) => r.esquema);
    expect(esquemas.filter((e) => e !== null)).toEqual(
      sessao.registros.filter((r) => r.status === 200).map(() => ({ ok: true })),
    );
    expect(texto.split('esquema: ok').length - 1).toBe(
      sessao.registros.filter((r) => r.status === 200).length,
    );
    expect(relatorio.codigo).toBe(0);
    expect(sessao.registros).toHaveLength(10);
  });

  it('a REDIRECT (or any network failure) is recorded, reported and exits 1 — never a silent erro-do-canal', async () => {
    const redirecionamento = (): TypeError =>
      new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    const { relatorio, sessao, veredito, fs, destino } = await capturar({
      envolver: () => async () => {
        throw redirecionamento();
      },
    });
    // 2 claims searches + the incidente's claim + billing, each 1 attempt + 3 retries.
    expect(sessao.registros).toEqual([]);
    expect(sessao.falhasDeRede).toHaveLength(16);
    expect(veredito.blocoQueSeriaGravado.tarifas.motivo).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
    const texto = relatorio.linhas.join('\n');
    expect(relatorio.codigo).toBe(1);
    expect(texto).toContain('Sem resposta (3)');
    expect(texto).toContain(
      `GET /post-purchase/v1/claims/search — ${CAUSA_REDIRECIONAMENTO} (×8 tentativas)`,
    );
    expect(texto).toContain(
      `GET /post-purchase/v1/claims/{id} — ${CAUSA_REDIRECIONAMENTO} (×4 tentativas)`,
    );
    expect(texto).toContain(
      `GET /billing/integration/group/ML/order/details — ${CAUSA_REDIRECIONAMENTO} (×4 tentativas)`,
    );
    for (const proibido of PROIBIDOS_NO_RELATORIO) expect(texto).not.toContain(proibido);
    // No body arrived, so no response file — only the verdict and the request log.
    expect([...fs.arquivos.keys()].sort()).toEqual([
      `${destino}/requisicoes.json`,
      `${destino}/veredito.json`,
    ]);
  });

  it('a request the guard refuses is ONE line, its retry attempts counted', async () => {
    const o = { bloqueios: [] as string[], falhasDeRede: [] as string[] };
    const interno = vi.fn(async () => json({}));
    const api = criarApiDaCaptura({
      fetch: criarFetchGuardado(interno, o),
      getAccessToken: async () => TOKEN_FALSO,
      invalidateAccessToken: () => undefined,
      retryDelayMs: () => 0,
    });
    await expect(api.getClaimMessages(1)).rejects.toThrow();
    expect(interno).not.toHaveBeenCalled();
    expect(o.bloqueios).toHaveLength(4);
    expect(agruparTentativas(o.bloqueios)).toEqual([
      'GET api.mercadolibre.com/post-purchase/v1/claims/1/messages (×4 tentativas)',
    ]);
    const texto = montarRelatorio({
      destino: '/c/x',
      registros: [],
      bloqueios: o.bloqueios,
      falhasDeRede: [],
      veredito: null,
      gravacaoDoVeredito: null,
      gravacaoDoManifesto: null,
    }).linhas.join('\n');
    expect(texto).toContain('Bloqueadas pela guarda (1)');
    expect(texto).toContain('(×4 tentativas)');
  });

  it('a 200 the client schema REFUSES is flagged by field path — and a drifted search explains the missing per-claim reads', async () => {
    const { relatorio, sessao } = await capturar({
      envolver: (f) => async (input, init) => {
        const u = new URL(urlDaRequisicao(input));
        if (u.pathname === '/post-purchase/v1/claims/search') {
          // `data` drifted to an object; the buyer name rides in it.
          return json({ paging: { total: 1 }, data: { nome: NOME_FALSO, [NOME_FALSO]: 1 } });
        }
        return f(input, init);
      },
    });
    const busca = sessao.registros.find((r) => r.modelo.nome === 'claims-search');
    expect(busca?.status).toBe(200);
    expect(busca?.esquema).toEqual({ ok: false, campos: ['data'] });
    // Without the searched claim, its per-claim reads never happen.
    const pedidas = sessao.registros.map((r) => r.caminho);
    expect(pedidas).not.toContain(
      `/post-purchase/v1/claims/${String(CLAIM_BUSCADA)}/affects-reputation`,
    );

    const texto = relatorio.linhas.join('\n');
    expect(texto).toContain('⚠️ esquema: REJEITADO (campos: data)');
    expect(texto).toMatch(/corpo\(s\) 2xx rejeitado\(s\) pelo esquema/);
    expect(texto).toMatch(/NÃO foram pedidos nem capturados/);
    for (const proibido of PROIBIDOS_NO_RELATORIO) expect(texto).not.toContain(proibido);
    // The capture itself is complete and faithful: still 0.
    expect(relatorio.codigo).toBe(0);
  });

  it('conferirEsquema reports paths only, masking any segment that is not key-shaped', () => {
    const esquema = z.object({ a: z.record(z.string(), z.number()), b: z.array(z.string()) });
    const bytes = new TextEncoder().encode(
      JSON.stringify({ a: { [NOME_FALSO]: 'x' }, b: ['ok', 3] }),
    );
    const r = conferirEsquema(esquema, bytes);
    expect(r).toEqual({ ok: false, campos: ['a.(?)', 'b.[]'] });
    expect(JSON.stringify(r)).not.toContain(NOME_FALSO);
    expect(conferirEsquema(esquema, new TextEncoder().encode('<html>'))).toEqual({
      ok: false,
      campos: ['(não é JSON)'],
    });
  });

  it('a blocked request or a failed write exits 1 and says so', () => {
    const saida = montarRelatorio({
      destino: '/c/x',
      registros: [],
      bloqueios: ['POST api.mercadolibre.com/oauth/token'],
      falhasDeRede: [],
      veredito: null,
      gravacaoDoVeredito: null,
      gravacaoDoManifesto: { salvo: false, codigo: 'ENOSPC', parcialRestante: '/c/x/r.parcial' },
    });
    const texto = saida.linhas.join('\n');
    expect(saida.codigo).toBe(1);
    expect(texto).toContain('Bloqueadas pela guarda (1)');
    expect(texto).toContain('requisicoes.json NÃO salvo — a gravação falhou (ENOSPC)');
    expect(texto).toContain('sobrou o parcial /c/x/r.parcial');
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the errors                                  */
/* -------------------------------------------------------------------------- */

describe('descreverErroCaptura', () => {
  it('never prints a Mercado Livre message or body', () => {
    const erros: unknown[] = [
      new MercadoLivreReauthRequiredError('refresh_failed', `invalid_grant ${TOKEN_FALSO}`, 400, {
        error: TOKEN_FALSO,
      }),
      new MercadoLivreHttpError(`ML 500: ${NOME_FALSO}`, 500, { nome: NOME_FALSO }),
      Object.assign(new RangeError(`${NOME_FALSO} ${TOKEN_FALSO}`), { body: TOKEN_FALSO }),
      { message: TOKEN_FALSO },
    ];
    for (const err of erros) {
      const texto = descreverErroCaptura(err).join('\n');
      expect(texto).not.toContain(TOKEN_FALSO);
      expect(texto).not.toContain(NOME_FALSO);
    }
    expect(descreverErroCaptura(erros[0])[0]).toContain(
      'reason=refresh_failed status=400 — a conta não autentica',
    );
    expect(descreverErroCaptura(erros[2])).toEqual(['❌ erro inesperado: RangeError']);
  });

  it('prints the CLI’s own refusals whole, with the usage for a bad argument', () => {
    expect(descreverErroCaptura(new ArgumentoInvalidoError('x')).join('\n')).toContain(
      'capturar:auditoria-devolucao',
    );
    expect(descreverErroCaptura(new ArquivoRecusadoError('pasta ruim'))).toEqual(['❌ pasta ruim']);
  });

  it('names the missing ML app variables instead of hiding them behind the class name', () => {
    const texto = descreverErroCaptura(
      new MercadoLivreConfigError(
        'MERCADO_LIVRE_CLIENT_ID / MERCADO_LIVRE_CLIENT_SECRET não configurados no ambiente.',
      ),
    ).join('\n');
    expect(texto).toContain('MERCADO_LIVRE_CLIENT_ID / MERCADO_LIVRE_CLIENT_SECRET');
  });
});

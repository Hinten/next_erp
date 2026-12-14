/**
 * The self-authorization (`autorizacaoManual.ts`), offline: the real package
 * exchange and reads behind a fetch spy, the real guard, credential store and
 * shared writer against the fake db. Nothing reaches Amazon (D11).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  AmazonConfigError,
  MARKETPLACE_ID_BR,
  URL_TOKEN_LWA,
} from '@delfrance/integrations-amazon-sp-api';

import { loadAmazonContext } from '../core/contexto';
import { fingerprintDoRefreshToken } from '../core/refCredencial';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import {
  ACCESS_TOKEN_A,
  ACCESS_TOKEN_NOVO,
  AGORA_MS,
  AMBIENTE_DESLIGADO,
  AMBIENTE_LIGADO,
  AUTORIZADO_EM_MS,
  type ChamadaFetch,
  DIA_MS,
  REFRESH_TOKEN_A,
  REFRESH_TOKEN_B,
  SEGREDOS,
  SPID_A,
  SPID_B,
  caminhoConta,
  caminhoCredencial,
  erroLwa,
  espiaoDeFetch,
  linhasDeChamada,
  loggerEspiao,
  refDe,
  respostaJson,
  seedConta,
  seedCredencial,
  textoDe,
  tokenDeAcesso,
} from '../testing/fixtures';
import {
  type AutorizacaoManualDeps,
  type EntradaAutorizacaoManualAmazon,
  type ResultadoAutorizacaoManualAmazon,
  classificarFalhaAmazon,
  executarAutorizacaoManualAmazon,
} from './autorizacaoManual';
import {
  evidenciaDoResultado,
  linhasDoEstado,
  linhasDoResultado,
  resultadoOk,
} from './relatorioAutorizacaoManual';

const ID = 'conta-1';
const OUTRA = 'conta-2';
const CONTA = caminhoConta(ID);
const CRED = caminhoCredencial(ID);
const SKU = 'SKU-TESTE-sintetico-1';
const PARTICIPACOES = '/sellers/v1/marketplaceParticipations';
const LISTINGS = '/listings/2021-08-01/items/';

let db: FakeDb;
let agora: number;

beforeEach(() => {
  __resetAllReadCaches();
  db = new FakeDb();
  agora = AGORA_MS;
});

/* ------------------------------- Amazon fakes ------------------------------ */

function participacoes(
  linhas: readonly { id: string; participa: boolean; suspensos?: boolean }[] = [
    { id: MARKETPLACE_ID_BR, participa: true },
  ],
): Response {
  return respostaJson(200, {
    payload: linhas.map((l) => ({
      marketplace: { id: l.id, countryCode: 'BR', name: 'Amazon.com.br' },
      participation: { isParticipating: l.participa, hasSuspendedListings: l.suspensos ?? false },
    })),
  });
}

function busca(skus: readonly string[] = [SKU]): Response {
  return respostaJson(200, { numberOfResults: skus.length, items: skus.map((sku) => ({ sku })) });
}

type Respostas = Partial<{
  lwa: (c: ChamadaFetch) => Response;
  participacoes: (c: ChamadaFetch) => Response;
  listings: (c: ChamadaFetch) => Response;
}>;

function roteador(r: Respostas = {}) {
  return (c: ChamadaFetch): Response => {
    if (c.url === URL_TOKEN_LWA) return (r.lwa ?? (() => tokenDeAcesso()))(c);
    if (new URL(c.url).pathname === PARTICIPACOES) {
      return (r.participacoes ?? (() => participacoes()))(c);
    }
    if (new URL(c.url).pathname.startsWith(LISTINGS)) return (r.listings ?? (() => busca()))(c);
    throw new Error(`chamada inesperada: ${c.url}`);
  };
}

/* --------------------------------- The run --------------------------------- */

interface Execucao {
  readonly resultado: ResultadoAutorizacaoManualAmazon;
  readonly chamadas: ChamadaFetch[];
  readonly linhas: ReturnType<typeof loggerEspiao>['linhas'];
  readonly perguntas: number;
}

async function executar(
  over: Partial<EntradaAutorizacaoManualAmazon> = {},
  opcoes: {
    readonly respostas?: Respostas;
    readonly token?: string;
    readonly deps?: Partial<AutorizacaoManualDeps>;
    readonly aoPerguntar?: () => void;
  } = {},
): Promise<Execucao> {
  const espiao = espiaoDeFetch(roteador(opcoes.respostas));
  const log = loggerEspiao();
  let perguntas = 0;
  const resultado = await executarAutorizacaoManualAmazon(
    asDb(db),
    { integracaoId: ID, sellingPartnerId: SPID_A, sku: null, apply: false, ...over },
    {
      ambiente: AMBIENTE_LIGADO,
      agora: () => agora,
      logger: log.logger,
      lerRefreshToken: () => {
        perguntas += 1;
        opcoes.aoPerguntar?.();
        return Promise.resolve(opcoes.token ?? REFRESH_TOKEN_B);
      },
      fetch: espiao.fetch,
      ...opcoes.deps,
    },
  );
  return { resultado, chamadas: espiao.chamadas, linhas: log.linhas, perguntas };
}

const caminhos = (c: readonly ChamadaFetch[]) =>
  c.map((x) => (x.url === URL_TOKEN_LWA ? 'lwa' : new URL(x.url).pathname));

/* -------------------------------------------------------------------------- */

describe('configuration — refused before ANY read', () => {
  it('the read switch off → configuracao, no prompt, no fetch, no Firestore operation', async () => {
    seedConta(db, ID);
    const r = await executar({}, { deps: { ambiente: AMBIENTE_DESLIGADO } });
    expect(r.resultado).toEqual({
      tipo: 'configuracao',
      motivo: 'chamadas-desligadas',
      chaves: ['AMAZON_CHAMADAS'],
    });
    expect([r.perguntas, r.chamadas.length, db.operacoes]).toEqual([0, 0, 0]);
  });

  it('the LWA pair missing → its key NAMES', async () => {
    const r = await executar(
      {},
      { deps: { ambiente: { ...AMBIENTE_LIGADO, AMAZON_LWA_CLIENT_SECRET: undefined } } },
    );
    expect(r.resultado).toEqual({
      tipo: 'configuracao',
      motivo: 'lwa-ausente',
      chaves: ['AMAZON_LWA_CLIENT_SECRET'],
    });
    expect(db.operacoes).toBe(0);
  });

  it('a pair the exchange would refuse (a trailing newline from a paste) → lwa-invalida, names only', async () => {
    const r = await executar(
      {},
      {
        deps: {
          ambiente: {
            ...AMBIENTE_LIGADO,
            AMAZON_LWA_CLIENT_SECRET: `${String(AMBIENTE_LIGADO.AMAZON_LWA_CLIENT_SECRET)}\n`,
          },
        },
      },
    );
    expect(r.resultado).toEqual({
      tipo: 'configuracao',
      motivo: 'lwa-invalida',
      chaves: ['AMAZON_LWA_CLIENT_SECRET'],
    });
  });
});

describe('the guard — refused BEFORE the token is asked for', () => {
  it('no Amazon conta → conta-ausente', async () => {
    const r = await executar();
    expect(r.resultado).toMatchObject({ tipo: 'recusada', motivo: 'conta-ausente' });
    expect([r.perguntas, r.chamadas.length, db.escritas.length]).toEqual([0, 0, 0]);
  });

  it('a conta bound to ANOTHER seller → vendedor-diferente (the migrated id is the stronger check)', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_B });
    const r = await executar();
    expect(r.resultado).toMatchObject({
      tipo: 'recusada',
      motivo: 'vendedor-diferente',
      estado: { vendedorNaConta: 'diferente' },
    });
    expect([r.perguntas, r.chamadas.length, db.escritas.length]).toEqual([0, 0, 0]);
  });

  it('another ACTIVE Amazon conta holds the seller → vendedor-em-outra-conta', async () => {
    seedConta(db, ID);
    seedConta(db, OUTRA, { selling_partner_id: SPID_A });
    const r = await executar();
    expect(r.resultado).toMatchObject({ tipo: 'recusada', motivo: 'vendedor-em-outra-conta' });
    expect(r.perguntas).toBe(0);
  });

  it('a Firestore failure propagates (rule 6), nothing asked', async () => {
    db.falharLeitura(CONTA, grpc(14, 'UNAVAILABLE'));
    let perguntou = false;
    await expect(executar({}, { aoPerguntar: () => (perguntou = true) })).rejects.toMatchObject({
      code: 14,
    });
    expect(perguntou).toBe(false);
  });
});

describe('the pasted token', () => {
  it.each([[''], ['   '], ['tok|com espaco'], ['tok|ç']])(
    'empty or outside visible ASCII (%j) → token-invalido, nothing sent',
    async (token) => {
      seedConta(db, ID);
      const r = await executar({}, { token });
      expect(r.resultado.tipo).toBe('token-invalido');
      expect(r.chamadas).toHaveLength(0);
    },
  );

  it('edge whitespace from a terminal paste is trimmed before the exchange', async () => {
    seedConta(db, ID);
    const r = await executar({}, { token: `  ${REFRESH_TOKEN_B} ` });
    expect(r.resultado.tipo).toBe('simulada');
    expect(r.chamadas[0]?.formulario.get('refresh_token')).toBe(REFRESH_TOKEN_B);
  });
});

describe('dry run (the default) — validates, writes NOTHING', () => {
  it('one LWA exchange, one participations read, the plan; zero writes', async () => {
    seedConta(db, ID, { nome: 'Amazon Teste' });
    const r = await executar();
    expect(r.resultado).toEqual({
      tipo: 'simulada',
      prova: { br: 'participa', anunciosSuspensos: false, vendedor: 'nao-confirmado' },
      plano: { acao: 'gravar', vinculo: 'gravar', substitui: 'ausente' },
      estado: {
        decisao: 'gravar',
        nome: 'Amazon Teste',
        ativa: true,
        vendedorNaConta: 'ausente',
        credencial: 'ausente',
        impressaoGuardada: null,
      },
    });
    expect(caminhos(r.chamadas)).toEqual(['lwa', PARTICIPACOES]);
    expect(r.chamadas[0]?.formulario.get('grant_type')).toBe('refresh_token');
    expect(r.chamadas[1]?.cabecalhos.get('x-amz-access-token')).toBe(ACCESS_TOKEN_NOVO);
    expect(db.escritas).toHaveLength(0);
    expect(resultadoOk(r.resultado)).toBe(true);
  });

  it('an ACTIVE credential already stored → the plan says it would be REPLACED', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A });
    seedCredencial(db, ID);
    const r = await executar();
    expect(r.resultado).toMatchObject({
      tipo: 'simulada',
      plano: { acao: 'gravar', vinculo: 'mesmo-vendedor', substitui: 'ativa' },
    });
    expect(linhasDoResultado(r.resultado).join('\n')).toContain('ATENÇÃO');
    expect(db.escritas).toHaveLength(0);
  });

  it('a parked credential and an unreadable one are read as such', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A });
    seedCredencial(db, ID, {
      reconexaoPendente: {
        desdeMs: 1,
        status: 400,
        codigoLwa: 'invalid_grant',
        refCredencial: 'r',
      },
    });
    expect((await executar()).resultado).toMatchObject({ plano: { substitui: 'parada' } });

    db.seed(CRED, { refresh_token: 42 });
    expect((await executar()).resultado).toMatchObject({ plano: { substitui: 'invalida' } });
  });
});

describe('--apply — the shared writer', () => {
  it('writes the seller, then the credential built from THIS exchange', async () => {
    seedConta(db, ID);
    const r = await executar({ apply: true });
    expect(r.resultado).toMatchObject({
      tipo: 'aplicada',
      gravacao: { tipo: 'gravada', vinculo: 'gravado' },
    });
    expect(db.ler(CONTA)?.selling_partner_id).toBe(SPID_A);
    expect(db.ler(CRED)).toEqual({
      access_token: ACCESS_TOKEN_NOVO,
      refresh_token: REFRESH_TOKEN_B,
      expirationDate: agora + 3_600_000,
      autorizadoEmMs: agora,
      acessoRef: refDe(REFRESH_TOKEN_B, agora),
      reconexaoPendente: null,
    });
    const ordem = db.escritas.map((e) => e.caminho).filter((c) => c === CONTA || c === CRED);
    expect(ordem).toEqual([CONTA, CRED]);
  });

  it('★ a migrated conta "sem credencial" → after --apply the poll context loads (the aviso resolves next tick)', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A });
    const deps = { ambiente: AMBIENTE_LIGADO, agora: () => agora, logger: loggerEspiao().logger };
    await expect(loadAmazonContext(asDb(db), ID, deps)).rejects.toMatchObject({
      name: 'CredencialAmazonAusenteError',
    });
    const r = await executar({ apply: true });
    expect(r.resultado).toMatchObject({ gravacao: { tipo: 'gravada', vinculo: 'mesmo-vendedor' } });
    expect(db.escritasEm(CONTA)).toHaveLength(0);
    __resetAllReadCaches();
    const contexto = await loadAmazonContext(asDb(db), ID, deps);
    // The stored access token is used as-is: its ref matches the stored grant.
    expect(await contexto.obterAcesso()).toEqual({
      accessToken: ACCESS_TOKEN_NOVO,
      ref: refDe(REFRESH_TOKEN_B, agora),
    });
  });

  it('re-running with the SAME token → ja-gravada: validated, nothing written, the 365-day clock kept', async () => {
    seedConta(db, ID);
    await executar({ apply: true });
    const escritas = db.escritas.length;
    const antes = db.ler(CRED);
    agora += DIA_MS;
    for (const apply of [false, true]) {
      const r = await executar({ apply });
      expect(r.resultado).toMatchObject({ tipo: 'ja-gravada' });
      expect(resultadoOk(r.resultado)).toBe(true);
      expect(caminhos(r.chamadas)).toEqual(['lwa', PARTICIPACOES]);
    }
    expect(db.escritas.length).toBe(escritas);
    expect(db.ler(CRED)).toEqual(antes);
  });

  it('near-miss: a NEW token on the same conta → gravar (replaces), the clock restarts', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A });
    seedCredencial(db, ID); // REFRESH_TOKEN_A, AUTORIZADO_EM_MS
    const r = await executar({ apply: true }, { token: REFRESH_TOKEN_B });
    expect(r.resultado).toMatchObject({ tipo: 'aplicada', plano: { substitui: 'ativa' } });
    expect(db.ler(CRED)).toMatchObject({ refresh_token: REFRESH_TOKEN_B, autorizadoEmMs: agora });
  });

  it('near-miss: the same token but PARKED → gravar (the park is cleared)', async () => {
    seedConta(db, ID, { selling_partner_id: SPID_A });
    seedCredencial(db, ID, {
      refresh_token: REFRESH_TOKEN_B,
      reconexaoPendente: {
        desdeMs: 1,
        status: 400,
        codigoLwa: 'invalid_grant',
        refCredencial: 'r',
      },
    });
    const r = await executar({ apply: true }, { token: REFRESH_TOKEN_B });
    expect(r.resultado).toMatchObject({ tipo: 'aplicada', plano: { substitui: 'parada' } });
    expect(db.ler(CRED)?.reconexaoPendente).toBeNull();
  });

  it('★ the guard is decided AGAIN at the commit point: a seller bound while the token was pasted → nothing written', async () => {
    seedConta(db, ID);
    const r = await executar(
      { apply: true },
      { aoPerguntar: () => void seedConta(db, ID, { selling_partner_id: SPID_B }) },
    );
    expect(r.resultado).toMatchObject({
      tipo: 'aplicada',
      gravacao: { tipo: 'vinculo-recusado', decisao: 'vendedor-diferente' },
    });
    expect(resultadoOk(r.resultado)).toBe(false);
    expect(db.ler(CRED)).toBeUndefined();
  });

  it('an inactive conta may be connected, with a note', async () => {
    seedConta(db, ID, { ativo: false });
    const r = await executar({ apply: true });
    expect(r.resultado).toMatchObject({ gravacao: { tipo: 'gravada' }, estado: { ativa: false } });
    expect(
      linhasDoEstado(r.resultado.tipo === 'aplicada' ? r.resultado.estado : (null as never)).join(
        '\n',
      ),
    ).toContain('INATIVA');
  });
});

describe('validation failures — nothing written', () => {
  const casos: [string, Respostas, string, Record<string, unknown>][] = [
    [
      'LWA invalid_client',
      { lwa: () => erroLwa(401, 'invalid_client') },
      'lwa-aplicacao-recusada',
      { etapa: 'lwa', codigoLwa: 'invalid_client' },
    ],
    [
      'LWA unauthorized_client',
      { lwa: () => erroLwa(400, 'unauthorized_client') },
      'lwa-aplicacao-recusada',
      { codigoLwa: 'unauthorized_client' },
    ],
    [
      'LWA invalid_grant',
      { lwa: () => erroLwa(400, 'invalid_grant') },
      'lwa-token-recusado',
      { status: 400, codigoLwa: 'invalid_grant' },
    ],
    [
      'LWA invalid_scope',
      { lwa: () => erroLwa(400, 'invalid_scope') },
      'lwa-recusou',
      { etapa: 'lwa' },
    ],
    [
      'LWA 503',
      { lwa: () => respostaJson(503, {}) },
      'amazon-indisponivel',
      { etapa: 'lwa', status: 503 },
    ],
    [
      'participations 403',
      { participacoes: () => respostaJson(403, { errors: [{ code: 'Unauthorized' }] }) },
      'sp-api-sem-permissao',
      { etapa: 'participacoes', status: 403 },
    ],
    [
      'participations 429',
      { participacoes: () => respostaJson(429, {}) },
      'amazon-indisponivel',
      { etapa: 'participacoes', status: 429 },
    ],
    [
      'participations 400',
      { participacoes: () => respostaJson(400, {}) },
      'resposta-inesperada',
      { status: 400 },
    ],
    [
      'participations off-schema',
      { participacoes: () => respostaJson(200, { payload: 'x' }) },
      'resposta-inesperada',
      { etapa: 'participacoes', classe: 'AmazonSchemaError' },
    ],
    [
      'Brazil absent (a US-only seller)',
      { participacoes: () => participacoes([{ id: 'ATVPDKIKX0DER', participa: true }]) },
      'br-ausente',
      {},
    ],
    [
      'Brazil not participating',
      { participacoes: () => participacoes([{ id: MARKETPLACE_ID_BR, participa: false }]) },
      'br-nao-participa',
      {},
    ],
  ];

  it.each(casos)('%s → %s', async (_nome, respostas, falha, detalhe) => {
    seedConta(db, ID);
    const r = await executar({ apply: true }, { respostas });
    expect(r.resultado).toMatchObject({ tipo: 'validacao-falhou', falha, detalhe });
    expect(db.escritas).toHaveLength(0);
    expect(resultadoOk(r.resultado)).toBe(false);
  });

  it('an LWA app refusal raises NO aviso here (the shell pair may just be a wrong paste)', async () => {
    seedConta(db, ID);
    await executar({ apply: true }, { respostas: { lwa: () => erroLwa(401, 'invalid_client') } });
    expect(db.caminhos().filter((c) => c.startsWith('avisos/'))).toEqual([]);
  });

  it('a participating BR row wins over a non-participating duplicate; suspended listings reported', async () => {
    seedConta(db, ID);
    const r = await executar(
      {},
      {
        respostas: {
          participacoes: () =>
            participacoes([
              { id: MARKETPLACE_ID_BR, participa: false },
              { id: MARKETPLACE_ID_BR, participa: true, suspensos: true },
            ]),
        },
      },
    );
    expect(r.resultado).toMatchObject({ tipo: 'simulada', prova: { anunciosSuspensos: true } });
  });
});

describe('--sku — the one read that can corroborate the seller id', () => {
  it('found under the typed seller id → confirmado-por-sku', async () => {
    seedConta(db, ID);
    const r = await executar({ sku: SKU });
    expect(r.resultado).toMatchObject({
      tipo: 'simulada',
      prova: { vendedor: 'confirmado-por-sku' },
    });
    const leitura = r.chamadas[2];
    expect(caminhos(r.chamadas)).toEqual(['lwa', PARTICIPACOES, `${LISTINGS}${SPID_A}`]);
    expect(new URL(leitura?.url ?? 'http://x').searchParams.get('identifiers')).toBe(SKU);
  });

  it('a 200 WITHOUT the SKU → sku-nao-encontrado, nothing written', async () => {
    seedConta(db, ID);
    const r = await executar(
      { sku: SKU, apply: true },
      { respostas: { listings: () => busca([]) } },
    );
    expect(r.resultado).toMatchObject({ tipo: 'validacao-falhou', falha: 'sku-nao-encontrado' });
    expect(db.escritas).toHaveLength(0);
  });

  it('near-miss: a SKU differing only in case is NOT the SKU', async () => {
    seedConta(db, ID);
    const r = await executar(
      { sku: SKU },
      { respostas: { listings: () => busca([SKU.toLowerCase()]) } },
    );
    expect(r.resultado).toMatchObject({ falha: 'sku-nao-encontrado' });
  });

  it('a 403 → ONE forced refresh and ONE retry (the listings rule), then sku-recusado', async () => {
    seedConta(db, ID);
    const r = await executar(
      { sku: SKU, apply: true },
      { respostas: { listings: () => respostaJson(403, {}) } },
    );
    expect(r.resultado).toMatchObject({ tipo: 'validacao-falhou', falha: 'sku-recusado' });
    expect(caminhos(r.chamadas)).toEqual([
      'lwa',
      PARTICIPACOES,
      `${LISTINGS}${SPID_A}`,
      'lwa',
      `${LISTINGS}${SPID_A}`,
    ]);
    expect(db.escritas).toHaveLength(0);
  });

  it('a 429 → amazon-indisponivel', async () => {
    seedConta(db, ID);
    const r = await executar(
      { sku: SKU },
      { respostas: { listings: () => respostaJson(429, {}) } },
    );
    expect(r.resultado).toMatchObject({ falha: 'amazon-indisponivel', detalhe: { etapa: 'sku' } });
  });

  it('a 400 → sku-recusado', async () => {
    seedConta(db, ID);
    const r = await executar(
      { sku: SKU },
      { respostas: { listings: () => respostaJson(400, {}) } },
    );
    expect(r.resultado).toMatchObject({ falha: 'sku-recusado', detalhe: { status: 400 } });
  });
});

describe('classificarFalhaAmazon', () => {
  it('rethrows what Amazon did not answer: a config refusal, a plain error (rule 6)', () => {
    expect(
      classificarFalhaAmazon(
        new AmazonConfigError('token', { operacao: 'x', refCredencial: null }),
        'lwa',
      ),
    ).toBeNull();
    expect(classificarFalhaAmazon(new TypeError('x'), 'sku')).toBeNull();
  });
});

describe('the call lines', () => {
  it('fluxo autorizacao-manual, the conta id, the LWA refresh then the SP-API read', async () => {
    seedConta(db, ID);
    const r = await executar();
    const linhas = linhasDeChamada(r.linhas);
    expect(linhas.map((l) => [l.conta, l.fluxo, l.credencial])).toEqual([
      [ID, 'autorizacao-manual', 'lwa-refresh'],
      [ID, 'autorizacao-manual', 'lwa-acesso'],
    ]);
  });
});

describe('hygiene', () => {
  it('no token, secret, seller id, ref or fingerprint in any line, report or evidence; no SKU in the report', async () => {
    const cenarios: [() => void, Partial<EntradaAutorizacaoManualAmazon>, Respostas][] = [
      [() => seedConta(db, ID), { apply: true, sku: SKU }, {}],
      [() => seedConta(db, ID), {}, {}],
      [() => seedConta(db, ID, { selling_partner_id: SPID_B }), {}, {}],
      [() => seedConta(db, ID), { apply: true }, { lwa: () => erroLwa(401, 'invalid_client') }],
      [() => seedConta(db, ID), { apply: true }, { lwa: () => erroLwa(400, 'invalid_grant') }],
      [() => seedConta(db, ID), { sku: SKU }, { listings: () => respostaJson(403, {}) }],
      [() => seedConta(db, ID), { sku: SKU }, { listings: () => busca([]) }],
      [
        () => {
          seedConta(db, ID, { selling_partner_id: SPID_A });
          seedCredencial(db, ID, { refresh_token: REFRESH_TOKEN_A });
        },
        { apply: true },
        {},
      ],
    ];
    const linhas: unknown[] = [];
    const relatorio: unknown[] = [];
    for (const [preparar, entrada, respostas] of cenarios) {
      db = new FakeDb();
      __resetAllReadCaches();
      preparar();
      const r = await executar(entrada, { respostas });
      const estado = 'estado' in r.resultado ? r.resultado.estado : null;
      linhas.push(r.linhas);
      relatorio.push(
        linhasDoResultado(r.resultado),
        evidenciaDoResultado(r.resultado),
        estado === null ? [] : linhasDoEstado(estado),
      );
      // The result object itself carries no token or seller id (it holds a stored
      // fingerprint in memory, which nothing prints).
      const { estado: _e, ...semEstado } = r.resultado as { estado?: unknown };
      expect(textoDe(semEstado)).not.toContain(REFRESH_TOKEN_B);
      for (const s of [...SEGREDOS, SPID_A, SPID_B])
        expect(textoDe(r.resultado), s).not.toContain(s);
    }
    const texto = textoDe([linhas, relatorio]);
    for (const p of [
      ...SEGREDOS,
      SPID_A,
      SPID_B,
      refDe(REFRESH_TOKEN_B, AGORA_MS),
      refDe(REFRESH_TOKEN_A, AUTORIZADO_EM_MS),
      fingerprintDoRefreshToken(REFRESH_TOKEN_A),
      fingerprintDoRefreshToken(REFRESH_TOKEN_B),
      ACCESS_TOKEN_A,
    ]) {
      expect(texto, p).not.toContain(p);
    }
    // The operator's report and the evidence never name the SKU. (A listings
    // search's CALL line keeps it in its excerpt, as for every flow: a SKU is a
    // seller-typed leaf the redaction keeps — `core/redacao.ts`.)
    expect(textoDe(relatorio)).not.toContain(SKU);
  });
});

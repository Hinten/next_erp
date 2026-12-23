import { describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ROTAS_AUDITORIA_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  auditoriaDevolucaoInicial,
  type AuditoriaDevolucao,
  type ConsultaDevolucao,
} from '@delfrance/schemas';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  MercadoLivreClientRespostaInvalidaError,
  createMercadoLivreClient,
} from '@/lib/mercado-livre/client';
import {
  ShopeeClientHttpError,
  ShopeeClientNetworkError,
  createShopeeClient,
} from '@/lib/shopee/client';
import {
  AuditoriaSemSessaoError,
  conferirAuditoriaDevolucao,
  consultarDevolucao,
  mensagemDeFalhaDaAuditoria,
  registrarCienteAuditoriaDevolucao,
  rotuloMotivoAuditoria,
  rotuloMotivoConsulta,
  type AlvoAuditoriaDevolucao,
  type ClientesAuditoria,
} from './auditoriaMarketplace';

/** Mock ids only — no real store data. */
const IDS = {
  integracaoId: 'conta-ml-1',
  pedidoOrigemId: 'pedido-origem-1',
  entradaId: 'entrada-1',
};
const ALVO_ML: AlvoAuditoriaDevolucao = { ...IDS, canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre };
const ALVO_SHOPEE: AlvoAuditoriaDevolucao = { ...IDS, canal: CANAL_AUDITORIA_DEVOLUCAO.shopee };

function bloco(over: Partial<AuditoriaDevolucao> = {}): AuditoriaDevolucao {
  return {
    ...auditoriaDevolucaoInicial({
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      entradaId: IDS.entradaId,
      integracaoId: IDS.integracaoId,
      criadaEmUs: 1_800_000_000_000_000,
    }),
    ...over,
  };
}

function consulta(canal: ConsultaDevolucao['canal']): ConsultaDevolucao {
  const { tarifas, reputacao, referencias } = bloco();
  return {
    canal,
    tarifas,
    reputacao,
    referencias,
    motivoIndisponivel: null,
    temDevolucao: true,
    conferidoEmUs: 1,
  };
}

type ClienteFalso = Record<
  'auditoriaDevolucao' | 'cienteAuditoriaDevolucao' | 'consultaDevolucao',
  ReturnType<typeof vi.fn>
>;

function clientes(): ClientesAuditoria & { ml: ClienteFalso; sp: ClienteFalso } {
  const ml = {
    auditoriaDevolucao: vi.fn().mockResolvedValue({ auditoria: bloco() }),
    cienteAuditoriaDevolucao: vi.fn().mockResolvedValue({ auditoria: bloco({ cienteEm: 1 }) }),
    consultaDevolucao: vi
      .fn()
      .mockResolvedValue({ consulta: consulta(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre) }),
  };
  const sp = {
    auditoriaDevolucao: vi.fn().mockResolvedValue({
      auditoria: bloco({ canal: CANAL_AUDITORIA_DEVOLUCAO.shopee }),
    }),
    cienteAuditoriaDevolucao: vi.fn().mockResolvedValue({
      auditoria: bloco({ canal: CANAL_AUDITORIA_DEVOLUCAO.shopee, cienteEm: 1 }),
    }),
    consultaDevolucao: vi
      .fn()
      .mockResolvedValue({ consulta: consulta(CANAL_AUDITORIA_DEVOLUCAO.shopee) }),
  };
  return { mercadoLivre: ml, shopee: sp, ml, sp };
}

describe('conferirAuditoriaDevolucao / registrarCienteAuditoriaDevolucao', () => {
  it('sends a Mercado Livre audit to the ML client only, with exactly the three ids', async () => {
    const c = clientes();
    const auditoria = await conferirAuditoriaDevolucao(c, ALVO_ML);
    expect(c.ml.auditoriaDevolucao).toHaveBeenCalledWith(IDS);
    expect(c.sp.auditoriaDevolucao).not.toHaveBeenCalled();
    expect(auditoria.canal).toBe(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre);
  });

  it('sends a Shopee audit to the Shopee client only (the canal never reaches the body)', async () => {
    const c = clientes();
    await conferirAuditoriaDevolucao(c, ALVO_SHOPEE);
    expect(c.sp.auditoriaDevolucao).toHaveBeenCalledWith(IDS);
    expect(c.ml.auditoriaDevolucao).not.toHaveBeenCalled();
  });

  it('routes "ciente" by canal too', async () => {
    const c = clientes();
    expect((await registrarCienteAuditoriaDevolucao(c, ALVO_SHOPEE)).cienteEm).toBe(1);
    expect(c.sp.cienteAuditoriaDevolucao).toHaveBeenCalledWith(IDS);
    expect(c.ml.cienteAuditoriaDevolucao).not.toHaveBeenCalled();
  });

  it('refuses with AuditoriaSemSessaoError when the canal has no client (signed out)', async () => {
    const c = { ...clientes(), mercadoLivre: null };
    await expect(conferirAuditoriaDevolucao(c, ALVO_ML)).rejects.toBeInstanceOf(
      AuditoriaSemSessaoError,
    );
  });
});

describe('consultarDevolucao — a sale with no devolução in the ERP', () => {
  const VENDA = { integracaoId: IDS.integracaoId, pedidoOrigemId: IDS.pedidoOrigemId };
  const alvo = { ...VENDA, canal: CANAL_AUDITORIA_DEVOLUCAO.shopee };

  it('asks the client of its canal with exactly the two ids, and never the audit route', async () => {
    const c = clientes();
    // The window hands the whole target over; its extra fields must not reach the wire.
    const comExtras = { ...alvo, origemNumero: 'VENDA-1', podeCriarDevolucao: true };
    expect((await consultarDevolucao(c, comExtras))?.canal).toBe(CANAL_AUDITORIA_DEVOLUCAO.shopee);
    expect(c.sp.consultaDevolucao.mock.calls).toEqual([[VENDA]]);
    expect(c.ml.consultaDevolucao).not.toHaveBeenCalled();
    expect(c.sp.auditoriaDevolucao).not.toHaveBeenCalled();
  });

  it('"the marketplace shows none" is an answer (null), any other refusal is not', async () => {
    const c = clientes();
    c.sp.consultaDevolucao.mockRejectedValueOnce(
      new ShopeeClientHttpError(MOTIVO_AUDITORIA_INDISPONIVEL.semDevolucaoNoCanal, 422, null),
    );
    expect(await consultarDevolucao(c, alvo)).toBeNull();
    c.sp.consultaDevolucao.mockRejectedValueOnce(
      new ShopeeClientHttpError(MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado, 422, null),
    );
    await expect(consultarDevolucao(c, alvo)).rejects.toBeInstanceOf(ShopeeClientHttpError);
  });

  it('never promises the automatic retry only a stored audit gets', () => {
    const erro = MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
    expect(rotuloMotivoAuditoria(erro)).toContain('O sistema vai tentar de novo');
    expect(rotuloMotivoConsulta(erro)).not.toContain('O sistema vai');
    const outro = MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas;
    expect(rotuloMotivoConsulta(outro)).toBe(rotuloMotivoAuditoria(outro));
  });
});

describe('the channel clients speak the shared wire contract', () => {
  function fetchQueResponde(body: unknown, status = 200) {
    return vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response(JSON.stringify(body), { status })),
    );
  }

  it.each([
    [
      'mercadoLivre',
      (f: typeof globalThis.fetch) =>
        createMercadoLivreClient({ baseUrl: 'http://ml', getAuthToken: async () => 't', fetch: f }),
      'http://ml',
    ],
    [
      'shopee',
      (f: typeof globalThis.fetch) =>
        createShopeeClient({ baseUrl: 'http://sp', getAuthToken: async () => 't', fetch: f }),
      'http://sp',
    ],
  ] as const)('%s: POSTs both routes and parses the stored block', async (canal, criar, base) => {
    const f = fetchQueResponde({ auditoria: bloco() });
    const cliente = criar(f);
    const { auditoria } = await cliente.auditoriaDevolucao(IDS);
    expect(auditoria.entradaId).toBe(IDS.entradaId);
    await cliente.cienteAuditoriaDevolucao(IDS);

    const chamadas = f.mock.calls as unknown as [string, RequestInit][];
    expect(chamadas).toHaveLength(2);
    const [url1, init1] = chamadas[0]!;
    const [url2] = chamadas[1]!;
    expect(url1).toBe(`${base}${ROTAS_AUDITORIA_DEVOLUCAO[canal].auditoria}`);
    expect(url2).toBe(`${base}${ROTAS_AUDITORIA_DEVOLUCAO[canal].ciente}`);
    expect(init1.method).toBe('POST');
    expect(JSON.parse(init1.body as string)).toEqual(IDS);
  });

  it.each([
    [
      'mercadoLivre',
      (f: typeof globalThis.fetch) =>
        createMercadoLivreClient({ baseUrl: 'http://b', getAuthToken: async () => 't', fetch: f }),
    ],
    [
      'shopee',
      (f: typeof globalThis.fetch) =>
        createShopeeClient({ baseUrl: 'http://b', getAuthToken: async () => 't', fetch: f }),
    ],
  ] as const)('%s: POSTs the consulta with the two ids and parses it', async (canal, criar) => {
    const f = fetchQueResponde({ consulta: consulta(CANAL_AUDITORIA_DEVOLUCAO[canal]) });
    const r = await criar(f).consultaDevolucao(IDS);
    expect(r.consulta.canal).toBe(CANAL_AUDITORIA_DEVOLUCAO[canal]);
    const [url, init] = (f.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe(`http://b${ROTAS_AUDITORIA_DEVOLUCAO[canal].consulta}`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      integracaoId: IDS.integracaoId,
      pedidoOrigemId: IDS.pedidoOrigemId,
    });
  });

  it('reads a verdict a newer backend added as "desconhecido", never as a failure', async () => {
    const raw = {
      auditoria: {
        ...bloco(),
        tarifas: { ...bloco().tarifas, veredito: 'parcialmenteCobradas' },
        reputacao: { ...bloco().reputacao, veredito: 'novoVeredito' },
      },
    };
    const cliente = createMercadoLivreClient({
      baseUrl: 'http://ml',
      getAuthToken: async () => 't',
      fetch: fetchQueResponde(raw),
    });
    const { auditoria } = await cliente.auditoriaDevolucao(IDS);
    expect(auditoria.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(auditoria.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
  });

  it('a 2xx without the block is a RespostaInvalida error, never a block', async () => {
    const cliente = createMercadoLivreClient({
      baseUrl: 'http://ml',
      getAuthToken: async () => 't',
      fetch: fetchQueResponde({ auditoria: { status: 'pendente' } }),
    });
    await expect(cliente.auditoriaDevolucao(IDS)).rejects.toBeInstanceOf(
      MercadoLivreClientRespostaInvalidaError,
    );
  });
});

describe('mensagemDeFalhaDaAuditoria', () => {
  it.each([
    new MercadoLivreClientHttpError('ml http', 502, null),
    new MercadoLivreClientNetworkError('ml rede'),
    new ShopeeClientHttpError('sp http', 503, null),
    new ShopeeClientNetworkError('sp rede'),
    new AuditoriaSemSessaoError(),
  ])('answers the message of an expected channel failure (%s)', (err) => {
    expect(mensagemDeFalhaDaAuditoria(err)).toBe(err.message);
  });

  it('words the reason code of a refusal (422) instead of showing it raw', () => {
    const codigo = MOTIVO_AUDITORIA_INDISPONIVEL.auditoriaNaoAplicavel;
    for (const err of [
      new MercadoLivreClientHttpError(codigo, 422, null),
      new ShopeeClientHttpError(codigo, 422, null),
    ]) {
      expect(mensagemDeFalhaDaAuditoria(err)).toBe(rotuloMotivoAuditoria(codigo));
    }
  });

  it('answers a session message for a token failure', () => {
    expect(
      mensagemDeFalhaDaAuditoria(new FirebaseError('auth/network-request-failed', 'x')),
    ).toMatch(/sessão/);
  });

  it('answers null for anything else, so the caller rethrows it', () => {
    expect(mensagemDeFalhaDaAuditoria(new TypeError('bug'))).toBeNull();
    expect(mensagemDeFalhaDaAuditoria(new Error('bug'))).toBeNull();
  });
});

describe('rotuloMotivoAuditoria', () => {
  it('words every known code, and returns an unknown one raw (never blank)', () => {
    for (const codigo of Object.values(MOTIVO_AUDITORIA_INDISPONIVEL)) {
      expect(rotuloMotivoAuditoria(codigo)).not.toContain(codigo);
    }
    expect(rotuloMotivoAuditoria('codigo-novo')).toContain('codigo-novo');
    expect(rotuloMotivoAuditoria(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento)).toMatch(
      /Faturamento/,
    );
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  CHAVE_AUDITORIA_DEVOLUCAO,
  ESCOPO_AUDITORIA_DEVOLUCAO,
  auditoriaDevolucaoInicial,
  INTEGRACAO_TIPO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  chaveDeAviso,
  TIPO_AVISO,
  type ResultadoConferenciaAuditoria,
} from '@delfrance/schemas';
import {
  conferirAuditoriaDevolucao,
  consultarDevolucaoNoCanal,
  gravarConferenciaAuditoria,
  listarAuditoriasDevidas,
  registrarCienteAuditoria,
  resultadoIndisponivel,
} from './index';

/* -------------------------------------------------------------------------- */
/*  Fake Admin-SDK Firestore: collection(p).doc(id) refs with get / create /   */
/*  update, and runTransaction over the same store. `update` understands a     */
/*  dotted field path one level deep, which is all this module writes.         */
/* -------------------------------------------------------------------------- */

type Doc = Record<string, unknown>;

function grpc(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function makeDb(seed: Record<string, Doc> = {}) {
  const store: Record<string, { data: Doc; updateTime: number }> = {};
  let relogio = 1;
  for (const [k, v] of Object.entries(seed)) store[k] = { data: v, updateTime: relogio };

  const aplicarUpdate = (path: string, patch: Doc) => {
    const atual = store[path];
    if (!atual) throw grpc(5, 'NOT_FOUND');
    const data = { ...atual.data };
    for (const [campo, valor] of Object.entries(patch)) {
      const [raiz, filho] = campo.split('.');
      if (filho === undefined) {
        data[campo] = valor;
      } else {
        data[raiz!] = { ...(data[raiz!] as Doc), [filho]: valor };
      }
    }
    relogio += 1;
    store[path] = { data, updateTime: relogio };
  };

  const docRef = (path: string) => ({
    path,
    id: path.split('/').at(-1),
    get: () =>
      Promise.resolve({
        exists: store[path] !== undefined,
        updateTime: store[path]?.updateTime,
        data: () => store[path]?.data,
      }),
    create: (data: Doc) => {
      if (store[path]) return Promise.reject(grpc(6, 'ALREADY_EXISTS'));
      relogio += 1;
      store[path] = { data, updateTime: relogio };
      return Promise.resolve();
    },
    update: (patch: Doc, precond?: { lastUpdateTime?: number }) => {
      const atual = store[path];
      if (!atual) return Promise.reject(grpc(5, 'NOT_FOUND'));
      if (precond?.lastUpdateTime !== undefined && precond.lastUpdateTime !== atual.updateTime) {
        return Promise.reject(grpc(9, 'FAILED_PRECONDITION'));
      }
      const limpo: Doc = {};
      for (const [k, v] of Object.entries(patch)) {
        limpo[k] =
          v !== null && typeof v === 'object' && '__increment' in v
            ? Number(atual.data[k] ?? 0) + Number((v as { __increment: number }).__increment)
            : v;
      }
      aplicarUpdate(path, limpo);
      return Promise.resolve();
    },
    set: (data: Doc) => {
      relogio += 1;
      store[path] = { data, updateTime: relogio };
      return Promise.resolve();
    },
  });

  const db = {
    collection: (p: string) => ({ doc: (id: string) => docRef(`${p}/${id}`) }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const writes: Array<() => void> = [];
      const tx = {
        get: (ref: { get: () => Promise<unknown> }) => ref.get(),
        update: (ref: { path: string }, patch: Doc) =>
          writes.push(() => aplicarUpdate(ref.path, patch)),
        create: (ref: { path: string }, data: Doc) =>
          writes.push(() => {
            if (store[ref.path]) throw grpc(6, 'ALREADY_EXISTS');
            relogio += 1;
            store[ref.path] = { data, updateTime: relogio };
          }),
      };
      const out = await fn(tx);
      for (const w of writes) w();
      return out;
    },
  };
  return { db: db as unknown as Firestore, store };
}

const AGORA = 1_765_000_000_000_000;
const PEDIDO = { integracaoId: 'contaMl', pedidoOrigemId: 'origem1', entradaId: 'entrada1' };
const INCIDENTE = `pedidos/origem1/incidentes/auditoria-devolucao-entrada1`;
const AVISO = `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.devolucaoComImpacto, conta: 'contaMl', entidade: 'entrada1' })}`;

function seedValido(
  overrides: { operacao?: Doc; entrada?: Doc; origem?: Doc; integracao?: Doc } = {},
) {
  return {
    'pedidos/entrada1': {
      ehSaida: false,
      saidasRelacionadas: ['origem1'],
      operacaoPedidoOuterRef: 'documents/operacao/opDev',
      ...overrides.entrada,
    },
    'pedidos/origem1': {
      ehSaida: true,
      numero: '2000012345678',
      integracaoPedidoOuterRef: 'documents/integracao/contaMl',
      ...overrides.origem,
    },
    'operacao/opDev': { tipo: 0, auditarDevolucaoMarketplace: true, ...overrides.operacao },
    'integracao/contaMl': { tipo: INTEGRACAO_TIPO.mercadoLivre, ...overrides.integracao },
  };
}

function resultado(
  tarifas: 'cobradas' | 'nenhuma' | 'pendente',
  reputacao: 'afetada' | 'naoAfetada' | 'pendente' = 'naoAfetada',
): ResultadoConferenciaAuditoria {
  return {
    tarifas: {
      veredito: tarifas,
      totalCentavos: 0,
      itens:
        tarifas === 'cobradas'
          ? [
              {
                codigo: 'CXD',
                descricao: 'Tarifa de devolução',
                valorCentavos: 2390,
                fonte: 'billing',
              },
            ]
          : [],
      estornadas: [],
      motivo: null,
    },
    reputacao: { veredito: reputacao, prazoUs: null, detalhes: [], motivo: null },
    referencias: { claimIds: ['5001'], returnSns: [], orderIds: ['2000012345678'] },
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
    motivoIndisponivel: null,
    temDevolucao: true,
  };
}

const deps = (agoraUs: number) => ({
  agoraUs,
  increment: (by: number) => ({ __increment: by }),
});

describe('conferirAuditoriaDevolucao', () => {
  it('creates the audit incidente on the origin, non-blocking, and raises the aviso on an impact', async () => {
    const { db, store } = makeDb(seedValido());
    const out = await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA),
    );
    expect(out.motivoAlvoInvalido).toBeNull();
    expect(out.auditoria?.status).toBe('concluida');
    expect(out.auditoria?.tarifas.totalCentavos).toBe(2390);
    const inc = store[INCIDENTE]?.data;
    expect(inc).toMatchObject({
      origem: 99,
      tipo: 'o',
      subtipo: 'auditoria-devolucao',
      externalId: 'entrada1',
    });
    expect(store[AVISO]?.data).toMatchObject({
      tipo: 'devolucaoComImpacto',
      resolvidoEm: null,
      params: { pedido: '2000012345678', tarifas: 'cobradas', totalCentavos: 2390 },
      urlInterna: { rota: '/pedidos/origem1/editar', campo: null },
    });
  });

  it('writes no aviso at all for a clean audit', async () => {
    const { db, store } = makeDb(seedValido());
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('nenhuma')),
      deps(AGORA),
    );
    expect(store[INCIDENTE]).toBeDefined();
    expect(store[AVISO]).toBeUndefined();
  });

  it('resolves the aviso when a later check no longer shows the impact', async () => {
    const { db, store } = makeDb(seedValido());
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA),
    );
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('nenhuma')),
      deps(AGORA + 10),
    );
    expect(store[AVISO]?.data).toMatchObject({ resolucaoMotivo: 'sem-impacto' });
    expect(store[AVISO]?.data.resolvidoEm).not.toBeNull();
  });

  it('a read that failed keeps the charge AND its aviso', async () => {
    const { db, store } = makeDb(seedValido());
    const conferir = (r: ResultadoConferenciaAuditoria, agora: number) =>
      conferirAuditoriaDevolucao(
        db,
        PEDIDO,
        CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
        () => Promise.resolve(r),
        deps(agora),
      );
    await conferir(resultado('cobradas'), AGORA);
    const falhou = resultado('pendente');
    const out = await conferir(
      {
        ...falhou,
        tarifas: {
          ...falhou.tarifas,
          veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
          motivo: 'erro-do-canal',
        },
      },
      AGORA + 10,
    );
    expect(out.auditoria?.tarifas).toMatchObject({ veredito: 'cobradas', totalCentavos: 2390 });
    expect(out.auditoria?.status).toBe('pendente');
    expect(store[AVISO]?.data.resolvidoEm).toBeNull();
  });

  it('never calls the provider, and mints nothing, when the operação switch is off', async () => {
    const { db, store } = makeDb(seedValido({ operacao: { auditarDevolucaoMarketplace: false } }));
    let chamado = false;
    const out = await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => {
        chamado = true;
        return Promise.resolve(resultado('cobradas'));
      },
      deps(AGORA),
    );
    expect(chamado).toBe(false);
    expect(out.motivoAlvoInvalido).toBe('auditoria-nao-aplicavel');
    expect(store[INCIDENTE]).toBeUndefined();
  });

  it.each([
    [
      'an entrada not linked to the origin',
      { entrada: { saidasRelacionadas: ['outra'] } },
      'auditoria-nao-aplicavel',
    ],
    ['a saída posing as the devolução', { entrada: { ehSaida: true } }, 'auditoria-nao-aplicavel'],
    [
      'an origin of another conta',
      { origem: { integracaoPedidoOuterRef: 'documents/integracao/outra' } },
      'pedido-nao-importado',
    ],
    [
      'a conta of another channel',
      { integracao: { tipo: INTEGRACAO_TIPO.shopee } },
      'pedido-nao-importado',
    ],
  ])('refuses %s', async (_nome, overrides, motivo) => {
    const { db } = makeDb(seedValido(overrides));
    const out = await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA),
    );
    expect(out.motivoAlvoInvalido).toBe(motivo);
  });

  it('closes an EXISTING audit as indisponivel once its devolução stops qualifying', async () => {
    const { db, store } = makeDb(seedValido());
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('pendente')),
      deps(AGORA),
    );
    (store['operacao/opDev']!.data as Doc).auditarDevolucaoMarketplace = false;
    const out = await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('pendente')),
      deps(AGORA + 5),
    );
    expect(out.auditoria?.status).toBe('indisponivel');
    expect(out.auditoria?.motivoIndisponivel).toBe('auditoria-nao-aplicavel');
  });
});

describe('consultarDevolucaoNoCanal — a sale with no devolução in the ERP', () => {
  const VENDA = { integracaoId: 'contaMl', pedidoOrigemId: 'origem1' };
  function semEntrada(overrides: Parameters<typeof seedValido>[0] = {}) {
    const { 'pedidos/entrada1': _entrada, ...docs } = seedValido(overrides);
    return makeDb(docs);
  }
  const consultar = (
    db: Firestore,
    ler: () => Promise<ResultadoConferenciaAuditoria>,
    over: { pedido?: typeof VENDA; canal?: 'mercadoLivre' | 'shopee' } = {},
  ) =>
    consultarDevolucaoNoCanal(
      db,
      over.pedido ?? VENDA,
      CANAL_AUDITORIA_DEVOLUCAO[over.canal ?? 'mercadoLivre'],
      ler,
      { agoraUs: AGORA },
    );

  it('answers the verdicts, sums the charges, and WRITES NOTHING', async () => {
    const { db, store } = semEntrada();
    const antes = structuredClone(store);
    const ler = vi.fn(() => Promise.resolve(resultado('cobradas', 'afetada')));
    const r = await consultar(db, ler);
    expect(r).toMatchObject({
      ok: true,
      consulta: {
        canal: 'mercadoLivre',
        tarifas: { veredito: 'cobradas', totalCentavos: 2390 },
        reputacao: { veredito: 'afetada' },
        conferidoEmUs: AGORA,
      },
    });
    expect(ler).toHaveBeenCalledWith(
      expect.objectContaining({ entrada: null, numeroPedido: '2000012345678' }),
    );
    expect(store).toEqual(antes);
  });

  it.each([
    [false, { ok: false, motivo: 'sem-devolucao-no-canal' }],
    [null, { ok: true, consulta: { temDevolucao: null } }],
    [true, { ok: true, consulta: { temDevolucao: true } }],
  ])(
    'temDevolucao %s: only a proven "no" refuses, the rest reaches the caller',
    async (temDevolucao, esperado) => {
      const { db } = semEntrada();
      const r = await consultar(db, () =>
        Promise.resolve({ ...resultado('nenhuma'), temDevolucao }),
      );
      expect(r).toMatchObject(esperado);
    },
  );

  it.each([
    ['another conta', {}, { pedido: { ...VENDA, integracaoId: 'outra' } }],
    ["another channel's route", {}, { canal: 'shopee' as const }],
    ['a sale that does not exist', {}, { pedido: { ...VENDA, pedidoOrigemId: 'sumiu' } }],
    ['an entrada posing as the sale', { origem: { ehSaida: false } }, {}],
  ])('refuses %s before asking the provider', async (_nome, overrides, over) => {
    const { db } = semEntrada(overrides);
    const ler = vi.fn(() => Promise.resolve(resultado('cobradas')));
    expect(await consultar(db, ler, over)).toEqual({ ok: false, motivo: 'pedido-nao-importado' });
    expect(ler).not.toHaveBeenCalled();
  });
});

describe('a mismatched request never writes (let alone closes) the stored audit', () => {
  async function auditoriaPendente() {
    const made = makeDb(seedValido());
    await conferirAuditoriaDevolucao(
      made.db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('pendente')),
      deps(AGORA),
    );
    return made;
  }
  const bloco = (store: Record<string, { data: Doc }>) =>
    store[INCIDENTE]?.data[CHAVE_AUDITORIA_DEVOLUCAO] as { status: string; canal: string };

  it('another conta (pedido-nao-importado) leaves the audit pendente', async () => {
    const { db, store } = await auditoriaPendente();
    const ler = vi.fn(() => Promise.resolve(resultado('cobradas')));
    const out = await conferirAuditoriaDevolucao(
      db,
      { ...PEDIDO, integracaoId: 'outra' },
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      ler,
      deps(AGORA + 5),
    );
    expect(out.gravado).toBe(false);
    expect(out.motivoAlvoInvalido).toBe('pedido-nao-importado');
    expect(ler).not.toHaveBeenCalled();
    expect(bloco(store).status).toBe('pendente');
  });

  it("the wrong channel's route leaves the audit pendente and its canal intact", async () => {
    const { db, store } = await auditoriaPendente();
    const out = await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.shopee,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA + 5),
    );
    expect(out.gravado).toBe(false);
    expect(bloco(store)).toMatchObject({ status: 'pendente', canal: 'mercadoLivre' });
  });

  it('NEAR MISS: the matching request with the switch off still closes it', async () => {
    const { db, store } = await auditoriaPendente();
    (store['operacao/opDev']!.data as Doc).auditarDevolucaoMarketplace = false;
    const out = await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('pendente')),
      deps(AGORA + 5),
    );
    expect(out.gravado).toBe(true);
    expect(bloco(store).status).toBe('indisponivel');
  });
});

describe('gravarConferenciaAuditoria — the watermark (rule 7, tier 2)', () => {
  const args = (conferidoEmUs: number, r: ResultadoConferenciaAuditoria) => ({
    canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
    ...PEDIDO,
    resultado: r,
    conferidoEmUs,
    agoraUs: conferidoEmUs,
    criarSeAusente: true,
  });

  it('drops a check that started before the stored one, and an equal one', async () => {
    const { db, store } = makeDb();
    await gravarConferenciaAuditoria(db, args(200, resultado('cobradas')));
    const velho = await gravarConferenciaAuditoria(db, args(100, resultado('nenhuma')));
    const igual = await gravarConferenciaAuditoria(db, args(200, resultado('nenhuma')));
    expect(velho.gravado).toBe(false);
    expect(igual.gravado).toBe(false);
    const bloco = store[INCIDENTE]?.data[CHAVE_AUDITORIA_DEVOLUCAO] as {
      tarifas: { veredito: string };
    };
    expect(bloco.tarifas.veredito).toBe('cobradas');
  });

  it('writes only the block key on an update — operator fields survive', async () => {
    const { db, store } = makeDb();
    await gravarConferenciaAuditoria(db, args(100, resultado('pendente')));
    (store[INCIDENTE]!.data as Doc).comentarios = 'liguei para o comprador';
    await gravarConferenciaAuditoria(db, args(200, resultado('nenhuma')));
    expect(store[INCIDENTE]?.data.comentarios).toBe('liguei para o comprador');
  });

  it('does not create an audit when told not to', async () => {
    const { db, store } = makeDb();
    const out = await gravarConferenciaAuditoria(db, {
      ...args(100, resultadoIndisponivel('auditoria-nao-aplicavel')),
      criarSeAusente: false,
    });
    expect(out.gravado).toBe(false);
    expect(store[INCIDENTE]).toBeUndefined();
  });
});

describe('listarAuditoriasDevidas', () => {
  const HORA = 60 * 60 * 1_000_000;

  /** One stored audit due at `proxima`, behind a double that APPLIES the query's filters. */
  function dbComAuditoria(proxima: number) {
    const dados: Doc = {
      [CHAVE_AUDITORIA_DEVOLUCAO]: {
        ...auditoriaDevolucaoInicial({
          canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
          entradaId: 'entrada1',
          integracaoId: 'conta1',
          criadaEmUs: AGORA,
        }),
        proximaConferenciaEm: proxima,
      },
    };
    let passou = true;
    const doc = {
      id: 'auditoria-devolucao-entrada1',
      data: () => dados,
      ref: { path: INCIDENTE, parent: { parent: { id: 'origem1' } } },
    };
    const query = {
      where: (campo: string, op: string, valor: unknown) => {
        const atual = campo
          .split('.')
          .reduce<unknown>((o, k) => (o as Doc | undefined)?.[k], dados);
        if (op === '==') passou &&= atual === valor;
        else if (op === '<=') passou &&= Number(atual) <= Number(valor);
        else throw new Error(`operador não suportado: ${op}`);
        return query;
      },
      orderBy: () => query,
      limit: () => query,
      get: () => Promise.resolve({ docs: passou ? [doc] : [], empty: !passou }),
    };
    return { collectionGroup: () => query } as unknown as Firestore;
  }
  const devidas = (proxima: number) =>
    listarAuditoriasDevidas(dbComAuditoria(proxima), {
      canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
      agoraUs: AGORA,
      limite: 50,
    });

  it('takes an audit due later the same day — the sweep runs once, early in the morning', async () => {
    expect(await devidas(AGORA + 3 * HORA)).toHaveLength(1);
    expect(await devidas(AGORA + 15 * HORA)).toHaveLength(1);
  });

  it('NEAR MISS: one due only tomorrow waits for tomorrow’s run', async () => {
    expect(await devidas(AGORA + 17 * HORA)).toHaveLength(0);
    // What this very run just checked (the 1-day step) is not taken again.
    expect(await devidas(AGORA + 24 * HORA)).toHaveLength(0);
  });
});

describe('registrarCienteAuditoria', () => {
  it('stamps cienteEm once, resolves the aviso, and the SAME impact does not re-raise it', async () => {
    const { db, store } = makeDb(seedValido());
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA),
    );
    const ciente = await registrarCienteAuditoria(db, PEDIDO, { agoraUs: AGORA + 1 });
    expect(ciente?.cienteEm).toBe(AGORA + 1);
    expect(store[AVISO]?.data).toMatchObject({ resolucaoMotivo: 'ciente' });

    const outraVez = await registrarCienteAuditoria(db, PEDIDO, { agoraUs: AGORA + 2 });
    expect(outraVez?.cienteEm).toBe(AGORA + 1);

    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA + 3),
    );
    expect(store[AVISO]?.data.resolvidoEm).not.toBeNull();
  });

  it('a NEW impact after Ciente re-raises the aviso (afetada acknowledged, then a fee charged)', async () => {
    const { db, store } = makeDb(seedValido());
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('pendente', 'afetada')),
      deps(AGORA),
    );
    await registrarCienteAuditoria(db, PEDIDO, { agoraUs: AGORA + 1 });
    expect(store[AVISO]?.data.resolvidoEm).not.toBeNull();

    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas', 'afetada')),
      deps(AGORA + 3),
    );
    expect(store[AVISO]?.data.resolvidoEm).toBeNull();
    expect(store[AVISO]?.data.params).toMatchObject({ tarifas: 'cobradas', totalCentavos: 2390 });
  });

  it('answers null for another conta or a missing audit', async () => {
    const { db } = makeDb(seedValido());
    expect(await registrarCienteAuditoria(db, PEDIDO, { agoraUs: AGORA })).toBeNull();
    await conferirAuditoriaDevolucao(
      db,
      PEDIDO,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      () => Promise.resolve(resultado('cobradas')),
      deps(AGORA),
    );
    expect(
      await registrarCienteAuditoria(db, { ...PEDIDO, integracaoId: 'outra' }, { agoraUs: AGORA }),
    ).toBeNull();
  });
});

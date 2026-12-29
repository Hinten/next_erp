/**
 * Orchestrator tests — vi.mock the library's SOAP/generator/signer
 * surface and back the Admin SDK with an in-memory Firestore so the
 * flow runs end-to-end without network or filesystem.
 *
 * Two critical assertions for this PR:
 *   - **persist-before-send**: the doc-write spy MUST be called before
 *     the autorizarLote spy.
 *   - **no magic-string fallbacks**: every missing fiscal field surfaces
 *     as a typed error naming the exact item.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@delfrance/integrations-nfe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@delfrance/integrations-nfe')>();
  return {
    ...actual,
    // The IO-bound library calls the orchestrator makes. nextNumeracao,
    // nextIdLote, and buildImpostoXml stay real — those are the
    // numeração + tribute paths we want exercised end-to-end here.
    generateNFe: vi.fn(),
    signNFe: vi.fn(),
    autorizarLote: vi.fn(),
    consultarLote: vi.fn(),
    consultarSituacaoNFe: vi.fn(),
    // EPEC evento round-trip to the Ambiente Nacional. extractEpecInputFromNFe
    // stays REAL — the signNFe mock in the EPEC describe returns a parseable NFe.
    enviarEpec: vi.fn(),
  };
});

import {
  autorizarLote,
  consultarLote,
  consultarSituacaoNFe,
  enviarEpec,
  generateNFe,
  isBloqueada,
  NFeTransportError,
  signNFe,
} from '@delfrance/integrations-nfe';
import { buildPfxFixture } from '@delfrance/integrations-nfe/test-helpers/pfx-fixture';
import {
  CONTINGENCIA_MODO,
  AMBIENTE_NFE,
  CRT,
  CSOSN,
  CST_PIS_COFINS,
  envioSemResposta,
  ESTADO_ENVI_NFE_MSG,
  ESTADO_NFE,
  FORMA_PAGAMENTO,
  IND_INCENTIVO,
  IND_INTERMED_OPERACAO,
  IND_ISS,
  INTEGRACAO_TIPO,
  MOD_BC,
  TIPO_CLIENTE,
  freteDoPedidoSchema,
  pagamentoSchema,
  type IndIntermedOperacao,
  type NFeConfig,
  type Pagamento,
} from '@delfrance/schemas';
import { dateToMicros, nowMicros } from '@delfrance/core/datetime';

import { EPEC_A_CONCILIAR, EPEC_JA_REGISTRADO_SUFIXO } from '../../../lib/nfe/orchestrator/epec';
import {
  CONSUMO_INDEVIDO_ESPERA_MS,
  consultarPedido,
  emitirPedido,
  MENSAGEM_ENVIO_SEM_RESPOSTA,
  NFeBlockedError,
  NFeEnvioSemRespostaError,
  NFeMissingImpostoError,
  NFeOrchestratorError,
  NFePedidoNotFoundError,
  __internal,
} from '../../../lib/nfe/orchestrator';
import type { NFeBaseRuntime, NFeRuntime } from '../../../lib/nfe/runtime';
import type { ConsultaTaskInput, TaskScheduler } from '../../../lib/nfe/tasks';
import { SLOTS_ENCERRADOS, slotEncerradoDoc } from '../../helpers/slots-encerrados';
import { assertSignedXmlNeverLost } from '../../helpers/xml-invariant';

const CHAVE = '35260514200166000187550010000000071000000018';
const NFE_NS = 'http://www.portalfiscal.inf.br/nfe';

function fakeRuntime(): NFeRuntime & NFeBaseRuntime {
  const rt: NFeRuntime = {
    cert: {
      privateKeyPem: '',
      certificatePem: '',
      certificateDerBase64: '',
      subjectCommonName: 'TEST:99999999000191',
      cnpj: '99999999000191',
      notAfter: new Date(Date.now() + 86_400_000),
      pfxBuffer: Buffer.from(''),
      password: '',
    },
    agent: {} as never,
    ambiente: 'homologacao',
    uf: 'SP',
    tpAmb: '2',
    endpoints: {
      NfeAutorizacao: 'https://example/sefaz/aut',
      NfeRetAutorizacao: 'https://example/sefaz/ret',
      NfeConsultaProtocolo: 'https://example/sefaz/cons',
      NfeStatusServico: 'https://example/sefaz/sta',
      NfeInutilizacao: 'https://example/sefaz/inu',
      RecepcaoEvento: 'https://example/sefaz/rec',
    },
    svc: (authorizer) => ({
      endpoints: {
        NfeAutorizacao: `https://example/${authorizer}/aut`,
        NfeRetAutorizacao: `https://example/${authorizer}/ret`,
        NfeConsultaProtocolo: `https://example/${authorizer}/cons`,
        NfeStatusServico: `https://example/${authorizer}/sta`,
        RecepcaoEvento: `https://example/${authorizer}/rec`,
      },
      agent: {} as never,
    }),
    an: () => ({
      endpoints: { RecepcaoEvento: 'https://example/an/rec' },
      agent: {} as never,
    }),
    diagnostics: {
      subjectCommonName: 'TEST',
      notAfter: new Date(Date.now() + 86_400_000).toISOString(),
      chainSource: '/tmp/fake.pem',
    },
  };
  // The base runtime the orchestrator entry points consume — `envRuntime`
  // returns this same fake so the `NFE_CERT_ENV_FALLBACK` path (the fixtures
  // carry no per-filial stored cert) resolves to it.
  return { ...rt, envRuntime: () => rt };
}

/** Build a valid Imposto blob (Simples Nacional CSOSN 102) for an item. */
function impostoCsosn102(): Record<string, unknown> {
  return {
    origem: '0',
    cfop: '5102',
    cfopInterestadual: '6102',
    NCM: '87120000',
    unidade: 'UN',
    configuracaoICMS: {
      crt: '1',
      csosn: '102',
    },
  };
}

/**
 * A CSOSN 900 config that passes impostoSchema (every 500/900 member is
 * optional, so the resolver keeps it) but that the engine's XSD-group guard
 * rejects: 'ICMS próprio' opened without modBC (#506).
 */
const CSOSN_900_PARCIAL = {
  crt: CRT.simplesNacional,
  csosn: CSOSN.outros,
  csosn900: { vBC: 1500, pICMS: 18, vICMS: 270 },
};

/**
 * A complete, schema-valid ISSQN config. The engine can build its `<ISSQN>`
 * group, and the resolver keeps it; the orchestrator refuses it at generation
 * because the ERP emits no `<ISSQNtot>` (#1656).
 */
const CONFIGURACAO_ISSQN = {
  vBC: 500,
  vAliq: 5,
  vISSQN: 25,
  cMunFG: '3550308',
  cListServ: '01.05',
  indISS: IND_ISS.exigivel,
  indIncentivo: IND_INCENTIVO.nao,
};

/** The default PED-1 with its one item's `configuracaoICMS` replaced. */
function pedidoComICMS(configuracaoICMS: Record<string, unknown>): Record<string, unknown> {
  return pedidoComImposto({ ...impostoCsosn102(), configuracaoICMS });
}

/** The default PED-1 with its one item's stamped `imposto` replaced. */
function pedidoComImposto(imposto: Record<string, unknown>): Record<string, unknown> {
  return {
    ehSaida: true,
    estado: 'pago',
    itens: {
      'P-1': [
        {
          sku: 'SKU-1',
          nomeDeVenda: 'Bicicleta',
          precoDeVenda: 1500,
          quantidade: 1,
          descontoUnitario: 0,
          imposto,
        },
      ],
    },
    integracaoPedidoOuterRef: 'integracao/I-1',
    clientePedidoOuterRef: 'clientes/C-1',
    operacaoPedidoOuterRef: 'operacao/O-1',
    enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
  };
}

const SEED_NFE_CONFIG: NFeConfig = {
  numeracao_atual: 0,
  serie: 1,
  idLote: 0,
  ambiente: AMBIENTE_NFE.homologacao,
  emitirReformaTributaria: false,
  contingencia_modo: CONTINGENCIA_MODO.none,
  contingencia_justificativa: null,
  contingencia_dataInicio: null,
  timestamp: null,
};

interface FakeFirestoreOptions {
  events: string[];
  pedido?: Record<string, unknown> | null;
  nfeConfig?: Partial<NFeConfig> | null;
  /** Partial override for `operacao/O-1` — merged onto the default. */
  operacao?: Record<string, unknown>;
  /** Partial override for `clientes/C-1/enderecos/E-1` — merged onto the default. */
  endereco?: Record<string, unknown>;
  /** Extra documents by bare path (e.g. a separate delivery address, #422). */
  extraDocs?: Record<string, Record<string, unknown>>;
}

/**
 * Mock Firestore — in-memory map keyed by slash-delimited path. Both the
 * collection().doc() API (used by the orchestrator) and the doc(path)
 * API (used by the firestore-adapter) work. Writes record onto
 * `opts.events` so persist-before-send can be asserted.
 */
function fakeFirestore(opts: FakeFirestoreOptions) {
  const defaultPedido: Record<string, unknown> = {
    ehSaida: true,
    estado: 'pago',
    itens: {
      'P-1': [
        {
          sku: 'SKU-1',
          nomeDeVenda: 'Bicicleta',
          precoDeVenda: 1500,
          quantidade: 1,
          descontoUnitario: 0,
          imposto: impostoCsosn102(),
        },
      ],
    },
    // The issuing filial is resolved via the pedido's integração, not a
    // pedido field (see bundle.ts → integracao.filialIntegracaoPedidoOuterRef).
    integracaoPedidoOuterRef: 'integracao/I-1',
    clientePedidoOuterRef: 'clientes/C-1',
    operacaoPedidoOuterRef: 'operacao/O-1',
    enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
  };

  const docs: Record<string, Record<string, unknown> | null> = {
    'pedidos/PED-1': opts.pedido !== undefined ? opts.pedido : defaultPedido,
    'integracao/I-1': {
      nome: 'Canal Teste',
      tipo: 0,
      padrao: false,
      ativo: true,
      filialIntegracaoPedidoOuterRef: 'filiais/F-1',
    },
    'filiais/F-1': {
      razaoSocial: 'ACME LTDA',
      cnpj: '14200166000187',
      ie: '111111111111',
      fantasia: null,
      cnae: null,
      iest: null,
      imun: null,
      sede: {
        logradouro: 'Rua A',
        numero: '1',
        bairro: 'Centro',
        cep: '01001000',
        codigoMunicipio: '3550308',
        cidade: 'Sao Paulo',
        estado: 'SP',
        complemento: null,
      },
    },
    'filiais/F-1/nfeconfig/default':
      opts.nfeConfig !== undefined
        ? (opts.nfeConfig as Record<string, unknown> | null)
        : (SEED_NFE_CONFIG as unknown as Record<string, unknown>),
    'clientes/C-1': {
      tipo: '1',
      nome: 'Distribuidora X LTDA',
      cpf_cnpj: '99999999000191',
      idEstrangeiro: null,
      ie: '222222222',
      imun: null,
      isUF: null,
      email: null,
    },
    'clientes/C-1/enderecos/E-1': {
      logradouro: 'Av B',
      numero: '1',
      bairro: 'Centro',
      cep: '01001000',
      codigoMunicipio: '3550308',
      cidade: 'Sao Paulo',
      estado: 'SP',
      complemento: null,
    },
    'operacao/O-1': {
      nome: 'Venda',
      naturezaDaOperacao: 'Venda de mercadoria',
      tipo: 1,
      ehServico: false,
      ehExterior: false,
      ehConsumidorFinal: false,
      padrao: false,
      ativo: true,
      movimentaEstoque: true,
      movimentaIndisponivelEstoque: true,
      ehFiscal: true,
      finNFe: 1,
      indPres: '2',
      indIntermed: '0',
      cfop: '5102',
      cfopInterestadual: '6102',
      NCM: '87120000',
      CEST: null,
      unidade: 'UN',
      infCpl: null,
      ...(opts.operacao ?? {}),
    },
  };

  if (opts.endereco) {
    docs['clientes/C-1/enderecos/E-1'] = {
      ...(docs['clientes/C-1/enderecos/E-1'] ?? {}),
      ...opts.endereco,
    };
  }
  Object.assign(docs, opts.extraDocs ?? {});
  const writes: { path: string; data: Record<string, unknown>; merge?: boolean }[] = [];

  function makeRef(path: string) {
    return {
      path,
      id: path.split('/').pop()!,
      async get() {
        const data = docs[path];
        return {
          exists: data != null,
          id: path.split('/').pop()!,
          ref: makeRef(path),
          data: () => data,
        };
      },
      async set(data: Record<string, unknown>, opt?: { merge?: boolean }) {
        assertSignedXmlNeverLost(path, data, opt?.merge);
        writes.push({ path, data, merge: opt?.merge });
        docs[path] = opt?.merge ? { ...(docs[path] ?? {}), ...data } : data;
        opts.events.push(`set:${path}`);
      },
      collection(sub: string) {
        return makeCollection(`${path}/${sub}`);
      },
    };
  }
  let autoIdCounter = 0;
  type QueryOp =
    | { kind: 'where'; field: string; op: 'array-contains'; value: unknown }
    | { kind: 'orderBy'; field: string; dir: 'asc' | 'desc' }
    | { kind: 'limit'; n: number };

  function makeQuery(path: string, ops: QueryOp[]) {
    return {
      where(field: string, op: 'array-contains', value: unknown) {
        return makeQuery(path, [...ops, { kind: 'where', field, op, value }]);
      },
      orderBy(field: string, dir: 'asc' | 'desc' = 'asc') {
        return makeQuery(path, [...ops, { kind: 'orderBy', field, dir }]);
      },
      limit(n: number) {
        return makeQuery(path, [...ops, { kind: 'limit', n }]);
      },
      async get() {
        const prefix = `${path}/`;
        let items = Object.entries(docs)
          .filter(
            ([key, val]) =>
              key.startsWith(prefix) && val != null && !key.slice(prefix.length).includes('/'),
          )
          .map(([key, val]) => ({
            id: key.slice(prefix.length),
            data: val as Record<string, unknown>,
          }));
        for (const op of ops) {
          if (op.kind === 'where' && op.op === 'array-contains') {
            items = items.filter((it) => {
              const v = it.data[op.field];
              return Array.isArray(v) && v.includes(op.value);
            });
          } else if (op.kind === 'orderBy') {
            items.sort((a, b) => {
              const av = a.data[op.field] as string | number | null | undefined;
              const bv = b.data[op.field] as string | number | null | undefined;
              if (av === bv) return 0;
              if (av == null) return 1;
              if (bv == null) return -1;
              const cmp = av < bv ? -1 : 1;
              return op.dir === 'desc' ? -cmp : cmp;
            });
          } else if (op.kind === 'limit') {
            items = items.slice(0, op.n);
          }
        }
        return {
          docs: items.map((it) => ({
            id: it.id,
            ref: makeRef(`${path}/${it.id}`),
            data: () => it.data,
            exists: true,
          })),
          empty: items.length === 0,
          size: items.length,
        };
      },
    };
  }

  function makeCollection(path: string) {
    return {
      doc(id: string) {
        return makeRef(`${path}/${id}`);
      },
      async add(data: Record<string, unknown>) {
        autoIdCounter += 1;
        const id = `auto-${autoIdCounter}`;
        const ref = makeRef(`${path}/${id}`);
        await ref.set(data);
        return ref;
      },
      where(field: string, op: 'array-contains', value: unknown) {
        return makeQuery(path, [{ kind: 'where', field, op, value }]);
      },
      orderBy(field: string, dir: 'asc' | 'desc' = 'asc') {
        return makeQuery(path, [{ kind: 'orderBy', field, dir }]);
      },
      limit(n: number) {
        return makeQuery(path, [{ kind: 'limit', n }]);
      },
      get() {
        // Firestore Admin SDK: CollectionReference.get() returns a
        // QuerySnapshot of every doc in the collection. Delegate to
        // makeQuery with no ops so the shape lines up.
        return makeQuery(path, []).get();
      },
    };
  }

  return {
    fs: {
      collection: (name: string) => makeCollection(name),
      // Like the Admin SDK's `Firestore.doc`: an odd segment count is not a
      // document path and THROWS. Without this the fake accepted a canonical
      // `documents/…` ref handed over verbatim — the exact defect that made
      // every app-written pedido unloadable while this suite stayed green (#422).
      doc: (path: string) => {
        if (path.split('/').filter(Boolean).length % 2 !== 0) {
          throw new Error(
            `Value for argument "documentPath" must point to a document, but was "${path}".`,
          );
        }
        return makeRef(path);
      },
      runTransaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        const tx = {
          get: (ref: ReturnType<typeof makeRef>) => ref.get(),
          // Identical write semantics to a direct ref.set (incl. the #128
          // anchor assert + merge handling) — delegate, don't re-implement.
          set: (
            ref: ReturnType<typeof makeRef>,
            data: Record<string, unknown>,
            setOpts?: { merge?: boolean },
          ) => {
            void ref.set(data, setOpts);
          },
        };
        return fn(tx);
      },
    } as never,
    writes,
    docs,
  };
}

/**
 * Record every transaction's window over `writes`: the fake's `tx.set` lands
 * synchronously, so each write made while a callback runs falls inside its
 * `[start, end)`. A merge inside a window after the allocation one is the
 * GUARDED persist (`persistPatchUnlessFinal`); one outside every window is the
 * plain `persistPatch`.
 */
function janelasDeTransacao(
  fs: unknown,
  writes: ReadonlyArray<unknown>,
): Array<readonly [number, number]> {
  const alvo = fs as { runTransaction: <T>(fn: (tx: unknown) => Promise<T>) => Promise<T> };
  const original = alvo.runTransaction;
  const janelas: Array<readonly [number, number]> = [];
  alvo.runTransaction = async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const inicio = writes.length;
    try {
      return await original(fn);
    } finally {
      janelas.push([inicio, writes.length]);
    }
  };
  return janelas;
}

/** True when write index `at` falls inside one of `janelas`. */
function dentroDeTransacao(janelas: ReadonlyArray<readonly [number, number]>, at: number): boolean {
  return janelas.some(([inicio, fim]) => at >= inicio && at < fim);
}

/** A task scheduler that records what the orchestrator would enqueue. */
function schedulerGravador(): { scheduler: TaskScheduler; enfileirados: ConsultaTaskInput[] } {
  const enfileirados: ConsultaTaskInput[] = [];
  return {
    scheduler: {
      async enqueueConsulta(input) {
        enfileirados.push(input);
      },
      async enqueueCceVinculo() {
        /* the emit path never enqueues a CC-e re-check */
      },
    },
    enfileirados,
  };
}

const RET_ENVI_103 = {
  tpAmb: '2',
  verAplic: 'SP',
  cStat: '103',
  xMotivo: 'Lote recebido com sucesso',
  cUF: '35',
  dhRecbto: '2026-05-20T10:30:00-03:00',
  infRec: { nRec: '351000000000123', tMed: '1' },
  versao: '4.00',
} as const;

const RET_ENVI_204 = {
  tpAmb: '2',
  verAplic: 'SP',
  cStat: '204',
  xMotivo: 'Rejeicao: Duplicidade de NF-e [nRec:351000000000999]',
  cUF: '35',
  dhRecbto: '2026-05-20T10:30:00-03:00',
  versao: '4.00',
} as const;

const RET_SIT_100 = {
  tpAmb: '2',
  verAplic: 'SP',
  cStat: '100',
  xMotivo: 'Autorizado o uso da NF-e',
  cUF: '35',
  dhRecbto: '2026-05-20T10:30:00-03:00',
  chNFe: CHAVE,
  versao: '4.00',
  protNFe: {
    versao: '4.00',
    infProt: {
      tpAmb: '2',
      verAplic: 'SP',
      chNFe: CHAVE,
      dhRecbto: '2026-05-20T10:30:00-03:00',
      nProt: '135200000000123',
      cStat: '100',
      xMotivo: 'Autorizado o uso da NF-e',
    },
  },
} as const;

/** consSitNFe 217 — "NF-e não consta na base de dados da SEFAZ" (no protNFe). */
const RET_SIT_217 = {
  tpAmb: '2',
  verAplic: 'SP',
  cStat: '217',
  xMotivo: 'Rejeicao: NF-e nao consta na base de dados da SEFAZ',
  cUF: '35',
  dhRecbto: '2026-05-20T10:30:00-03:00',
  chNFe: CHAVE,
  versao: '4.00',
} as const;

beforeEach(() => {
  // The fixtures have no per-filial stored cert — emit with the fakeRuntime's
  // (env) cert via the fallback. Per-filial resolution is covered separately
  // in filial-cert.test.ts + certificado/route.test.ts.
  process.env.NFE_CERT_ENV_FALLBACK = '1';
  vi.mocked(generateNFe).mockReturnValue({
    chave: CHAVE,
    cNF: '00000001',
    cDV: 8,
    nfeXml: `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${CHAVE}">…</infNFe></NFe>`,
  });
  vi.mocked(signNFe).mockReturnValue(
    `<NFe xmlns="${NFE_NS}"><infNFe>…signed…</infNFe><Signature>…</Signature></NFe>`,
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('emitirPedido — happy paths', () => {
  it('persists estado=enviando BEFORE the SOAP send (anti-loss anchor)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockImplementation(async () => {
      events.push('soap:autorizarLote');
      return RET_ENVI_103;
    });

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const firstNfeSetIndex = events.findIndex((e) => e.startsWith('set:pedidos/PED-1/nfev4/'));
    const soapIndex = events.indexOf('soap:autorizarLote');
    expect(firstNfeSetIndex).toBeGreaterThanOrEqual(0);
    expect(soapIndex).toBeGreaterThanOrEqual(0);
    expect(firstNfeSetIndex).toBeLessThan(soapIndex);

    const firstWrite = writes.find((w) => w.path.startsWith('pedidos/PED-1/nfev4/'));
    expect(firstWrite?.data.estado).toBe(ESTADO_NFE.enviando);
    expect(firstWrite?.data.chave).toBe(CHAVE);
    expect(firstWrite?.data.xml_assinado).toBeTruthy();
  });

  it('reads serie + nNF + idLote from the per-filial NFeConfig doc', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
    });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const firstWrite = writes.find((w) => w.path.startsWith('pedidos/PED-1/nfev4/'));
    expect(firstWrite?.data.numeracao).toBe(42); // 41 + 1
    expect(firstWrite?.data.serie).toBe(3);
    expect(firstWrite?.data.idLote).toBe('7'); // 6 + 1, serialised as string
  });

  it('returns estado=aguardandoResposta on cStat=103', async () => {
    const events: string[] = [];
    const { fs } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(result.estado).toBe(ESTADO_NFE.aguardandoResposta);
    expect(result.cStat).toBe('103');
    expect(result.nRec).toBe('351000000000123');
    expect(result.chave).toBe(CHAVE);
  });
});

describe('emitirPedido — intermediary details in the generated XML', () => {
  async function emitirXml(indIntermed: IndIntermedOperacao, integracaoPedidoOuterRef: string) {
    const { fs } = fakeFirestore({
      events: [],
      pedido: { ...pedidoComImposto(impostoCsosn102()), integracaoPedidoOuterRef },
      operacao: { indIntermed },
      extraDocs: {
        'clientes/C-1': {
          tipo: TIPO_CLIENTE.pessoaFisica,
          nome: 'Cliente Teste',
          cpf_cnpj: '52998224725',
        },
        'integracao/I-1': {
          nome: 'Conta padrão',
          tipo: INTEGRACAO_TIPO.mercadoLivre,
          padrao: true,
          filialIntegracaoPedidoOuterRef: 'filiais/F-1',
          cpf_cnpj: '11222333000181',
          idCadIntTran: 'LOJA-PADRAO',
        },
        'integracao/I-2': {
          nome: 'Conta do pedido',
          tipo: 4242, // A legacy channel code, unrelated to the intermediary details.
          filialIntegracaoPedidoOuterRef: 'filiais/F-1',
          cpf_cnpj: '12ABC34501DE35',
          idCadIntTran: 'Loja São José',
        },
      },
    });
    const nfe = await vi.importActual<typeof import('@delfrance/integrations-nfe')>(
      '@delfrance/integrations-nfe',
    );
    vi.mocked(generateNFe).mockImplementationOnce(nfe.generateNFe);
    vi.mocked(autorizarLote).mockResolvedValueOnce(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    return vi.mocked(signNFe).mock.calls[0]?.[0];
  }

  it('writes the exact values from the order account even with an unrelated legacy channel code', async () => {
    const xml = await emitirXml(
      IND_INTERMED_OPERACAO.plataformaTerceiros,
      'documents/integracao/I-2',
    );

    expect(xml).toContain('<indIntermed>1</indIntermed>');
    expect(xml).toContain(
      '<infIntermed><CNPJ>12ABC34501DE35</CNPJ><idCadIntTran>Loja São José</idCadIntTran></infIntermed>',
    );
  });

  it('omits the intermediary block for a direct sale even when the order account has the details', async () => {
    const xml = await emitirXml(IND_INTERMED_OPERACAO.semIntermediador, 'integracao/I-2');

    expect(xml).toContain('<indIntermed>0</indIntermed>');
    expect(xml).not.toContain('<infIntermed>');
  });
});

describe('emitirPedido — contingência SVC', () => {
  const SVC_JUST = 'SEFAZ-SP indisponível desde as 08h';
  const SVC_CONFIG: Partial<NFeConfig> = {
    ...SEED_NFE_CONFIG,
    contingencia_modo: CONTINGENCIA_MODO.svc,
    contingencia_justificativa: SVC_JUST,
    contingencia_dataInicio: new Date('2026-06-10T08:00:00.000Z').getTime(),
  };

  it('routes the lote to the SVC-AN endpoint and targets the s6 doc slot', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events, nfeConfig: SVC_CONFIG });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/svc-an/aut' }),
      expect.anything(),
    );
    const w = writes.find((x) => x.path === 'pedidos/PED-1/nfev4/s6');
    expect(w?.data.tpEmis).toBe(6);
    expect(w?.data.dataContingencia).toBe(new Date('2026-06-10T08:00:00.000Z').getTime());
    expect(w?.data.justificativaContingencia).toBe(SVC_JUST);
  });

  it('threads tpEmis 6 + dhCont/xJust into the generator input', async () => {
    const events: string[] = [];
    const { fs } = fakeFirestore({ events, nfeConfig: SVC_CONFIG });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(generateNFe)).toHaveBeenCalledWith(
      expect.objectContaining({
        tpEmis: 6,
        dhCont: new Date('2026-06-10T08:00:00.000Z'),
        xJust: SVC_JUST,
      }),
    );
  });

  it('emits normally (no dhCont/xJust) when modo=none with stale contingency fields', async () => {
    // Toggle-off leaves justificativa/dataInicio on the doc — only the modo
    // decides; a tpEmis=1 NF-e with B28/B29 would be a generator error.
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({
      events,
      nfeConfig: {
        ...SEED_NFE_CONFIG,
        contingencia_justificativa: SVC_JUST,
        contingencia_dataInicio: new Date('2026-06-10T08:00:00.000Z').getTime(),
      },
    });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/aut' }),
      expect.anything(),
    );
    const input = vi.mocked(generateNFe).mock.calls[0]![0];
    expect(input.tpEmis).toBe(1);
    expect(input.dhCont).toBeUndefined();
    expect(input.xJust).toBeUndefined();
    const w = writes.find((x) => x.path === 'pedidos/PED-1/nfev4/s1');
    expect(w?.data.dataContingencia).toBeNull();
  });

  it('rejects emission when modo=svc but the config lacks justificativa', async () => {
    const { fs } = fakeFirestore({
      events: [],
      nfeConfig: { ...SEED_NFE_CONFIG, contingencia_modo: 'svc' },
    });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toThrow();
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
  });
});

describe('emitirPedido — contingência EPEC (tpEmis=4)', () => {
  const EPEC_JUST = 'SEFAZ-SP indisponível desde as 08h';
  const EPEC_CONFIG: Partial<NFeConfig> = {
    ...SEED_NFE_CONFIG,
    contingencia_modo: CONTINGENCIA_MODO.epec,
    contingencia_justificativa: EPEC_JUST,
    contingencia_dataInicio: new Date('2026-06-11T08:00:00.000Z').getTime(),
  };

  /**
   * signNFe output rich enough for the REAL `extractEpecInputFromNFe` (it
   * projects emit/ide/dest/ICMSTot into the EPEC summary before the send).
   */
  const EPEC_SIGNED_NFE =
    `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${CHAVE}" versao="4.00">` +
    '<ide><cUF>35</cUF><mod>55</mod><serie>1</serie><nNF>1</nNF>' +
    '<dhEmi>2026-06-11T08:30:00-03:00</dhEmi><tpNF>1</tpNF><tpEmis>4</tpEmis>' +
    '<tpAmb>2</tpAmb><verProc>erp-next 1.0</verProc></ide>' +
    '<emit><CNPJ>14200166000187</CNPJ><IE>111111111111</IE></emit>' +
    '<dest><CNPJ>99999999000191</CNPJ><enderDest><UF>SP</UF></enderDest><IE>222222222</IE></dest>' +
    '<total><ICMSTot><vICMS>0.00</vICMS><vST>0.00</vST><vNF>1500.00</vNF></ICMSTot></total>' +
    '</infNFe><Signature>…signed…</Signature></NFe>';

  /** EpecResult for a given per-evento cStat (135/136 = registrado, 485 = duplicidade). */
  function epecResult(cStat: string) {
    return {
      ret: {
        idLote: '1',
        tpAmb: '2' as const,
        verAplic: 'AN_EVENTOS',
        cOrgao: '91' as const,
        cStat: '128',
        xMotivo: 'Lote de Evento Processado',
        versao: '1.00',
        retEvento: [
          {
            versao: '1.00',
            infEvento: {
              tpAmb: '2' as const,
              verAplic: 'AN_EVENTOS',
              cOrgao: '91' as const,
              cStat,
              xMotivo: cStat === '485' ? 'Rejeição: Duplicidade de EPEC' : 'Evento registrado',
              chNFe: CHAVE,
              tpEvento: '110140',
              nSeqEvento: '1',
              dhRegEvento: '2026-06-11T08:31:00-03:00',
              nProt: '891260000012345',
            },
          },
        ],
      },
      signedEventoXml: '<evento>…signed-epec…</evento>',
      procEventoNFe: '<procEventoNFe>…EPEC…</procEventoNFe>',
      rawResponse: '<retEnvEvento>…</retEnvEvento>',
    };
  }

  /** An EPEC-approved (estado 'p') s4 doc awaiting the pós-EPEC transmission. */
  function epecPendingDoc(): Record<string, unknown> {
    return {
      numeracao: 9,
      serie: 1,
      tpEmis: 4,
      estado: ESTADO_NFE.epecAprovado,
      chave: CHAVE,
      cStat: '136',
      xMotivo: 'Evento registrado, mas nao vinculado a NF-e',
      nRec: null,
      retries: 0,
      xml_assinado: EPEC_SIGNED_NFE,
      xml_epec_proc: '<procEventoNFe>…EPEC…</procEventoNFe>',
      dataContingencia: '2026-06-11T08:00:00.000Z',
      justificativaContingencia: EPEC_JUST,
    };
  }

  /** Sync retEnviNFe whose inline protocol is 468 (EPEC não sincronizado). */
  const RET_ENVI_468 = {
    tpAmb: '2' as const,
    verAplic: 'SP_NFE_PL009_V4',
    cStat: '104',
    xMotivo: 'Lote processado',
    cUF: '35' as const,
    dhRecbto: '2026-06-12T09:00:00-03:00',
    versao: '4.00' as const,
    protNFe: {
      versao: '4.00' as const,
      infProt: {
        tpAmb: '2' as const,
        verAplic: 'SP_NFE_PL_008i2',
        chNFe: CHAVE,
        dhRecbto: '2026-06-12T09:00:00-03:00',
        cStat: '468',
        xMotivo: 'Rejeição: EPEC não Sincronizado na Base de Dados da SEFAZ Autorizadora',
      },
    },
  } as const;

  it('modo epec → evento to the Ambiente Nacional, estado p + xml_epec_proc on cStat 135 (no lote)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
    vi.mocked(enviarEpec).mockImplementation(async () => {
      events.push('soap:enviarEpec');
      return epecResult('135') as never;
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    // The (down) home SEFAZ is never called — the AN RecepcaoEvento is.
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    expect(vi.mocked(enviarEpec)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/an/rec' }),
      expect.objectContaining({ chNFe: CHAVE, cnpj: '14200166000187', ie: '111111111111' }),
    );

    // Persist-before-send: the s4 doc (anti-loss anchor) lands BEFORE the evento.
    const docSetIndex = events.indexOf('set:pedidos/PED-1/nfev4/s4');
    const soapIndex = events.indexOf('soap:enviarEpec');
    expect(docSetIndex).toBeGreaterThanOrEqual(0);
    expect(docSetIndex).toBeLessThan(soapIndex);

    // The generator got the EPEC contingency triple.
    expect(vi.mocked(generateNFe)).toHaveBeenCalledWith(
      expect.objectContaining({
        tpEmis: 4,
        dhCont: new Date('2026-06-11T08:00:00.000Z'),
        xJust: EPEC_JUST,
      }),
    );

    // s4 doc: tpEmis 4 anchor, then estado 'p' + the archival EPEC proc.
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s4');
    expect(docWrites[0]?.data.tpEmis).toBe(4);
    const finalWrite = docWrites[docWrites.length - 1]!;
    expect(finalWrite.data.estado).toBe(ESTADO_NFE.epecAprovado);
    expect(finalWrite.data.cStat).toBe('135');
    expect(finalWrite.data.xml_epec_proc).toContain('procEventoNFe');

    // The AN round-trip is audit-logged with tpEmis 4 and no lote.
    const msg = writes.find((w) => w.path.startsWith('filiais/F-1/enviNfe/'));
    expect(msg?.data.tpEmis).toBe(4);
    expect(msg?.data.idLote).toBeNull();
    expect(msg?.data.targetsChnfe).toEqual([CHAVE]);

    expect(result.nfeId).toBe('s4');
    expect(result.estado).toBe(ESTADO_NFE.epecAprovado);
    expect(result.cStat).toBe('135');
  });

  it('cStat 136 ALSO registers the EPEC (estado p + xml_epec_proc) — unlike the CC-e rule', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
    vi.mocked(enviarEpec).mockResolvedValue(epecResult('136') as never);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.epecAprovado);
    expect(result.cStat).toBe('136');
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s4');
    const finalWrite = docWrites[docWrites.length - 1]!;
    expect(finalWrite.data.estado).toBe(ESTADO_NFE.epecAprovado);
    expect(finalWrite.data.xml_epec_proc).toContain('procEventoNFe');
  });

  it.each(['485', '573'])(
    'FRESH bytes answered %s (an EPEC with OTHER data already holds the número/chave) → error naming the conciliation, never rejeitada, no xml_epec_proc (#1675)',
    async (cStat) => {
      const events: string[] = [];
      const { fs, writes } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
      vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
      vi.mocked(enviarEpec).mockResolvedValue(epecResult(cStat) as never);

      const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(result).toMatchObject({ estado: ESTADO_NFE.error, cStat, reused: false });
      expect(result.xMotivo).toContain(EPEC_A_CONCILIAR);
      const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s4');
      const finalWrite = docWrites[docWrites.length - 1]!;
      expect(finalWrite.data.estado).toBe(ESTADO_NFE.error);
      expect(finalWrite.data).not.toHaveProperty('xml_epec_proc');
    },
  );

  /** A #396 EPEC anchor: tpEmis 4, the STORED signed bytes, its evento reply lost. */
  function ancoraEpec(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      numeracao: 1,
      serie: 1,
      tpEmis: 4,
      estado: ESTADO_NFE.enviando,
      chave: CHAVE,
      idLote: '7',
      xml_assinado: EPEC_SIGNED_NFE,
      xml_epec_proc: null,
      nRec: null,
      retries: 0,
      cStat: null,
      xMotivo: null,
      proximaConsultaEm: null,
      ...over,
    };
  }

  it.each(['485', '573'])(
    'STORED bytes answered %s → the EPEC is ALREADY registered: estado p WITHOUT xml_epec_proc, SEFAZ’s cStat kept + the explanation (#1675)',
    async (cStat) => {
      const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
      docs['pedidos/PED-1/nfev4/s4'] = ancoraEpec();
      vi.mocked(enviarEpec).mockResolvedValue(epecResult(cStat) as never);

      const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

      // The stored bytes went out again — never regenerated.
      expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
      expect(result).toMatchObject({ estado: ESTADO_NFE.epecAprovado, cStat, reused: false });
      expect(result.xMotivo).toContain(EPEC_JA_REGISTRADO_SUFIXO);
      expect(docs['pedidos/PED-1/nfev4/s4']).toMatchObject({
        estado: ESTADO_NFE.epecAprovado,
        cStat,
        xml_epec_proc: null,
        xml_assinado: EPEC_SIGNED_NFE,
        proximaConsultaEm: null,
      });
    },
  );

  it('near-miss: a superseded run answered 573 itself carries NO registered protocol — the heal never writes a rejection’s proc', async () => {
    const S4 = 'pedidos/PED-1/nfev4/s4';
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    docs[S4] = ancoraEpec();
    vi.mocked(enviarEpec)
      .mockImplementationOnce(async () => {
        docs[S4]!.proximaConsultaEm = nowMicros() - 1;
        await emitirPedido(fs, fakeRuntime(), 'PED-1');
        // epecResult carries a procEventoNFe for ANY cStat — a 573's must not land.
        return epecResult('573') as never;
      })
      .mockResolvedValueOnce(epecResult('573') as never);

    const primeiro = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(primeiro).toMatchObject({ estado: ESTADO_NFE.epecAprovado, reused: true });
    expect(docs[S4]).toMatchObject({ estado: ESTADO_NFE.epecAprovado, xml_epec_proc: null });
  });

  it('#1675 — a FRESH 485/573 error is never re-sent: a re-emit answers the doc as is, no evento, no regenerate (manual conciliation)', async () => {
    const { fs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
    vi.mocked(enviarEpec).mockResolvedValue(epecResult('573') as never);
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(vi.mocked(enviarEpec)).toHaveBeenCalledTimes(1);
    vi.mocked(generateNFe).mockClear();

    const again = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(again).toMatchObject({ estado: ESTADO_NFE.error, cStat: '573', reused: true });
    expect(vi.mocked(enviarEpec)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
  });

  it('near-miss: a FRESH 656 error (not an EPEC conciliation) is still re-emittable', async () => {
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = {
      ...ancoraEpec(),
      estado: ESTADO_NFE.error,
      cStat: '656',
      xMotivo: 'Rejeicao: Consumo Indevido',
    };
    vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
    vi.mocked(enviarEpec).mockResolvedValue(epecResult('135') as never);

    const r = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(enviarEpec)).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ estado: ESTADO_NFE.epecAprovado, reused: false });
  });

  it('near-miss: STORED bytes answered any OTHER rejection (142 — EPEC blocked) → rejeitada, as before', async () => {
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = ancoraEpec();
    vi.mocked(enviarEpec).mockResolvedValue(epecResult('142') as never);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result).toMatchObject({ estado: ESTADO_NFE.rejeitada, cStat: '142' });
  });

  it('#1675 — a superseded run’s 135 is refused, then its protocol fills in the 573 the newer run wrote: the doc ends p WITH the proc', async () => {
    const S4 = 'pedidos/PED-1/nfev4/s4';
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    docs[S4] = ancoraEpec();
    vi.mocked(enviarEpec)
      .mockImplementationOnce(async () => {
        // Run 1 outlives its reservation; run 2 resends the stored bytes and
        // gets 573 (the EPEC run 1 is registering) before run 1's 135 lands.
        docs[S4]!.proximaConsultaEm = nowMicros() - 1;
        const segundo = await emitirPedido(fs, fakeRuntime(), 'PED-1');
        expect(segundo).toMatchObject({ estado: ESTADO_NFE.epecAprovado, cStat: '573' });
        return epecResult('135') as never;
      })
      .mockResolvedValueOnce(epecResult('573') as never);

    const primeiro = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(primeiro).toMatchObject({ estado: ESTADO_NFE.epecAprovado, cStat: '135', reused: true });
    expect(docs[S4]).toMatchObject({
      estado: ESTADO_NFE.epecAprovado,
      cStat: '135',
      xml_epec_proc: '<procEventoNFe>…EPEC…</procEventoNFe>',
      // Still owned by run 2's claim — the heal touches nothing else.
      idLote: '2',
    });
    expect(docs[S4]!.xMotivo).not.toContain(EPEC_JA_REGISTRADO_SUFIXO);
  });

  it('emit on an EPEC-approved doc → pós-EPEC: stored xml_assinado, SAME chave, home SEFAZ, fresh idLote', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_100_SYNC);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    // No new EPEC, no regeneration — the registered EPEC owns the chave.
    expect(vi.mocked(enviarEpec)).not.toHaveBeenCalled();
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(signNFe)).not.toHaveBeenCalled();
    // The FULL NF-e (stored bytes) goes to the home SEFAZ as a fresh lote.
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/aut' }),
      { idLote: '1', NFe: [EPEC_SIGNED_NFE] },
    );

    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    expect(result.cStat).toBe('100');
    expect(result.chave).toBe(CHAVE);

    // The standard outcome machine stamped the nfeProc envelope on s4.
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s4');
    const procWrite = docWrites.find((w) => typeof w.data.xml_nfe_proc === 'string');
    expect(procWrite).toBeDefined();
    expect(procWrite?.data.xml_nfe_proc).toContain('<nfeProc ');
    // #128 — the proc write also retires the anchor the pós-EPEC resend used.
    expect(procWrite?.data.xml_assinado).toBeNull();
    // #1743 — `p → a` stamps the HOME authorization's instant (protNFe
    // dhRecbto 11:00-03:00), never the EPEC registration's.
    expect(procWrite?.data.data_autorizacao).toBe(Date.UTC(2026, 4, 20, 14, 0, 0));
  });

  it('pós-EPEC transmits the stored bytes even when the LIVE imposto no longer builds (#506)', async () => {
    // The registered EPEC owns the chave and the bytes; the transmission never
    // regenerates, so a partial CSOSN 900 config edited since must not block it.
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({
      events,
      nfeConfig: EPEC_CONFIG,
      pedido: pedidoComICMS(CSOSN_900_PARCIAL),
    });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_100_SYNC);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/aut' }),
      { idLote: '1', NFe: [EPEC_SIGNED_NFE] },
    );
    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    expect(result.chave).toBe(CHAVE);
  });

  it('pós-EPEC cStat 468 (EPEC não sincronizado) keeps estado p, bumps retries and audit-logs', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_468);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.epecAprovado);
    expect(result.cStat).toBe('468');

    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s4' && w.merge === true);
    const patchWrite = docWrites[docWrites.length - 1]!;
    expect(patchWrite.data.estado).toBe(ESTADO_NFE.epecAprovado);
    expect(patchWrite.data.retries).toBe(1);
    // The 468 round-trip still lands in the EnviNFeMsg history.
    const msg = writes.find((w) => w.path.startsWith('filiais/F-1/enviNfe/'));
    expect(msg?.data.cStat).toBe('104'); // lote-level cStat; the 468 lives in the protocol
    expect(msg?.data.tpEmis).toBe(4);
    // No nfeProc on a 468.
    expect(
      writes.some(
        (w) => w.path === 'pedidos/PED-1/nfev4/s4' && typeof w.data.xml_nfe_proc === 'string',
      ),
    ).toBe(false);
    // #128 — estado stays 'p' and the anchor stays: the next pós-EPEC
    // attempt must resend the very same signed XML.
    expect(
      writes.some(
        (w) =>
          w.path === 'pedidos/PED-1/nfev4/s4' && w.merge === true && w.data.xml_assinado === null,
      ),
    ).toBe(false);
  });

  // #1654 §1 — pós-EPEC passes origem 'pos-epec', so none of the sync path's
  // new dispositions reach it and its handling stays byte-identical. The three
  // pins below are TODAY's results, including two a later pós-EPEC follow-up
  // (#1730) is expected to change (a lote-level refusal and a foreign protNFe
  // are applied as before): they move with that follow-up, never with this one.
  // ⚠️ #1675 changed only the WRITE PRIMITIVE here, deliberately: the
  // transmission now claims the doc first, and its outcome is owned by the
  // claim's idLote (a guarded write inside a transaction), never a plain merge.
  it('pós-EPEC keeps today’s handling of a lote-level 108 without infRec — no #512 disposition, but the write is owned by the claim (#1654 pin, #1675)', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    const janelas = janelasDeTransacao(fs, writes);
    vi.mocked(autorizarLote).mockResolvedValue({
      tpAmb: '2',
      verAplic: 'SP',
      cStat: '108',
      xMotivo: 'Servico Paralisado Momentaneamente (curto prazo)',
      cUF: '35',
      dhRecbto: '2026-06-12T09:00:00-03:00',
      versao: '4.00',
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result).toMatchObject({
      estado: ESTADO_NFE.enviando,
      cStat: '108',
      nRec: null,
      reused: false,
    });
    const merges = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s4' && w.merge === true);
    // The claim (idLote + send reservation), then the outcome.
    expect(merges).toHaveLength(2);
    expect(merges[0]!.data).toMatchObject({ idLote: '1' });
    expect(merges[1]!.data).toMatchObject({ estado: ESTADO_NFE.enviando, cStat: '108' });
    // #1675 — both inside a transaction: the outcome is owned by the claim's idLote.
    expect(dentroDeTransacao(janelas, writes.indexOf(merges[0]!))).toBe(true);
    expect(dentroDeTransacao(janelas, writes.indexOf(merges[1]!))).toBe(true);
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
  });

  it('pós-EPEC keeps today’s handling of a protNFe for ANOTHER chave (#1654 pin)', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    const outra = `${CHAVE.slice(0, 43)}${CHAVE.endsWith('9') ? '0' : '9'}`;
    vi.mocked(autorizarLote).mockResolvedValue({
      ...RET_ENVI_100_SYNC,
      protNFe: {
        ...RET_ENVI_100_SYNC.protNFe,
        infProt: { ...RET_ENVI_100_SYNC.protNFe.infProt, chNFe: outra },
      },
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result).toMatchObject({ estado: ESTADO_NFE.aprovada, cStat: '100', chave: CHAVE });
  });

  it('pós-EPEC keeps today’s inline consSit reading of a lote-level duplicidade — 204 + 217 → rejeitada (#1654 pin)', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    vi.mocked(autorizarLote).mockResolvedValue({
      tpAmb: '2',
      verAplic: 'SP',
      cStat: '204',
      xMotivo: 'Rejeicao: Duplicidade de NF-e',
      cUF: '35',
      dhRecbto: '2026-06-12T09:00:00-03:00',
      versao: '4.00',
    });
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ estado: ESTADO_NFE.rejeitada, cStat: '217' });
  });

  it('pós-EPEC rejects when the p doc lacks chave/xml_assinado (nothing to transmit)', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events, nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = { ...epecPendingDoc(), xml_assinado: null };

    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeOrchestratorError,
    );
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
  });

  /** A sync reply authorizing OUR chave — the pós-EPEC transmission's happy path. */
  const RET_ENVI_100_SYNC_EPEC = {
    tpAmb: '2' as const,
    verAplic: 'SP_NFE_PL009_V4',
    cStat: '104',
    xMotivo: 'Lote processado',
    cUF: '35' as const,
    dhRecbto: '2026-06-12T09:00:00-03:00',
    versao: '4.00' as const,
    protNFe: {
      versao: '4.00' as const,
      infProt: {
        tpAmb: '2' as const,
        verAplic: 'SP_NFE_PL_008i2',
        chNFe: CHAVE,
        dhRecbto: '2026-06-12T09:00:00-03:00',
        nProt: '135200000000790',
        cStat: '100',
        xMotivo: 'Autorizado o uso da NF-e',
      },
    },
  };

  // ---------------------------------------------------------------------------
  // #1675 — one live run per doc, on the EPEC paths too
  // ---------------------------------------------------------------------------

  it('#1675 — a second emit during a LIVE enviarEpec is answered with the in-flight doc: ONE evento at the AN', async () => {
    const { fs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
    let segundo: Awaited<ReturnType<typeof emitirPedido>> | undefined;
    vi.mocked(enviarEpec).mockImplementationOnce(async () => {
      segundo = await emitirPedido(fs, fakeRuntime(), 'PED-1');
      return epecResult('135') as never;
    });

    const primeiro = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(enviarEpec)).toHaveBeenCalledTimes(1);
    expect(segundo).toMatchObject({ estado: ESTADO_NFE.enviando, chave: CHAVE, reused: true });
    expect(primeiro).toMatchObject({ estado: ESTADO_NFE.epecAprovado, reused: false });
  });

  it('#1675 — an EPEC evento reply from a run a newer claim superseded is refused: the live claim is left byte-identical', async () => {
    const S4 = 'pedidos/PED-1/nfev4/s4';
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    vi.mocked(signNFe).mockReturnValue(EPEC_SIGNED_NFE);
    let soltarSegunda!: (v: unknown) => void;
    let segundaNoEvento!: () => void;
    const segundaChegou = new Promise<void>((resolve) => {
      segundaNoEvento = resolve;
    });
    let segunda!: Promise<Awaited<ReturnType<typeof emitirPedido>>>;
    let vivo: Record<string, unknown> | undefined;
    vi.mocked(enviarEpec)
      .mockImplementationOnce(async () => {
        // The first EPEC send outlives its reservation; a second emit claims
        // the anchor and is mid-evento when the first one's 135 arrives.
        docs[S4]!.proximaConsultaEm = nowMicros() - 1;
        segunda = emitirPedido(fs, fakeRuntime(), 'PED-1');
        await segundaChegou;
        vivo = { ...docs[S4]! };
        return epecResult('135') as never;
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            soltarSegunda = resolve;
            segundaNoEvento();
          }) as never,
      );

    const primeira = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(primeira).toMatchObject({ estado: ESTADO_NFE.enviando, reused: true });
    expect(vivo).toMatchObject({ estado: ESTADO_NFE.enviando, idLote: '2' });
    expect(docs[S4]).toEqual(vivo);

    soltarSegunda(epecResult('135'));
    expect(await segunda).toMatchObject({ estado: ESTADO_NFE.epecAprovado, reused: false });
    expect(docs[S4]).toMatchObject({ estado: ESTADO_NFE.epecAprovado, proximaConsultaEm: null });
  });

  it('#1675 — the pós-EPEC transmission CLAIMS the doc: a second emit mid-transmission gets it back, ONE autorizarLote', async () => {
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    docs['pedidos/PED-1/nfev4/s4'] = epecPendingDoc();
    let segundo: Awaited<ReturnType<typeof emitirPedido>> | undefined;
    let durante: Record<string, unknown> | undefined;
    vi.mocked(autorizarLote).mockImplementationOnce(async () => {
      durante = { ...docs['pedidos/PED-1/nfev4/s4']! };
      segundo = await emitirPedido(fs, fakeRuntime(), 'PED-1');
      return RET_ENVI_100_SYNC_EPEC;
    });

    const primeiro = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(1);
    // The claim: the transmission's idLote + a live reservation, the anchor intact.
    const idLote = vi.mocked(autorizarLote).mock.calls[0]![1].idLote;
    expect(durante).toMatchObject({
      estado: ESTADO_NFE.epecAprovado,
      idLote,
      xml_assinado: EPEC_SIGNED_NFE,
    });
    expect(durante!.proximaConsultaEm as number).toBeGreaterThan(nowMicros());
    expect(segundo).toMatchObject({ estado: ESTADO_NFE.epecAprovado, reused: true });
    expect(primeiro).toMatchObject({ estado: ESTADO_NFE.aprovada, reused: false });
    // The outcome released the reservation.
    expect(docs['pedidos/PED-1/nfev4/s4']!.proximaConsultaEm).toBeNull();
  });

  it('#1675 — a pós-EPEC 468 from a transmission a newer claim superseded is refused: the live claim is left untouched', async () => {
    const S4 = 'pedidos/PED-1/nfev4/s4';
    const { fs, docs } = fakeFirestore({ events: [], nfeConfig: EPEC_CONFIG });
    docs[S4] = epecPendingDoc();
    let soltarSegunda!: (v: unknown) => void;
    let segundaNoSoap!: () => void;
    const segundaChegou = new Promise<void>((resolve) => {
      segundaNoSoap = resolve;
    });
    let segunda!: Promise<Awaited<ReturnType<typeof emitirPedido>>>;
    let vivo: Record<string, unknown> | undefined;
    vi.mocked(autorizarLote)
      .mockImplementationOnce(async () => {
        // The first transmission outlives its reservation; a second one claims
        // the doc and is mid-SOAP when the first one's 468 arrives.
        docs[S4]!.proximaConsultaEm = nowMicros() - 1;
        segunda = emitirPedido(fs, fakeRuntime(), 'PED-1');
        await segundaChegou;
        vivo = { ...docs[S4]! };
        return RET_ENVI_468;
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            soltarSegunda = resolve;
            segundaNoSoap();
          }) as never,
      );

    const primeira = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(primeira).toMatchObject({ estado: ESTADO_NFE.epecAprovado, reused: true });
    // Byte-identical: the superseded 468 neither counted a retry nor released the claim.
    expect(docs[S4]).toEqual(vivo);
    expect(vivo!.proximaConsultaEm as number).toBeGreaterThan(nowMicros());

    soltarSegunda(RET_ENVI_100_SYNC_EPEC);
    expect(await segunda).toMatchObject({ estado: ESTADO_NFE.aprovada, reused: false });
  });
});

describe('emitirPedido — duplicidade recovery', () => {
  it('on cStat=204 with nRec in xMotivo, calls consultarLote(nRec) inline and re-applies', async () => {
    // 204 carries `[nRec:...]` in xMotivo → recovery branch routes
    // through consReci (preferred when an nRec is known) instead of
    // consSit(chave). consReci returns the lote-processado wrapper
    // (cStat=104) with the per-NFe protocol nested in protNFe[i].
    const events: string[] = [];
    const { fs } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_204);
    vi.mocked(consultarLote).mockResolvedValue({
      tpAmb: '2' as const,
      verAplic: 'SP',
      nRec: '351000000000999',
      cStat: '104',
      xMotivo: 'Lote processado',
      cUF: '35' as const,
      dhRecbto: '2026-05-20T10:30:00-03:00',
      versao: '4.00' as const,
      protNFe: [
        {
          versao: '4.00' as const,
          infProt: {
            tpAmb: '2' as const,
            verAplic: 'SP',
            chNFe: CHAVE,
            dhRecbto: '2026-05-20T10:30:00-03:00',
            nProt: '135200000000123',
            cStat: '100',
            xMotivo: 'Autorizado o uso da NF-e',
          },
        },
      ],
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(consultarLote)).toHaveBeenCalledOnce();
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    expect(result.cStat).toBe('100');
  });
});

// ---------------------------------------------------------------------------
// cStat=539 — duplicidade with DIFFERENT chave. The authoritative emission
// lives at the chave in xMotivo's [chNFe:...] marker, not ours. The
// recovery path looks the other chave up in the EnviNFeMsg audit log;
// if found, consultarLote on the previous nRec and swap chave on the
// nfev4 doc. If not, mark as error (the note is "lost" from our side).
// ---------------------------------------------------------------------------

const OTHER_CHAVE = '35190604520878000109550010000000051523623460';
const OTHER_NREC = '351000131407057';

/** retEnviNFe for sync mode (indSinc=1) returning a 539 inline protocol. */
function retEnvi539(): {
  tpAmb: '2';
  verAplic: string;
  cStat: string;
  xMotivo: string;
  cUF: '35';
  dhRecbto: string;
  versao: '4.00';
  protNFe: {
    versao: '4.00';
    infProt: {
      tpAmb: '2';
      verAplic: string;
      chNFe: string;
      dhRecbto: string;
      cStat: string;
      xMotivo: string;
    };
  };
} {
  return {
    tpAmb: '2',
    verAplic: 'SP_NFE_PL009_V4',
    cStat: '104',
    xMotivo: 'Lote processado',
    cUF: '35',
    dhRecbto: '2026-05-26T14:14:24-03:00',
    versao: '4.00',
    protNFe: {
      versao: '4.00',
      infProt: {
        tpAmb: '2',
        verAplic: 'SP_NFE_PL_008i2',
        chNFe: CHAVE, // our (local) chave on the wire
        dhRecbto: '2026-05-26T14:14:24-03:00',
        cStat: '539',
        xMotivo:
          'Rejeição: Duplicidade de NF-e com diferença na Chave de Acesso ' +
          `[chNFe:${OTHER_CHAVE}][nRec:${OTHER_NREC}]`,
      },
    },
  };
}

describe('emitirPedido — cStat=539 (duplicidade with different chave)', () => {
  it('looks up the other chave in the audit log, calls consultarLote(prevNRec), and swaps chave on the nfev4 doc', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    // Seed an EnviNFeMsg for the recovered chave — the "previous emission"
    // we're recovering from.
    docs['filiais/F-1/enviNfe/prev-msg'] = {
      targetsChnfe: [OTHER_CHAVE],
      idLote: 5,
      indSinc: '1',
      xml_enviado: '<NFe>…previous…</NFe>',
      xml_retorno: '{}',
      nRec: OTHER_NREC,
      cStat: '103',
      xMotivo: 'Lote recebido com sucesso',
      error: null,
      tpEmis: 1,
      estado: '2',
      timestamp: '2026-05-01T10:00:00.000Z',
      ultima_modificacao: '2026-05-01T10:00:00.000Z',
    };
    vi.mocked(autorizarLote).mockResolvedValue(retEnvi539());
    // consultarLote returns the authoritative protocol for the other chave.
    vi.mocked(consultarLote).mockResolvedValue({
      tpAmb: '2' as const,
      verAplic: 'SP',
      nRec: OTHER_NREC,
      cStat: '104',
      xMotivo: 'Lote processado',
      cUF: '35' as const,
      dhRecbto: '2026-05-01T10:01:00-03:00',
      versao: '4.00' as const,
      protNFe: [
        {
          versao: '4.00' as const,
          infProt: {
            tpAmb: '2' as const,
            verAplic: 'SP',
            chNFe: OTHER_CHAVE,
            dhRecbto: '2026-05-01T10:01:00-03:00',
            nProt: '135200000000456',
            cStat: '100',
            xMotivo: 'Autorizado o uso da NF-e',
          },
        },
      ],
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(consultarLote)).toHaveBeenCalledOnce();
    expect(vi.mocked(consultarLote)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/ret' }),
      { nRec: OTHER_NREC },
    );
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();

    // Final outcome: cStat=100 (from the recovered protocol).
    expect(result.cStat).toBe('100');
    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    expect(result.chave).toBe(OTHER_CHAVE); // ← chave swap

    // The chave swap is persisted on the nfev4 doc in ONE merge with the
    // recovered outcome — never as a separate write landing first (#1654 §2d).
    const trocas = writes.filter(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && w.data.chave === OTHER_CHAVE,
    );
    expect(trocas).toHaveLength(1);
    expect(trocas[0]!.data).toMatchObject({
      estado: ESTADO_NFE.aprovada,
      cStat: '100',
      chave: OTHER_CHAVE,
    });
    expect(trocas[0]!.merge).toBe(true);
  });

  it('marks estado=error when the chave from xMotivo is NOT in the audit log', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    // No EnviNFeMsg seeded for OTHER_CHAVE.
    vi.mocked(autorizarLote).mockResolvedValue(retEnvi539());

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    // No recovery SEFAZ calls happened.
    expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();

    // The doc keeps the real 539 + xMotivo (with markers), estado=error.
    expect(result.cStat).toBe('539');
    expect(result.estado).toBe(ESTADO_NFE.error);
    expect(result.xMotivo).toContain('Duplicidade');
    expect(result.xMotivo).toContain(`[chNFe:${OTHER_CHAVE}]`);
    expect(result.xMotivo).toContain('não está no audit log');
    // Local chave is preserved on the result.
    expect(result.chave).toBe(CHAVE);
    // No chave-swap write on the doc.
    expect(
      writes.some((w) => w.path === 'pedidos/PED-1/nfev4/s1' && w.data.chave === OTHER_CHAVE),
    ).toBe(false);
  });

  it('marks estado=error when the xMotivo has no [chNFe:...] marker', async () => {
    const events: string[] = [];
    const { fs } = fakeFirestore({ events });
    const ret = retEnvi539();
    // Strip the chNFe marker — leave only [nRec:...] (older NT variant).
    ret.protNFe.infProt.xMotivo = `Rejeição: Duplicidade [nRec:${OTHER_NREC}]`;
    vi.mocked(autorizarLote).mockResolvedValue(ret);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    expect(result.cStat).toBe('539');
    expect(result.estado).toBe(ESTADO_NFE.error);
    expect(result.xMotivo).toContain('sem marcador');
  });
});

describe('emitirPedido — guards', () => {
  function retornoCancelado(
    operacao: Record<string, unknown> = {},
    pedido: Record<string, unknown> = {},
  ) {
    const base = pedidoComImposto({
      ...impostoCsosn102(),
      cfop: '1202',
      cfopInterestadual: '2202',
    });
    const itens = base.itens as Record<string, Record<string, unknown>[]>;
    itens['P-1']![0]!.dfeReferenciado = { chaveAcesso: OTHER_CHAVE, nItem: 1 };
    const fake = fakeFirestore({
      events: [],
      pedido: {
        ...base,
        ehSaida: false,
        estado: 'cancelado',
        saidasRelacionadas: ['VEN'],
        ...pedido,
      },
      operacao: { tipo: 0, finNFe: 4, naturezaDaOperacao: 'Devolução de venda', ...operacao },
    });
    fake.docs['pedidos/VEN'] = {
      ehSaida: true,
      estado: 'cancelado',
      entradasRelacionadas: ['PED-1'],
    };
    return fake;
  }

  it('allows a cancelled fiscal return linked to its cancelled sale', async () => {
    const { fs } = retornoCancelado();
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(autorizarLote).toHaveBeenCalledOnce();
  });

  it.each([
    ['regular entrada', { finNFe: 1 }, {}],
    ['non-fiscal operation', { ehFiscal: false }, {}],
    ['outbound operation', { tipo: 1 }, {}],
    ['manual block', {}, { bloquearEmissaoNFe: true }],
    ['open dispute', {}, { disputaAbertaEm: 123 }],
    ['missing link', {}, { saidasRelacionadas: null }],
    ['multiple sales', {}, { saidasRelacionadas: ['VEN', 'OTHER'] }],
    ['unrelated sale', {}, { saidasRelacionadas: ['OTHER'] }],
    ['fraud', {}, { estado: 'fraude' }],
  ] as const)('still blocks a cancelled return with %s', async (_, operacao, pedido) => {
    const { fs, writes } = retornoCancelado(operacao, pedido);
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(NFeBlockedError);
    expect(writes).toHaveLength(0);
  });

  it.each([
    { ehSaida: true, estado: 'pago', entradasRelacionadas: ['PED-1'] },
    { ehSaida: false, estado: 'cancelado', entradasRelacionadas: ['PED-1'] },
    { ehSaida: true, estado: 'cancelado', entradasRelacionadas: ['OTHER'] },
  ])('requires the cancelled sale to link back to the return (%j)', async (origem) => {
    const { fs, docs, writes } = retornoCancelado();
    docs['pedidos/VEN'] = origem;
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(NFeBlockedError);
    expect(writes).toHaveLength(0);
  });

  it('throws NFePedidoNotFoundError when the pedido is missing', async () => {
    const events: string[] = [];
    const { fs } = fakeFirestore({ events, pedido: null });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFePedidoNotFoundError,
    );
  });

  it('throws NFeBlockedError when bloquearEmissaoNFe is set', async () => {
    const events: string[] = [];
    const blockedPedido = {
      ehSaida: true,
      estado: 'pago',
      bloquearEmissaoNFe: true,
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            imposto: impostoCsosn102(),
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
    const { fs } = fakeFirestore({ events, pedido: blockedPedido });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(NFeBlockedError);
  });

  it('throws NFeBlockedError when the pedido estado is a voided sale (cancelado)', async () => {
    const events: string[] = [];
    const canceladoPedido = {
      ehSaida: true,
      estado: 'cancelado', // voided sale — must NOT emit even without bloquearEmissaoNFe
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            imposto: impostoCsosn102(),
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
    const { fs } = fakeFirestore({ events, pedido: canceladoPedido });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(NFeBlockedError);
  });

  it('throws NFeBlockedError when the operação is não-fiscal (ehFiscal=false)', async () => {
    const events: string[] = [];
    const { fs } = fakeFirestore({ events, operacao: { ehFiscal: false } });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(NFeBlockedError);
  });

  it('throws NFeOrchestratorError naming the field when the operação fails operacaoSchema (#398)', async () => {
    // A cast used to let a corrupt `tipo` silently emit tpNF='0' (entrada)
    // for a sale — the parse now fails loudly, naming doc + field.
    const events: string[] = [];
    const { fs } = fakeFirestore({ events, operacao: { tipo: null } });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toThrow(
      /operacao 'operacao\/O-1' failed operacaoSchema — tipo/,
    );
  });

  it('emits under a legacy operação that has NO infCpl key (2026-12-15)', async () => {
    // The Flutter app wrote `infCpl` only when it saved an operação, so an
    // imported one never re-saved after the field joined its model lacks the
    // key. A strict read failed every emission under it — the first operator to
    // hit it was a devolução integral ("infCpl … recebeu undefined").
    const { fs, docs, writes } = fakeFirestore({ events: [] });
    delete docs['operacao/O-1']!.infCpl;
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(autorizarLote).toHaveBeenCalledOnce();
    expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(true);
  });

  it('throws NFeOrchestratorError BEFORE allocation when natOp sanitizes to empty (#515)', async () => {
    // '@#%' is all SEFAZ-restricted chars: it passes operacaoSchema's
    // `naturezaDaOperacao: z.string().min(1)` (length 3) but sanitizeNFeText
    // strips it to '' — so <natOp> would serialize empty and the XSD reject.
    // The guard must fire in prepareEmission, before any numeração is consumed.
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
      operacao: { naturezaDaOperacao: '@#%' },
    });

    // Capture the single thrown error and assert both its type and message on
    // it — one emitirPedido call, no doubled bundle load.
    const error = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NFeOrchestratorError);
    expect((error as NFeOrchestratorError).message).toMatch(
      /naturezaDaOperacao after sanitization/,
    );

    // No numeração allocated and no nfev4 anchor written — the counter is
    // untouched, so the número is not burned on the doomed emission.
    expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
    expect(writes.some((w) => w.path === 'filiais/F-1/nfeconfig/default')).toBe(false);
  });

  it.each([
    {
      caso: 'partial CSOSN 900 (ICMS próprio without modBC)',
      configuracaoICMS: CSOSN_900_PARCIAL,
      expected:
        /^pedido 'PED-1' item 0 \(produto 'P-1'\): .*CSOSN '900'.*ICMS próprio missing: modBC$/,
    },
    {
      caso: 'partial CSOSN 500 (ICMS efetivo with vBCEfet only)',
      configuracaoICMS: {
        crt: CRT.simplesNacional,
        csosn: CSOSN.icmsCobradoAnteriormente,
        csosn500: { vBCEfet: 1500 },
      },
      expected:
        /^pedido 'PED-1' item 0 \(produto 'P-1'\): .*CSOSN '500'.*ICMS efetivo missing: pRedBCEfet, pICMSEfet, vICMSEfet$/,
    },
  ])(
    'throws NFeOrchestratorError before any write — no número consumed (#506): $caso',
    async ({ configuracaoICMS, expected }) => {
      // The imposto passes impostoSchema (every 500/900 member is optional), so
      // the resolver keeps it; only the engine's XSD-group guard rejects it —
      // inside the allocation transaction, where buildGenItems runs BEFORE the
      // first tx.set, so the throw aborts it with nothing written.
      const events: string[] = [];
      const { fs, writes, docs } = fakeFirestore({
        events,
        nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
        pedido: pedidoComICMS(configuracaoICMS),
      });

      const error = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NFeOrchestratorError);
      expect((error as NFeOrchestratorError).message).toMatch(expected);

      // Nothing written: no nfev4 anchor/placeholder, no counter advance.
      expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
      expect(writes.some((w) => w.path === 'filiais/F-1/nfeconfig/default')).toBe(false);
      expect(docs['filiais/F-1/nfeconfig/default']).toMatchObject({
        numeracao_atual: 41,
        idLote: 6,
      });
      expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
      expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    },
  );

  it('throws NFeOrchestratorError before any write for an ISSQN imposto — no número consumed (#1656)', async () => {
    // The ISSQN config passes impostoSchema, so the resolver keeps it and the
    // engine could build <ISSQN>; the ERP refuses it because it emits no
    // <ISSQNtot>. Same seat as #506: buildGenItems, inside the allocation
    // transaction and before its first tx.set, so nothing is written.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
      pedido: pedidoComImposto({ ...impostoCsosn102(), configuracaoISSQN: CONFIGURACAO_ISSQN }),
    });

    const error = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NFeOrchestratorError);
    expect((error as NFeOrchestratorError).message).toMatch(
      /^pedido 'PED-1' item 0 \(produto 'P-1'\): ISSQN \(configuracaoISSQN\) is not supported for emission/,
    );

    // Nothing written: no nfev4 anchor/placeholder, no counter advance.
    expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
    expect(writes.some((w) => w.path === 'filiais/F-1/nfeconfig/default')).toBe(false);
    expect(docs['filiais/F-1/nfeconfig/default']).toMatchObject({
      numeracao_atual: 41,
      idLote: 6,
    });
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
  });

  it('lets a COMPLETE CSOSN 900 group through — one número (#506)', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
      pedido: pedidoComICMS({
        crt: CRT.simplesNacional,
        csosn: CSOSN.outros,
        csosn900: { modBC: MOD_BC.valorOperacao, vBC: 1500, pICMS: 18, vICMS: 270 },
      }),
    });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.aguardandoResposta);
    expect(docs['filiais/F-1/nfeconfig/default']?.numeracao_atual).toBe(42); // 41 + 1
    // The real buildImpostoXml ran on the complete group at generation time.
    const impostoXml = vi.mocked(generateNFe).mock.calls[0]![0].itens[0]!.impostoXml;
    expect(impostoXml).toContain('<ICMSSN900><orig>0</orig><CSOSN>900</CSOSN><modBC>3</modBC>');
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledOnce();
  });

  describe('the IBS/CBS of the Simples Nacional (NT 2026.005)', () => {
    const comSimples = (config: Record<string, unknown>) =>
      fakeFirestore({
        events: [],
        nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
        extraDocs: { 'filiais/F-1/simplesnacional/default': config },
      });
    // 2027 is the first year with a split; only the clock's date is faked.
    beforeEach(() => {
      vi.useFakeTimers({ now: new Date('2027-03-10T15:00:00Z'), toFake: ['Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('goes on the nota when the filial’s switch is on', async () => {
      const { fs } = comSimples({ enviarIbsCbsNaNfe: true, aliquotaDeclarada: 0.0845 });
      vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
      await emitirPedido(fs, fakeRuntime(), 'PED-1');
      const input = vi.mocked(generateNFe).mock.calls[0]![0];
      expect(input.itens[0]).toMatchObject({ cAtivSN: '01', vItem: 1500 });
      expect(input.itens[0]!.impostoXml).toContain('<vCBSSN>19.43</vCBSSN>'); // 1500 × 1.2954 %
      expect(input.totalXml).toContain('<vNFTot>1500.00</vNFTot>');
    });

    it('a rate alone sends nothing: the switch decides', async () => {
      const { fs } = comSimples({ aliquotaDeclarada: 0.0845 });
      vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
      await emitirPedido(fs, fakeRuntime(), 'PED-1');
      const input = vi.mocked(generateNFe).mock.calls[0]![0];
      expect(input.itens[0]).not.toHaveProperty('cAtivSN');
      expect(input.totalXml).not.toContain('IBSCBSTot');
    });

    it('a missing rate is refused with nothing written — no número consumed', async () => {
      const { fs, writes, docs } = comSimples({ enviarIbsCbsNaNfe: true });
      const error = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NFeOrchestratorError);
      expect((error as Error).message).toContain('informe a alíquota efetiva');
      expect(writes).toEqual([]);
      expect(docs['filiais/F-1/nfeconfig/default']?.numeracao_atual).toBe(41);
      expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    });

    it('a refused setting does not stop an already authorized nota from being reported', async () => {
      const { fs, docs } = comSimples({ enviarIbsCbsNaNfe: true });
      docs['pedidos/PED-1/nfev4/s1'] = slotEncerradoDoc(SLOTS_ENCERRADOS[0]!, '1'.repeat(44), 1);
      await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).resolves.toMatchObject({
        reused: true,
      });
    });
  });

  it('throws NFeOrchestratorError before any write when PIS CST 49 carries both pPIS and vAliqProd — no número consumed (#509)', async () => {
    // PISOutr is an XSD choice — `(vBC + pPIS)` or `(qBCProd + vAliqProd)` —
    // and impostoSchema cannot see that, so the resolver keeps the stamp; only
    // the engine refuses it, inside the allocation transaction, where
    // buildGenItems runs BEFORE the first tx.set.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
      pedido: pedidoComImposto({
        ...impostoCsosn102(),
        configuracaoPIS: {
          CST: CST_PIS_COFINS.outrasOperacoesSaida,
          pPIS: 0.65,
          vAliqProd: 0.1,
        },
      }),
    });

    const error = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NFeOrchestratorError);
    const message = (error as NFeOrchestratorError).message;
    expect(message).toMatch(/^pedido 'PED-1' item 0 \(produto 'P-1'\): PIS CST=49 \(PISOutr\)/);
    expect(message).toMatch(/not both/);

    // Nothing written: no nfev4 anchor/placeholder, no counter advance.
    expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
    expect(writes.some((w) => w.path === 'filiais/F-1/nfeconfig/default')).toBe(false);
    expect(docs['filiais/F-1/nfeconfig/default']).toMatchObject({
      numeracao_atual: 41,
      idLote: 6,
    });
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
  });

  it('lets a single-rate PISOutr through — one número, ICMSTot vPIS = the item vPIS (#509)', async () => {
    // Near-miss of the case above: the same CST 49 with pPIS alone builds, and
    // the total carries the item value (cStat 602), not a hardcoded 0.00.
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 41, serie: 3, idLote: 6, ambiente: '2' },
      pedido: pedidoComImposto({
        ...impostoCsosn102(),
        configuracaoPIS: { CST: CST_PIS_COFINS.outrasOperacoesSaida, pPIS: 0.65 },
      }),
    });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.aguardandoResposta);
    expect(docs['filiais/F-1/nfeconfig/default']?.numeracao_atual).toBe(42); // 41 + 1
    const input = vi.mocked(generateNFe).mock.calls[0]![0];
    expect(input.itens[0]!.impostoXml).toContain(
      '<PISOutr><CST>49</CST><vBC>1500.00</vBC><pPIS>0.6500</pPIS><vPIS>9.75</vPIS></PISOutr>',
    );
    expect(input.totalXml).toContain('<vPIS>9.75</vPIS><vCOFINS>0.00</vCOFINS>');
  });

  it('throws NFeBlockedError when pedido.ehSaida contradicts operacao.tipo (#398)', async () => {
    const events: string[] = [];
    const entradaPedido = {
      ehSaida: false, // entrada pedido…
      estado: 'pago',
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            imposto: impostoCsosn102(),
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
    // …bound to the default operação (tipo=1, saída) → tpNF would diverge.
    const { fs } = fakeFirestore({ events, pedido: entradaPedido });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(NFeBlockedError);
    await expect(
      emitirPedido(fakeFirestore({ events, pedido: entradaPedido }).fs, fakeRuntime(), 'PED-1'),
    ).rejects.toThrow(/tpNF divergiria/);
  });
});

describe('emitirPedido — magic-string fallbacks removed', () => {
  function pedidoWithItemMissing(field: string): Record<string, unknown> {
    const baseImposto = impostoCsosn102();
    if (field !== '_keep') delete baseImposto[field];
    return {
      ehSaida: true,
      estado: 'pago',
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: field === 'nomeDeVenda' ? null : 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            ...(field === 'imposto' ? {} : { imposto: baseImposto }),
            ...(field === 'sku-and-gtin' ? { sku: null, gtin: null } : {}),
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
  }

  it('throws NFeMissingImpostoError when item has no `imposto`', async () => {
    const { fs } = fakeFirestore({ events: [], pedido: pedidoWithItemMissing('imposto') });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeMissingImpostoError,
    );
  });

  it.each(['cfop', 'NCM', 'unidade'] as const)(
    'throws when BOTH imposto.%s AND operacao.%s are missing (no fallback chain left)',
    async (field) => {
      // The orchestrator resolves field <- item.imposto[field] ?? operacao[field].
      // To prove the terminal error path we have to null out BOTH sources.
      const operacaoOverride: Record<string, unknown> =
        field === 'cfop' ? { cfop: null } : field === 'NCM' ? { NCM: null } : { unidade: null };
      const { fs } = fakeFirestore({
        events: [],
        pedido: pedidoWithItemMissing(field),
        operacao: operacaoOverride,
      });
      await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
        NFeOrchestratorError,
      );
    },
  );

  it('throws when item has neither sku nor gtin', async () => {
    const { fs } = fakeFirestore({ events: [], pedido: pedidoWithItemMissing('sku-and-gtin') });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeOrchestratorError,
    );
  });

  it('throws when nomeDeVenda is missing (no fallback to "Item N")', async () => {
    const { fs } = fakeFirestore({ events: [], pedido: pedidoWithItemMissing('nomeDeVenda') });
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeOrchestratorError,
    );
  });
});

describe('emitirPedido — operação fallback for fiscal codes', () => {
  /**
   * Build a pedido whose single item carries an Imposto missing one
   * fiscal field (CFOP / NCM / unidade), so the operação fallback
   * fires. `field='_keep'` preserves the full imposto for the
   * "item wins" precedence test.
   */
  function pedidoMissingItemField(
    field: 'cfop' | 'NCM' | 'unidade' | '_keep',
  ): Record<string, unknown> {
    const baseImposto = impostoCsosn102();
    if (field !== '_keep') delete baseImposto[field];
    return {
      ehSaida: true,
      estado: 'pago',
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            imposto: baseImposto,
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
  }

  /** Pull `input.itens[0]` from the spy on generateNFe. */
  function lastGenItem(): Record<string, unknown> {
    const calls = vi.mocked(generateNFe).mock.calls;
    const input = calls[calls.length - 1]?.[0];
    if (!input) throw new Error('generateNFe was not called');
    const item = input.itens[0] as unknown as Record<string, unknown>;
    if (!item) throw new Error('generateNFe input had no itens');
    return item;
  }

  beforeEach(() => {
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
  });

  it('CFOP: item missing + operação set → uses operacao.cfop', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedidoMissingItemField('cfop'),
      // operação default already has cfop='5102'
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastGenItem().CFOP).toBe('5102');
  });

  it('CFOP: both set → item-imposto.cfop wins over operacao.cfop', async () => {
    const baseImposto = impostoCsosn102();
    baseImposto.cfop = '5405'; // item override
    const pedido = pedidoMissingItemField('_keep');
    (pedido.itens as Record<string, unknown[]>)['P-1']![0] = {
      ...((pedido.itens as Record<string, unknown[]>)['P-1']![0] as Record<string, unknown>),
      imposto: baseImposto,
    };
    const { fs } = fakeFirestore({
      events: [],
      pedido,
      operacao: { cfop: '5102' },
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastGenItem().CFOP).toBe('5405');
  });

  it('NCM: item missing + operação set → uses operacao.NCM', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedidoMissingItemField('NCM'),
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastGenItem().NCM).toBe('87120000');
  });

  it('NCM: both set → item wins', async () => {
    const baseImposto = impostoCsosn102();
    baseImposto.NCM = '61091000';
    const pedido = pedidoMissingItemField('_keep');
    (pedido.itens as Record<string, unknown[]>)['P-1']![0] = {
      ...((pedido.itens as Record<string, unknown[]>)['P-1']![0] as Record<string, unknown>),
      imposto: baseImposto,
    };
    const { fs } = fakeFirestore({ events: [], pedido });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastGenItem().NCM).toBe('61091000');
  });

  it('unidade: item missing + operação set → uses operacao.unidade', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedidoMissingItemField('unidade'),
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastGenItem().uCom).toBe('UN');
    expect(lastGenItem().uTrib).toBe('UN');
  });

  it('CEST: optional, item wins, falls back to operação, omitted when neither set', async () => {
    // (a) Both null → CEST omitted from the GeneratorItem entirely.
    const fs1 = fakeFirestore({ events: [], pedido: pedidoMissingItemField('_keep') }).fs;
    await emitirPedido(fs1, fakeRuntime(), 'PED-1');
    expect('CEST' in lastGenItem()).toBe(false);
    vi.clearAllMocks();
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
    vi.mocked(generateNFe).mockReturnValue({
      chave: CHAVE,
      cNF: '00000001',
      cDV: 8,
      nfeXml: `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${CHAVE}">…</infNFe></NFe>`,
    });
    vi.mocked(signNFe).mockReturnValue(
      `<NFe xmlns="${NFE_NS}"><infNFe>…signed…</infNFe><Signature>…</Signature></NFe>`,
    );

    // (b) Only operação has CEST → CEST is used.
    const fs2 = fakeFirestore({
      events: [],
      pedido: pedidoMissingItemField('_keep'),
      operacao: { CEST: '1003700' },
    }).fs;
    await emitirPedido(fs2, fakeRuntime(), 'PED-1');
    expect(lastGenItem().CEST).toBe('1003700');
  });
});

describe('emitirPedido — CFOP selection by emitente/destinatário UF', () => {
  beforeEach(() => {
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
  });

  /** Pull `input.itens[0].CFOP` off the generateNFe spy. */
  function lastCFOP(): string {
    const calls = vi.mocked(generateNFe).mock.calls;
    const input = calls[calls.length - 1]?.[0];
    if (!input) throw new Error('generateNFe was not called');
    const item = input.itens[0] as unknown as { CFOP?: string };
    return item.CFOP ?? '';
  }

  it('same UF (intra-state) → uses imposto.cfop (5xxx)', async () => {
    // Default fixture: filial SP, endereço destinatário SP. Item carries
    // cfop='5102' + cfopInterestadual='6102'. Expect 5102 in the genItem.
    const { fs } = fakeFirestore({ events: [] });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastCFOP()).toBe('5102');
  });

  it('different UF (interstate) → uses imposto.cfopInterestadual (6xxx)', async () => {
    // Flip the destinatário UF to MG; expect 6102.
    const { fs } = fakeFirestore({
      events: [],
      endereco: { estado: 'MG' },
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastCFOP()).toBe('6102');
  });

  it('intra-state, item missing cfop → falls back to operacao.cfop', async () => {
    const baseImposto = impostoCsosn102();
    delete baseImposto.cfop;
    const pedido = {
      ehSaida: true,
      estado: 'pago',
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            imposto: baseImposto,
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
    const { fs } = fakeFirestore({ events: [], pedido });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastCFOP()).toBe('5102'); // from operação default
  });

  it('interstate, item missing cfopInterestadual → falls back to operacao.cfopInterestadual', async () => {
    const baseImposto = impostoCsosn102();
    delete baseImposto.cfopInterestadual;
    const pedido = {
      ehSaida: true,
      estado: 'pago',
      itens: {
        'P-1': [
          {
            sku: 'SKU-1',
            nomeDeVenda: 'Bicicleta',
            precoDeVenda: 1500,
            quantidade: 1,
            descontoUnitario: 0,
            imposto: baseImposto,
          },
        ],
      },
      integracaoPedidoOuterRef: 'integracao/I-1',
      clientePedidoOuterRef: 'clientes/C-1',
      operacaoPedidoOuterRef: 'operacao/O-1',
      enderecoFiscalOuterRef: 'clientes/C-1/enderecos/E-1',
    };
    const { fs } = fakeFirestore({
      events: [],
      pedido,
      endereco: { estado: 'MG' },
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastCFOP()).toBe('6102'); // from operação default
  });
});

// ---------------------------------------------------------------------------
// #422 — canonical `documents/…` refs load, and the delivery address decides
// interstate. The fake's `doc()` throws on an odd segment count like the Admin
// SDK, so a ref handed over verbatim fails here exactly as in production.
// ---------------------------------------------------------------------------

describe('emitirPedido — canonical refs and the delivery address (#422)', () => {
  beforeEach(() => {
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
  });

  const ENTREGA_RJ = {
    logradouro: 'Rua do Ouvidor',
    numero: '50',
    bairro: 'Centro',
    cep: '20040030',
    codigoMunicipio: '3304557',
    cidade: 'Rio de Janeiro',
    estado: 'RJ',
    complemento: null,
    nome: 'Maria Recebedora',
    cpf_cnpj: '52998224725',
  };

  function pedido(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { ...pedidoComImposto(impostoCsosn102()), ...overrides };
  }

  function lastInput() {
    const calls = vi.mocked(generateNFe).mock.calls;
    const input = calls[calls.length - 1]?.[0];
    if (!input) throw new Error('generateNFe was not called');
    return input;
  }

  it.each([
    ['SP', 'E-1', '1', '5102', 'Av B', '1', '3550308', '01001000'],
    ['RJ', 'E-RJ', '2', '6102', 'Rua do Ouvidor', '50', '3304557', '20040030'],
  ])(
    'signs a valid %s delivery-only NF-e with the customer identity',
    async (uf, id, idDest, cfop, street, number, cMun, cep) => {
      const order = pedido({
        freteInicial: { enderecoFreteOuterReference: `documents/clientes/C-1/enderecos/${id}` },
      });
      delete order.enderecoFiscalOuterRef;
      const { fs, writes } = fakeFirestore({
        events: [],
        pedido: order,
        extraDocs: { 'clientes/C-1/enderecos/E-RJ': { ...ENTREGA_RJ, cep: '20040-030' } },
      });
      const nfe = await vi.importActual<typeof import('@delfrance/integrations-nfe')>(
        '@delfrance/integrations-nfe',
      );
      const cert = nfe.loadCertificateFromBase64(
        buildPfxFixture({ password: 'pw', commonName: 'ACME:14200166000187' }),
        'pw',
      );
      vi.mocked(generateNFe).mockImplementationOnce(nfe.generateNFe);
      vi.mocked(signNFe).mockImplementationOnce((xml) => nfe.signNFe(xml, cert));
      await emitirPedido(fs, fakeRuntime(), 'PED-1');

      const xml = vi.mocked(autorizarLote).mock.calls[0]![1].NFe[0]!;
      await expect(nfe.validateXsd('NFe', xml)).resolves.toBeUndefined();
      const dest = xml.match(/<dest>.*?<\/dest>/)?.[0];
      expect(dest).toContain('<CNPJ>99999999000191</CNPJ>');
      expect(dest).toContain('<IE>222222222</IE>');
      expect(dest).toContain(`<enderDest><xLgr>${street}</xLgr><nro>${number}</nro>`);
      expect(dest).toContain(`<cMun>${cMun}</cMun>`);
      expect(dest).toContain(`<UF>${uf}</UF><CEP>${cep}</CEP>`);
      expect(xml).not.toContain('<entrega>');
      expect(xml).not.toContain(ENTREGA_RJ.cpf_cnpj);
      expect(xml).toContain(`<idDest>${idDest}</idDest>`);
      expect(xml).toContain(`<CFOP>${cfop}</CFOP>`);
      expect(writes.some((w) => w.path === 'pedidos/PED-1' || w.path.startsWith('clientes/'))).toBe(
        false,
      );
    },
  );

  it.each([
    ['neither address', null, {}, false, /endereço fiscal.*endereço de entrega/i],
    ['malformed ref', 'clientes/C-1/enderecos', {}, false, /enderecoFreteOuterReference/],
    ['missing doc', 'clientes/C-1/enderecos/GONE', {}, false, /GONE/],
    ['invalid UF', 'clientes/C-1/enderecos/E-1', { estado: 'Rio' }, false, /estado/],
    [
      'foreign shipping on a domestic order',
      'clientes/C-1/enderecos/E-1',
      { estado: 'EX', codigoMunicipio: '9999999' },
      false,
      /endereço brasileiro/,
    ],
    [
      'municipality in a different state',
      'clientes/C-1/enderecos/E-1',
      { codigoMunicipio: '3304557' },
      false,
      /codigoMunicipio/,
    ],
    [
      'unresolved municipality',
      'clientes/C-1/enderecos/E-1',
      { codigoMunicipio: null, cep: '' },
      false,
      /codigoMunicipio/,
    ],
    ['export', 'clientes/C-1/enderecos/E-1', {}, true, /endereço fiscal.*exportação/i],
  ] as const)(
    'rejects an unusable delivery fallback before allocation — %s',
    async (_label, ref, endereco, ehExterior, error) => {
      const { fs, writes } = fakeFirestore({
        events: [],
        pedido: pedido({
          enderecoFiscalOuterRef: null,
          freteInicial: { enderecoFreteOuterReference: ref },
        }),
        endereco,
        operacao: { ehExterior },
      });
      await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toThrow(error);
      expect(writes).toHaveLength(0);
      expect(generateNFe).not.toHaveBeenCalled();
      expect(autorizarLote).not.toHaveBeenCalled();
    },
  );

  it('a pedido whose refs are ALL canonical `documents/…` loads and emits', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedido({
        integracaoPedidoOuterRef: 'documents/integracao/I-1',
        clientePedidoOuterRef: 'documents/clientes/C-1',
        operacaoPedidoOuterRef: 'documents/operacao/O-1',
        enderecoFiscalOuterRef: 'documents/clientes/C-1/enderecos/E-1',
      }),
      extraDocs: {
        'integracao/I-1': {
          nome: 'Canal Teste',
          tipo: 0,
          padrao: false,
          ativo: true,
          filialIntegracaoPedidoOuterRef: 'documents/filiais/F-1',
        },
      },
    });
    const out = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(out.estado).toBeTruthy();
    expect(lastInput().filial.cnpj).toBe('14200166000187');
  });

  it('a malformed ref names its field instead of calling it "missing"', async () => {
    const { fs, writes } = fakeFirestore({
      events: [],
      pedido: pedido({ clientePedidoOuterRef: 'documents/clientes' }),
    });
    const err = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NFeOrchestratorError);
    expect((err as Error).message).toContain(
      "pedido 'PED-1'.clientePedidoOuterRef: malformed reference",
    );
    expect((err as Error).message).not.toContain('missing');
    expect(writes).toHaveLength(0);
  });

  it('a delivery ref to the fiscal document itself (canonical vs bare) changes nothing', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedido({
        freteInicial: {
          enderecoFreteOuterReference: 'documents/clientes/C-1/enderecos/E-1',
        },
      }),
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastInput().enderecoEntrega).toBeUndefined();
    expect(lastInput().itens[0]!.CFOP).toBe('5102');
  });

  it('fiscal SP, delivered in RJ → interstate CFOP and the RJ address as enderecoEntrega', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedido({
        freteInicial: { enderecoFreteOuterReference: 'documents/clientes/C-1/enderecos/E-RJ' },
      }),
      extraDocs: { 'clientes/C-1/enderecos/E-RJ': ENTREGA_RJ },
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastInput().itens[0]!.CFOP).toBe('6102');
    expect(lastInput().enderecoEntrega?.estado).toBe('RJ');
    // enderDest stays the fiscal address.
    expect(lastInput().enderecoDest.estado).toBe('SP');
  });

  it('same address id under ANOTHER cliente is another document (near-miss)', async () => {
    const { fs } = fakeFirestore({
      events: [],
      pedido: pedido({
        freteInicial: { enderecoFreteOuterReference: 'documents/clientes/C-2/enderecos/E-1' },
      }),
      extraDocs: { 'clientes/C-2/enderecos/E-1': ENTREGA_RJ },
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastInput().enderecoEntrega?.estado).toBe('RJ');
    expect(lastInput().itens[0]!.CFOP).toBe('6102');
  });

  it('fiscal MG, delivered in SP → intra-state CFOP', async () => {
    const { fs } = fakeFirestore({
      events: [],
      endereco: { estado: 'MG' },
      pedido: pedido({
        freteInicial: { enderecoFreteOuterReference: 'clientes/C-1/enderecos/E-SP' },
      }),
      extraDocs: {
        'clientes/C-1/enderecos/E-SP': {
          ...ENTREGA_RJ,
          cep: '01310100',
          codigoMunicipio: '3550308',
          cidade: 'Sao Paulo',
          estado: 'SP',
        },
      },
    });
    await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(lastInput().itens[0]!.CFOP).toBe('5102');
  });

  it('a delivery ref to a missing document is refused (400) with nothing written', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({
      events,
      pedido: pedido({
        freteInicial: { enderecoFreteOuterReference: 'documents/clientes/C-1/enderecos/GONE' },
      }),
    });
    const err = await emitirPedido(fs, fakeRuntime(), 'PED-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NFeOrchestratorError);
    expect((err as Error).message).toContain("endereco 'clientes/C-1/enderecos/GONE' not found");
    expect(writes).toHaveLength(0);
    expect(events.filter((e) => e.startsWith('set:'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Dedup — port of Flutter `gerarNFePedidos` pre-check semantics
// (.old/packages/pedido_nfe/lib/src/tasks.dart). The Flutter code keys
// each nfev4 doc by `nFeSaidaIdFromTpEmis(tpEmis) => 's${tpEmis}'` so
// every retry for the same pedido targets the same doc; bloqueada cStats
// (STATUS_BLOQUEADORES) short-circuit; rejeitada / error / never-sent
// reuse the existing numeração and overwrite in place. Before this dedup
// the orchestrator was keying docs by `chave` and allocating a fresh
// numeração on every call — three duplicate nfev4 docs surfaced in a
// real session.
// ---------------------------------------------------------------------------

describe('emitirPedido — dedup (stable s${tpEmis} doc id)', () => {
  it('writes the nfev4 doc at "pedidos/{id}/nfev4/s1" (stable id)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const nfeWrite = writes.find((w) => w.path.startsWith('pedidos/PED-1/nfev4/'));
    expect(nfeWrite?.path).toBe('pedidos/PED-1/nfev4/s1');
  });

  it.each([true, false])('reuses cStat 100 (fiscal ref: %s)', async (fiscal) => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    if (!fiscal) {
      docs['pedidos/PED-1']!.enderecoFiscalOuterRef = null;
      docs['pedidos/PED-1']!.freteInicial = {
        enderecoFreteOuterReference: 'clientes/C-1/enderecos/E-1',
      };
    }
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.aprovada,
      chave: CHAVE,
      cStat: '100',
      xMotivo: 'Autorizado o uso da NF-e',
      nRec: '351000000000123',
    };
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.cStat).toBe('100');
    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    expect(result.chave).toBe(CHAVE);
    expect(result.nRec).toBe('351000000000123');
    expect(result.nfeId).toBe('s1');
    expect(result.reused).toBe(true);
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(signNFe)).not.toHaveBeenCalled();
    expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
  });

  it.each([
    {
      caso: 'aprovada (bloqueada cStat 100)',
      existing: {
        estado: ESTADO_NFE.aprovada,
        cStat: '100',
        xMotivo: 'Autorizado o uso da NF-e',
        nRec: '351000000000123',
      },
    },
    {
      caso: 'in flight with a saved nRec',
      existing: {
        estado: ESTADO_NFE.aguardandoResposta,
        cStat: null,
        xMotivo: null,
        nRec: '351000000000123',
      },
    },
  ])(
    'returns the persisted $caso doc even when the LIVE imposto no longer builds (#506)',
    async ({ existing }) => {
      // An unstamped item is re-resolved from the live cascade on every call, so
      // a config edited after emission can turn unbuildable. A pedido whose
      // nfev4 doc is already settled never generates: it must come back as
      // before, not fail on a projection that would never be built.
      const events: string[] = [];
      const { fs, writes, docs } = fakeFirestore({
        events,
        pedido: pedidoComICMS(CSOSN_900_PARCIAL),
      });
      docs['pedidos/PED-1/nfev4/s1'] = {
        numeracao: 7,
        serie: 1,
        tpEmis: 1,
        chave: CHAVE,
        ...existing,
      };

      const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(result.reused).toBe(true);
      expect(result.estado).toBe(existing.estado);
      expect(result.chave).toBe(CHAVE);
      expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
      expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
      expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
      expect(writes.some((w) => w.path === 'filiais/F-1/nfeconfig/default')).toBe(false);
    },
  );

  it('returns the persisted aprovada doc even when the LIVE imposto is ISSQN — the refusal never runs in prepareEmission (#1656)', async () => {
    // The ISSQN refusal belongs to generation, like #506's guard. An operator
    // who switches ISSQN on after the nota was authorized must still get that
    // nota back; a check in prepareEmission would fail it on a projection that
    // is never built.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      pedido: pedidoComImposto({ ...impostoCsosn102(), configuracaoISSQN: CONFIGURACAO_ISSQN }),
    });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      chave: CHAVE,
      estado: ESTADO_NFE.aprovada,
      cStat: '100',
      xMotivo: 'Autorizado o uso da NF-e',
      nRec: '351000000000123',
    };

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.reused).toBe(true);
    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    expect(result.chave).toBe(CHAVE);
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
    expect(writes.some((w) => w.path === 'filiais/F-1/nfeconfig/default')).toBe(false);
  });

  it('fresh emit returns reused=false (so the UI shows the regular green toast)', async () => {
    const events: string[] = [];
    const { fs } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.reused).toBe(false);
  });

  it.each(['101', '102', '103', '104', '105', '128', '150', '151', '468'] as const)(
    'skips re-emission for every STATUS_BLOQUEADORES code (cStat=%s)',
    async (cStat) => {
      const events: string[] = [];
      const { fs, docs } = fakeFirestore({ events });
      docs['pedidos/PED-1/nfev4/s1'] = {
        numeracao: 7,
        serie: 1,
        tpEmis: 1,
        estado: ESTADO_NFE.aprovada,
        chave: CHAVE,
        cStat,
        xMotivo: 'bloqueada',
      };
      vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

      await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    },
  );

  it('reuses existing numeração + serie + chave when nfev4 is rejeitada (cStat=215)', async () => {
    const events: string[] = [];
    // nfeConfig advanced to 100 — but we expect the orchestrator to reuse
    // the rejeitada doc's numeração (7) instead of calling nextNumeracao.
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 100, serie: 1, idLote: 0, ambiente: '2' },
    });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 3,
      tpEmis: 1,
      estado: ESTADO_NFE.rejeitada,
      chave: CHAVE,
      cStat: '215',
      xMotivo: 'Falha no Schema XML',
    };
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const nfeWrite = writes.find((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    expect(nfeWrite?.data.numeracao).toBe(7);
    expect(nfeWrite?.data.serie).toBe(3);
    expect(nfeWrite?.data.estado).toBe(ESTADO_NFE.enviando);
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledOnce();
    // The cNF baked into CHAVE (offsets [35,43)) is '00000001'. The
    // orchestrator must forward it to generateNFe so the regenerated
    // chave matches what was persisted — SEFAZ retry contract.
    const genCall = vi.mocked(generateNFe).mock.calls[0]?.[0];
    expect(genCall?.cNF).toBe('00000001');
  });

  // #1733: since NT 2024.001 (produção 2024-09-16) mod 55 has no denial — a
  // cadastro irregularity (302/303/307, and the emitente's 781) is a REJECTION,
  // the número is free, and the operator resends with the SAME número once the
  // cadastro is regularized. A doc refused with one of them must therefore take
  // the ordinary rejeitada path, never the bloqueada skip.
  it.each(['302', '303', '307', '781'])(
    'a rejeitada for a cadastro irregularity (cStat=%s) regenerates with the SAME número/série/cNF and re-sends',
    async (cStat) => {
      const events: string[] = [];
      const { fs, writes, docs } = fakeFirestore({
        events,
        nfeConfig: { numeracao_atual: 100, serie: 1, idLote: 20, ambiente: '2' },
      });
      docs['pedidos/PED-1/nfev4/s1'] = {
        numeracao: 7,
        serie: 3,
        tpEmis: 1,
        estado: ESTADO_NFE.rejeitada,
        chave: CHAVE,
        cStat,
        xMotivo: 'Rejeicao: Irregularidade fiscal do destinatario',
      };
      vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

      const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(result.reused).toBe(false);
      expect(vi.mocked(autorizarLote)).toHaveBeenCalledOnce();
      const nfeWrite = writes.find((w) => w.path === 'pedidos/PED-1/nfev4/s1');
      expect(nfeWrite?.data.numeracao).toBe(7);
      expect(nfeWrite?.data.serie).toBe(3);
      expect(nfeWrite?.data.estado).toBe(ESTADO_NFE.enviando);
      // Same cNF (CHAVE offsets [35,43)) → the same chave SEFAZ refused.
      expect(vi.mocked(generateNFe).mock.calls[0]?.[0]?.cNF).toBe('00000001');
      const cfgWrite = writes.find((w) => w.path === 'filiais/F-1/nfeconfig/default');
      expect(cfgWrite?.data.numeracao_atual).toBe(100); // no new número
      expect(cfgWrite?.data.idLote).toBe(21); // a fresh lote
    },
  );

  it('draws a fresh cNF when the existing nfev4 is a placeholder with chave=null', async () => {
    // A crashed `enviando` placeholder has no chave yet, so there's
    // nothing to preserve — the orchestrator should fall back to the
    // standard random cNF generation.
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 50, serie: 1, idLote: 0, ambiente: '2' },
    });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 12,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.enviando,
      chave: null,
      cStat: null,
      xMotivo: null,
    };
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const genCall = vi.mocked(generateNFe).mock.calls[0]?.[0];
    expect(genCall?.cNF).toBeUndefined();
  });

  it('reuses numeração when existing nfev4 was enviando but crashed WITHOUT a stored anchor', async () => {
    // No xml_assinado on the crashed doc (pre-anchor crash) → the stored-bytes
    // shortcut (#396) cannot apply, so the retry regenerates with the same cNF.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 50, serie: 1, idLote: 0, ambiente: '2' },
    });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 12,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.enviando,
      chave: CHAVE,
      cStat: null,
      xMotivo: null,
    };
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const nfeWrite = writes.find((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    expect(nfeWrite?.data.numeracao).toBe(12);
    // Existing chave is non-null → cNF is preserved on retry.
    const genCall = vi.mocked(generateNFe).mock.calls[0]?.[0];
    expect(genCall?.cNF).toBe('00000001');
  });

  it('advances numeracao_atual + idLote on the per-filial NFeConfig doc in the same transaction', async () => {
    // The user-visible bug this prevents: a crash between counter-bump
    // and NFe doc write would strand a consumed numeração. The whole
    // operation now runs in one Firestore tx — both writes commit or
    // neither does.
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 40, serie: 1, idLote: 5, ambiente: '2' },
    });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const cfgWrite = writes.find((w) => w.path === 'filiais/F-1/nfeconfig/default');
    const nfeWrite = writes.find((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    expect(cfgWrite?.data.numeracao_atual).toBe(41); // 40 + 1
    expect(cfgWrite?.data.idLote).toBe(6); // 5 + 1
    expect(nfeWrite?.data.numeracao).toBe(41);
    expect(nfeWrite?.data.idLote).toBe('6');
    // Ordering: the counter doc and the NFe doc are written in the same
    // transaction (same Firestore commit), so persistence-wise they
    // either both land or neither does.
  });

  it('still advances idLote when reusing existing numeração (idLote is per-submission)', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 100, serie: 1, idLote: 20, ambiente: '2' },
    });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7, // reuse
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.rejeitada,
      chave: CHAVE,
      cStat: '215',
      xMotivo: 'Falha no Schema XML',
    };
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const cfgWrite = writes.find((w) => w.path === 'filiais/F-1/nfeconfig/default');
    expect(cfgWrite?.data.numeracao_atual).toBe(100); // unchanged — reused
    expect(cfgWrite?.data.idLote).toBe(21); // 20 + 1 — still bumped
  });
});

// ---------------------------------------------------------------------------
// A closed slot is reported, never regenerated (`slotEncerrado`). After a
// cancelamento by this app the slot stays `cancelada` with the EVENT's cStat
// (135/155/573) — not in STATUS_BLOQUEADORES — so a re-emit took the reuse
// branch: it regenerated with the número/série/cNF SEFAZ had consumed, re-sent
// it, and the full overwrite wiped the cancelled `xml_nfe_proc`. The same for a
// numeracaoInutilizada doc, whatever its cStat.
// ---------------------------------------------------------------------------

describe('emitirPedido — a closed slot is reported, never regenerated (slotEncerrado)', () => {
  const NFEV4 = 'pedidos/PED-1/nfev4/s1';
  const CONFIG = 'filiais/F-1/nfeconfig/default';

  it.each(SLOTS_ENCERRADOS)(
    '$caso → reused as is: nothing generated, sent or written',
    async (slot) => {
      const events: string[] = [];
      const { fs, writes, docs } = fakeFirestore({
        events,
        nfeConfig: { numeracao_atual: 100, serie: 1, idLote: 20, ambiente: '2' },
      });
      docs[NFEV4] = slotEncerradoDoc(slot, CHAVE, 1);
      const antes = { ...docs[NFEV4] };
      vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

      const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(result.reused).toBe(true);
      expect(result.estado).toBe(slot.estado);
      expect(result.chave).toBe(CHAVE);
      expect(result.cStat).toBe(slot.cStat ?? '');
      expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
      expect(vi.mocked(signNFe)).not.toHaveBeenCalled();
      expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
      // Neither counter moves: no número, no lote.
      expect(writes.some((w) => w.path === CONFIG)).toBe(false);
      expect(docs[CONFIG]).toMatchObject({ numeracao_atual: 100, idLote: 20 });
      // The slot is untouched — its idLote, and above all the cancelled proc.
      expect(writes.some((w) => w.path.startsWith('pedidos/PED-1/nfev4/'))).toBe(false);
      expect(docs[NFEV4]).toEqual(antes);
      expect(docs[NFEV4]?.xml_nfe_proc).toBe(antes.xml_nfe_proc);
    },
  );

  it('near-miss: a rejeitada slot of the same shape still regenerates with its SAME número/série/cNF and is re-sent', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 100, serie: 1, idLote: 20, ambiente: '2' },
    });
    docs[NFEV4] = {
      ...slotEncerradoDoc(SLOTS_ENCERRADOS[0]!, CHAVE, 1),
      estado: ESTADO_NFE.rejeitada,
      cStat: '215',
      xMotivo: 'Rejeicao: Falha no Schema XML',
      xml_nfe_proc: null,
      xml_assinado: '<signed/>',
    };
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.reused).toBe(false);
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledOnce();
    const gen = vi.mocked(generateNFe).mock.calls[0]?.[0];
    expect(gen?.numeracao).toBe(7);
    expect(gen?.cNF).toBe(CHAVE.slice(35, 43));
    const nfeWrite = writes.find((w) => w.path === NFEV4);
    expect(nfeWrite?.data).toMatchObject({ numeracao: 7, serie: 1, estado: ESTADO_NFE.enviando });
    const cfgWrite = writes.find((w) => w.path === CONFIG);
    expect(cfgWrite?.data.numeracao_atual).toBe(100); // the número is reused
    expect(cfgWrite?.data.idLote).toBe(21); // a fresh lote
  });
});

// ---------------------------------------------------------------------------
// EnviNFeMsg audit log — port of Flutter's per-Filial enviNfe subcollection
// (.old/packages/nfe_client/lib/src/models.dart:215). Every SEFAZ round-trip
// (lote send, consReci, consSit) appends a new doc; nothing is mutated. This
// is the recoverable source-of-truth for nRec.
// ---------------------------------------------------------------------------

describe('emitirPedido — EnviNFeMsg audit log', () => {
  it('persists an EnviNFeMsg under filiais/{filialId}/enviNfe after autorizarLote', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    const msgWrite = writes.find((w) => w.path.startsWith('filiais/F-1/enviNfe/'));
    expect(msgWrite).toBeDefined();
    expect(msgWrite?.data.targetsChnfe).toEqual([CHAVE]);
    expect(msgWrite?.data.idLote).toBe(1); // first lote
    expect(msgWrite?.data.indSinc).toBe('1');
    expect(msgWrite?.data.nRec).toBe('351000000000123');
    expect(msgWrite?.data.cStat).toBe('103');
    expect(msgWrite?.data.estado).toBe('2'); // respondido
    expect(typeof msgWrite?.data.xml_enviado).toBe('string');
    expect(typeof msgWrite?.data.xml_retorno).toBe('string');
  });

  it('persists nRec on the nfev4 doc via persistPatch (NFCell can render it)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    // The patch from cStat=103 carries nRec; persistPatch merges it onto s1.
    const patchWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    const nRecWrite = patchWrites.find((w) => w.data.nRec != null);
    expect(nRecWrite?.data.nRec).toBe('351000000000123');
  });
});

describe('consultarPedido — consReci(nRec) preferred over consSit(chave)', () => {
  const RET_CONS_REC_104 = {
    tpAmb: '2' as const,
    verAplic: 'SP',
    nRec: '351000000000123',
    cStat: '104',
    xMotivo: 'Lote processado',
    cUF: '35' as const,
    dhRecbto: '2026-05-20T10:30:00-03:00',
    versao: '4.00' as const,
    protNFe: [
      {
        versao: '4.00' as const,
        infProt: {
          tpAmb: '2' as const,
          verAplic: 'SP',
          chNFe: CHAVE,
          dhRecbto: '2026-05-20T10:30:00-03:00',
          nProt: '135200000000123',
          cStat: '100',
          xMotivo: 'Autorizado o uso da NF-e',
        },
      },
    ],
  };

  it('finds an SVC-emitted doc (s6) and routes its consulta to the SVC, even with modo back to none', async () => {
    // Regression for the review finding: the doc slot must come from what is
    // PERSISTED, not derived from the current config mode (fixture = 'none').
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events });
    docs['pedidos/PED-1/nfev4/s6'] = {
      numeracao: 8,
      serie: 1,
      tpEmis: 6,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: '103',
      xMotivo: 'Lote recebido',
      nRec: null,
      retries: 0,
      ultima_modificacao: '2026-06-10T09:00:00.000Z',
    };
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_100);

    const result = await consultarPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.nfeId).toBe('s6');
    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    // Routed to the SVC-AN consulta URL (persisted tpEmis=6), not the home SEFAZ.
    expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/svc-an/cons' }),
      { chave: CHAVE },
    );
  });

  it('routes the consulta of an EPEC doc (s4) to the HOME SEFAZ — tpEmis 4 authorizes at home', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events });
    // In flight (a pós-EPEC transmission answered 103): an EPEC-APPROVED doc is
    // never consulted (#1675 — see the test below).
    docs['pedidos/PED-1/nfev4/s4'] = {
      numeracao: 9,
      serie: 1,
      tpEmis: 4,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: '103',
      xMotivo: 'Lote recebido com sucesso',
      nRec: null,
      retries: 0,
      ultima_modificacao: '2026-06-11T09:00:00.000Z',
    };
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_100);

    const result = await consultarPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.nfeId).toBe('s4');
    expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/cons' }),
      { chave: CHAVE },
    );
  });

  it('#1675 — an EPEC-APPROVED doc is never consulted: the home SEFAZ answers 217 until the AN shares the EPEC, and a 217 would free a número the EPEC holds', async () => {
    const events: string[] = [];
    const { fs, docs, writes } = fakeFirestore({ events });
    docs['pedidos/PED-1/nfev4/s4'] = {
      numeracao: 9,
      serie: 1,
      tpEmis: 4,
      estado: ESTADO_NFE.epecAprovado,
      chave: CHAVE,
      cStat: '573',
      xMotivo: 'Rejeicao: Duplicidade de Evento',
      nRec: null,
      retries: 0,
      xml_epec_proc: null,
      ultima_modificacao: '2026-06-11T09:00:00.000Z',
    };
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

    const result = await consultarPedido(fs, fakeRuntime(), 'PED-1');

    expect(result).toMatchObject({ nfeId: 's4', estado: ESTADO_NFE.epecAprovado, reused: true });
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('uses consultarLote when an EnviNFeMsg with nRec exists for the chave', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events });
    // Seed an already-emitted nfev4 doc + the matching EnviNFeMsg.
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: '103',
      xMotivo: 'Lote recebido',
      nRec: '351000000000123',
      retries: 0,
    };
    docs['filiais/F-1/enviNfe/seed-1'] = {
      targetsChnfe: [CHAVE],
      idLote: 1,
      indSinc: '1',
      xml_enviado: '<NFe>…</NFe>',
      xml_retorno: JSON.stringify(RET_ENVI_103),
      nRec: '351000000000123',
      cStat: '103',
      xMotivo: 'Lote recebido',
      error: null,
      tpEmis: 1,
      estado: '2',
      timestamp: '2026-05-20T10:30:00.000Z',
      ultima_modificacao: '2026-05-20T10:30:00.000Z',
    };
    vi.mocked(consultarLote).mockResolvedValue(RET_CONS_REC_104);

    const result = await consultarPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(consultarLote)).toHaveBeenCalledOnce();
    expect(vi.mocked(consultarLote)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/ret' }),
      { nRec: '351000000000123' },
    );
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    expect(result.cStat).toBe('100'); // outcomeFromRetConsRec adopts the protocol's cStat
  });

  it('falls back to consultarSituacaoNFe when no EnviNFeMsg with nRec exists', async () => {
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: null,
      xMotivo: null,
      nRec: null,
      retries: 0,
    };
    // No enviNfe seed → no nRec to recover → falls back to consSit.
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_100);

    await consultarPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledOnce();
    expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
  });

  it('appends a new EnviNFeMsg with the consult response (append-only audit log)', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: '103',
      xMotivo: 'Lote recebido',
      nRec: '351000000000123',
      retries: 0,
    };
    docs['filiais/F-1/enviNfe/seed-1'] = {
      targetsChnfe: [CHAVE],
      idLote: 1,
      indSinc: '1',
      xml_enviado: '<NFe>…</NFe>',
      xml_retorno: JSON.stringify(RET_ENVI_103),
      nRec: '351000000000123',
      cStat: '103',
      xMotivo: 'Lote recebido',
      error: null,
      tpEmis: 1,
      estado: '2',
      timestamp: '2026-05-20T10:30:00.000Z',
      ultima_modificacao: '2026-05-20T10:30:00.000Z',
    };
    vi.mocked(consultarLote).mockResolvedValue(RET_CONS_REC_104);

    await consultarPedido(fs, fakeRuntime(), 'PED-1');

    const enviNfeWrites = writes.filter((w) => w.path.startsWith('filiais/F-1/enviNfe/'));
    expect(enviNfeWrites.length).toBe(1); // ONE new doc for the consult
    const consultMsg = enviNfeWrites[0]!;
    expect(consultMsg.data.targetsChnfe).toEqual([CHAVE]);
    expect(consultMsg.data.idLote).toBeNull();
    expect(consultMsg.data.indSinc).toBeNull();
    expect(consultMsg.data.nRec).toBe('351000000000123'); // forwarded from originator
    expect(consultMsg.data.cStat).toBe('104');
    expect(consultMsg.data.estado).toBe('3'); // concluido
  });

  it('persistPatch with patch.nRec=null preserves the existing nRec on the nfev4 doc', async () => {
    // consSit responses don't carry nRec. Before the fix, persistPatch
    // wrote nRec:null and wiped the original receipt. Now it must omit
    // the field so { merge: true } keeps the existing value.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: '103',
      xMotivo: 'Lote recebido',
      nRec: '351000000000123',
      retries: 0,
    };
    // No enviNfe with nRec → falls back to consSit, whose response
    // doesn't include an nRec → patch.nRec becomes null.
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_100);

    await consultarPedido(fs, fakeRuntime(), 'PED-1');

    const patchWrites = writes.filter(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && w.merge === true,
    );
    // The persistPatch write should NOT carry nRec (preserved by merge).
    for (const w of patchWrites) {
      expect(w.data).not.toHaveProperty('nRec');
    }
    // The in-memory doc still has the original nRec after merge.
    expect((docs['pedidos/PED-1/nfev4/s1'] as { nRec?: unknown }).nRec).toBe('351000000000123');
  });

  it('cStat 539 (duplicidade, asserted chave not in our audit log) → terminal error, not aguardandoResposta (#243)', async () => {
    const OUTRA_CHAVE = '35260614200166000187550010000000099400000019';
    const events: string[] = [];
    const { fs, docs } = fakeFirestore({ events });
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 7,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      cStat: '103',
      xMotivo: 'Lote recebido',
      nRec: '351000000000123',
      retries: 0,
    };
    docs['filiais/F-1/enviNfe/seed-1'] = {
      targetsChnfe: [CHAVE], // our audit log knows CHAVE, NOT the 539-asserted OUTRA_CHAVE
      idLote: 1,
      indSinc: '1',
      xml_enviado: '<NFe>…</NFe>',
      xml_retorno: JSON.stringify(RET_ENVI_103),
      nRec: '351000000000123',
      cStat: '103',
      xMotivo: 'Lote recebido',
      error: null,
      tpEmis: 1,
      estado: '2',
      timestamp: '2026-05-20T10:30:00.000Z',
      ultima_modificacao: '2026-05-20T10:30:00.000Z',
    };
    // consReci returns our chave as a 539 asserting a DIFFERENT chave.
    vi.mocked(consultarLote).mockResolvedValue({
      ...RET_CONS_REC_104,
      protNFe: [
        {
          versao: '4.00' as const,
          infProt: {
            tpAmb: '2' as const,
            verAplic: 'SP',
            chNFe: CHAVE,
            dhRecbto: '2026-05-20T10:30:00-03:00',
            nProt: '135200000000123',
            cStat: '539',
            xMotivo: `Rejeicao: Duplicidade de NF-e com diferenca na Chave de Acesso [chNFe:${OUTRA_CHAVE}]`,
          },
        },
      ],
    });

    const result = await consultarPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.cStat).toBe('539');
    expect(result.estado).toBe(ESTADO_NFE.error);
    // The persisted doc must NOT remain aguardandoResposta (the #243 bug).
    expect((docs['pedidos/PED-1/nfev4/s1'] as { estado?: unknown }).estado).toBe(ESTADO_NFE.error);
  });
});

// ---------------------------------------------------------------------------
// buildPaymentsFromPagamentos — port of Flutter `pedido_nfe_base.dart:1766`
// (`get pag`). The unit tests below verify every branch of the projection
// without standing up Firestore — the orchestrator-level happy-path tests
// above exercise the read + filter end-to-end.
// ---------------------------------------------------------------------------

describe('buildPaymentsFromPagamentos', () => {
  /** Build a valid Pagamento via the schema so defaults are applied. */
  function pagamento(input: Partial<Pagamento>): Pagamento {
    return pagamentoSchema.parse({ valor: 0, ...input });
  }

  it('empty list → single tPag=90 (sem pagamento) vPag=0 — Flutter parity', () => {
    const out = __internal.buildPaymentsFromPagamentos([]);
    expect(out).toEqual([{ tPag: '90', vPag: 0 }]);
  });

  it('single PIX (forma=17) → tPag=17, vPag=valor, indPag=0', () => {
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({ valor: 1499.9, forma_de_pagamento: FORMA_PAGAMENTO.pix, aVista: true }),
    ]);
    expect(out).toEqual([{ tPag: '17', vPag: 1499.9, indPag: '0' }]);
  });

  it('boleto a prazo (forma=15, aVista=false) → indPag=1', () => {
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 250,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
        aVista: false,
      }),
    ]);
    expect(out[0]?.indPag).toBe('1');
    expect(out[0]?.tPag).toBe('15');
  });

  it('sem-pagamento (forma=90, valor=100) → vPag=0 (NOT valor)', () => {
    // Flutter line 1808: `vPag: forma == 90 ? '0.00' : vPag.toFixed(2)`.
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 100,
        forma_de_pagamento: FORMA_PAGAMENTO.sem_pagamento,
      }),
    ]);
    expect(out[0]?.tPag).toBe('90');
    expect(out[0]?.vPag).toBe(0);
  });

  it('outros (forma=99) with descricaoPagamento → xPag=descricao', () => {
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 980,
        forma_de_pagamento: FORMA_PAGAMENTO.outros,
        descricaoPagamento: 'Permuta de mercadoria',
      }),
    ]);
    expect(out[0]?.tPag).toBe('99');
    expect(out[0]?.xPag).toBe('Permuta de mercadoria');
  });

  it("outros (forma=99) with empty descricaoPagamento → xPag='Outro' (Flutter default)", () => {
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 50,
        forma_de_pagamento: FORMA_PAGAMENTO.outros,
        descricaoPagamento: null,
      }),
    ]);
    expect(out[0]?.xPag).toBe('Outro');
  });

  it('cartao credito (forma=3) with cartao block → emits card', () => {
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 75.5,
        forma_de_pagamento: FORMA_PAGAMENTO.cartao_credito,
        cartao: {
          tpIntegra: '2',
          cnpj_instituicao: '99999999000191',
          bandeira: '03',
          numeroCartao: null,
          cAut: null,
          tarifa: null,
          tarifaFixa: null,
          prazoRecebimento: null,
        },
      }),
    ]);
    expect(out[0]?.card).toEqual({
      tpIntegra: '2',
      CNPJ: '99999999000191',
      tBand: '03',
    });
  });

  it('outros (forma=99) with cartao block → card OMITTED (per Flutter line 1812)', () => {
    // Flutter: `card: e.cartao != null && forma != 99 ? cardComplexType : null`.
    // The card block on tPag=99 was historically a SEFAZ rejection cause.
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 75.5,
        forma_de_pagamento: FORMA_PAGAMENTO.outros,
        descricaoPagamento: 'Bonificacao',
        cartao: {
          tpIntegra: '2',
          cnpj_instituicao: '99999999000191',
          bandeira: null,
          numeroCartao: null,
          cAut: null,
          tarifa: null,
          tarifaFixa: null,
          prazoRecebimento: null,
        },
      }),
    ]);
    expect(out[0]?.card).toBeUndefined();
  });

  it('juros: valor=100 + juros=5 → vPag=100 (juros EXCLUDED from the wire)', () => {
    // Deliberate divergence from Flutter (which pre-dated NT 2025.001): juros
    // is gateway/marketplace financing, absent from vNF and from the app's
    // paid-reconcile, so including it makes Σ vPag > vNF with no <vTroco> →
    // SEFAZ rejection 866 (YA03-20). See buildPaymentsFromPagamentos docs.
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 100,
        juros: 5,
        forma_de_pagamento: FORMA_PAGAMENTO.dinheiro,
      }),
    ]);
    expect(out[0]?.vPag).toBe(100);
  });

  it("duplicata=true with stale aVista=true default → indPag='1' (a prazo)", () => {
    // A duplicata is by definition a prazo; trusting the aVista schema default
    // would emit indPag='0' alongside a <cobr> block → SEFAZ rejection 853
    // (Y09-40, "cobrança não deve ser informada para pagamento à vista").
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({
        valor: 100,
        duplicata: true,
        aVista: true,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
      }),
    ]);
    expect(out[0]?.indPag).toBe('1');
  });

  it("non-duplicata keeps indPag from aVista ('0' à vista / '1' a prazo)", () => {
    const out = __internal.buildPaymentsFromPagamentos([
      pagamento({ valor: 10, aVista: true, forma_de_pagamento: FORMA_PAGAMENTO.dinheiro }),
      pagamento({ valor: 20, aVista: false, forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario }),
    ]);
    expect(out[0]?.indPag).toBe('0');
    expect(out[1]?.indPag).toBe('1');
  });

  it('cartao with missing tpIntegra → card block omitted (avoids cStat=391)', () => {
    // Defensive: a Cartao without tpIntegra would produce a `<card>` that
    // fails the XSD. buildCardFromCartao must return undefined.
    const card = __internal.buildCardFromCartao({ cnpj_instituicao: '99999999000191' });
    expect(card).toBeUndefined();
  });

  it('cartao with int-coded tpIntegra=2 → normalises to string', () => {
    // Flutter persists tpIntegra as an int via the @JsonValue enum; the
    // SEFAZ wire format is the string '1' or '2'. The helper normalises.
    const card = __internal.buildCardFromCartao({ tpIntegra: 2, cnpj_instituicao: 'X' });
    expect(card?.tpIntegra).toBe('2');
  });
});

// ---------------------------------------------------------------------------
// `<nfeProc>` envelope — the canonical SEFAZ-authorized NF-e form (signed
// NFe + protNFe). Built on cStat=100 (autorizada) when we still have the
// matching local signedXml. Stays null on rejeitada / 539-recovery /
// async-not-yet-processed paths.
// ---------------------------------------------------------------------------

/** Sync-mode retEnviNFe with inline protNFe yielding cStat=100. */
const RET_ENVI_100_SYNC = {
  tpAmb: '2' as const,
  verAplic: 'SP_NFE_PL009_V4',
  cStat: '104',
  xMotivo: 'Lote processado',
  cUF: '35' as const,
  dhRecbto: '2026-05-20T11:00:00-03:00',
  versao: '4.00' as const,
  protNFe: {
    versao: '4.00' as const,
    infProt: {
      tpAmb: '2' as const,
      verAplic: 'SP_NFE_PL_008i2',
      chNFe: CHAVE,
      dhRecbto: '2026-05-20T11:00:00-03:00',
      nProt: '135200000000789',
      digVal: 'AbCdEf1234567890==',
      cStat: '100',
      xMotivo: 'Autorizado o uso da NF-e',
    },
  },
} as const;

describe('emitirPedido — <nfeProc> envelope', () => {
  it('builds xml_nfe_proc on cStat=100 sync mode with inline protNFe', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_100_SYNC);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(result.cStat).toBe('100');

    // Final write to the nfev4 doc carries a non-null xml_nfe_proc
    // that combines the signed NFe + the SEFAZ protocol.
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    const finalWrite = docWrites[docWrites.length - 1];
    expect(finalWrite).toBeDefined();
    expect(finalWrite?.data.xml_nfe_proc).toEqual(expect.any(String));
    const xml = finalWrite?.data.xml_nfe_proc as string;
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<nfeProc ');
    expect(xml).toContain(`<chNFe>${CHAVE}</chNFe>`);
    expect(xml).toContain('<nProt>135200000000789</nProt>');
    expect(xml).toContain('<Signature');
    // #128 — the SAME payload clears the anti-loss anchor: the nfeProc
    // embeds the signed NFe, so the doc never carries the XML twice and
    // there is no window where neither field holds it.
    expect(finalWrite?.merge).toBe(true);
    expect(finalWrite?.data.xml_assinado).toBeNull();
    // #1743 — the same write stamps the protocol's dhRecbto (11:00-03:00), in ms.
    expect(finalWrite?.data.data_autorizacao).toBe(Date.UTC(2026, 4, 20, 14, 0, 0));
  });

  it('builds xml_nfe_proc when cStat=100 is reached via consReci recovery (204 → 100)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_204);
    vi.mocked(consultarLote).mockResolvedValue({
      tpAmb: '2' as const,
      verAplic: 'SP',
      nRec: '351000000000999',
      cStat: '104',
      xMotivo: 'Lote processado',
      cUF: '35' as const,
      dhRecbto: '2026-05-20T11:00:00-03:00',
      versao: '4.00' as const,
      protNFe: [
        {
          versao: '4.00' as const,
          infProt: {
            tpAmb: '2' as const,
            verAplic: 'SP',
            chNFe: CHAVE,
            dhRecbto: '2026-05-20T11:00:00-03:00',
            nProt: '135200000000456',
            digVal: 'ConsReciDigVal==',
            cStat: '100',
            xMotivo: 'Autorizado o uso da NF-e',
          },
        },
      ],
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(result.cStat).toBe('100');

    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    const finalWrite = docWrites[docWrites.length - 1];
    const xml = finalWrite?.data.xml_nfe_proc as string;
    expect(xml).toContain('<nfeProc ');
    expect(xml).toContain('<nProt>135200000000456</nProt>'); // from consReci
    // #128 — recovery-reached autorizada clears the anchor in the same write.
    expect(finalWrite?.data.xml_assinado).toBeNull();
  });

  it('does NOT build xml_nfe_proc on cStat=539 success (chave swap — signedXml does not match)', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    // Seed the previous chave in the audit log for a successful 539 recovery.
    docs['filiais/F-1/enviNfe/prev-msg'] = {
      targetsChnfe: [OTHER_CHAVE],
      idLote: 5,
      indSinc: '1',
      xml_enviado: '<NFe>…previous…</NFe>',
      xml_retorno: '{}',
      nRec: OTHER_NREC,
      cStat: '103',
      xMotivo: 'Lote recebido com sucesso',
      error: null,
      tpEmis: 1,
      estado: '2',
      timestamp: '2026-05-01T10:00:00.000Z',
      ultima_modificacao: '2026-05-01T10:00:00.000Z',
    };
    vi.mocked(autorizarLote).mockResolvedValue(retEnvi539());
    vi.mocked(consultarLote).mockResolvedValue({
      tpAmb: '2' as const,
      verAplic: 'SP',
      nRec: OTHER_NREC,
      cStat: '104',
      xMotivo: 'Lote processado',
      cUF: '35' as const,
      dhRecbto: '2026-05-01T10:01:00-03:00',
      versao: '4.00' as const,
      protNFe: [
        {
          versao: '4.00' as const,
          infProt: {
            tpAmb: '2' as const,
            verAplic: 'SP',
            chNFe: OTHER_CHAVE,
            dhRecbto: '2026-05-01T10:01:00-03:00',
            nProt: '135200000000456',
            cStat: '100',
            xMotivo: 'Autorizado o uso da NF-e',
          },
        },
      ],
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(result.cStat).toBe('100');
    expect(result.chave).toBe(OTHER_CHAVE); // chave swap

    // No xml_nfe_proc write — our local signedXml is for OUR chave,
    // not the recovered one. Pairing would produce an invalid envelope.
    // The persist-before-send writes `xml_nfe_proc: null` on the fresh
    // doc; later persistPatch merges must NOT stamp a string envelope.
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    const procWrites = docWrites.filter((w) => typeof w.data.xml_nfe_proc === 'string');
    expect(procWrites).toHaveLength(0);
    // #128 — no proc means the anti-loss anchor must survive: no merge
    // may clear xml_assinado (it still holds the only copy of OUR XML).
    expect(docWrites.some((w) => w.merge === true && w.data.xml_assinado === null)).toBe(false);
  });

  it('does NOT build xml_nfe_proc on a rejection (cStat=215 schema error)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue({
      tpAmb: '2' as const,
      verAplic: 'SP_NFE_PL009_V4',
      cStat: '104',
      xMotivo: 'Lote processado',
      cUF: '35' as const,
      dhRecbto: '2026-05-20T11:00:00-03:00',
      versao: '4.00' as const,
      protNFe: {
        versao: '4.00' as const,
        infProt: {
          tpAmb: '2' as const,
          verAplic: 'SP_NFE_PL_008i2',
          chNFe: CHAVE,
          dhRecbto: '2026-05-20T11:00:00-03:00',
          cStat: '215',
          xMotivo: 'Rejeição: Falha no Schema XML',
        },
      },
    });

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(result.cStat).toBe('215');

    // The persist-before-send writes `xml_nfe_proc: null` on the fresh
    // doc; later persistPatch merges must NOT stamp a string envelope.
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    const procWrites = docWrites.filter((w) => typeof w.data.xml_nfe_proc === 'string');
    expect(procWrites).toHaveLength(0);
    // #128 — a rejeitada doc keeps its anchor: the retry path resends it.
    expect(docWrites.some((w) => w.merge === true && w.data.xml_assinado === null)).toBe(false);
  });

  it('does NOT build xml_nfe_proc on the async-103 path (lote received, no protocol yet)', async () => {
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');
    expect(result.cStat).toBe('103');
    expect(result.estado).toBe(ESTADO_NFE.aguardandoResposta);

    // The persist-before-send writes `xml_nfe_proc: null` on the fresh
    // doc; later persistPatch merges must NOT stamp a string envelope.
    const docWrites = writes.filter((w) => w.path === 'pedidos/PED-1/nfev4/s1');
    const procWrites = docWrites.filter((w) => typeof w.data.xml_nfe_proc === 'string');
    expect(procWrites).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Group A XML field-parity helpers — <transp>, <cobr>, <infAdic>,
// <exporta>, <infIntermed>, and the <pag> frete-emitente override.
// These tests exercise the projectors directly via __internal.
// ---------------------------------------------------------------------------

describe('buildTranspFromFrete', () => {
  it('null frete → modFrete=9 only', () => {
    const out = __internal.buildTranspFromFrete(null);
    expect(out).toEqual({ modFrete: '9' });
  });

  it('modalidade=9 → modFrete=9 only (sem ocorrência de transporte)', () => {
    const out = __internal.buildTranspFromFrete({ modalidade: '9' } as never);
    expect(out).toEqual({ modFrete: '9' });
  });

  it('modalidade=0 with full carrier + vehicle + volumes → projects every block', () => {
    const out = __internal.buildTranspFromFrete({
      modalidade: '0',
      // Flutter wire names everywhere — the projector remaps them to the
      // XSD names (cnpj→CNPJ, nome→xNome, uf→UF, quantidade→qVol, …).
      transportadora: {
        cnpj: '99999999000191',
        nome: 'Trans Dev',
        ie: '110042490114',
        endereco: 'Av Carrier 100',
        municipio: 'Sao Paulo',
        uf: 'SP',
      },
      veiculo: { placa: 'ABC1D23', uf: 'SP', rntc: '12345' },
      volumes: [
        {
          quantidade: 1,
          especie: 'CAIXA',
          pesoLiquido: 1.25,
          pesoBruto: 1.5,
          lacres: ['SEAL-1', 'SEAL-2'],
        },
      ],
    } as never);
    expect(out.modFrete).toBe('0');
    expect(out.transporta).toEqual({
      CNPJ: '99999999000191',
      xNome: 'Trans Dev',
      IE: '110042490114',
      xEnder: 'Av Carrier 100',
      xMun: 'Sao Paulo',
      UF: 'SP',
    });
    expect(out.veicTransp).toEqual({ placa: 'ABC1D23', UF: 'SP', RNTC: '12345' });
    expect(out.vol).toEqual([
      { qVol: 1, esp: 'CAIXA', pesoL: 1.25, pesoB: 1.5, lacres: ['SEAL-1', 'SEAL-2'] },
    ]);
  });

  it('IE is stripped to alphanumerics (Flutter removerNaoAlfaNumericos parity)', () => {
    const out = __internal.buildTranspFromFrete({
      modalidade: '1',
      transportadora: { cnpj: '99999999000191', ie: '110.042.490.114' },
    } as never);
    expect(out.transporta).toEqual({ CNPJ: '99999999000191', IE: '110042490114' });
  });

  it('legacy XSD-named carrier keys are NOT read (wire is Flutter-shaped)', () => {
    // Regression for the original bug: the projector used to read
    // CNPJ/xNome/UF, which never exist on Flutter-written freteInicial
    // docs — the <transporta> block silently came out empty.
    const out = __internal.buildTranspFromFrete({
      modalidade: '0',
      transportadora: { CNPJ: '99999999000191', xNome: 'Trans Dev' },
    } as never);
    expect(out.transporta).toBeUndefined();
  });

  it('reboques without placa are filtered out', () => {
    const out = __internal.buildTranspFromFrete({
      modalidade: '0',
      reboques: [{ placa: 'XYZ9876', uf: 'SP' }, { placa: null }],
    } as never);
    expect(out.reboque).toEqual([{ placa: 'XYZ9876', UF: 'SP' }]);
  });
});

describe('buildCobrFromPagamentos', () => {
  function pagamento(input: Partial<Pagamento>): Pagamento {
    return pagamentoSchema.parse({ valor: 0, ...input });
  }

  it('no duplicata pagamentos → undefined (no <cobr> block)', () => {
    const out = __internal.buildCobrFromPagamentos([
      pagamento({ valor: 100, forma_de_pagamento: FORMA_PAGAMENTO.pix }),
    ]);
    expect(out).toBeUndefined();
  });

  it('one duplicata → fat + single dup', () => {
    const venc = dateToMicros(new Date('2026-06-30T03:00:00Z'));
    const out = __internal.buildCobrFromPagamentos([
      pagamento({
        valor: 250,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
        duplicata: true,
        nFat: 'F-0002',
        vencimento: venc,
      }),
    ]);
    expect(out?.fat?.vOrig).toBe('250.00');
    expect(out?.fat?.vLiq).toBe('250.00');
    expect(out?.fat?.nFat).toBe('F-0002');
    expect(out?.dup).toHaveLength(1);
    expect(out?.dup?.[0]?.vDup).toBe('250.00');
    expect(out?.dup?.[0]?.nDup).toBe('001');
    expect(out?.dup?.[0]?.dVenc).toBe('2026-06-30');
  });

  it('multiple duplicatas → fat sums all vDup; juros EXCLUDED (consistent with vPag/vNF)', () => {
    const out = __internal.buildCobrFromPagamentos([
      pagamento({
        valor: 100,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
        duplicata: true,
      }),
      pagamento({
        valor: 50,
        juros: 5,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
        duplicata: true,
      }),
    ]);
    expect(out?.fat?.vOrig).toBe('150.00');
    expect(out?.dup).toHaveLength(2);
    expect(out?.dup?.[1]?.vDup).toBe('50.00'); // valor only — juros never reaches the wire
  });

  it('dVenc more than 10 years out → throws (SEFAZ rejection 797, Y09-50)', () => {
    const farFuture = new Date();
    farFuture.setFullYear(farFuture.getFullYear() + 11);
    expect(() =>
      __internal.buildCobrFromPagamentos([
        pagamento({
          valor: 100,
          forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
          duplicata: true,
          vencimento: dateToMicros(farFuture),
        }),
      ]),
    ).toThrow(/10 years|797/);
  });

  it('dVenc uses the ISSUER-offset calendar date, not UTC (#395 class)', () => {
    // 22:00 BRT on Aug 15 = 01:00Z on Aug 16 — the legally agreed due date is
    // Aug 15; a UTC slice would emit Aug 16 (one day late, and a fiscal-year
    // shift at New Year's Eve).
    const out = __internal.buildCobrFromPagamentos(
      [
        pagamento({
          valor: 100,
          forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
          duplicata: true,
          vencimento: dateToMicros(new Date('2026-08-16T01:00:00Z')),
        }),
      ],
      { vNF: 100, frete: null, utcOffsetMinutes: -180 },
    );
    expect(out?.dup?.[0]?.dVenc).toBe('2026-08-15');
  });

  it('dVenc EXACTLY on the +10y date passes (797 is "more than 10 years"; dates, not instants)', () => {
    // Pin the clock to 23:00 BRT — already the NEXT day in UTC — so the test
    // covers the window where a UTC-derived boundary would land one day past
    // the issuer-offset limit and false-throw (the old flake). The limit and
    // the vencimento must both be read in the ISSUER's offset (default −03:00).
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-14T23:00:00-03:00'));
    try {
      // End-of-day (issuer offset) on the boundary date: the wire dVenc equals
      // emission date +10y, which SEFAZ accepts — an instant comparison would
      // false-throw here.
      const boundary = new Date('2036-07-14T23:59:00-03:00');
      const out = __internal.buildCobrFromPagamentos([
        pagamento({
          valor: 100,
          forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
          duplicata: true,
          vencimento: dateToMicros(boundary),
        }),
      ]);
      expect(out?.dup?.[0]?.dVenc).toBe('2036-07-14');
    } finally {
      vi.useRealTimers();
    }
  });

  it('forma=90 (sem pagamento) with a stray duplicata flag → NO <cobr> block', () => {
    // A sem-pagamento entry emits vPag=0; letting it produce a cobrança block
    // would make <cobr> contradict <pag> (fat/dup > 0 vs Σ vPag = 0).
    const out = __internal.buildCobrFromPagamentos([
      pagamento({
        valor: 250,
        forma_de_pagamento: FORMA_PAGAMENTO.sem_pagamento,
        duplicata: true,
      }),
    ]);
    expect(out).toBeUndefined();
  });

  it('sub-cent valores: fat.vOrig equals Σ of the individually-rounded vDup', () => {
    // 33.335 rounds half-up to 33.34 per dup; vOrig must sum the ROUNDED
    // values (66.68), not round the raw sum (66.67) — a one-cent fat↔dup
    // mismatch is a SEFAZ cross-validation rejection.
    const out = __internal.buildCobrFromPagamentos([
      pagamento({
        valor: 33.335,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
        duplicata: true,
      }),
      pagamento({
        valor: 33.335,
        forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
        duplicata: true,
      }),
    ]);
    expect(out?.dup?.[0]?.vDup).toBe('33.34');
    expect(out?.dup?.[1]?.vDup).toBe('33.34');
    expect(out?.fat?.vOrig).toBe('66.68');
    expect(out?.fat?.vLiq).toBe('66.68');
  });

  it('frete-emitente single-duplicata: vDup follows the vPag override (= vNF)', () => {
    // When the single payment's vPag is overridden to vNF (issuer-contracted
    // freight), the cobrança must carry the same value or <pag> and <cobr>
    // disagree by the freight amount on the wire.
    const out = __internal.buildCobrFromPagamentos(
      [
        pagamento({
          valor: 100,
          forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
          duplicata: true,
        }),
      ],
      { vNF: 120, frete: { modalidade: '0', valorCobrado: 20 } as never },
    );
    expect(out?.dup?.[0]?.vDup).toBe('120.00');
    expect(out?.fat?.vOrig).toBe('120.00');
  });

  it('a frete stored WITHOUT modalidade does NOT trigger the override (#1090)', () => {
    // Same trap as the vPag override below: the CIF check is what keeps a
    // third-party freight out of <cobr>, and an absent modalidade used to read
    // back as CIF. Parsed through the real schema on purpose — the value under
    // test is the DEFAULT, so a `as never` cast would test nothing.
    const frete = freteDoPedidoSchema.parse({ estado: 'iniciado', valorCobrado: 20 });
    const out = __internal.buildCobrFromPagamentos(
      [
        pagamento({
          valor: 100,
          forma_de_pagamento: FORMA_PAGAMENTO.boleto_bancario,
          duplicata: true,
        }),
      ],
      { vNF: 120, frete },
    );
    expect(out?.dup?.[0]?.vDup).toBe('100.00');
    expect(out?.fat?.vOrig).toBe('100.00');
  });
});

describe('buildInfAdic', () => {
  it('returns undefined when neither pedido.infCpl nor operacao.infCpl is set', () => {
    const out = __internal.buildInfAdic({} as never, { infCpl: null } as never);
    expect(out).toBeUndefined();
  });

  it('uses pedido.infCpl when present', () => {
    const out = __internal.buildInfAdic(
      { infCpl: 'Pedido note' } as never,
      { infCpl: null } as never,
    );
    expect(out).toEqual({ infCpl: 'Pedido note' });
  });

  it('concatenates pedido + operacao infCpl with a space', () => {
    const out = __internal.buildInfAdic(
      { infCpl: 'Pedido note' } as never,
      { infCpl: 'Operação tagline' } as never,
    );
    expect(out).toEqual({ infCpl: 'Pedido note Operação tagline' });
  });
});

describe('buildExporta', () => {
  it('returns undefined for domestic operations', () => {
    const out = __internal.buildExporta(
      { ehExterior: false } as never,
      { sede: { estado: 'SP', cidade: 'Sao Paulo' } } as never,
    );
    expect(out).toBeUndefined();
  });

  it('returns UFSaidaPais + xLocExporta when operacao.ehExterior=true', () => {
    const out = __internal.buildExporta(
      { ehExterior: true } as never,
      { sede: { estado: 'SP', cidade: 'Sao Paulo' } } as never,
    );
    expect(out).toEqual({ UFSaidaPais: 'SP', xLocExporta: 'Sao Paulo' });
  });
});

describe('buildInfIntermed', () => {
  const integracaoPath = 'integracao/I-1';
  const thirdParty = { indIntermed: IND_INTERMED_OPERACAO.plataformaTerceiros } as const;

  it('returns undefined when operacao.indIntermed !== "1"', () => {
    const out = __internal.buildInfIntermed(
      null,
      { indIntermed: IND_INTERMED_OPERACAO.semIntermediador },
      integracaoPath,
    );
    expect(out).toBeUndefined();
  });

  it('throws when indIntermed=1 but no Integracao doc is loaded', () => {
    expect(() => __internal.buildInfIntermed(null, thirdParty, integracaoPath)).toThrow(
      "cadastro da integração 'integracao/I-1'",
    );
  });

  it('returns CNPJ + idCadIntTran when Integracao is loaded', () => {
    const out = __internal.buildInfIntermed(
      { cpf_cnpj: '99999999000191', idCadIntTran: 'SELLER-123' },
      thirdParty,
      integracaoPath,
    );
    expect(out).toEqual({
      CNPJ: '99999999000191',
      idCadIntTran: 'SELLER-123',
    });
  });

  it.each([
    { cpf_cnpj: null, idCadIntTran: 'SELLER-123' },
    { cpf_cnpj: '99999999000191', idCadIntTran: null },
    { cpf_cnpj: '99999999000191', idCadIntTran: '   ' },
  ])('names both fields to configure when the pair is incomplete (%j)', (integracao) => {
    expect(() => __internal.buildInfIntermed(integracao, thirdParty, integracaoPath)).toThrow(
      'CNPJ do intermediador e o identificador no intermediador',
    );
  });
});

describe('buildPaymentsFromPagamentos — frete-emitente single-payment override', () => {
  function pagamento(input: Partial<Pagamento>): Pagamento {
    return pagamentoSchema.parse({ valor: 0, ...input });
  }

  it('single PIX + frete modalidade=0 + valorCobrado>0 → vPag overridden to vNF', () => {
    // Flutter `pedido_nfe_base.dart:1790`: when the issuer pays the
    // carrier and there's a single payment, the payment's vPag carries
    // the entire NF total (which already includes frete).
    const out = __internal.buildPaymentsFromPagamentos(
      [pagamento({ valor: 100, forma_de_pagamento: FORMA_PAGAMENTO.pix })],
      { vNF: 149.9, frete: { modalidade: '0', valorCobrado: 49.9 } as never },
    );
    expect(out[0]?.vPag).toBe(149.9);
  });

  it('multiple payments + frete modalidade=0 → NO override (only single-payment case)', () => {
    const out = __internal.buildPaymentsFromPagamentos(
      [
        pagamento({ valor: 80, forma_de_pagamento: FORMA_PAGAMENTO.pix }),
        pagamento({ valor: 20, forma_de_pagamento: FORMA_PAGAMENTO.dinheiro }),
      ],
      { vNF: 149.9, frete: { modalidade: '0', valorCobrado: 49.9 } as never },
    );
    expect(out[0]?.vPag).toBe(80);
    expect(out[1]?.vPag).toBe(20);
  });

  it('single sem-pagamento + frete modalidade=0 → vPag stays 0 (NOT overridden)', () => {
    const out = __internal.buildPaymentsFromPagamentos(
      [
        pagamento({
          valor: 100,
          forma_de_pagamento: FORMA_PAGAMENTO.sem_pagamento,
        }),
      ],
      { vNF: 149.9, frete: { modalidade: '0', valorCobrado: 49.9 } as never },
    );
    expect(out[0]?.vPag).toBe(0);
  });

  it('frete modalidade=1 (contratacao destinatário) → NO override', () => {
    const out = __internal.buildPaymentsFromPagamentos(
      [pagamento({ valor: 100, forma_de_pagamento: FORMA_PAGAMENTO.pix })],
      { vNF: 149.9, frete: { modalidade: '1', valorCobrado: 49.9 } as never },
    );
    expect(out[0]?.vPag).toBe(100);
  });

  it('a frete stored WITHOUT modalidade → NO override (#1090)', () => {
    // The default this exercises is `freteDoPedidoSchema`'s, which is what
    // `bundle.ts:parseFreteFromPedido` hands the orchestrator. It used to be
    // '0' (CIF), so a block missing the key silently made the single payment
    // absorb a freight the store never paid. Do not replace the parse with a
    // cast — the cast is what hides the regression.
    const frete = freteDoPedidoSchema.parse({ estado: 'iniciado', valorCobrado: 49.9 });
    const out = __internal.buildPaymentsFromPagamentos(
      [pagamento({ valor: 100, forma_de_pagamento: FORMA_PAGAMENTO.pix })],
      { vNF: 149.9, frete },
    );
    expect(out[0]?.vPag).toBe(100);
  });
});

// ---------------------------------------------------------------------------
// #396 — crash-window stored-bytes retransmit + digest guard
// ---------------------------------------------------------------------------

describe('emitirPedido — #396 crash-window stored bytes + digest guard', () => {
  const STORED_XML =
    `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${CHAVE}">…original…</infNFe>` +
    '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo>' +
    '<Reference><DigestValue>StoredDigest==</DigestValue></Reference>' +
    '</SignedInfo></Signature></NFe>';

  /** Crash-window doc: anchor committed (chave + xml_assinado), no nRec. */
  function seedCrashWindowDoc(
    docs: Record<string, Record<string, unknown> | null>,
    estado: string = ESTADO_NFE.enviando,
  ): void {
    docs['pedidos/PED-1/nfev4/s1'] = {
      numeracao: 12,
      serie: 1,
      tpEmis: 1,
      estado,
      chave: CHAVE,
      xml_assinado: STORED_XML,
      nRec: null,
      cStat: null,
      xMotivo: null,
    };
  }

  /** 204 without an [nRec:…] marker → recovery routes through consSit. */
  const RET_ENVI_204_NO_MARKER = {
    tpAmb: '2',
    verAplic: 'SP',
    cStat: '204',
    xMotivo: 'Rejeicao: Duplicidade de NF-e',
    cUF: '35',
    dhRecbto: '2026-05-20T10:30:00-03:00',
    versao: '4.00',
  } as const;

  function retSit100WithDigVal(digVal: string) {
    return {
      ...RET_SIT_100,
      protNFe: {
        ...RET_SIT_100.protNFe,
        infProt: { ...RET_SIT_100.protNFe.infProt, digVal },
      },
    };
  }

  it.each([true, false])('resends stored XML (fiscal ref: %s)', async (fiscal) => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 50, serie: 1, idLote: 7, ambiente: '2' },
    });
    seedCrashWindowDoc(docs);
    if (!fiscal) {
      docs['pedidos/PED-1']!.enderecoFiscalOuterRef = null;
      docs['pedidos/PED-1']!.freteInicial = {
        enderecoFreteOuterReference: 'clientes/C-1/enderecos/E-1',
      };
    }
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    // The stored bytes rode the lote unchanged; nothing was regenerated.
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(signNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ NFe: [STORED_XML] }),
    );
    // Counter: idLote advanced, numeração untouched.
    const cfgWrite = writes.find((w) => w.path === 'filiais/F-1/nfeconfig/default');
    expect(cfgWrite?.data.idLote).toBe(8);
    expect(cfgWrite?.data.numeracao_atual).toBe(50);
    // The nfev4 tx write is a MERGE carrying lote bookkeeping only — the
    // stored anchor is never rewritten.
    const nfeTxWrite = writes.find((w) => w.path === 'pedidos/PED-1/nfev4/s1' && w.merge === true);
    expect(nfeTxWrite).toBeDefined();
    expect(nfeTxWrite?.data.idLote).toBe('8');
    expect('xml_assinado' in (nfeTxWrite?.data ?? {})).toBe(false);
  });

  it('aguardandoResposta WITHOUT nRec (degraded-async 103, receipt lost) also retransmits the STORED bytes', async () => {
    // A single-pedido 103 that arrived without infRec persists
    // aguardandoResposta with nRec=null — the reconciler has nothing to
    // consult by, so a retry must ride the crash-window path, not regenerate.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 50, serie: 1, idLote: 7, ambiente: '2' },
    });
    seedCrashWindowDoc(docs, ESTADO_NFE.aguardandoResposta);
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(signNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ NFe: [STORED_XML] }),
    );
    const cfgWrite = writes.find((w) => w.path === 'filiais/F-1/nfeconfig/default');
    expect(cfgWrite?.data.numeracao_atual).toBe(50);
  });

  it('retransmits the STORED bytes even when the LIVE imposto no longer builds (#506)', async () => {
    // The stored bytes may already be authorized at SEFAZ and the retransmit
    // never reads the live config — so a config edited after the crash (here a
    // partial CSOSN 900 group) must not block the recovery.
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({
      events,
      nfeConfig: { numeracao_atual: 50, serie: 1, idLote: 7, ambiente: '2' },
      pedido: pedidoComICMS(CSOSN_900_PARCIAL),
    });
    seedCrashWindowDoc(docs);
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.aguardandoResposta);
    expect(result.chave).toBe(CHAVE);
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ NFe: [STORED_XML] }),
    );
    const cfgWrite = writes.find((w) => w.path === 'filiais/F-1/nfeconfig/default');
    expect(cfgWrite?.data.idLote).toBe(8);
    expect(cfgWrite?.data.numeracao_atual).toBe(50);
  });

  it('204 → consSit recovery with MATCHING digest self-builds the proc from the stored bytes', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    seedCrashWindowDoc(docs);
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_204_NO_MARKER);
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(retSit100WithDigVal('StoredDigest=='));

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    const procWrite = writes.find(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && typeof w.data.xml_nfe_proc === 'string',
    );
    expect(procWrite).toBeDefined();
    // The proc embeds the ORIGINAL stored bytes (the ones SEFAZ authorized).
    expect(procWrite?.data.xml_nfe_proc).toContain('…original…');
    expect(procWrite?.data.xml_assinado).toBeNull(); // anchor swapped for the proc (#128)
    // #1743 — the consSit protocol's dhRecbto (10:30-03:00), in ms.
    expect(procWrite?.data.data_autorizacao).toBe(Date.UTC(2026, 4, 20, 13, 30, 0));
  });

  it('204 → recovery with digest MISMATCH persists aprovada WITHOUT proc, keeping xml_assinado', async () => {
    const events: string[] = [];
    const { fs, writes, docs } = fakeFirestore({ events });
    seedCrashWindowDoc(docs);
    // Simulate a pre-fix corrupted doc: the stored bytes differ from what the
    // protocol authorized (digVal points at other bytes).
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_204_NO_MARKER);
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(retSit100WithDigVal('OtherDigest=='));

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    const procWrites = writes.filter(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && typeof w.data.xml_nfe_proc === 'string',
    );
    expect(procWrites).toHaveLength(0);
    // No write may clear the anchor without a proc in the same payload (#128
    // invariant is also asserted globally by the fake).
    const clearing = writes.filter(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && w.data.xml_assinado === null,
    );
    expect(clearing).toHaveLength(0);
    // #1743 — no proc, no stamp: `data_autorizacao` is derived from the proc
    // alone, so an aprovada doc without one keeps it unset (as Flutter did).
    const stamping = writes.filter(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && w.data.data_autorizacao != null,
    );
    expect(stamping).toHaveLength(0);
  });

  it('direct sync 100 with digVal present but NO local DigestValue still builds the proc (unknown never blocks)', async () => {
    // The default signNFe mock output carries no <DigestValue> — extraction
    // yields null → 'unknown' → the normal path is unaffected even though
    // RET_ENVI_100_SYNC's protNFe carries a digVal.
    const events: string[] = [];
    const { fs, writes } = fakeFirestore({ events });
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_100_SYNC);

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(result.estado).toBe(ESTADO_NFE.aprovada);
    const procWrite = writes.find(
      (w) => w.path === 'pedidos/PED-1/nfev4/s1' && typeof w.data.xml_nfe_proc === 'string',
    );
    expect(procWrite).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// #1654 §1 — a sync reply with no protNFe for OUR chave and no infRec shares
// #512's no-receipt disposition; a lote-level duplicidade keeps its inline
// consult, read through the reconcile's recovery table.
// ---------------------------------------------------------------------------

describe('emitirPedido — sync reply without our protNFe and without infRec (#1654 §1)', () => {
  const NFE = 'pedidos/PED-1/nfev4/s1';
  const PARALISADO = 'Servico Paralisado Momentaneamente (curto prazo)';
  const STORED_XML =
    `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${CHAVE}">…stored…</infNFe>` +
    '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo>' +
    '<Reference><DigestValue>StoredDigest==</DigestValue></Reference>' +
    '</SignedInfo></Signature></NFe>';
  /** CHAVE with its LAST digit changed — a near-miss, never ours. */
  const CHAVE_VIZINHA = `${CHAVE.slice(0, 43)}${CHAVE.endsWith('9') ? '0' : '9'}`;

  /** A sync `retEnviNFe` WITHOUT infRec; `extra` adds what the XSD allows beside it. */
  function retEnviSemRecibo(cStat: string, xMotivo: string, extra: Record<string, unknown> = {}) {
    return {
      tpAmb: '2',
      verAplic: 'SP',
      cStat,
      xMotivo,
      cUF: '35',
      dhRecbto: '2026-05-20T10:30:00-03:00',
      versao: '4.00',
      ...extra,
    } as never;
  }

  /** A protNFe for `chNFe` (ours by default), as it rides a 104 sync reply. */
  function protNFe(cStat: string, xMotivo: string, chNFe: string = CHAVE) {
    return {
      versao: '4.00',
      infProt: {
        tpAmb: '2',
        verAplic: 'SP',
        chNFe,
        dhRecbto: '2026-05-20T10:30:00-03:00',
        cStat,
        xMotivo,
      },
    };
  }

  /** consSitNFe answering `cStat` with a protNFe for `chNFe`. */
  function retSitComProt(cStat: string, xMotivo: string, chNFe: string = CHAVE) {
    return {
      ...RET_SIT_100,
      cStat,
      xMotivo,
      protNFe: {
        ...RET_SIT_100.protNFe,
        infProt: { ...RET_SIT_100.protNFe.infProt, chNFe, cStat, xMotivo },
      },
    } as never;
  }

  /** #396 crash-window doc: anchor committed (chave + xml_assinado), no nRec. */
  function seedAncora(docs: Record<string, Record<string, unknown> | null>): void {
    docs[NFE] = {
      numeracao: 12,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.enviando,
      chave: CHAVE,
      xml_assinado: STORED_XML,
      nRec: null,
      cStat: null,
      xMotivo: null,
    };
  }

  /** Emit PED-1 against `ret`, recording the transaction windows and the enqueues. */
  async function emitir(
    ret: never,
    seed?: (docs: Record<string, Record<string, unknown> | null>) => void,
  ) {
    const events: string[] = [];
    const h = fakeFirestore({ events });
    seed?.(h.docs);
    const janelas = janelasDeTransacao(h.fs, h.writes);
    const { scheduler, enfileirados } = schedulerGravador();
    vi.mocked(autorizarLote).mockResolvedValue(ret);
    const before = Date.now();
    const result = await emitirPedido(h.fs, fakeRuntime(), 'PED-1', scheduler);
    const after = Date.now();
    /** Every merge onto the nfev4 doc — a crash-window one also has its lote stamp. */
    const merges = h.writes.filter((w) => w.path === NFE && w.merge === true);
    const doc = h.docs[NFE] as Record<string, unknown>;
    return { ...h, janelas, enfileirados, result, before, after, merges, doc };
  }

  /** The reply write is the LAST merge, inside its own transaction (the guarded persist). */
  function expectGravacaoGuardada(r: Awaited<ReturnType<typeof emitir>>): void {
    const resposta = r.merges[r.merges.length - 1]!;
    const at = r.writes.indexOf(resposta);
    expect(r.janelas).toHaveLength(2);
    expect(dentroDeTransacao(r.janelas.slice(1), at)).toBe(true);
  }

  /** No receipt, nothing learned inline: no consult of any kind, nothing enqueued. */
  function expectSemConsultaSemTarefa(enfileirados: readonly ConsultaTaskInput[]): void {
    expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    expect(enfileirados).toEqual([]);
  }

  it.each(['108', '109', '113', '114'])(
    'a FRESH NF-e refused lote-level %s is rejeitada like the batch path (the route answers 422) — one guarded write, no consult, nothing enqueued',
    async (cStat) => {
      const r = await emitir(retEnviSemRecibo(cStat, PARALISADO));

      expect(r.result).toMatchObject({
        estado: ESTADO_NFE.rejeitada,
        cStat,
        xMotivo: PARALISADO,
        nRec: null,
        chave: CHAVE,
        reused: false,
      });
      expect(r.doc).toMatchObject({
        estado: ESTADO_NFE.rejeitada,
        cStat,
        xMotivo: PARALISADO,
        nRec: null,
        proximaConsultaEm: null,
      });
      // The rejeitada keeps its bytes for the fix-and-resend branch (#128).
      expect(typeof r.doc.xml_assinado).toBe('string');
      expect(r.merges).toHaveLength(1);
      expectGravacaoGuardada(r);
      expectSemConsultaSemTarefa(r.enfileirados);
    },
  );

  it('a #396 crash-window NF-e (STORED bytes) refused lote-level 225 stays an anchor — a re-emit waits its pacing (#1675), then retransmits the SAME bytes, never regenerates', async () => {
    const r = await emitir(
      retEnviSemRecibo('225', 'Rejeicao: Falha no Schema XML do lote de NFe'),
      seedAncora,
    );

    expect(vi.mocked(autorizarLote).mock.calls[0]![1].NFe).toEqual([STORED_XML]);
    expect(r.result).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '225',
      nRec: null,
      reused: false,
    });
    expect(r.doc).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '225',
      nRec: null,
      chave: CHAVE,
      xml_assinado: STORED_XML,
    });
    expectGravacaoGuardada(r);
    expectSemConsultaSemTarefa(r.enfileirados);

    // #1675 — the anchor is paced (`proximaConsultaEm`), and an operator
    // re-emit inside that pacing is answered with the anchor, no SEFAZ call.
    vi.mocked(autorizarLote).mockResolvedValue(RET_ENVI_103);
    const cedo = await emitirPedido(r.fs, fakeRuntime(), 'PED-1');
    expect(cedo).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '225',
      reused: true,
    });
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(1);

    // Once due, the re-emit retransmits the bytes an earlier send may already
    // have had authorized — no regenerate, no re-sign.
    (r.docs[NFE] as Record<string, unknown>).proximaConsultaEm = nowMicros() - 60_000_000;
    const again = await emitirPedido(r.fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(signNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(autorizarLote).mock.calls[1]![1].NFe).toEqual([STORED_XML]);
    expect(again).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      nRec: '351000000000123',
      chave: CHAVE,
    });
  });

  it('a crash-window NF-e refused lote-level 656 stays an anchor whose sweep consult waits the consumo-indevido window', async () => {
    const r = await emitir(retEnviSemRecibo('656', 'Rejeicao: Consumo Indevido'), seedAncora);

    expect(r.result).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '656',
      nRec: null,
    });
    expect(r.doc).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '656',
      xml_assinado: STORED_XML,
    });
    // The sweep's gate only — the emit path never reads it.
    expect(r.doc.proximaConsultaEm as number).toBeGreaterThanOrEqual(
      (r.before + CONSUMO_INDEVIDO_ESPERA_MS) * 1000,
    );
    expect(r.doc.proximaConsultaEm as number).toBeLessThanOrEqual(
      (r.after + CONSUMO_INDEVIDO_ESPERA_MS) * 1000,
    );
    expectSemConsultaSemTarefa(r.enfileirados);
  });

  it.each([
    { cStat: '100', xMotivo: 'Autorizado o uso da NF-e' },
    { cStat: '101', xMotivo: 'Cancelamento de NF-e homologado' },
    { cStat: '102', xMotivo: 'Inutilizacao de numero homologado' },
  ])(
    'a per-NF-e verdict $cStat at LOTE level, with no protNFe, leaves the NF-e enviando — never a final estado without a protocol',
    async ({ cStat, xMotivo }) => {
      const r = await emitir(retEnviSemRecibo(cStat, xMotivo));

      expect(r.result).toMatchObject({ estado: ESTADO_NFE.enviando, cStat, nRec: null });
      expect(r.doc).toMatchObject({ estado: ESTADO_NFE.enviando, cStat, proximaConsultaEm: null });
      expect(typeof r.doc.xml_assinado).toBe('string');
      expect(r.writes.some((w) => w.path === NFE && typeof w.data.xml_nfe_proc === 'string')).toBe(
        false,
      );
      expectGravacaoGuardada(r);
      expectSemConsultaSemTarefa(r.enfileirados);
    },
  );

  it('a protNFe whose chNFe differs from ours in the LAST digit is never applied — the NF-e stays enviando, no proc, one warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const r = await emitir(
        retEnviSemRecibo('104', 'Lote processado', {
          protNFe: protNFe('100', 'Autorizado o uso da NF-e', CHAVE_VIZINHA),
        }),
      );

      expect(r.result).toMatchObject({
        estado: ESTADO_NFE.enviando,
        cStat: '104',
        chave: CHAVE,
        nRec: null,
      });
      expect(r.doc).toMatchObject({ estado: ESTADO_NFE.enviando, cStat: '104' });
      expect(r.writes.some((w) => w.path === NFE && typeof w.data.xml_nfe_proc === 'string')).toBe(
        false,
      );
      expect(typeof r.doc.xml_assinado).toBe('string');
      expect(warn.mock.calls.filter((c) => String(c[0]).includes(CHAVE_VIZINHA))).toHaveLength(1);
      expectSemConsultaSemTarefa(r.enfileirados);
    } finally {
      warn.mockRestore();
    }
  });

  it('a doc a NEWER lote re-stamped during the send is not written — the result is the live doc, reused', async () => {
    const events: string[] = [];
    const { fs, docs, writes } = fakeFirestore({ events });
    let marca = -1;
    let restampado: Record<string, unknown> | null = null;
    vi.mocked(autorizarLote).mockImplementation(async () => {
      // A concurrent re-emit retransmitted this crash-window-looking doc in
      // ANOTHER lote while this one was in flight — and that one got a receipt.
      restampado = {
        ...docs[NFE],
        idLote: '999',
        estado: ESTADO_NFE.aguardandoResposta,
        cStat: '103',
        xMotivo: 'Lote recebido com sucesso',
        nRec: 'OUTRO',
      };
      docs[NFE] = restampado;
      marca = writes.length;
      return retEnviSemRecibo('108', PARALISADO);
    });
    const { scheduler, enfileirados } = schedulerGravador();

    const result = await emitirPedido(fs, fakeRuntime(), 'PED-1', scheduler);

    expect(marca).toBeGreaterThanOrEqual(0);
    expect(writes.slice(marca).some((w) => w.path === NFE)).toBe(false);
    expect(docs[NFE]).toBe(restampado);
    expect(result).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '103',
      nRec: 'OUTRO',
      chave: CHAVE,
      reused: true,
    });
    expectSemConsultaSemTarefa(enfileirados);
  });

  it('a lote-level 106 is an anchor for the sweep — no inline consSit', async () => {
    vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_100);

    const r = await emitir(retEnviSemRecibo('106', 'Lote nao localizado'));

    expect(r.result).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '106',
      nRec: null,
    });
    expect(r.doc).toMatchObject({
      estado: ESTADO_NFE.aguardandoResposta,
      cStat: '106',
      nRec: null,
    });
    expect(typeof r.doc.proximaConsultaEm).toBe('number');
    expectGravacaoGuardada(r);
    expectSemConsultaSemTarefa(r.enfileirados);
  });

  describe('a lote-level duplicidade keeps its inline consult, read through the recovery table', () => {
    it('635 + consSit 217 (não consta): still queued at SEFAZ — an anchor, never rejeitada', async () => {
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

      const r = await emitir(
        retEnviSemRecibo(
          '635',
          'Rejeicao: NF-e com mesmo numero e serie ja transmitida e aguardando processamento',
        ),
      );

      expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledTimes(1);
      expect(r.result).toMatchObject({
        estado: ESTADO_NFE.aguardandoResposta,
        cStat: '635',
        nRec: null,
        reused: false,
      });
      expect(r.result.xMotivo).toContain('consulta por chave: cStat 217');
      expect(r.doc).toMatchObject({
        estado: ESTADO_NFE.aguardandoResposta,
        cStat: '635',
        retries: 0,
        nRec: null,
      });
      expect(typeof r.doc.xml_assinado).toBe('string');
      expect(typeof r.doc.proximaConsultaEm).toBe('number');
      expectGravacaoGuardada(r);
      expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
      expect(r.enfileirados).toEqual([]);
    });

    it.each([
      { lote: '204', xMotivoLote: 'Rejeicao: Duplicidade de NF-e', sitCStat: '108' },
      { lote: '635', xMotivoLote: 'Rejeicao: NF-e aguardando processamento', sitCStat: '109' },
    ])(
      'lote-level $lote + consSit $sitCStat (service unavailable): nothing learned — an anchor, never enviando with the consSit cStat',
      async ({ lote, xMotivoLote, sitCStat }) => {
        vi.mocked(consultarSituacaoNFe).mockResolvedValue({
          ...RET_SIT_217,
          cStat: sitCStat,
          xMotivo: PARALISADO,
        } as never);

        const r = await emitir(retEnviSemRecibo(lote, xMotivoLote));

        expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledTimes(1);
        expect(r.result).toMatchObject({
          estado: ESTADO_NFE.aguardandoResposta,
          cStat: lote,
          nRec: null,
          reused: false,
        });
        expect(r.result.xMotivo).toContain(`consulta por chave: cStat ${sitCStat}`);
        expect(r.doc).toMatchObject({
          estado: ESTADO_NFE.aguardandoResposta,
          cStat: lote,
          retries: 0,
          nRec: null,
        });
        expect(typeof r.doc.xml_assinado).toBe('string');
        expect(
          r.writes.some((w) => w.path === NFE && typeof w.data.xml_nfe_proc === 'string'),
        ).toBe(false);
        expectGravacaoGuardada(r);
        expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
        expect(r.enfileirados).toEqual([]);
      },
    );

    it('the anchor is guarded on the lote too — a doc re-stamped during the consSit is not written', async () => {
      const events: string[] = [];
      const { fs, docs, writes } = fakeFirestore({ events });
      vi.mocked(autorizarLote).mockResolvedValue(
        retEnviSemRecibo('635', 'Rejeicao: NF-e aguardando processamento'),
      );
      let marca = -1;
      vi.mocked(consultarSituacaoNFe).mockImplementation(async () => {
        docs[NFE] = { ...docs[NFE], idLote: '999' };
        marca = writes.length;
        return RET_SIT_217 as never;
      });

      const result = await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(marca).toBeGreaterThanOrEqual(0);
      expect(writes.slice(marca).some((w) => w.path === NFE)).toBe(false);
      expect(result).toMatchObject({ estado: ESTADO_NFE.enviando, reused: true });
    });

    it('our protNFe 204 (no [nRec:] marker) inside a 104 + consSit 217 → a BLOCKING terminal error 104, never rejeitada', async () => {
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

      const r = await emitir(
        retEnviSemRecibo('104', 'Lote processado', {
          protNFe: protNFe('204', 'Rejeicao: Duplicidade de NF-e'),
        }),
      );

      expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledTimes(1);
      expect(r.result).toMatchObject({ estado: ESTADO_NFE.error, cStat: '104', nRec: null });
      expect(r.result.xMotivo).toMatch(/^cStat 204: Rejeicao: Duplicidade de NF-e \| /);
      expect(r.result.xMotivo).toContain('consulta por chave: cStat 217');
      expect(r.result.xMotivo).toContain('verificar manualmente');
      // Blocking: a re-emit stops at isBloqueada instead of regenerating over
      // a número SEFAZ may hold under another chave.
      expect(isBloqueada(r.result.cStat)).toBe(true);
      expect(r.doc).toMatchObject({ estado: ESTADO_NFE.error, cStat: '104' });
      expect(typeof r.doc.xml_assinado).toBe('string');
      expectGravacaoGuardada(r);
      expect(r.enfileirados).toEqual([]);
    });

    it('a lote-level 204 (no marker) + consSit 217 → a BLOCKING terminal error 103', async () => {
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

      const r = await emitir(retEnviSemRecibo('204', 'Rejeicao: Duplicidade de NF-e'));

      expect(r.result).toMatchObject({ estado: ESTADO_NFE.error, cStat: '103', nRec: null });
      expect(r.result.xMotivo).toMatch(/^cStat 204: /);
      expect(isBloqueada(r.result.cStat)).toBe(true);
      expect(r.doc).toMatchObject({ estado: ESTADO_NFE.error, cStat: '103' });
      expectGravacaoGuardada(r);
    });

    it('a lote-level 205 + consSit 110 (denegada) → a BLOCKING terminal error, never rejeitada', async () => {
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(retSitComProt('110', 'Uso Denegado'));

      const r = await emitir(retEnviSemRecibo('205', 'Rejeicao: NF-e esta denegada'));

      expect(r.result).toMatchObject({ estado: ESTADO_NFE.error, cStat: '103' });
      expect(r.result.xMotivo).toContain('consulta por chave: cStat 110');
      expect(r.doc).toMatchObject({ estado: ESTADO_NFE.error, cStat: '103' });
      expectGravacaoGuardada(r);
    });

    it('a consSit whose protNFe names ANOTHER chave is never applied as ours — a BLOCKING terminal', async () => {
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(
        retSitComProt('100', 'Autorizado o uso da NF-e', CHAVE_VIZINHA),
      );

      const r = await emitir(retEnviSemRecibo('204', 'Rejeicao: Duplicidade de NF-e'));

      expect(r.result).toMatchObject({ estado: ESTADO_NFE.error, cStat: '103' });
      expect(r.result.xMotivo).toContain(CHAVE_VIZINHA);
      expect(r.writes.some((w) => w.path === NFE && typeof w.data.xml_nfe_proc === 'string')).toBe(
        false,
      );
      expectGravacaoGuardada(r);
    });
  });

  // ⚠️ #1675 deliberately moved ONE thing in these pins: the merge is no longer
  // the plain persist but the lote-guarded one (owned by the run's idLote, in
  // its own transaction). Its key set — what is written — is unchanged.
  describe('pins — what §1 must leave untouched', () => {
    it('103 + infRec (degraded async): aguardandoResposta + receipt, ONE enqueue, today’s key set — owned by the lote (#1675)', async () => {
      const r = await emitir(RET_ENVI_103 as never);

      expect(r.result).toMatchObject({
        estado: ESTADO_NFE.aguardandoResposta,
        cStat: '103',
        nRec: '351000000000123',
        reused: false,
      });
      expect(r.enfileirados).toHaveLength(1);
      expect(r.enfileirados[0]).toMatchObject({
        filialId: 'F-1',
        nRec: '351000000000123',
        attempt: 0,
      });
      expect(r.merges).toHaveLength(1);
      expect(Object.keys(r.merges[0]!.data).sort()).toEqual([
        'cStat',
        'estado',
        'nRec',
        'proximaConsultaEm',
        'retries',
        'ultima_modificacao',
        'xMotivo',
      ]);
      expectGravacaoGuardada(r);
      expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    });

    it('104 + our protNFe 100: aprovada + proc in ONE merge with today’s key set — owned by the lote (#1675)', async () => {
      const r = await emitir(RET_ENVI_100_SYNC as never);

      expect(r.result).toMatchObject({ estado: ESTADO_NFE.aprovada, cStat: '100', reused: false });
      expect(r.merges).toHaveLength(1);
      expect(Object.keys(r.merges[0]!.data).sort()).toEqual([
        'cStat',
        // #1743 — derived from the proc in the same merge (its protocol's dhRecbto).
        'data_autorizacao',
        'estado',
        'proximaConsultaEm',
        'retries',
        'ultima_modificacao',
        'xMotivo',
        'xml_assinado',
        'xml_nfe_proc',
      ]);
      expectGravacaoGuardada(r);
      expectSemConsultaSemTarefa(r.enfileirados);
    });
  });
});

// ---------------------------------------------------------------------------
// #1675 — an overlapping emit can neither retransmit over a live run nor
// overwrite its outcome. The fake's `runTransaction` has no OCC, so a re-entry
// from inside the SOAP mock IS the interleaving: the outer claim has committed
// before `autorizarLote` runs. The concurrent-claim race itself is
// `envio-em-curso.occ.test.ts`.
// ---------------------------------------------------------------------------

describe('overlapping emits (#1675) — one live run per nfev4 doc', () => {
  const NFE = 'pedidos/PED-1/nfev4/s1';
  const ARMAZENADO = `<NFe xmlns="${NFE_NS}"><infNFe>…ARMAZENADO…</infNFe></NFe>`;

  /** A persist-before-send anchor whose send never answered (a #396 crash window, unless reserved). */
  function ancora(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      numeracao: 12,
      serie: 1,
      tpEmis: 1,
      estado: ESTADO_NFE.enviando,
      chave: CHAVE,
      xml_assinado: ARMAZENADO,
      idLote: '7',
      nRec: null,
      retries: 0,
      cStat: null,
      xMotivo: null,
      ...over,
    };
  }

  /** Our sync reply with a protNFe REJECTION for our chave — a final verdict, not a disposition. */
  const RET_225_NOSSO = {
    ...RET_ENVI_100_SYNC,
    protNFe: {
      ...RET_ENVI_100_SYNC.protNFe,
      infProt: {
        ...RET_ENVI_100_SYNC.protNFe.infProt,
        cStat: '225',
        xMotivo: 'Rejeicao: Falha no Schema XML da NFe',
      },
    },
  } as const;

  it('a second emit while the first is mid-SOAP answers the in-flight doc — ONE autorizarLote, idLote advanced once', async () => {
    const { fs, docs } = fakeFirestore({ events: [] });
    let segundo: Awaited<ReturnType<typeof emitirPedido>> | undefined;
    vi.mocked(autorizarLote).mockImplementationOnce(async () => {
      segundo = await emitirPedido(fs, fakeRuntime(), 'PED-1');
      return RET_ENVI_100_SYNC;
    });

    const primeiro = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(1);
    expect(segundo).toMatchObject({ estado: ESTADO_NFE.enviando, chave: CHAVE, reused: true });
    expect(primeiro).toMatchObject({ estado: ESTADO_NFE.aprovada, reused: false });
    expect((docs['filiais/F-1/nfeconfig/default'] as { idLote: number }).idLote).toBe(1);
  });

  it('the claim stamps the send reservation — µs, ENVIO_EM_CURSO_MS ahead — and the run’s own outcome releases it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-07T12:00:00.000Z'));
    try {
      const { fs, docs } = fakeFirestore({ events: [] });
      let durante: unknown;
      vi.mocked(autorizarLote).mockImplementationOnce(async () => {
        durante = docs[NFE]!.proximaConsultaEm;
        return RET_ENVI_100_SYNC;
      });

      await emitirPedido(fs, fakeRuntime(), 'PED-1');

      expect(durante).toBe(Date.parse('2026-10-07T12:00:00.000Z') * 1000 + 360_000_000);
      expect(durante as number).toBeGreaterThan(1e15);
      expect(docs[NFE]!.proximaConsultaEm).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a crash-window anchor under a LIVE reservation is answered as is — no SOAP, no write at all', async () => {
    const { fs, docs, writes } = fakeFirestore({ events: [] });
    docs[NFE] = ancora({ proximaConsultaEm: nowMicros() + 60_000_000 });

    const r = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(r).toMatchObject({ estado: ESTADO_NFE.enviando, chave: CHAVE, reused: true });
    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it('near-miss: under an EXPIRED µs reservation the anchor is a crash window again — its STORED bytes are retransmitted', async () => {
    const { fs, docs } = fakeFirestore({ events: [] });
    docs[NFE] = ancora({ proximaConsultaEm: nowMicros() - 60_000_000 });
    vi.mocked(autorizarLote).mockResolvedValueOnce(RET_ENVI_103);

    const r = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(autorizarLote).mock.calls[0]![1].NFe).toEqual([ARMAZENADO]);
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(r).toMatchObject({ estado: ESTADO_NFE.aguardandoResposta, reused: false });
  });

  /**
   * Run 1 retransmits an anchor and outlives its reservation; run 2 claims the
   * doc and is mid-SOAP (held open) when run 1's late reply arrives.
   */
  async function sobreposicao(respostaDaPrimeira: unknown) {
    const { fs, docs } = fakeFirestore({ events: [] });
    docs[NFE] = ancora({ proximaConsultaEm: null });
    const { scheduler, enfileirados } = schedulerGravador();
    let soltarSegunda!: (v: unknown) => void;
    let segundaNoSoap!: () => void;
    const segundaChegou = new Promise<void>((resolve) => {
      segundaNoSoap = resolve;
    });
    let segunda!: Promise<Awaited<ReturnType<typeof emitirPedido>>>;
    let vivo: Record<string, unknown> | undefined;
    vi.mocked(autorizarLote)
      .mockImplementationOnce(async () => {
        docs[NFE]!.proximaConsultaEm = nowMicros() - 1;
        segunda = emitirPedido(fs, fakeRuntime(), 'PED-1', scheduler);
        await segundaChegou;
        vivo = { ...docs[NFE]! };
        return respostaDaPrimeira as never;
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            soltarSegunda = resolve;
            segundaNoSoap();
          }) as never,
      );

    const primeira = await emitirPedido(fs, fakeRuntime(), 'PED-1', scheduler);
    return { docs, primeira, vivo: vivo!, enfileirados, soltarSegunda, segunda: () => segunda };
  }

  it('a run superseded mid-SOAP never overwrites the newer claim — its late 225 is refused, the live doc reported', async () => {
    const r = await sobreposicao(RET_225_NOSSO);

    // Run 2's claim is live: its idLote, its reservation, still enviando.
    expect(r.vivo).toMatchObject({ estado: ESTADO_NFE.enviando, idLote: '2', nRec: null });
    expect(r.vivo.proximaConsultaEm as number).toBeGreaterThan(nowMicros());
    // Run 1 reports that live doc and wrote NOTHING over it.
    expect(r.primeira).toMatchObject({ estado: ESTADO_NFE.enviando, chave: CHAVE, reused: true });
    expect(r.docs[NFE]).toEqual(r.vivo);

    // Run 2's own outcome then lands, owned by its idLote.
    r.soltarSegunda(RET_ENVI_100_SYNC);
    expect(await r.segunda()).toMatchObject({ estado: ESTADO_NFE.aprovada, reused: false });
    expect(r.docs[NFE]).toMatchObject({ estado: ESTADO_NFE.aprovada, xml_assinado: null });
  });

  it('a superseded degraded-async 103 is refused too — its receipt is not written and NOTHING is enqueued', async () => {
    const r = await sobreposicao(RET_ENVI_103);

    expect(r.primeira).toMatchObject({ estado: ESTADO_NFE.enviando, reused: true });
    expect(r.docs[NFE]).toEqual(r.vivo);
    expect(r.docs[NFE]!.nRec).toBeNull();
    expect(r.enfileirados).toEqual([]);

    r.soltarSegunda(RET_ENVI_100_SYNC);
    await r.segunda();
  });
});

// ---------------------------------------------------------------------------
// A send SEFAZ never answers (2026-12-13, the first production NF-e after the
// cutover): SEFAZ-SP was down, `autorizarLote` timed out after 60 s, and the
// NF-e sat "Enviando" with no trace anywhere. Lucas's rule: save the error, do
// NOT retry; the operator re-sends later, and that re-send recovers it.
// ---------------------------------------------------------------------------

describe('a send SEFAZ never answers — saved, never retried', () => {
  const NFE = 'pedidos/PED-1/nfev4/s1';
  const ARMAZENADO = `<NFe xmlns="${NFE_NS}"><infNFe>…ARMAZENADO…</infNFe></NFe>`;
  const MARCA = `${MENSAGEM_ENVIO_SEM_RESPOSTA} Detalhe: tempo esgotado`;

  /** What the transport throws on a 60 s timeout — with a raw body that must never leak. */
  function tempoEsgotado(): NFeTransportError {
    return new NFeTransportError(
      'SOAP request to https://sefaz.example/ws/NFeAutorizacao4.asmx failed: ' +
        'ECONNABORTED — timeout of 60000ms exceeded',
      0,
      '<soap:Envelope>corpo-bruto-da-sefaz</soap:Envelope>',
    );
  }

  /** The persist-before-send anchor of a send that got no answer, already marked. */
  function ancoraMarcada(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      numeracao: 12,
      serie: 1,
      tpEmis: 1,
      filialId: 'F-1',
      estado: ESTADO_NFE.enviando,
      chave: CHAVE,
      xml_assinado: ARMAZENADO,
      idLote: '7',
      nRec: null,
      retries: 0,
      cStat: null,
      xMotivo: null,
      error: MARCA,
      ...over,
    };
  }

  function linhasDeErro(
    writes: ReadonlyArray<{ path: string; data: Record<string, unknown> }>,
  ): Array<{ path: string; data: Record<string, unknown> }> {
    return writes.filter(
      (w) =>
        w.path.startsWith('filiais/F-1/enviNfe/') && w.data.estado === ESTADO_ENVI_NFE_MSG.error,
    );
  }

  it('a fresh emit whose send times out: ONE send, the anchor kept and marked, its reservation released, one audit row, nothing enqueued', async () => {
    const { fs, docs, writes } = fakeFirestore({ events: [] });
    const janelas = janelasDeTransacao(fs, writes);
    const { scheduler, enfileirados } = schedulerGravador();
    vi.mocked(autorizarLote).mockRejectedValueOnce(tempoEsgotado());

    const erro = await emitirPedido(fs, fakeRuntime(), 'PED-1', scheduler).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(NFeEnvioSemRespostaError);
    expect((erro as NFeEnvioSemRespostaError).message).toBe(MENSAGEM_ENVIO_SEM_RESPOSTA);
    expect((erro as NFeEnvioSemRespostaError).cause).toBeInstanceOf(NFeTransportError);
    // Nothing retried, nothing consulted, nothing enqueued.
    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(consultarSituacaoNFe)).not.toHaveBeenCalled();
    expect(vi.mocked(consultarLote)).not.toHaveBeenCalled();
    expect(enfileirados).toEqual([]);

    // The anchor is intact — the re-send retransmits exactly these bytes.
    const doc = docs[NFE]!;
    expect(doc).toMatchObject({
      estado: ESTADO_NFE.enviando,
      chave: CHAVE,
      nRec: null,
      cStat: null,
      xMotivo: null,
    });
    expect(typeof doc.xml_assinado).toBe('string');
    expect(doc.error).toContain(MENSAGEM_ENVIO_SEM_RESPOSTA);
    expect(doc.error).toContain('timeout of 60000ms exceeded');
    expect(doc.error).not.toContain('corpo-bruto');
    expect(envioSemResposta(doc as never)).toBe(true);
    // The send reservation is released: this run's SOAP call is over, so an
    // operator re-send must not be held (2026-12-14, lote 26698).
    expect(doc.proximaConsultaEm).toBeNull();
    // The mark is a guarded (transactional) write.
    const marca = writes.findIndex((w) => w.path === NFE && typeof w.data.error === 'string');
    expect(marca).toBeGreaterThanOrEqual(0);
    expect(dentroDeTransacao(janelas, marca)).toBe(true);

    // The comunicações screen and "Verificar novamente" now see the send.
    const linhas = linhasDeErro(writes);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.data).toMatchObject({
      targetsChnfe: [CHAVE],
      idLote: 1,
      indSinc: '1',
      nRec: null,
      cStat: null,
      xMotivo: null,
      xml_retorno: null,
      tpEmis: 1,
    });
    expect(linhas[0]!.data.xml_enviado).toBe(doc.xml_assinado);
    expect(linhas[0]!.data.error).toMatch(/^NFeTransportError: .*timeout of 60000ms exceeded$/);
    expect(JSON.stringify(linhas[0]!.data)).not.toContain('corpo-bruto');
  });

  it('near-miss: a doc another emit claimed during the SOAP call is NOT marked — the audit row and the error stay', async () => {
    const { fs, docs, writes } = fakeFirestore({ events: [] });
    vi.mocked(autorizarLote).mockImplementationOnce(async () => {
      docs[NFE] = { ...docs[NFE]!, idLote: '99' };
      throw tempoEsgotado();
    });

    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeEnvioSemRespostaError,
    );

    expect(docs[NFE]).toMatchObject({ idLote: '99', error: null });
    expect(linhasDeErro(writes)).toHaveLength(1);
  });

  it('near-miss: a failure that is not the transport (a bug) is rethrown as it came — no mark, no audit row', async () => {
    const { fs, docs, writes } = fakeFirestore({ events: [] });
    const bug = new TypeError("Cannot read properties of undefined (reading 'cStat')");
    vi.mocked(autorizarLote).mockRejectedValueOnce(bug);

    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBe(bug);

    expect(docs[NFE]!.error).toBeNull();
    expect(linhasDeErro(writes)).toEqual([]);
  });

  it('regression (lote 26698): a re-send RIGHT AFTER a timeout reaches SEFAZ with the STORED bytes — it is not swallowed as "send in progress"', async () => {
    const { fs, docs } = fakeFirestore({ events: [] });
    vi.mocked(autorizarLote).mockRejectedValueOnce(tempoEsgotado());
    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeEnvioSemRespostaError,
    );
    const enviado = vi.mocked(autorizarLote).mock.calls[0]![1].NFe;
    const assinado = docs[NFE]!.xml_assinado;
    vi.mocked(generateNFe).mockClear();
    vi.mocked(autorizarLote).mockResolvedValueOnce(RET_ENVI_103);

    // No clock advance: the operator clicks "Emitir NF-e" at once.
    const r = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(autorizarLote).mock.calls[1]![1].NFe).toEqual(enviado);
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(docs[NFE]!.xml_assinado).toBe(assinado);
    expect(r).toMatchObject({ estado: ESTADO_NFE.aguardandoResposta, reused: false });
    expect(envioSemResposta(docs[NFE] as never)).toBe(false);
  });

  it('the operator re-sends once the reservation expired: the STORED bytes go out and the mark is cleared', async () => {
    const { fs, docs } = fakeFirestore({ events: [] });
    docs[NFE] = ancoraMarcada({ proximaConsultaEm: nowMicros() - 60_000_000 });
    vi.mocked(autorizarLote).mockResolvedValueOnce(RET_ENVI_103);

    const r = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(autorizarLote).mock.calls[0]![1].NFe).toEqual([ARMAZENADO]);
    expect(vi.mocked(generateNFe)).not.toHaveBeenCalled();
    expect(r).toMatchObject({ estado: ESTADO_NFE.aguardandoResposta, reused: false });
    expect(docs[NFE]!.error).toBeNull();
    expect(envioSemResposta(docs[NFE] as never)).toBe(false);
  });

  it('near-miss: a re-send while the reservation is still live sends nothing and keeps the mark', async () => {
    const { fs, docs } = fakeFirestore({ events: [] });
    docs[NFE] = ancoraMarcada({ proximaConsultaEm: nowMicros() + 60_000_000 });

    const r = await emitirPedido(fs, fakeRuntime(), 'PED-1');

    expect(vi.mocked(autorizarLote)).not.toHaveBeenCalled();
    expect(r).toMatchObject({ estado: ESTADO_NFE.enviando, reused: true });
    expect(docs[NFE]!.error).toBe(MARCA);
  });

  it('a re-send SEFAZ again leaves unanswered is marked again under its own lote', async () => {
    const { fs, docs } = fakeFirestore({ events: [] });
    docs[NFE] = ancoraMarcada({ proximaConsultaEm: nowMicros() - 60_000_000 });
    vi.mocked(autorizarLote).mockRejectedValueOnce(tempoEsgotado());

    await expect(emitirPedido(fs, fakeRuntime(), 'PED-1')).rejects.toBeInstanceOf(
      NFeEnvioSemRespostaError,
    );

    expect(vi.mocked(autorizarLote).mock.calls[0]![1].NFe).toEqual([ARMAZENADO]);
    expect(docs[NFE]).toMatchObject({ estado: ESTADO_NFE.enviando, xml_assinado: ARMAZENADO });
    expect(docs[NFE]!.idLote).not.toBe('7');
    expect(envioSemResposta(docs[NFE] as never)).toBe(true);
  });

  describe('"Verificar novamente" (consultarPedido → consultarChavePersistida)', () => {
    it('a 217 for a marked NF-e writes NOTHING to it — it stays in flight with its mark, never rejeitada', async () => {
      const { fs, docs, writes } = fakeFirestore({ events: [] });
      docs[NFE] = ancoraMarcada({ proximaConsultaEm: null });
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

      const r = await consultarPedido(fs, fakeRuntime(), 'PED-1');

      expect(vi.mocked(consultarSituacaoNFe)).toHaveBeenCalledTimes(1);
      expect(writes.filter((w) => w.path === NFE)).toEqual([]);
      expect(docs[NFE]).toMatchObject({ estado: ESTADO_NFE.enviando, error: MARCA });
      expect(r).toMatchObject({ estado: ESTADO_NFE.enviando, cStat: '217' });
      expect(r.xMotivo).toContain('Emitir NF-e');
    });

    it('near-miss: the same 217 for an UNMARKED anchor still writes rejeitada, as before', async () => {
      const { fs, docs } = fakeFirestore({ events: [] });
      docs[NFE] = ancoraMarcada({ proximaConsultaEm: null, error: null });
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_217);

      const r = await consultarPedido(fs, fakeRuntime(), 'PED-1');

      expect(r).toMatchObject({ estado: ESTADO_NFE.rejeitada, cStat: '217' });
      expect(docs[NFE]!.estado).toBe(ESTADO_NFE.rejeitada);
    });

    it('a marked NF-e SEFAZ did authorize becomes aprovada and sheds the mark in the same write', async () => {
      const { fs, docs } = fakeFirestore({ events: [] });
      docs[NFE] = ancoraMarcada({ proximaConsultaEm: null });
      vi.mocked(consultarSituacaoNFe).mockResolvedValue(RET_SIT_100);

      const r = await consultarPedido(fs, fakeRuntime(), 'PED-1');

      expect(r.estado).toBe(ESTADO_NFE.aprovada);
      expect(docs[NFE]).toMatchObject({ estado: ESTADO_NFE.aprovada, error: null });
    });
  });
});

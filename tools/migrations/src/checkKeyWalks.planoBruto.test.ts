import { PassThrough } from 'node:stream';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * The lost-plan bug of `scripts/check-key-walks.mjs`, reproduced OFFLINE against
 * the installed SDK: the real `Pipeline.execute` → `ExecutionUtil._stream` →
 * `_getResponse` run unchanged; only the transport (`requestStream`) and
 * `initializeIfNeeded` are stubbed on one instance, so nothing leaves the process.
 * The messages are shaped as the API sends them (google/firestore/v1
 * ExecutePipelineResponse): stats on the LAST message, and on a row-less one when
 * the query returns nothing.
 *
 * The `canary:` assertions pin the SDK's CURRENT behaviour (9.4.1). If one fails
 * after an SDK bump, the SDK may have fixed the drop — re-read the probe header and
 * decide whether the raw-stream tap is still needed.
 */

interface Escuta {
  reiniciar(): void;
  plano(): string | null;
  chamadas(): number;
}
interface Modulo {
  escutarPlanoBruto(db: object): Escuta | null;
  textoDoPlanoBruto(dados: unknown): string | null;
}
const mod = (await import(
  new URL('../scripts/check-key-walks.mjs', import.meta.url).href
)) as Modulo;

const PROJETO = 'demo-plano-bruto';
const app = initializeApp({ projectId: PROJETO }, 'check-key-walks-plano-bruto');
afterAll(() => deleteApp(app));
const db = getFirestore(app, 'default');

type Transporte = (metodo: string, ...resto: unknown[]) => Promise<PassThrough>;
/** The two private members the SDK's `_stream` calls on the instance. */
const interno = db as unknown as {
  requestStream: Transporte;
  initializeIfNeeded: (tag: string) => Promise<void>;
};
interno.initializeIfNeeded = () => Promise.resolve();

/** A `StringValue` wrapped in an `Any`, as the backend encodes text explain stats. */
function dadosDoPlano(texto: string): { type_url: string; value: Buffer } {
  const utf8 = Buffer.from(texto, 'utf8');
  const varint: number[] = [];
  for (let n = utf8.length; ; n >>>= 7) {
    if (n < 0x80) {
      varint.push(n);
      break;
    }
    varint.push((n & 0x7f) | 0x80);
  }
  return {
    type_url: 'type.googleapis.com/google.protobuf.StringValue',
    value: Buffer.concat([Buffer.from([0x0a, ...varint]), utf8]),
  };
}

// Synthetic, > 127 bytes (a two-byte varint) and with the plan's own `•` (UTF-8).
const PLANO = `Execution:\n results returned: 2\nTree:\n• Limit\n  • TableAccess\n${'·'.repeat(120)}\n`;
const QUANDO = { seconds: 1_800_000_000, nanos: 0 };
const linha = (id: string): object => ({
  name: `projects/${PROJETO}/databases/default/documents/c/${id}`,
  fields: {},
});

/** A transport that answers ONE `executePipeline` with these messages, paused as the SDK's is. */
function transporte(mensagens: readonly object[]): Transporte {
  return (metodo) => {
    expect(metodo).toBe('executePipeline');
    const fluxo = new PassThrough({ objectMode: true });
    fluxo.pause();
    for (const m of mensagens) fluxo.write(m);
    fluxo.end();
    return Promise.resolve(fluxo);
  };
}

function executar() {
  return db
    .pipeline()
    .createFrom(db.collection('c').orderBy(FieldPath.documentId()).limit(2))
    .execute({ explainOptions: { mode: 'analyze', outputFormat: 'text' } });
}

const LINHAS_DEPOIS_STATS = [
  { results: [linha('a'), linha('b')], executionTime: QUANDO },
  { results: [], executionTime: QUANDO, explainStats: { data: dadosDoPlano(PLANO) } },
];
const ZERO_LINHAS = [
  { results: [], executionTime: QUANDO, explainStats: { data: dadosDoPlano(PLANO) } },
];
const TUDO_JUNTO = [
  {
    results: [linha('a'), linha('b')],
    executionTime: QUANDO,
    explainStats: { data: dadosDoPlano(PLANO) },
  },
];

describe('the SDK drops explainStats sent in a row-less message', () => {
  it('control: stats on the message that carries rows — the SDK decodes our encoding', async () => {
    interno.requestStream = transporte(TUDO_JUNTO);
    const snap = await executar();
    expect(snap.results).toHaveLength(2);
    expect(snap.explainStats?.text).toBe(PLANO);
  });
  it('rows first, stats in a trailing row-less message: every row, no plan (prodshopee, page of 300)', async () => {
    interno.requestStream = transporte(LINHAS_DEPOIS_STATS);
    const snap = await executar();
    expect(snap.results).toHaveLength(2);
    expect(snap.explainStats, 'canary: the SDK kept the plan — fixed upstream?').toBeUndefined();
  });
  it('a 0-row answer is one row-less message WITH stats: the plan is dropped, not absent', async () => {
    interno.requestStream = transporte(ZERO_LINHAS);
    const snap = await executar();
    expect(snap.results).toHaveLength(0);
    expect(snap.explainStats, 'canary: the SDK kept the plan — fixed upstream?').toBeUndefined();
  });
});

describe('escutarPlanoBruto recovers the plan from the raw stream', () => {
  it.each([
    ['rows, then stats alone', LINHAS_DEPOIS_STATS, 2],
    ['0 rows', ZERO_LINHAS, 0],
    ['rows and stats together', TUDO_JUNTO, 2],
  ] as const)('%s', async (_nome, mensagens, linhas) => {
    interno.requestStream = transporte(mensagens);
    const escuta = mod.escutarPlanoBruto(db);
    if (escuta === null) throw new Error('requestStream is stubbed, so the tap must install');
    escuta.reiniciar();
    const snap = await executar();
    expect(snap.results).toHaveLength(linhas);
    expect(escuta.chamadas()).toBe(1);
    expect(escuta.plano()).toBe(PLANO);
    escuta.reiniciar();
    expect(escuta.plano()).toBeNull();
    expect(escuta.chamadas()).toBe(0);
  });
  it('hands every other method its own stream, untouched and uncounted', async () => {
    const proprio = new PassThrough({ objectMode: true });
    interno.requestStream = () => Promise.resolve(proprio);
    const escuta = mod.escutarPlanoBruto(db);
    expect(await interno.requestStream('runQuery', false, {}, 'tag')).toBe(proprio);
    expect(escuta?.chamadas()).toBe(0);
  });
  it('forwards a stream error with its gRPC code, so the probe still reads it as a refusal', async () => {
    interno.requestStream = () => {
      const fluxo = new PassThrough({ objectMode: true });
      fluxo.pause();
      setImmediate(() =>
        fluxo.destroy(Object.assign(new Error('9 FAILED_PRECONDITION: probe'), { code: 9 })),
      );
      return Promise.resolve(fluxo);
    };
    mod.escutarPlanoBruto(db);
    await expect(executar()).rejects.toMatchObject({ code: 9 });
  }, 2_000);
  it('is null when the instance has no requestStream (the SDK moved its transport)', () => {
    expect(mod.escutarPlanoBruto({})).toBeNull();
  });
});

describe('textoDoPlanoBruto', () => {
  const tipo = 'type.googleapis.com/google.protobuf.StringValue';
  it('decodes a multi-byte length and UTF-8 text', () => {
    expect(mod.textoDoPlanoBruto(dadosDoPlano(PLANO))).toBe(PLANO);
  });
  it('accepts the camelCase typeUrl spelling too', () => {
    const { value } = dadosDoPlano('P');
    expect(mod.textoDoPlanoBruto({ typeUrl: tipo, value })).toBe('P');
  });
  it('the empty string is encoded as no bytes', () => {
    expect(mod.textoDoPlanoBruto({ type_url: tipo, value: new Uint8Array(0) })).toBe('');
  });
  it.each([
    [
      'another type',
      { type_url: 'type.googleapis.com/google.protobuf.Struct', value: dadosDoPlano('P').value },
    ],
    ['a plain array, not bytes', { type_url: tipo, value: [0x0a, 0x01, 0x50] }],
    ['not field 1', { type_url: tipo, value: Buffer.from([0x12, 0x01, 0x50]) }],
    ['a length longer than the bytes', { type_url: tipo, value: Buffer.from([0x0a, 0x05, 0x50]) }],
    ['bytes after the string', { type_url: tipo, value: Buffer.from([0x0a, 0x01, 0x50, 0x00]) }],
    ['an unterminated varint', { type_url: tipo, value: Buffer.from([0x0a, 0x80]) }],
    [
      'a varint past 5 bytes',
      { type_url: tipo, value: Buffer.from([0x0a, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01]) },
    ],
    ['nothing', null],
  ])('%s ⇒ null, never a guess', (_nome, dados) => {
    expect(mod.textoDoPlanoBruto(dados)).toBeNull();
  });
});

import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { produtoAmazonLinkCollection } from '@delfrance/data/admin/collections';
import {
  type DocNovoAmazon,
  FONTE_VALOR_FICHA_AMAZON,
  PAPEL_FICHA_AMAZON,
  docFamiliaAmazon,
  docRascunhoAmazon,
  fichaFamiliaAmazonSchema,
  fichaSkuAmazonSchema,
  produtoAmazon,
} from '@delfrance/schemas';

import type { TitularAmazon } from '../../lib/amazon/ancora/integracoesComProdutoAmazon';
import type { DocData } from '../../lib/amazon/testing/fakeDb';
import { espiarStdout } from '../../lib/amazon/testing/fixtures';

/**
 * The step-9b anchor trigger's WIRING. What the binding does (the readers it binds, the
 * remove-only prefix, the family read, the sentinels) is its own suite
 * (`lib/amazon/ancora/integracoesComProdutoAmazon.test.ts`), the readers' pairs are
 * `packages/schemas/src/produto/collection/amazonLink.test.ts`, and the real-Firestore positives
 * are `onProdutoAmazonLinkChanged.tasks.test.ts`. What is only testable HERE is what the trigger
 * decides BEFORE touching Firestore, which produtos it hands which writer and in what order, and
 * what it logs.
 *
 * ⚠️ The mock sits on the binding's IO only (the holder read and the three writers). The plan
 * (`planejarMudancaDeLinkAmazon`, over the schemas' two readers) and the parent grammar
 * (`raizDoTitularAmazon`) stay REAL: they are the trigger's free gate and its fan-out, and a stub
 * would make every zero-read assertion below pass whatever the trigger did.
 *
 * `getDb` hands out a handle that THROWS on any property access, in every case: the binding's IO
 * is mocked, so the trigger itself must never touch the handle, only pass it on (compared by
 * identity, never by a deep equality that would read it).
 *
 * The log goes through the REAL `LOGGER_STDOUT_AMAZON`, read off stdout, so the line asserted is
 * the line Cloud Logging would receive. Absences ("nothing happened") are pinned HERE and only
 * here: an emulator cannot prove that a function did nothing.
 */
const ancora = vi.hoisted(() => ({
  lerTitularAmazon: vi.fn<(db: Firestore, produtoId: string) => Promise<TitularAmazon | null>>(),
  adicionarContaAmazon:
    vi.fn<(db: Firestore, produtoId: string, conta: string) => Promise<boolean>>(),
  removerContaAmazonSeOrfa:
    vi.fn<(db: Firestore, produtoId: string, conta: string) => Promise<boolean>>(),
  removerContaDaRaizAmazonSeOrfa:
    vi.fn<(db: Firestore, produtoId: string, conta: string) => Promise<boolean>>(),
}));
vi.mock('../../lib/amazon/ancora/integracoesComProdutoAmazon', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../lib/amazon/ancora/integracoesComProdutoAmazon')>();
  return { ...real, ...ancora };
});

/** The `problemasAnuncio` arm: its own gate and reads are `lib/amazon/problemas`' suite. */
const problemas = vi.hoisted(() => ({ encerrarProblemaDoLinkAmazon: vi.fn() }));
vi.mock('../../lib/amazon/problemas/encerrarProblema', () => problemas);

/**
 * A handle that THROWS on any touch: a read slipped in anywhere fails the test even if it
 * bypassed the `getDb` call count.
 */
const DB_PROIBIDO = new Proxy(
  {},
  {
    get(_alvo, prop) {
      throw new Error(`teste: o gatilho tocou o handle do Firestore (${String(prop)})`);
    },
  },
) as Firestore;
const admin = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('./lib/admin', () => ({ getDb: admin.getDb }));

const { onProdutoAmazonLinkChanged } = await import('./onProdutoAmazonLinkChanged');

/* ---------------------------------- fixtures ------------------------------ */

const PRODUTO = 'produto-amz-titular';
const RAIZ = 'produto-amz-raiz';
const C1 = 'C1';
const C2 = 'C2';
const MENSAGEM = '[amazon] onProdutoAmazonLinkChanged';
/** Link values no log line may carry. */
const SKU = 'SKU-QUE-NUNCA-VAI-AO-LOG';
const NOME = 'Nome que nunca vai ao log';
const ASIN = ['B0', 'NUNCALOG'].join('');
/** The link id of most cases. */
const LINK = 'vinculo-amz-1';
/**
 * Link ids of every shape a `prodAmazon` doc may carry, built at run time: ASIN-shaped, 64 hex
 * digits, and a 20-character native id. The trigger reads none of them.
 */
const IDS_DE_VINCULO = [
  ['ASIN-shaped', ['B0', 'EXEMPLO1'].join('')],
  ['64 hex digits', '0a'.repeat(32)],
  ['a 20-character native id', 'Ab1Cd2'.repeat(4).slice(0, 20)],
] as const;

/** A counting link of conta {@link C1}: a conta ref and a seller SKU. */
function link(over: DocData = {}): DocData {
  return {
    contaAmazonOuterRef: `documents/integracao/${C1}`,
    name: NOME,
    sku: SKU,
    asin: null,
    marketplaceIds: [],
    productDataJson: null,
    submitStatus: null,
    listingStatus: null,
    issues: null,
    envioEstoqueAmazon: null,
    envioPrecoAmazon: null,
    ...over,
  };
}

/** A sku ficha and a family ficha (master plan step 11). Invented values. */
const FICHA_SKU = fichaSkuAmazonSchema.parse({
  papel: PAPEL_FICHA_AMAZON.sku,
  versao: 1,
  productType: 'TIPO_TESTE',
  valores: { item_name: { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado } },
});
const FICHA_FAMILIA = fichaFamiliaAmazonSchema.parse({
  papel: PAPEL_FICHA_AMAZON.familia,
  versao: 1,
  productType: 'TIPO_TESTE',
});

/** A draft and a family doc of conta {@link C1}, each built by its one builder: `sku: null`. */
const RASCUNHO = docRascunhoAmazon({ contaId: C1, nome: NOME, ficha: FICHA_SKU });
const FAMILIA = docFamiliaAmazon({ contaId: C1, nome: NOME, ficha: FICHA_FAMILIA });

/** Write-back shapes: opaque to the trigger, which reads neither field. */
const ENVIO_ESTOQUE = { via: 'patch', resultado: 'aceito', emMs: 1_700_000_000_000 };
const PRECO_INCERTO = { via: 'patch', resultado: 'incerto', emMs: 1_700_000_000_000 };
const PRECO_ACEITO = { ...PRECO_INCERTO, resultado: 'aceito', submissionId: 'sub-1' };

type Snap = { exists: boolean; data: () => DocData };
type Evento = {
  data: { before: Snap; after: Snap } | undefined;
  params: { produtoId: string; linkId: string };
  time: string;
};

function snap(data: DocData | null): Snap {
  return { exists: data != null, data: () => data ?? {} };
}

function disparar(evento: Evento): Promise<unknown> {
  return (onProdutoAmazonLinkChanged as unknown as { run(e: Evento): Promise<unknown> }).run(
    evento,
  );
}

function run(antes: DocData | null, depois: DocData | null, linkId: string = LINK) {
  return disparar({
    data: { before: snap(antes), after: snap(depois) },
    params: { produtoId: PRODUTO, linkId },
    time: '2026-11-30T12:00:00.000Z',
  });
}

function endpointOf(fn: unknown): Record<string, unknown> {
  return (fn as { __endpoint: Record<string, unknown> }).__endpoint;
}

let stdout: ReturnType<typeof espiarStdout>;

beforeEach(() => {
  vi.clearAllMocks();
  admin.getDb.mockImplementation(() => DB_PROIBIDO);
  // A ROOT holder by default: a document with no parent pointer.
  ancora.lerTitularAmazon.mockResolvedValue({ paiId: undefined });
  ancora.adicionarContaAmazon.mockResolvedValue(true);
  ancora.removerContaAmazonSeOrfa.mockResolvedValue(true);
  ancora.removerContaDaRaizAmazonSeOrfa.mockResolvedValue(true);
  stdout = espiarStdout();
});

afterEach(() => {
  stdout.restaurar();
});

/** Every JSON line the app's logger wrote to stdout, parsed. */
function linhas(): Record<string, unknown>[] {
  return stdout.linhas().map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** An IO mock's calls as `[same handle?, produtoId, conta?]`, never touching the handle. */
function chamadas(fn: { mock: { calls: unknown[][] } }): unknown[][] {
  return fn.mock.calls.map(([db, ...resto]) => [db === DB_PROIBIDO, ...resto]);
}

/** Every IO call of the binding, in invocation order, as `nome:produtoId[:conta]`. */
function ordem(): string[] {
  const todas: [number, string][] = [];
  for (const [nome, fn] of Object.entries(ancora)) {
    fn.mock.calls.forEach((args, i) => {
      const [, produtoId, conta] = args as [unknown, string, string | undefined];
      const rotulo = conta === undefined ? `${nome}:${produtoId}` : `${nome}:${produtoId}:${conta}`;
      todas.push([fn.mock.invocationCallOrder[i] ?? 0, rotulo]);
    });
  }
  return todas.sort((a, b) => a[0] - b[0]).map(([, rotulo]) => rotulo);
}

/** Nothing at all happened: no handle, no holder read, no write, no line. */
function esperarCustoZero(): void {
  expect(admin.getDb).not.toHaveBeenCalled();
  expect(ordem()).toEqual([]);
  expect(stdout.linhas()).toEqual([]);
}

/** The line one arm writes, exactly. */
function linha(
  acao: 'add' | 'check',
  alvo: 'proprio' | 'raiz',
  produtoId: string,
  resultado: { escrito: boolean } | { removido: boolean },
  conta: string,
): Record<string, unknown> {
  const aviso = 'escrito' in resultado && !resultado.escrito;
  return {
    acao,
    alvo,
    produtoId,
    ...resultado,
    evento: 'ancora',
    conta,
    severity: aviso ? 'WARNING' : 'INFO',
    message: MENSAGEM,
  };
}

/* -------------------------------------------------------------------------- */

describe('onProdutoAmazonLinkChanged — the deployed binding', () => {
  it("listens on produtos/{produtoId}/prodAmazon/{linkId} in the NAMED 'default' database, with retry and no region, secret, memory or timeout of its own", () => {
    const endpoint = endpointOf(onProdutoAmazonLinkChanged);
    const gatilho = endpoint.eventTrigger as {
      eventType: string;
      eventFilters: Record<string, string>;
      eventFilterPathPatterns: Record<string, string>;
      retry: boolean;
    };

    // Derived from the HANDLE and from the meta the trigger reads, plus an anchor literal, so
    // the comparison can never be two derivations agreeing on the wrong collection.
    const colecao = produtoAmazonLinkCollection.resolvePath({ produtoId: '{produtoId}' });
    expect(colecao).toBe('produtos/{produtoId}/prodAmazon');
    expect(produtoAmazon.meta.collectionPath).toBe(colecao);
    expect(gatilho.eventFilterPathPatterns.document).toBe(`${colecao}/{linkId}`);
    // WRITTEN, not created: a delete and a `sku` emptied must reach it too.
    expect(gatilho.eventType).toBe('google.cloud.firestore.document.v1.written');
    // Exact equality on the parsed field — the serialized endpoint always holds
    // `"namespace":"(default)"`, so a substring check passes in every case.
    expect(gatilho.eventFilters.database).toBe('default');
    expect(gatilho.eventFilters.database).toBeDefined();
    expect(gatilho.eventFilters.database).not.toBe('(default)');
    expect(gatilho.retry).toBe(true);

    expect(endpoint.region).toBeUndefined();
    // Read off the SERIALISED manifest, what the CLI receives: since firebase-functions 7.4.1
    // an omitted `secrets` is the `RESET_VALUE` sentinel (JSON `null`), and the deploy CLEARS
    // any binding the function still had.
    expect(JSON.parse(JSON.stringify(endpoint)).secretEnvironmentVariables ?? []).toEqual([]);
    expect(typeof endpoint.availableMemoryMb).not.toBe('number');
    expect(typeof endpoint.timeoutSeconds).not.toBe('number');
  });
});

describe('onProdutoAmazonLinkChanged — the zero-read fast path', () => {
  it.each<[string, DocData | null, DocData | null]>([
    // The step-12/13 outcome write-backs: thousands a day once those flows send.
    ['the stock write-back', link(), link({ envioEstoqueAmazon: ENVIO_ESTOQUE })],
    ['the price write-ahead', link(), link({ envioPrecoAmazon: PRECO_INCERTO })],
    [
      'the price answer over its write-ahead',
      link({ envioPrecoAmazon: PRECO_INCERTO }),
      link({ envioPrecoAmazon: PRECO_ACEITO }),
    ],
    [
      'the price check refining its own entry',
      link({ envioPrecoAmazon: PRECO_ACEITO }),
      link({ envioPrecoAmazon: { ...PRECO_ACEITO, resultado: 'recusado' } }),
    ],
    // Every status field, both ways.
    ['asin null → set', link(), link({ asin: ASIN })],
    ['asin set → null', link({ asin: ASIN }), link()],
    [
      'listingStatus [] → BUYABLE',
      link({ listingStatus: [] }),
      link({ listingStatus: ['BUYABLE'] }),
    ],
    [
      'listingStatus BUYABLE → []',
      link({ listingStatus: ['BUYABLE'] }),
      link({ listingStatus: [] }),
    ],
    ['issues', link(), link({ issues: [{ code: '1', severity: 'ERROR' }] })],
    [
      'submitStatus VALID → INVALID',
      link({ submitStatus: 'VALID' }),
      link({ submitStatus: 'INVALID' }),
    ],
    ['submitStatus → null', link({ submitStatus: 'VALID' }), link({ submitStatus: null })],
    ['name', link(), link({ name: 'Outro nome' })],
    ['productDataJson', link(), link({ productDataJson: { a: 1 } })],
    ['marketplaceIds', link(), link({ marketplaceIds: ['outro-marketplace'] })],
    [
      'produtoAmazonPaiOuterRef',
      link(),
      link({ produtoAmazonPaiOuterRef: 'documents/produtos/p/prodAmazon/x' }),
    ],
    // The conta ref rewritten between its two equal forms.
    [
      'the ref rewritten to its bare form',
      link(),
      link({ contaAmazonOuterRef: `integracao/${C1}` }),
    ],
    [
      'the ref rewritten to its canonical form',
      link({ contaAmazonOuterRef: `integracao/${C1}` }),
      link(),
    ],
    // A SKU changed but still non-empty: the conta counts on both sides.
    ['sku A → B', link({ sku: 'A' }), link({ sku: 'B' })],
    // A published link gaining its step-11 maps: it counts on both sides.
    ['a link gaining a ficha', link(), link({ ficha: FICHA_SKU })],
    // Non-counting docs, created and deleted.
    ['a create with sku ""', null, link({ sku: '' })],
    ['a delete with sku ""', link({ sku: '' }), null],
    ['a create with no sku', null, link({ sku: undefined })],
    // Another channel's conta field: the field near-miss at the plan level.
    [
      'a create carrying only ML’s contaOuterRef',
      null,
      link({ contaAmazonOuterRef: undefined, contaOuterRef: `documents/integracao/${C1}` }),
    ],
    [
      'a delete carrying only ML’s contaOuterRef',
      link({ contaAmazonOuterRef: undefined, contaOuterRef: `documents/integracao/${C1}` }),
      null,
    ],
    [
      'a create carrying only the int_frete back-ref',
      null,
      link({
        contaAmazonOuterRef: undefined,
        contaAmazonContaFreteAmazonOuterRef: `documents/integracao/${C1}`,
      }),
    ],
    ['a no-op re-save (or its replay)', link(), link()],
  ])('%s costs ZERO reads and ZERO writes', async (_caso, antes, depois) => {
    await run(antes, depois);

    esperarCustoZero();
  });

  it.each<[string, DocNovoAmazon]>([
    ['a draft', RASCUNHO],
    ['a family doc', FAMILIA],
  ])(
    '★ %s (master plan step 11: sku null, a ficha) costs ZERO reads and ZERO writes, created, re-saved or deleted',
    async (_caso, doc) => {
      expect(doc.dados.sku).toBeNull();
      expect(doc.dados.contaAmazonOuterRef).toBe(`documents/integracao/${C1}`);

      await run(null, doc.dados, doc.id);
      await run(doc.dados, { ...doc.dados, name: 'Outro nome' }, doc.id);
      await run(doc.dados, null, doc.id);

      esperarCustoZero();
    },
  );

  it('NEAR-MISS: the same draft with its SKU filled (published) is not free — it reads the holder and adds', async () => {
    await run(RASCUNHO.dados, { ...RASCUNHO.dados, sku: SKU }, RASCUNHO.id);

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `adicionarContaAmazon:${PRODUTO}:${C1}`,
    ]);
  });

  it('⛔ an unreadable document never throws: the redelivery cannot get stuck on it', async () => {
    for (const bruto of [
      {},
      { contaAmazonOuterRef: null, sku: SKU },
      { contaAmazonOuterRef: 42, sku: SKU },
      { contaAmazonOuterRef: { ref: `integracao/${C1}` }, sku: SKU },
      { contaAmazonOuterRef: [`documents/integracao/${C1}`], sku: SKU },
      { contaAmazonOuterRef: `documents/integracao/${C1}`, sku: { valor: SKU } },
      { contaAmazonOuterRef: `documents/integracao/${C1}`, sku: ['A'] },
    ]) {
      await expect(run(null, bruto)).resolves.toBeUndefined();
      await expect(run(bruto, bruto)).resolves.toBeUndefined();
      await expect(run(bruto, null)).resolves.toBeUndefined();
    }

    esperarCustoZero();
  });

  it('an event with no data at all is a silent no-op', async () => {
    await expect(
      disparar({
        data: undefined,
        params: { produtoId: PRODUTO, linkId: LINK },
        time: '2026-11-30T12:00:00.000Z',
      }),
    ).resolves.toBeUndefined();

    esperarCustoZero();
  });

  it('NEAR-MISS: the SAME doc with the Amazon field is not free — it reads the holder and adds', async () => {
    // The plan-level pair of the ML-field cases above: a binding reading `contaOuterRef` would
    // turn THIS case into a zero-read no-op as well, silently.
    await run(null, link());

    expect(admin.getDb).toHaveBeenCalledTimes(1);
    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `adicionarContaAmazon:${PRODUTO}:${C1}`,
    ]);
  });
});

describe('onProdutoAmazonLinkChanged — what reaches the writes', () => {
  it('a create under a ROOT holder: ONE holder read, ONE add on the produto of the PATH, ONE line', async () => {
    // `produtoId` comes from the event PARAMS: decoy fields in the link doc are never read.
    await run(null, link({ produtoId: 'um-campo-que-nada-le', paiId: 'outro-pai-que-nada-le' }));

    expect(admin.getDb).toHaveBeenCalledTimes(1);
    expect(chamadas(ancora.lerTitularAmazon)).toEqual([[true, PRODUTO]]);
    expect(chamadas(ancora.adicionarContaAmazon)).toEqual([[true, PRODUTO, C1]]);
    expect(ancora.removerContaAmazonSeOrfa).not.toHaveBeenCalled();
    expect(ancora.removerContaDaRaizAmazonSeOrfa).not.toHaveBeenCalled();
    expect(linhas()).toEqual([linha('add', 'proprio', PRODUTO, { escrito: true }, C1)]);
  });

  it('a create under a CHILD holder adds to the holder, THEN to its root (alvo raiz)', async () => {
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });

    await run(null, link());

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `adicionarContaAmazon:${PRODUTO}:${C1}`,
      `adicionarContaAmazon:${RAIZ}:${C1}`,
    ]);
    expect(chamadas(ancora.adicionarContaAmazon)).toEqual([
      [true, PRODUTO, C1],
      [true, RAIZ, C1],
    ]);
    expect(linhas()).toEqual([
      linha('add', 'proprio', PRODUTO, { escrito: true }, C1),
      linha('add', 'raiz', RAIZ, { escrito: true }, C1),
    ]);
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['null', null],
    ['empty', ''],
    ['its own id', PRODUTO],
    ['not a document id', 'a/b'],
    ['a reserved id', '.'],
  ])('a holder whose paiId is %s is a ROOT: one add, no root hop', async (_caso, paiId) => {
    ancora.lerTitularAmazon.mockResolvedValue({ paiId });

    await run(null, link());

    expect(chamadas(ancora.adicionarContaAmazon)).toEqual([[true, PRODUTO, C1]]);
  });

  it('a delete under a ROOT holder checks it ONCE, family-wide, and nothing else', async () => {
    await run(link(), null);

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `removerContaDaRaizAmazonSeOrfa:${PRODUTO}:${C1}`,
    ]);
    expect(chamadas(ancora.removerContaDaRaizAmazonSeOrfa)).toEqual([[true, PRODUTO, C1]]);
    expect(linhas()).toEqual([linha('check', 'proprio', PRODUTO, { removido: true }, C1)]);
  });

  it('a delete under a CHILD checks the child’s own links, THEN its root family-wide', async () => {
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });
    ancora.removerContaDaRaizAmazonSeOrfa.mockResolvedValue(false);

    await run(link(), null);

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `removerContaAmazonSeOrfa:${PRODUTO}:${C1}`,
      `removerContaDaRaizAmazonSeOrfa:${RAIZ}:${C1}`,
    ]);
    expect(linhas()).toEqual([
      linha('check', 'proprio', PRODUTO, { removido: true }, C1),
      linha('check', 'raiz', RAIZ, { removido: false }, C1),
    ]);
  });

  it.each<[string, DocData]>([
    ['sku emptied', link({ sku: '' })],
    ['sku nulled', link({ sku: null })],
  ])('a counting link whose %s CHECKS its conta', async (_caso, depois) => {
    await run(link(), depois);

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `removerContaDaRaizAmazonSeOrfa:${PRODUTO}:${C1}`,
    ]);
  });

  it('a sku filled on a non-counting link ADDS its conta', async () => {
    await run(link({ sku: '' }), link());

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `adicionarContaAmazon:${PRODUTO}:${C1}`,
    ]);
  });

  it('a re-point C1 → C2 under a child: EVERY add before EVERY check', async () => {
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });

    await run(link(), link({ contaAmazonOuterRef: `documents/integracao/${C2}` }));

    // The over-inclusive order: a delivery that dies between the two leaves C2 in and C1 not
    // yet checked, and the redelivery finishes.
    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `adicionarContaAmazon:${PRODUTO}:${C2}`,
      `adicionarContaAmazon:${RAIZ}:${C2}`,
      `removerContaAmazonSeOrfa:${PRODUTO}:${C1}`,
      `removerContaDaRaizAmazonSeOrfa:${RAIZ}:${C1}`,
    ]);
    expect(linhas().map((l) => [l.acao, l.alvo, l.conta])).toEqual([
      ['add', 'proprio', C2],
      ['add', 'raiz', C2],
      ['check', 'proprio', C1],
      ['check', 'raiz', C1],
    ]);
  });

  it('a holder with NO document reaches no writer: a WARNING per added conta, an INFO per checked one', async () => {
    ancora.lerTitularAmazon.mockResolvedValue(null);

    await run(link(), link({ contaAmazonOuterRef: `documents/integracao/${C2}` }));

    expect(ordem()).toEqual([`lerTitularAmazon:${PRODUTO}`]);
    expect(linhas()).toEqual([
      linha('add', 'proprio', PRODUTO, { escrito: false }, C2),
      linha('check', 'proprio', PRODUTO, { removido: false }, C1),
    ]);
    expect(linhas().map((l) => l.severity)).toEqual(['WARNING', 'INFO']);
  });

  it('a CREATE under a holder with NO document (a link written before its produto): no writer, ONE WARNING, never a throw', async () => {
    ancora.lerTitularAmazon.mockResolvedValue(null);

    await expect(run(null, link())).resolves.toBeUndefined();

    expect(ordem()).toEqual([`lerTitularAmazon:${PRODUTO}`]);
    expect(linhas()).toEqual([linha('add', 'proprio', PRODUTO, { escrito: false }, C1)]);
    expect(linhas()[0]?.severity).toBe('WARNING');
  });

  it('a DELETE under a holder with NO document: no writer, ONE INFO, never a throw', async () => {
    ancora.lerTitularAmazon.mockResolvedValue(null);

    await expect(run(link(), null)).resolves.toBeUndefined();

    expect(ordem()).toEqual([`lerTitularAmazon:${PRODUTO}`]);
    expect(linhas()).toEqual([linha('check', 'proprio', PRODUTO, { removido: false }, C1)]);
    expect(linhas()[0]?.severity).toBe('INFO');
  });

  it('a holder add that finds no produto still adds to the root: the holder’s answer never gates the root', async () => {
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });
    ancora.adicionarContaAmazon.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(run(null, link())).resolves.toBeUndefined();

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `adicionarContaAmazon:${PRODUTO}:${C1}`,
      `adicionarContaAmazon:${RAIZ}:${C1}`,
    ]);
    expect(linhas()).toEqual([
      linha('add', 'proprio', PRODUTO, { escrito: false }, C1),
      linha('add', 'raiz', RAIZ, { escrito: true }, C1),
    ]);
    expect(linhas().map((l) => l.severity)).toEqual(['WARNING', 'INFO']);
  });

  it('a child check that KEEPS the conta still re-checks the root: the child’s verdict never gates it', async () => {
    // A child keeps when its own anchor lacks the conta or its document is gone, which says
    // nothing about the root: the root's check re-derives from its own family.
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });
    ancora.removerContaAmazonSeOrfa.mockResolvedValue(false);

    await run(link(), null);

    expect(ordem()).toEqual([
      `lerTitularAmazon:${PRODUTO}`,
      `removerContaAmazonSeOrfa:${PRODUTO}:${C1}`,
      `removerContaDaRaizAmazonSeOrfa:${RAIZ}:${C1}`,
    ]);
    expect(linhas()).toEqual([
      linha('check', 'proprio', PRODUTO, { removido: false }, C1),
      linha('check', 'raiz', RAIZ, { removido: true }, C1),
    ]);
  });

  it('an add that finds no produto (a deletion race) is escrito: false at WARNING, never a throw', async () => {
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });
    ancora.adicionarContaAmazon.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(run(null, link())).resolves.toBeUndefined();

    expect(linhas()).toEqual([
      linha('add', 'proprio', PRODUTO, { escrito: true }, C1),
      linha('add', 'raiz', RAIZ, { escrito: false }, C1),
    ]);
    expect(linhas().map((l) => l.severity)).toEqual(['INFO', 'WARNING']);
  });

  it('a check that keeps the conta is removido: false at INFO', async () => {
    ancora.removerContaDaRaizAmazonSeOrfa.mockResolvedValue(false);

    await run(link(), null);

    expect(linhas()).toEqual([linha('check', 'proprio', PRODUTO, { removido: false }, C1)]);
    expect(linhas()[0]?.severity).toBe('INFO');
  });

  it('a write that throws propagates to the Eventarc retry, with no line for that arm', async () => {
    const falha = Object.assign(new Error('14 UNAVAILABLE'), { code: 14 });
    ancora.adicionarContaAmazon.mockRejectedValue(falha);

    await expect(run(null, link())).rejects.toBe(falha);

    expect(stdout.linhas()).toEqual([]);
  });

  it('a root check that throws after the child’s check: the child’s line only, then the throw', async () => {
    const falha = Object.assign(new Error('10 ABORTED'), { code: 10 });
    ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });
    ancora.removerContaDaRaizAmazonSeOrfa.mockRejectedValue(falha);

    await expect(run(link(), null)).rejects.toBe(falha);

    expect(linhas()).toEqual([linha('check', 'proprio', PRODUTO, { removido: true }, C1)]);
  });

  it('a holder read that throws reaches no writer and writes no line', async () => {
    const falha = Object.assign(new Error('4 DEADLINE_EXCEEDED'), { code: 4 });
    ancora.lerTitularAmazon.mockRejectedValue(falha);

    await expect(run(null, link())).rejects.toBe(falha);

    expect(ordem()).toEqual([`lerTitularAmazon:${PRODUTO}`]);
    expect(stdout.linhas()).toEqual([]);
  });

  it.each(IDS_DE_VINCULO)(
    'a link id of any shape (%s) is never read: identical calls',
    async (_forma, linkId) => {
      ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });

      await run(null, link(), linkId);
      await run(link(), null, linkId);

      expect(ordem()).toEqual([
        `lerTitularAmazon:${PRODUTO}`,
        `adicionarContaAmazon:${PRODUTO}:${C1}`,
        `adicionarContaAmazon:${RAIZ}:${C1}`,
        `lerTitularAmazon:${PRODUTO}`,
        `removerContaAmazonSeOrfa:${PRODUTO}:${C1}`,
        `removerContaDaRaizAmazonSeOrfa:${RAIZ}:${C1}`,
      ]);
    },
  );
});

describe('onProdutoAmazonLinkChanged — the log line', () => {
  it.each(IDS_DE_VINCULO)(
    'carries EXACTLY acao, alvo, produtoId, the outcome, evento and conta — never the link id (%s), a SKU, an ASIN or a name',
    async (_forma, linkId) => {
      ancora.lerTitularAmazon.mockResolvedValue({ paiId: RAIZ });

      await run(null, link({ asin: ASIN }), linkId);

      expect(linhas()).toHaveLength(2);
      for (const l of linhas()) {
        expect(Object.keys(l).sort()).toEqual(
          ['acao', 'alvo', 'conta', 'escrito', 'evento', 'message', 'produtoId', 'severity'].sort(),
        );
      }
      const texto = stdout.linhas().join('\n');
      expect(texto).not.toContain(linkId);
      expect(texto).not.toContain(SKU);
      expect(texto).not.toContain(ASIN);
      expect(texto).not.toContain(NOME);
    },
  );

  it('a check line carries removido, never escrito', async () => {
    await run(link(), null);

    expect(Object.keys(linhas()[0] ?? {}).sort()).toEqual(
      ['acao', 'alvo', 'conta', 'evento', 'message', 'produtoId', 'removido', 'severity'].sort(),
    );
  });
});

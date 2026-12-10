/**
 * Amazon's binding of the shared `integracoesComProduto` core (step 9b): what the binding CHOSE —
 * the conta field, the counts predicate, the parent grammar, the remove-only prefix, the two bare
 * survivor reads and the sentinels. The core's own behaviour (the plan's arms, the NOT_FOUND
 * narrow, the guarded writes) is the core's suite
 * (`packages/data/src/admin/produtos/integracoesComProduto.test.ts`); the two readers' own pairs
 * are `packages/schemas/src/produto/collection/amazonLink.test.ts`. The plan's pairs are repeated
 * HERE through the binding, because a binding that passed another reader would leave both of
 * those suites green.
 *
 * ⚠️ The core's guarded remove runs the multi-document read-and-write API, which this app's fake
 * does not model and which no file of this app may name. So `removerContaSeOrfa` is a stub that
 * records what the binding hands it, and the closure is then driven by hand with a recording `tx`
 * over the fake (its `get` runs a query, its `getAll` a masked by-id read). The add stays REAL
 * (one `update` the fake models), with a spy recording its arguments. The remove's real run is
 * the emulator suite `functions/src/onProdutoAmazonLinkChanged.tasks.test.ts`.
 *
 * This suite may import `listings/` (the parity pins below); the binding itself may not.
 */
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  sobrevivemVinculosDoProdutoAmazon as sobrevivemVinculosCompartilhado,
  type SentinelasDeArray,
} from '@delfrance/data/admin/produtos';
import {
  CAMPOS_VINCULO_ANCORA_AMAZON,
  CONTA_ID_AMAZON_REGEX,
  FONTE_VALOR_FICHA_AMAZON,
  INTEGRACAO_TIPO,
  PAPEL_FICHA_AMAZON,
  contaDoLinkAmazon as contaDoLinkAmazonCompartilhado,
  raizDoTitularAmazon as raizDoTitularAmazonCompartilhado,
  vinculoAmazonConta,
} from '@delfrance/schemas';

import { CAMPOS_INDICE_FILHOS_SELECAO_MANUAL_AMAZON } from '../listings/selecaoManual';
import { skusDaConta, sondasDoProduto } from '../listings/sondasVinculos';
import { FakeDb, asDb, type DocData } from '../testing/fakeDb';

const core = vi.hoisted(() => ({
  adicionarConta: vi.fn(),
  removerContaSeOrfa: vi.fn(async () => true),
  planLinkChange: vi.fn(),
}));
vi.mock('@delfrance/data/admin/produtos', async (importOriginal) => {
  const real = await importOriginal<typeof import('@delfrance/data/admin/produtos')>();
  // The add and the plan stay REAL (the add is one `update` the fake models); only the spies
  // record their arguments.
  core.adicionarConta.mockImplementation(real.adicionarConta);
  core.planLinkChange.mockImplementation(real.planLinkChange);
  return { ...real, ...core };
});

const {
  CAMPO_ANCORA,
  CAMPOS_INDICE_FILHOS_ANCORA_AMAZON,
  LIMITE_FILHOS_ANCORA_AMAZON,
  adicionarContaAmazon,
  contaDoLinkAmazon,
  lerTitularAmazon,
  planejarMudancaDeLinkAmazon,
  raizDoTitularAmazon,
  removerContaAmazonSeOrfa,
  removerContaDaRaizAmazonSeOrfa,
  sobrevivemVinculosDaFamiliaAmazon,
  sobrevivemVinculosDoProdutoAmazon,
} = await import('./integracoesComProdutoAmazon');

/* ---------------------------------- fixtures ------------------------------ */

const PRODUTO = 'produto-amz-1';
const RAIZ = 'raiz-amz-1';
const C1 = 'C1';
const C2 = 'C2';
const NADA = { add: [], check: [] };

/** A counting link of conta {@link C1}: a conta ref and a seller SKU. */
function link(over: DocData = {}): DocData {
  return {
    contaAmazonOuterRef: `documents/integracao/${C1}`,
    name: 'Produto de teste',
    sku: 'SKU-ANCORA-1',
    asin: null,
    submitStatus: null,
    listingStatus: null,
    issues: null,
    envioEstoqueAmazon: null,
    envioPrecoAmazon: null,
    ...over,
  };
}

function semearLink(db: FakeDb, produto: string, id: string, dados: DocData): void {
  db.seed(`produtos/${produto}/prodAmazon/${id}`, dados);
}

/** A `tx` over the fake that records which read it was asked for, in order. */
function txGravador(db: FakeDb): { tx: Transaction; chamadas: string[] } {
  const chamadas: string[] = [];
  const real = asDb(db);
  const tx = {
    get: (alvo: { get: () => Promise<unknown> }) => {
      chamadas.push('get');
      return alvo.get();
    },
    getAll: (...args: Parameters<Firestore['getAll']>) => {
      chamadas.push('getAll');
      return real.getAll(...args);
    },
  } as unknown as Transaction;
  return { tx, chamadas };
}

/** The arguments the binding handed the core's remove, named by position. */
function chamadaDoRemove(): {
  produtoId: string;
  contaId: string;
  sobrevivem: (tx: Transaction) => Promise<boolean>;
  sentinelas: SentinelasDeArray;
} {
  const chamada = core.removerContaSeOrfa.mock.calls.at(-1) as unknown as
    | [unknown, string, string, (tx: Transaction) => Promise<boolean>, SentinelasDeArray]
    | undefined;
  if (chamada === undefined) throw new Error('teste: removerContaSeOrfa não foi chamado');
  const [, produtoId, contaId, sobrevivem, sentinelas] = chamada;
  return { produtoId, contaId, sobrevivem, sentinelas };
}

/** The collections the fake's queries ran on, in order. */
function colecoesConsultadas(db: FakeDb): string[] {
  return db.consultas.map((c) => c.colecao);
}

/** The by-id reads, as `[path, mask]`. */
function leiturasPorId(db: FakeDb): [string, unknown][] {
  return db.leiturasDetalhadas.map((l) => [l.caminho, l.mascara]);
}

beforeEach(() => {
  core.removerContaSeOrfa.mockClear();
  core.adicionarConta.mockClear();
  core.planLinkChange.mockClear();
});

/* -------------------------------------------------------------------------- */
/*                   (1) contaDoLinkAmazon — the conta, by its field             */
/* -------------------------------------------------------------------------- */

describe('★ contaDoLinkAmazon', () => {
  it('⛔ re-exports the ONE shared reader — never a local copy', () => {
    // Its pairs and near-misses live with it (`amazonLink.test.ts`). A local re-implementation
    // here would leave that suite green while it drifted, so the binding's export must BE it.
    expect(contaDoLinkAmazon).toBe(contaDoLinkAmazonCompartilhado);
  });

  it('the binding’s field constant is the produto field, spelled once', () => {
    expect(CAMPO_ANCORA).toBe('integracoesComProduto');
  });
});

/* -------------------------------------------------------------------------- */
/*            (2) planejarMudancaDeLinkAmazon — what moves membership             */
/* -------------------------------------------------------------------------- */

describe('★ planejarMudancaDeLinkAmazon — the arms of one write', () => {
  it('⛔ hands the core the ONE pair of shared readers, never a wrapper of either', () => {
    // The re-export pin above covers `contaDoLinkAmazon` as EXPORTED, not as handed to the plan:
    // a fold that lived only here would make the plan and the survivor read disagree on a conta.
    planejarMudancaDeLinkAmazon(null, link());
    expect(core.planLinkChange).toHaveBeenCalledTimes(1);
    const [, , predicado, leitor] = core.planLinkChange.mock.calls[0] ?? [];
    expect(predicado).toBe(vinculoAmazonConta);
    expect(leitor).toBe(contaDoLinkAmazonCompartilhado);
  });

  it('NEAR-MISS: a conta id is planned exactly as stored — c1 is not C1', () => {
    expect(
      planejarMudancaDeLinkAmazon(null, link({ contaAmazonOuterRef: 'documents/integracao/c1' })),
    ).toEqual({ add: ['c1'], check: [] });
  });

  it('a create of a counting link ⇒ add; its delete ⇒ check', () => {
    expect(planejarMudancaDeLinkAmazon(null, link())).toEqual({ add: [C1], check: [] });
    expect(planejarMudancaDeLinkAmazon(link(), null)).toEqual({ add: [], check: [C1] });
  });

  it('a conta re-pointed C1 → C2 ADDS C2 and CHECKS C1', () => {
    expect(
      planejarMudancaDeLinkAmazon(link(), link({ contaAmazonOuterRef: `integracao/${C2}` })),
    ).toEqual({ add: [C2], check: [C1] });
  });

  it('a sku emptied ⇒ check; a sku filled ⇒ add', () => {
    expect(planejarMudancaDeLinkAmazon(link({ sku: 'A' }), link({ sku: '' }))).toEqual({
      add: [],
      check: [C1],
    });
    expect(planejarMudancaDeLinkAmazon(link({ sku: '' }), link({ sku: 'A' }))).toEqual({
      add: [C1],
      check: [],
    });
  });

  it('a sku changed between two non-empty values moves nothing', () => {
    expect(planejarMudancaDeLinkAmazon(link({ sku: 'A' }), link({ sku: 'B' }))).toEqual(NADA);
  });

  it('★ the step-12/13 outcome write-backs move nothing (zero cost)', () => {
    // The plan never parses an outcome: any value stands for one.
    const estoque = { resultado: 'aceito', quantidade: 5 };
    const precoIncerto = { resultado: 'incerto' };
    const precoAceito = { resultado: 'aceito' };
    expect(planejarMudancaDeLinkAmazon(link(), link({ envioEstoqueAmazon: estoque }))).toEqual(
      NADA,
    );
    expect(
      planejarMudancaDeLinkAmazon(
        link({ envioPrecoAmazon: precoIncerto }),
        link({ envioPrecoAmazon: precoAceito }),
      ),
    ).toEqual(NADA);
  });

  it.each([
    ['asin', { asin: null }, { asin: 'asin-de-teste' }],
    ['listingStatus', { listingStatus: [] }, { listingStatus: ['BUYABLE'] }],
    ['listingStatus from null', { listingStatus: null }, { listingStatus: ['DISCOVERABLE'] }],
    ['issues', { issues: null }, { issues: [{ code: 'X', severity: 'ERROR' }] }],
    ['submitStatus', { submitStatus: 'VALID' }, { submitStatus: 'INVALID' }],
    ['submitStatus to null', { submitStatus: 'ACCEPTED' }, { submitStatus: null }],
    ['name', { name: 'Um nome' }, { name: 'Outro nome' }],
    ['productDataJson', { productDataJson: null }, { productDataJson: { a: 1 } }],
    ['marketplaceIds', { marketplaceIds: [] }, { marketplaceIds: ['M1', 'M2'] }],
    [
      'produtoAmazonPaiOuterRef',
      { produtoAmazonPaiOuterRef: null },
      { produtoAmazonPaiOuterRef: 'documents/produtos/P/prodAmazon/L' },
    ],
  ])('★ a flip of %s moves nothing (zero cost)', (_campo, antes, depois) => {
    expect(planejarMudancaDeLinkAmazon(link(antes), link(depois))).toEqual(NADA);
  });

  it('★ EQUAL: the conta ref rewritten between its forms is the same conta ⇒ nothing', () => {
    expect(
      planejarMudancaDeLinkAmazon(
        link({ contaAmazonOuterRef: `integracao/${C1}` }),
        link({ contaAmazonOuterRef: `documents/integracao/${C1}` }),
      ),
    ).toEqual(NADA);
  });

  it('★ NEAR-MISS: a doc carrying ONLY another channel’s conta field plans NOTHING; under the right field it adds', () => {
    // One identifier apart from correct, at the plan's altitude: a binding reading another field
    // compiles and turns the trigger into a silent no-op.
    for (const campo of [
      'contaOuterRef',
      'contaProdutoShopeeOuterRef',
      'contaLojaIntegrada',
      'contaAmazonContaFreteAmazonOuterRef',
    ]) {
      const { contaAmazonOuterRef: _ref, ...semConta } = link();
      const comOutroCampo = { ...semConta, [campo]: `documents/integracao/${C1}` };
      expect(planejarMudancaDeLinkAmazon(null, comOutroCampo), campo).toEqual(NADA);
      expect(planejarMudancaDeLinkAmazon(comOutroCampo, null), campo).toEqual(NADA);
    }
    // ÂNCORA: the same body under the right field does plan.
    expect(planejarMudancaDeLinkAmazon(null, link())).toEqual({ add: [C1], check: [] });
  });

  it('a create or delete of a doc that does not count costs nothing', () => {
    expect(planejarMudancaDeLinkAmazon(null, link({ sku: '' }))).toEqual(NADA);
    expect(planejarMudancaDeLinkAmazon(link({ sku: '' }), null)).toEqual(NADA);
  });

  it('⛔ a malformed doc never makes it throw', () => {
    // It is handed `event.data.after.data()`, whatever is on disk; a throw inside the trigger's
    // zero-read fast path would ride the Eventarc redelivery for ever.
    const ruins: unknown[] = [null, undefined, 0, 1, '', 'x', true, [], ['x'], {}, { a: 1 }];
    for (const v of ruins) {
      const bruto = { contaAmazonOuterRef: v, sku: v, asin: v, listingStatus: v } as DocData;
      expect(() => planejarMudancaDeLinkAmazon(bruto, bruto)).not.toThrow();
      expect(() => planejarMudancaDeLinkAmazon(null, bruto)).not.toThrow();
      expect(() => planejarMudancaDeLinkAmazon(bruto, null)).not.toThrow();
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                 (3) the family: the parent grammar and the index              */
/* -------------------------------------------------------------------------- */

describe('★ raizDoTitularAmazon — sondasDoProduto’s grammar, restated', () => {
  it('⛔ re-exports the ONE shared grammar, so this table also covers the census', () => {
    expect(raizDoTitularAmazon).toBe(raizDoTitularAmazonCompartilhado);
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ['an empty string', ''],
    ['the produto’s own id', PRODUTO],
    ['a path', 'a/b'],
    ['a relative name', '.'],
    ['the other relative name', '..'],
    ['a number', 42],
    ['an array', [RAIZ]],
    ['a valid other id', RAIZ],
  ])('paiId %s: a root exactly when the probe list has one element', (_caso, paiId) => {
    const sondas = sondasDoProduto(PRODUTO, { paiId });
    expect(raizDoTitularAmazon(PRODUTO, { paiId })).toBe(sondas[1] ?? null);
    expect(raizDoTitularAmazon(PRODUTO, { paiId }) === null).toBe(sondas.length === 1);
  });

  it('ÂNCORA: the table holds both a root and a child', () => {
    expect(raizDoTitularAmazon(PRODUTO, { paiId: RAIZ })).toBe(RAIZ);
    expect(raizDoTitularAmazon(PRODUTO, { paiId: '' })).toBeNull();
    expect(raizDoTitularAmazon(PRODUTO, { paiId: PRODUTO })).toBeNull();
  });
});

describe('★ CAMPOS_INDICE_FILHOS_ANCORA_AMAZON', () => {
  it('is the manual routes’ children query pair, so a root’s anchor never reaches less', () => {
    expect(CAMPOS_INDICE_FILHOS_ANCORA_AMAZON).toEqual(CAMPOS_INDICE_FILHOS_SELECAO_MANUAL_AMAZON);
    expect(CAMPOS_INDICE_FILHOS_ANCORA_AMAZON).toEqual(['paiId', 'nome']);
    expect(LIMITE_FILHOS_ANCORA_AMAZON).toBe(50);
  });
});

describe('lerTitularAmazon — the ONE holder read', () => {
  it('reads the produto once, masked to exactly paiId, and answers it', async () => {
    const db = new FakeDb();
    db.seed(`produtos/${PRODUTO}`, { nome: 'Filho', paiId: RAIZ, [CAMPO_ANCORA]: [C1] });
    await expect(lerTitularAmazon(asDb(db), PRODUTO)).resolves.toEqual({ paiId: RAIZ });
    expect(db.leiturasDetalhadas).toEqual([
      { caminho: `produtos/${PRODUTO}`, via: 'getAll', chamada: 1, mascara: ['paiId'] },
    ]);
    expect(db.consultas).toEqual([]);
  });

  it('a root with no paiId reads as { paiId: undefined }: a root', async () => {
    const db = new FakeDb();
    db.seed(`produtos/${PRODUTO}`, { nome: 'Raiz' });
    const titular = await lerTitularAmazon(asDb(db), PRODUTO);
    expect(titular).toEqual({ paiId: undefined });
    expect(titular === null ? 'sem doc' : raizDoTitularAmazon(PRODUTO, titular)).toBeNull();
  });

  it('no document ⇒ null', async () => {
    const db = new FakeDb();
    await expect(lerTitularAmazon(asDb(db), PRODUTO)).resolves.toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*                 (4) the writers — what the binding hands the core             */
/* -------------------------------------------------------------------------- */

describe('★ adicionarContaAmazon', () => {
  it('hands the core the produto, the conta and the arrayUnion sentinel under arrayUnion', async () => {
    const db = new FakeDb();
    db.seed(`produtos/${PRODUTO}`, { nome: 'Produto de teste' });

    await expect(adicionarContaAmazon(asDb(db), PRODUTO, C1)).resolves.toBe(true);

    const [, produtoId, contaId, sentinelas] = core.adicionarConta.mock.calls[0] as [
      unknown,
      string,
      string,
      SentinelasDeArray,
    ];
    expect([produtoId, contaId]).toEqual([PRODUTO, C1]);
    // ⛔ The keys are NAMED so a swap is written on purpose: the ADD path's union must be a
    // union, never a remove.
    const uniao = sentinelas.arrayUnion(C1) as FieldValue;
    expect(uniao.isEqual(FieldValue.arrayUnion(C1))).toBe(true);
    expect(uniao.isEqual(FieldValue.arrayRemove(C1))).toBe(false);
    const remocao = sentinelas.arrayRemove(C1) as FieldValue;
    expect(remocao.isEqual(FieldValue.arrayRemove(C1))).toBe(true);
    // The real core wrote ONE update on the produto, and only the array key.
    expect(db.escritas.map((e) => [e.verbo, e.caminho, Object.keys(e.dados ?? {})])).toEqual([
      ['update', `produtos/${PRODUTO}`, [CAMPO_ANCORA]],
    ]);
  });

  it('a produto that is gone answers false and writes nothing (never a husk)', async () => {
    const db = new FakeDb();
    await expect(adicionarContaAmazon(asDb(db), PRODUTO, C1)).resolves.toBe(false);
    expect(db.escritas).toEqual([]);
  });
});

describe('★ removerContaAmazonSeOrfa — ONE closure: the remove-only prefix, then the partition', () => {
  /** The closure the binding handed the core for {@link PRODUTO} and {@link C1}. */
  async function closure(db: FakeDb): Promise<(tx: Transaction) => Promise<boolean>> {
    await expect(removerContaAmazonSeOrfa(asDb(db), PRODUTO, C1)).resolves.toBe(true);
    const { produtoId, contaId, sobrevivem, sentinelas } = chamadaDoRemove();
    expect([produtoId, contaId]).toEqual([PRODUTO, C1]);
    const remocao = sentinelas.arrayRemove(C1) as FieldValue;
    expect(remocao.isEqual(FieldValue.arrayRemove(C1))).toBe(true);
    expect(remocao.isEqual(FieldValue.arrayUnion(C1))).toBe(false);
    return sobrevivem;
  }

  function produtoCom(db: FakeDb, ancora: unknown): void {
    db.seed(`produtos/${PRODUTO}`, { nome: 'Produto de teste', [CAMPO_ANCORA]: ancora });
  }

  it('★ the produto is absent ⇒ keep, and NO conta or partition read', async () => {
    const db = new FakeDb();
    semearLink(db, PRODUTO, 'l1', link({ sku: '' }));
    const { tx } = txGravador(db);
    await expect((await closure(db))(tx)).resolves.toBe(true);
    expect(leiturasPorId(db)).toEqual([[`produtos/${PRODUTO}`, [CAMPO_ANCORA]]]);
    expect(db.consultas).toEqual([]);
  });

  it('★ the anchor lacks C1 ⇒ keep, and NO conta or partition read', async () => {
    const db = new FakeDb();
    // NEAR-MISSES: membership is exact — no case fold and no trim.
    produtoCom(db, [C2, 'c1', `${C1} `, ` ${C1}`]);
    const { tx } = txGravador(db);
    await expect((await closure(db))(tx)).resolves.toBe(true);
    expect(leiturasPorId(db)).toEqual([[`produtos/${PRODUTO}`, [CAMPO_ANCORA]]]);
    expect(db.consultas).toEqual([]);
  });

  it.each([
    ['null', null],
    ['a string that holds the id', C1],
    ['a map keyed by the id', { [C1]: true }],
  ])('★ an anchor that is not an array (%s) ⇒ keep, no conta or partition read', async (_c, v) => {
    const db = new FakeDb();
    produtoCom(db, v);
    const { tx } = txGravador(db);
    await expect((await closure(db))(tx)).resolves.toBe(true);
    expect(leiturasPorId(db)).toEqual([[`produtos/${PRODUTO}`, [CAMPO_ANCORA]]]);
    expect(db.consultas).toEqual([]);
  });

  it.each([
    ['Mercado Livre’s', { tipo: INTEGRACAO_TIPO.mercadoLivre }],
    ['Loja Integrada’s', { tipo: INTEGRACAO_TIPO.lojaIntegrada }],
    ['a text 8', { tipo: '8' }],
    ['no tipo at all', { nome: 'Conta sem tipo' }],
  ])(
    '★ the anchor holds C1 and the conta document is %s ⇒ keep, NO partition read',
    async (_c, conta) => {
      const db = new FakeDb();
      produtoCom(db, [C1]);
      db.seed(`integracao/${C1}`, conta);
      const { tx } = txGravador(db);
      await expect((await closure(db))(tx)).resolves.toBe(true);
      expect(leiturasPorId(db)).toEqual([
        [`produtos/${PRODUTO}`, [CAMPO_ANCORA]],
        [`integracao/${C1}`, ['tipo']],
      ]);
      expect(db.consultas).toEqual([]);
    },
  );

  it.each([
    ['no conta document', null],
    ['an Amazon conta', { tipo: INTEGRACAO_TIPO.amazon, nome: 'Conta Amazon' }],
  ])('★ %s ⇒ the partition decides, both ways', async (_c, conta) => {
    const db = new FakeDb();
    produtoCom(db, [C2, C1]);
    if (conta !== null) db.seed(`integracao/${C1}`, conta);
    const sobrevivem = await closure(db);

    // No counting link of C1 ⇒ remove.
    semearLink(db, PRODUTO, 'l1', link({ contaAmazonOuterRef: `documents/integracao/${C2}` }));
    await expect(sobrevivem(txGravador(db).tx)).resolves.toBe(false);
    // A counting link of C1 ⇒ keep.
    semearLink(db, PRODUTO, 'l2', link());
    await expect(sobrevivem(txGravador(db).tx)).resolves.toBe(true);
    expect(colecoesConsultadas(db)).toEqual([
      `produtos/${PRODUTO}/prodAmazon`,
      `produtos/${PRODUTO}/prodAmazon`,
    ]);
  });

  it.each([
    ['the canonical form', `documents/integracao/${C1}`],
    ['the bare form', `integracao/${C1}`],
    ['a leading slash', `/documents/integracao/${C1}`],
  ])('★ a counting link of C1 in %s survives ⇒ keep', async (_c, ref) => {
    const db = new FakeDb();
    produtoCom(db, [C1]);
    semearLink(db, PRODUTO, 'l1', link({ contaAmazonOuterRef: ref }));
    await expect((await closure(db))(txGravador(db).tx)).resolves.toBe(true);
  });

  it.each([
    ['only C2’s link', link({ contaAmazonOuterRef: `documents/integracao/${C2}` })],
    ['only a sku-less link of C1', link({ sku: '' })],
    ['only a link of c1 (another case)', link({ contaAmazonOuterRef: 'integracao/c1' })],
    [
      'only a doc with Mercado Livre’s conta field',
      { contaOuterRef: `documents/integracao/${C1}`, sku: 'SKU-ANCORA-1' },
    ],
  ])('★ the partition holds %s ⇒ remove', async (_c, dados) => {
    const db = new FakeDb();
    produtoCom(db, [C1]);
    semearLink(db, PRODUTO, 'l1', dados);
    await expect((await closure(db))(txGravador(db).tx)).resolves.toBe(false);
  });

  it('★ the reads’ shapes: the produto masked to the anchor, the conta to tipo, the partition whole and projected', async () => {
    const db = new FakeDb();
    // Every read of these three must carry a mask or a projection, or the fake throws.
    db.exigirMascaraEm('produtos');
    db.exigirMascaraEm('integracao');
    db.exigirMascaraEm('prodAmazon');
    produtoCom(db, [C1]);
    db.seed(`integracao/${C1}`, { tipo: INTEGRACAO_TIPO.amazon, nome: 'Conta Amazon' });
    semearLink(db, PRODUTO, 'l1', link({ contaAmazonOuterRef: `documents/integracao/${C2}` }));
    const { tx, chamadas } = txGravador(db);

    await expect((await closure(db))(tx)).resolves.toBe(false);

    expect(chamadas).toEqual(['getAll', 'getAll', 'get']);
    expect(leiturasPorId(db)).toEqual([
      [`produtos/${PRODUTO}`, [CAMPO_ANCORA]],
      [`integracao/${C1}`, ['tipo']],
    ]);
    expect(db.consultas).toEqual([
      {
        colecao: `produtos/${PRODUTO}/prodAmazon`,
        filtros: [],
        ordens: [],
        limite: null,
        apos: null,
        selecao: [...CAMPOS_VINCULO_ANCORA_AMAZON],
      },
    ]);
    // The binding itself wrote nothing: the guarded write is the core's.
    expect(db.escritas).toEqual([]);
  });

  /** The closure's reads for a produto whose anchor holds `contaId`, with no link left. */
  async function leiturasDaConta(contaId: string): Promise<[string, unknown][]> {
    const db = new FakeDb();
    db.seed(`produtos/${PRODUTO}`, { nome: 'Produto de teste', [CAMPO_ANCORA]: [contaId] });
    await removerContaAmazonSeOrfa(asDb(db), PRODUTO, contaId);
    const { sobrevivem } = chamadaDoRemove();
    await expect(sobrevivem(txGravador(db).tx)).resolves.toBe(false);
    expect(colecoesConsultadas(db)).toEqual([`produtos/${PRODUTO}/prodAmazon`]);
    return leiturasPorId(db);
  }

  // Ids the SDK builds a reference for and the backend refuses: a by-id read of one inside the
  // guarded write could fail every redelivery. Built at run time.
  it.each([
    ['a relative name', '.'],
    ['the other relative name', '..'],
    ['a reserved id', '__x__'],
    ['the shortest reserved id', '____'],
    ['1,501 ASCII bytes', 'x'.repeat(1_501)],
    ['1,502 bytes in 751 characters (bytes, not characters)', 'é'.repeat(751)],
  ])('a conta id no document can carry (%s) is not read: the partition decides', async (_c, id) => {
    expect(await leiturasDaConta(id)).toEqual([[`produtos/${PRODUTO}`, [CAMPO_ANCORA]]]);
  });

  it.each([
    ['one underscore each side', '_x_'],
    ['a reserved-looking prefix only', '__x'],
    ['a reserved-looking suffix only', 'x__'],
    ['three underscores', '___'],
    ['exactly 1,500 ASCII bytes', 'x'.repeat(1_500)],
    ['1,500 bytes in 750 characters', 'é'.repeat(750)],
  ])('NEAR-MISS: a conta id a document can carry (%s) IS read, masked to tipo', async (_c, id) => {
    expect(await leiturasDaConta(id)).toEqual([
      [`produtos/${PRODUTO}`, [CAMPO_ANCORA]],
      [`integracao/${id}`, ['tipo']],
    ]);
  });
});

describe('★ removerContaDaRaizAmazonSeOrfa — the same prefix, then the root’s family', () => {
  async function closureDaRaiz(db: FakeDb): Promise<(tx: Transaction) => Promise<boolean>> {
    await expect(removerContaDaRaizAmazonSeOrfa(asDb(db), RAIZ, C1)).resolves.toBe(true);
    const { produtoId, contaId, sobrevivem, sentinelas } = chamadaDoRemove();
    expect([produtoId, contaId]).toEqual([RAIZ, C1]);
    expect((sentinelas.arrayRemove(C1) as FieldValue).isEqual(FieldValue.arrayRemove(C1))).toBe(
      true,
    );
    return sobrevivem;
  }

  /** A root holding C1 in its anchor, with `n` children (each with a `nome`). */
  function familia(db: FakeDb, n: number): string[] {
    db.seed(`produtos/${RAIZ}`, { nome: 'Raiz', [CAMPO_ANCORA]: [C1] });
    const filhos = Array.from({ length: n }, (_, i) => `filho-${String(i).padStart(3, '0')}`);
    for (const f of filhos) db.seed(`produtos/${f}`, { nome: `Filho ${f}`, paiId: RAIZ });
    return filhos;
  }

  it('★ the root’s own partition counts ⇒ keep, and NO children query', async () => {
    const db = new FakeDb();
    familia(db, 2);
    semearLink(db, RAIZ, 'l1', link());
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(true);
    expect(colecoesConsultadas(db)).toEqual([`produtos/${RAIZ}/prodAmazon`]);
  });

  it('★ the root’s own link is gone and one child’s counts ⇒ keep (the root stands for it)', async () => {
    const db = new FakeDb();
    const [primeiro, segundo] = familia(db, 3);
    if (primeiro === undefined || segundo === undefined) throw new Error('teste: família vazia');
    semearLink(db, RAIZ, 'l1', link({ sku: '' }));
    semearLink(db, primeiro, 'l2', link({ contaAmazonOuterRef: `documents/integracao/${C2}` }));
    semearLink(db, segundo, 'l3', link({ contaAmazonOuterRef: `integracao/${C1}` }));
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(true);
    // It stops at the first counting member: the third child is never read.
    expect(colecoesConsultadas(db)).toEqual([
      `produtos/${RAIZ}/prodAmazon`,
      'produtos',
      `produtos/${primeiro}/prodAmazon`,
      `produtos/${segundo}/prodAmazon`,
    ]);
  });

  it('★ no member counts ⇒ remove, after reading every member', async () => {
    const db = new FakeDb();
    const filhos = familia(db, 2);
    semearLink(db, RAIZ, 'l1', link({ sku: '' }));
    for (const f of filhos) {
      semearLink(db, f, `l-${f}`, link({ contaAmazonOuterRef: `documents/integracao/${C2}` }));
    }
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(false);
    expect(colecoesConsultadas(db)).toEqual([
      `produtos/${RAIZ}/prodAmazon`,
      'produtos',
      ...filhos.map((f) => `produtos/${f}/prodAmazon`),
    ]);
  });

  it('★ the children query is the routes’ family read: paiId ==, orderBy nome, keys only, limit 51', async () => {
    const db = new FakeDb();
    familia(db, 1);
    const sobrevivem = await closureDaRaiz(db);
    await sobrevivem(txGravador(db).tx);
    expect(db.consultas[1]).toEqual({
      colecao: 'produtos',
      filtros: [['paiId', RAIZ]],
      ordens: [['nome', 'asc']],
      limite: LIMITE_FILHOS_ANCORA_AMAZON + 1,
      apos: null,
      selecao: [],
    });
  });

  it('★ 51 children ⇒ keep, and NO child partition read (over the bound: over-inclusive)', async () => {
    const db = new FakeDb();
    familia(db, LIMITE_FILHOS_ANCORA_AMAZON + 1);
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(true);
    expect(colecoesConsultadas(db)).toEqual([`produtos/${RAIZ}/prodAmazon`, 'produtos']);
  });

  it('★ exactly 50 children, none counting ⇒ remove, and all 50 partitions read (the bound is not hit)', async () => {
    const db = new FakeDb();
    const filhos = familia(db, LIMITE_FILHOS_ANCORA_AMAZON);
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(false);
    expect(colecoesConsultadas(db)).toHaveLength(2 + filhos.length);
  });

  it('★ the prefix comes first: a root that does not hold C1 reads no family', async () => {
    const db = new FakeDb();
    familia(db, 2);
    db.seed(`produtos/${RAIZ}`, { nome: 'Raiz', [CAMPO_ANCORA]: [C2] });
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(true);
    expect(db.consultas).toEqual([]);
  });

  it('★ the prefix’s tipo keep holds for a root too', async () => {
    const db = new FakeDb();
    familia(db, 1);
    db.seed(`integracao/${C1}`, { tipo: INTEGRACAO_TIPO.shopee });
    await expect((await closureDaRaiz(db))(txGravador(db).tx)).resolves.toBe(true);
    expect(db.consultas).toEqual([]);
  });
});

describe('★ the bare survivor reads are add-safe: no by-id read of a produto or a conta', () => {
  it('⛔ re-exports the ONE shared one-produto read, the copy the census’s add is bound to', () => {
    expect(sobrevivemVinculosDoProdutoAmazon).toBe(sobrevivemVinculosCompartilhado);
  });

  it('sobrevivemVinculosDoProdutoAmazon reads only its partition', async () => {
    const db = new FakeDb();
    semearLink(db, PRODUTO, 'l1', link());
    const { tx, chamadas } = txGravador(db);
    // No produto document and no conta document: the BARE read still answers from the links.
    await expect(sobrevivemVinculosDoProdutoAmazon(asDb(db), PRODUTO, C1)(tx)).resolves.toBe(true);
    expect(chamadas).toEqual(['get']);
    expect(db.leiturasDetalhadas).toEqual([]);
    expect(colecoesConsultadas(db)).toEqual([`produtos/${PRODUTO}/prodAmazon`]);
  });

  it('sobrevivemVinculosDaFamiliaAmazon reads only queries', async () => {
    const db = new FakeDb();
    db.seed(`produtos/filho-1`, { nome: 'Filho', paiId: RAIZ });
    semearLink(db, 'filho-1', 'l1', link());
    const { tx, chamadas } = txGravador(db);
    await expect(sobrevivemVinculosDaFamiliaAmazon(asDb(db), RAIZ, C1)(tx)).resolves.toBe(true);
    expect(chamadas).toEqual(['get', 'get', 'get']);
    expect(db.leiturasDetalhadas).toEqual([]);
  });

  it('a bare read answers false where a counting link is absent — it is no "keep"', async () => {
    const db = new FakeDb();
    // A produto that does not hold the conta: the prefix would keep; the bare read says no link.
    db.seed(`produtos/${PRODUTO}`, { nome: 'Produto', [CAMPO_ANCORA]: [] });
    db.seed(`integracao/${C1}`, { tipo: INTEGRACAO_TIPO.mercadoLivre });
    const { tx } = txGravador(db);
    await expect(sobrevivemVinculosDoProdutoAmazon(asDb(db), PRODUTO, C1)(tx)).resolves.toBe(false);
    await expect(sobrevivemVinculosDaFamiliaAmazon(asDb(db), PRODUTO, C1)(tx)).resolves.toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*          (5) containment: the backends' reach ⇒ the anchor counts             */
/* -------------------------------------------------------------------------- */

describe('★ parity with skusDaConta (the backends’ reach) as CONTAINMENT', () => {
  /** A stored sku ficha (master plan step 11), raw. Invented values. */
  const FICHA_SKU = {
    papel: PAPEL_FICHA_AMAZON.sku,
    versao: 1,
    productType: 'TIPO_TESTE',
    valores: {
      item_name: { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado, base: null },
    },
  };
  /** Conta ids inside CONTA_ID_AMAZON_REGEX (`skusDaConta` throws outside it). */
  const CONTAS = [C1, 'conta_Amazon-2'];
  /** Every body the schemas tables use, under a conta ref the case fills in. */
  const CORPOS: [string, DocData][] = [
    ['a plain counting link', { sku: 'X' }],
    ['asin null', { sku: 'X', asin: null }],
    [
      'every status field null or empty',
      { sku: 'X', asin: null, listingStatus: [], issues: null, submitStatus: null },
    ],
    ['submitStatus INVALID', { sku: 'X', submitStatus: 'INVALID' }],
    ['listingStatus BUYABLE', { sku: 'X', listingStatus: ['BUYABLE'] }],
    ['marketplaceIds empty', { sku: 'X', marketplaceIds: [] }],
    ['a sku of one space', { sku: ' ' }],
    ['a sku that looks like a path', { sku: 'a/b' }],
    ['a published link carrying its ficha (master plan step 11)', { sku: 'X', ficha: FICHA_SKU }],
    ['an empty sku', { sku: '' }],
    ['no sku', {}],
    ['a null sku', { sku: null }],
    ['a numeric sku', { sku: 123 }],
    ['a sku in an array', { sku: ['X'] }],
    ['a draft carrying a ficha (master plan step 11: sku null)', { sku: null, ficha: FICHA_SKU }],
  ];

  async function contaNoAnchor(dados: DocData, conta: string): Promise<boolean> {
    const db = new FakeDb();
    semearLink(db, PRODUTO, 'l1', dados);
    return sobrevivemVinculosDoProdutoAmazon(asDb(db), PRODUTO, conta)(txGravador(db).tx);
  }

  it('every doc skusDaConta returns, under both canonical forms, is a doc the survivor counts', async () => {
    let alcancados = 0;
    let fora = 0;
    for (const conta of CONTAS) {
      expect(CONTA_ID_AMAZON_REGEX.test(conta)).toBe(true);
      for (const ref of [`documents/integracao/${conta}`, `integracao/${conta}`]) {
        for (const [caso, corpo] of CORPOS) {
          const dados = { ...corpo, contaAmazonOuterRef: ref };
          if (skusDaConta([dados], conta).length > 0) {
            alcancados += 1;
            expect(await contaNoAnchor(dados, conta), `${conta} ${ref} ${caso}`).toBe(true);
          } else {
            fora += 1;
          }
        }
      }
    }
    // ÂNCORA: both halves of the table are exercised.
    expect(alcancados).toBe(2 * 2 * 9);
    expect(fora).toBe(2 * 2 * 6);
  });

  it.each([
    ['a leading slash', `/documents/integracao/${C1}`],
    ['a trailing slash', `integracao/${C1}/`],
    ['doubled slashes', `documents//integracao//${C1}`],
    ['a nested ref', `produtos/P/integracao/${C1}`],
  ])('over-inclusion, explicit: %s counts while the backends reach nothing', async (_c, ref) => {
    const dados = { sku: 'X', contaAmazonOuterRef: ref };
    expect(skusDaConta([dados], C1)).toEqual([]);
    expect(await contaNoAnchor(dados, C1)).toBe(true);
  });
});

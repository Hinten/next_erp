import { FieldPath, FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { SentinelasDeArray } from '@delfrance/data/admin/produtos';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MigrationContext } from '../runner';
import { CensoNaoAvaliado, criarCenso, run } from './migrate';

/**
 * The census's I/O against a small fake Firestore that APPLIES `select`, `limit` and `startAfter`,
 * so a mask missing a field changes a verdict here. The decisions are `transform.test.ts`; the
 * abort contract of the apply leg is `../ancora/aplicarAdicoes.test.ts`.
 */

type Dados = Record<string, unknown>;

interface Leitura {
  readonly tipo: 'colecao' | 'grupo';
  readonly caminho: string;
  readonly select: readonly string[] | null;
  readonly orderBy: readonly unknown[];
  readonly limit: number | null;
  readonly startAfter: string | null;
}

class MundoFake {
  /** Full document path → stored data. */
  readonly docs = new Map<string, Dados>();
  readonly leituras: Leitura[] = [];

  seed(caminho: string, dados: Dados): this {
    this.docs.set(caminho, dados);
    return this;
  }

  private consulta(l: Leitura) {
    const com = (mudanca: Partial<Leitura>) => this.consulta({ ...l, ...mudanca });
    return {
      select: (...campos: string[]) => com({ select: campos }),
      orderBy: (campo: unknown) => com({ orderBy: [...l.orderBy, campo] }),
      limit: (n: number) => com({ limit: n }),
      startAfter: (cursor: { ref: { path: string } }) => com({ startAfter: cursor.ref.path }),
      doc: (id: string) => ({ path: `${l.caminho}/${id}` }),
      get: async () => {
        this.leituras.push(l);
        const caminhos = [...this.docs.keys()]
          .filter((p) =>
            l.tipo === 'grupo'
              ? p.split('/').at(-2) === l.caminho
              : p.startsWith(`${l.caminho}/`) && !p.slice(l.caminho.length + 1).includes('/'),
          )
          .sort()
          .filter((p) => l.startAfter === null || p > l.startAfter)
          .slice(0, l.limit ?? undefined);
        const docs = caminhos.map((path) => {
          const dados = Object.fromEntries(
            Object.entries(this.docs.get(path)!).filter(([k]) => l.select?.includes(k) ?? true),
          );
          const id = path.split('/').at(-1)!;
          return { id, ref: { path }, data: () => dados, get: (k: string) => dados[k] };
        });
        return { docs, size: docs.length };
      },
    };
  }

  private inicial = { select: null, orderBy: [], limit: null, startAfter: null } as const;
  collection = (caminho: string) => this.consulta({ tipo: 'colecao', caminho, ...this.inicial });
  collectionGroup = (caminho: string) => this.consulta({ tipo: 'grupo', caminho, ...this.inicial });

  /** What the real guarded add wrote, in order. */
  readonly escritas: Array<{ readonly caminho: string; readonly patch: Dados }> = [];
  readonly tx = {
    get: (q: { get: () => unknown }) => q.get(),
    update: (ref: { path: string }, patch: Dados) =>
      this.escritas.push({ caminho: ref.path, patch }),
  } as unknown as Transaction;
  /** Another writer's turn, after the walks and before each guarded add. */
  antesDaTransacao = (): void => undefined;
  runTransaction = (corpo: (tx: Transaction) => Promise<unknown>) => {
    this.antesDaTransacao();
    return corpo(this.tx);
  };
}

type Linha = { kind: 'change' | 'skip'; path: string; field: string; a: unknown; b: unknown };

/** The census writes through its guarded adds only: any other use of the writer fails the test. */
const writerProibido = new Proxy(
  {},
  {
    get(_alvo, prop) {
      if (prop === 'registrarCommitExterno') return () => undefined;
      throw new Error(`o censo tocou o writer (${String(prop)})`);
    },
  },
) as MigrationContext['writer'];

interface Chamada {
  readonly produtoId: string;
  readonly contaId: string;
  readonly sobrevivem: (tx: Transaction) => Promise<boolean>;
  readonly sentinelas: SentinelasDeArray;
  /** Rows already in the sink when the add started. */
  readonly linhasAntes: number;
}

/** One run over `mundo`, with the guarded add replaced by a recorder that answers `true`. */
function preparar(mundo: MundoFake, apply = false) {
  const linhas: Linha[] = [];
  const chamadas: Chamada[] = [];
  const ctx: MigrationContext = {
    db: mundo as unknown as Firestore,
    apply,
    reportOnly: false,
    sink: {
      change: (path: string, field: string, a: unknown, b: unknown) =>
        linhas.push({ kind: 'change', path, field, a, b }),
      skip: (path: string, field: string, a: unknown, b: unknown) =>
        linhas.push({ kind: 'skip', path, field, a, b }),
    } as unknown as MigrationContext['sink'],
    writer: writerProibido,
    args: { projectId: 'p', apply, reportOnly: false, targets: [] },
  };
  const censo = criarCenso(async (_db, produtoId, contaId, sobrevivem, sentinelas) => {
    chamadas.push({ produtoId, contaId, sobrevivem, sentinelas, linhasAntes: linhas.length });
    return true;
  });
  return { ctx, linhas, chamadas, rodar: () => censo(ctx) };
}

/* --------------------------------- the world ------------------------------ */

const CONTA = { tipo: INTEGRACAO_TIPO.amazon, nome: 'FORA-DA-MASCARA' };

const link = (over: Dados = {}): Dados => ({
  contaAmazonOuterRef: 'documents/integracao/C1',
  sku: 'SKU-1',
  asin: 'ASIN-1',
  name: 'FORA-DA-MASCARA',
  ...over,
});

/**
 * P1 lacks C1 (its own link). R1 lacks C1 through its child F1, which holds it. P2 holds C1, and
 * its link has no status and points at P1's link, whose ASIN it carries. P3's ERP SKU is P2's
 * linked SKU. Every masked field decides a line or a row here.
 */
function mundo(): MundoFake {
  return new MundoFake()
    .seed('integracao/C1', CONTA)
    .seed('integracao/M1', { tipo: INTEGRACAO_TIPO.mercadoLivre })
    .seed('produtos/P1', { integracoesComProduto: ['M1'], paiId: null, sku: 'E-1', nome: 'N1' })
    .seed('produtos/P1/prodAmazon/a', link())
    .seed('produtos/P2', { integracoesComProduto: ['C1'], paiId: null, sku: 'E-2', nome: 'N2' })
    .seed(
      'produtos/P2/prodAmazon/a',
      link({ sku: 'SKU-2', produtoAmazonPaiOuterRef: 'produtos/P1/prodAmazon/a' }),
    )
    .seed('produtos/P3', { paiId: null, sku: 'SKU-2', nome: 'N3' })
    .seed('produtos/R1', { paiId: null, sku: 'E-R1', nome: 'NR1' })
    .seed('produtos/F1', { integracoesComProduto: ['C1'], paiId: 'R1', sku: 'E-F1', nome: 'NF1' })
    .seed('produtos/F1/prodAmazon/a', link({ sku: 'SKU-3', asin: null, listingStatus: [] }))
    .seed(
      'produtos/F1/prodAmazon/b',
      link({ sku: 'SKU-4', asin: null, listingStatus: [], issues: [] }),
    )
    .seed(
      'produtos/F1/prodAmazon/c',
      link({ sku: 'SKU-5', asin: null, listingStatus: [], submitStatus: 'VALID' }),
    );
}

let saida: string[] = [];
beforeEach(() => {
  saida = [];
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation((linha: unknown) => {
    saida.push(String(linha));
  });
});

/* -------------------------------------------------------------------------- */

describe('the reads', () => {
  it('the contas, then both key walks to their last page, the links first; nothing else', async () => {
    const m = new MundoFake().seed('integracao/C1', CONTA);
    // 1001 of each: the last doc is on a second page, and only that produto lacks the conta.
    for (let i = 0; i <= 1000; i += 1) {
      const id = `P${String(i).padStart(4, '0')}`;
      m.seed(`produtos/${id}`, { integracoesComProduto: i === 1000 ? [] : ['C1'] });
      m.seed(`produtos/${id}/prodAmazon/a`, link({ sku: `SKU-${id}` }));
    }
    const r = preparar(m);
    await expect(r.rodar()).resolves.toEqual({ docsScanned: 2003, docsChanged: 1 });

    const chave = { orderBy: [FieldPath.documentId()], limit: 1000 };
    const doVinculo = {
      tipo: 'grupo',
      caminho: 'prodAmazon',
      select: [
        'contaAmazonOuterRef',
        'sku',
        'asin',
        'produtoAmazonPaiOuterRef',
        'listingStatus',
        'issues',
        'submitStatus',
      ],
      ...chave,
    };
    const doProduto = {
      tipo: 'colecao',
      caminho: 'produtos',
      select: ['integracoesComProduto', 'paiId', 'sku', 'nome'],
      ...chave,
    };
    expect(m.leituras).toEqual([
      {
        tipo: 'colecao',
        caminho: 'integracao',
        select: ['tipo'],
        orderBy: [],
        limit: null,
        startAfter: null,
      },
      { ...doVinculo, startAfter: null },
      { ...doVinculo, startAfter: 'produtos/P0999/prodAmazon/a' },
      { ...doProduto, startAfter: null },
      { ...doProduto, startAfter: 'produtos/P0999' },
    ]);
    expect(saida[0]).toBe('[amazon-integracoes-com-produto] lidos: prodAmazon=1001 produtos=1001');
    expect(r.linhas.filter((l) => l.kind === 'change')).toEqual([
      { kind: 'change', path: 'produtos/P1000', field: 'integracoesComProduto', a: [], b: 'C1' },
    ]);
  });
});

describe('a dry run', () => {
  it('writes the rows, calls no add and never touches the writer', async () => {
    const r = preparar(mundo());
    await expect(r.rodar()).resolves.toMatchObject({ docsChanged: 2 });
    expect(r.chamadas).toEqual([]);

    const comum = { conta: 'C1', sku: 'SKU-2', produto: 'P2', nome: 'N2', skuErp: 'E-2', donos: 1 };
    expect(r.linhas).toEqual([
      { kind: 'change', path: 'produtos/P1', field: 'integracoesComProduto', a: ['M1'], b: 'C1' },
      { kind: 'change', path: 'produtos/R1', field: 'integracoesComProduto', a: null, b: 'C1' },
      // Exactly the eight flat keys.
      {
        kind: 'skip',
        path: 'produtos/P2/prodAmazon/a',
        field: 'prodAmazon',
        a: { ...comum, apontado: '', detalhe: 'P3' },
        b: 'amazon-sku-repetido-no-erp',
      },
      {
        kind: 'skip',
        path: 'produtos/P2/prodAmazon/a',
        field: 'prodAmazon',
        a: { ...comum, apontado: '', detalhe: 'produtos/P1/prodAmazon/a' },
        b: 'amazon-vinculo-igual-ao-pai-asin',
      },
      {
        kind: 'skip',
        path: 'integracao/C1',
        field: 'prodAmazon',
        a: { conta: 'C1', skus: ['SKU-1', 'SKU-2', 'SKU-3', 'SKU-4', 'SKU-5'] },
        b: 'amazon-skus-vinculados',
      },
    ]);
    expect(saida).toContain(
      'amazon conta=C1 skus-vinculados=5 vinculos=5 raizes-com-variacoes=0 sem-asin=3 sem-situacao=1 ref-fora-do-par=0 sobrando=0',
    );
    expect(saida.at(-2)).toMatch(/^GATE amazon: ausente=2 campo-invalido=0 .* => BLOQUEIA$/);
    expect(saida.at(-1)).toContain('2 conta(s) a adicionar em 2 produto(s). DRY-RUN');
    expect([...saida, JSON.stringify(r.linhas)].join('\n')).not.toContain('FORA-DA-MASCARA');
  });
});

describe('the refusals, in every mode', () => {
  it.each([false, true])(
    'no Amazon conta (apply=%s): one read, no figure, no row',
    async (apply) => {
      const m = mundo();
      m.docs.delete('integracao/C1');
      const r = preparar(m, apply);
      await expect(r.rodar()).rejects.toEqual(new CensoNaoAvaliado('sem-contas-amazon'));
      expect(m.leituras).toHaveLength(1);
      expect(saida).toEqual(['GATE amazon: NAO-AVALIADO sem-contas-amazon']);
      expect([r.linhas, r.chamadas]).toEqual([[], []]);
    },
  );

  it.each([false, true])('no counting link (apply=%s): the counts first, no row', async (apply) => {
    // Every link names a conta id that is gone: the counts say which one.
    const m = new MundoFake()
      .seed('integracao/C2', CONTA)
      .seed('produtos/P1', { integracoesComProduto: { C1: true } })
      .seed('produtos/P1/prodAmazon/a', link());
    const r = preparar(m, apply);
    await expect(r.rodar()).rejects.toEqual(new CensoNaoAvaliado('sem-vinculos'));
    expect(saida).toContain('amazon conta-invalida id=C1 motivo=inexistente vinculos=1');
    expect(saida.at(-1)).toBe('GATE amazon: NAO-AVALIADO sem-vinculos');
    expect([r.linhas, r.chamadas]).toEqual([[], []]);
  });
});

describe('--apply', () => {
  it('the findings first, then one guarded add per gap, bound to the TITULAR’s partition', async () => {
    const m = mundo();
    const r = preparar(m, true);
    await expect(r.rodar()).resolves.toMatchObject({ docsChanged: 2 });

    expect(r.chamadas.map((c) => [c.produtoId, c.contaId])).toEqual([
      ['P1', 'C1'],
      ['R1', 'C1'],
    ]);
    const lidas: string[] = [];
    for (const c of r.chamadas) {
      // The five rows of the dry run were in the file before the first add.
      expect(c.linhasAntes).toBe(5);
      // `isEqual`, never `toEqual`: the sentinels must be the union and the remove, by name.
      const { arrayUnion, arrayRemove } = c.sentinelas;
      expect((arrayUnion('C1') as FieldValue).isEqual(FieldValue.arrayUnion('C1'))).toBe(true);
      expect((arrayRemove('C1') as FieldValue).isEqual(FieldValue.arrayRemove('C1'))).toBe(true);

      m.leituras.length = 0;
      await expect(c.sobrevivem(m.tx)).resolves.toBe(true);
      lidas.push(...m.leituras.map((l) => l.caminho));
    }
    // R1 holds no link: its add is bound to the linked child.
    expect(lidas).toEqual(['produtos/P1/prodAmazon', 'produtos/F1/prodAmazon']);

    expect(r.linhas.slice(5)).toEqual([
      { kind: 'change', path: 'produtos/P1', field: 'aplicado', a: null, b: 'C1' },
      { kind: 'change', path: 'produtos/R1', field: 'aplicado', a: null, b: 'C1' },
    ]);
    expect(saida.at(-1)).toContain('adicionados=2 divergentes=0');
  });

  it('two contas on one root: each add is bound to the child that proves ITS conta', async () => {
    const m = new MundoFake()
      .seed('integracao/C1', CONTA)
      .seed('integracao/C2', CONTA)
      .seed('produtos/R1', {})
      .seed('produtos/F1', { integracoesComProduto: ['C1'], paiId: 'R1' })
      .seed('produtos/F1/prodAmazon/a', link())
      .seed('produtos/F2', { integracoesComProduto: ['C2'], paiId: 'R1' })
      .seed(
        'produtos/F2/prodAmazon/a',
        link({ contaAmazonOuterRef: 'integracao/C2', sku: 'SKU-2' }),
      );
    // Two adds, ONE changed produto, in both modes.
    await expect(preparar(m).rodar()).resolves.toMatchObject({ docsChanged: 1 });
    const r = preparar(m, true);
    await expect(r.rodar()).resolves.toMatchObject({ docsChanged: 1 });
    const lidas: unknown[] = [];
    for (const c of r.chamadas) {
      m.leituras.length = 0;
      await expect(c.sobrevivem(m.tx)).resolves.toBe(true);
      lidas.push([c.produtoId, c.contaId, ...m.leituras.map((l) => l.caminho)]);
    }
    expect(lidas).toEqual([
      ['R1', 'C1', 'produtos/F1/prodAmazon'],
      ['R1', 'C2', 'produtos/F2/prodAmazon'],
    ]);
    expect(
      r.linhas.filter((l) => l.b === 'amazon-skus-vinculados').map((l) => [l.path, l.a]),
    ).toEqual([
      ['integracao/C1', { conta: 'C1', skus: ['SKU-1'] }],
      ['integracao/C2', { conta: 'C2', skus: ['SKU-2'] }],
    ]);
  });

  it('a field that is no array: a row on the produto’s own field, and no add', async () => {
    const m = new MundoFake()
      .seed('integracao/C1', CONTA)
      .seed('produtos/P1', { integracoesComProduto: { C1: true } })
      .seed('produtos/P1/prodAmazon/a', link());
    const r = preparar(m, true);
    await expect(r.rodar()).resolves.toMatchObject({ docsChanged: 0 });
    expect(r.chamadas).toEqual([]);
    expect(r.linhas.map((l) => [l.path, l.field, l.b])).toEqual([
      ['produtos/P1', 'integracoesComProduto', 'amazon-campo-invalido'],
      ['integracao/C1', 'prodAmazon', 'amazon-skus-vinculados'],
    ]);
  });

  it('the exported run adds through the guarded core: one union for a live link, none for a gone one', async () => {
    const m = mundo();
    // The child's links, R1's only proof, go after the walk: only the core's own read sees it.
    m.antesDaTransacao = () => {
      for (const doc of ['a', 'b', 'c']) m.docs.delete(`produtos/F1/prodAmazon/${doc}`);
    };
    const r = preparar(m, true);
    await expect(run(r.ctx)).resolves.toMatchObject({ docsChanged: 1 });

    expect(m.escritas).toHaveLength(1);
    const { caminho, patch } = m.escritas[0]!;
    expect([caminho, Object.keys(patch)]).toEqual(['produtos/P1', ['integracoesComProduto']]);
    expect((patch.integracoesComProduto as FieldValue).isEqual(FieldValue.arrayUnion('C1'))).toBe(
      true,
    );
    expect(r.linhas.slice(5)).toEqual([
      { kind: 'change', path: 'produtos/P1', field: 'aplicado', a: null, b: 'C1' },
      {
        kind: 'skip',
        path: 'produtos/R1',
        field: 'integracoesComProduto',
        a: 'C1',
        b: 'divergente',
      },
    ]);
    expect(saida.at(-1)).toContain('adicionados=1 divergentes=1');
  });

  it('agreement: the real survivor confirms every planned gap, and declines once the link is gone', async () => {
    const m = mundo()
      // Shapes the plan counts: a ref form the backends do not query, and a link with no status.
      .seed('produtos/Q1', {})
      .seed('produtos/Q1/prodAmazon/a', link({ contaAmazonOuterRef: '/integracao/C1', sku: ' ' }))
      .seed('produtos/Q2', { integracoesComProduto: null })
      .seed('produtos/Q2/prodAmazon/a', { contaAmazonOuterRef: 'integracao/C1', sku: 'SKU-8' });
    const r = preparar(m, true);
    await r.rodar();
    expect(r.chamadas.map((c) => c.produtoId)).toEqual(['P1', 'Q1', 'Q2', 'R1']);
    for (const c of r.chamadas) await expect(c.sobrevivem(m.tx)).resolves.toBe(true);

    for (const p of [...m.docs.keys()]) if (p.includes('/prodAmazon/')) m.docs.delete(p);
    for (const c of r.chamadas) await expect(c.sobrevivem(m.tx)).resolves.toBe(false);
  });
});

import { FieldPath, FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  adicionarContaSeViva,
  sobrevivemAnunciosDoProduto,
  sobrevivemVinculosDoProdutoLi,
  type SentinelasDeArray,
} from '@delfrance/data/admin/produtos';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MigrationContext } from '../runner';
import {
  CAMPOS_DO_FILHO,
  CAMPOS_DO_PRODUTO,
  CAMPOS_DO_VINCULO,
  CONCORRENCIA,
  CensoNaoAvaliado,
  DEPENDENCIAS_DO_CENSO,
  NOME_DO_CENSO,
  SENTINELAS,
  criarCenso,
  type DependenciasDoCenso,
} from './migrate';
import { linhaDeFilhosPulados } from './opcoes';
import { CLASSE, censar, produtosDosVinculos, type VinculoLido } from './transform';

/**
 * The census's I/O, driven against a hand-written fake Firestore.
 *
 * `transform.test.ts` covers the decisions. This covers what the pure module cannot see: the
 * exact shape of every read (the key walk on its declared index, the masked point reads, the
 * per-root children query), that a dry run and `--report-only` write nothing and call no core,
 * that `--apply` calls the core's guarded add once per Shopee gap bound to the SHOPEE survivor
 * read, the two refusals, and the agreement between the census's verdict and the REAL shared
 * survivor read the guarded add re-checks.
 *
 * The fake APPLIES every `select` / `fieldMask` and every equality `where`, so a mask missing a
 * field the readers need would change a verdict here, and a field outside the masks (a name, a
 * SKU) can never reach a row.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares `import.meta.url` to
 * `process.argv[1]`, which is the vitest binary here, so `runMigration` does not fire.
 */

type Dados = Record<string, unknown>;

/** One `get()` the run sent, with everything it asked of the query. */
interface Leitura {
  readonly tipo: 'colecao' | 'grupo';
  readonly caminho: string;
  readonly select: readonly string[] | null;
  readonly where: ReadonlyArray<readonly [string, string, unknown]>;
  readonly orderBy: readonly unknown[];
  readonly limit: number | null;
  readonly startAfter: string | null;
  /** Every other narrowing method called (`offset`, `endAt`…). */
  readonly outros: readonly string[];
}

const OUTROS_ESTREITAMENTOS = ['limitToLast', 'offset', 'startAt', 'endAt', 'endBefore'] as const;

class MundoFake {
  /** Full document path → stored data. */
  readonly docs = new Map<string, Dados>();
  readonly leituras: Leitura[] = [];
  readonly getAlls: Array<{ caminhos: string[]; fieldMask: unknown }> = [];

  seed(caminho: string, dados: Dados): this {
    this.docs.set(caminho, dados);
    return this;
  }

  private snapshot(caminho: string, mascara: readonly string[] | null) {
    const bruto = this.docs.get(caminho) ?? {};
    const dados =
      mascara === null
        ? bruto
        : Object.fromEntries(Object.entries(bruto).filter(([k]) => mascara.includes(k)));
    return {
      id: caminho.split('/').at(-1)!,
      ref: { path: caminho },
      data: () => dados,
      get: (campo: string) => dados[campo],
    };
  }

  private consulta(
    tipo: Leitura['tipo'],
    caminho: string,
    estado: Omit<Leitura, 'tipo' | 'caminho'>,
  ) {
    const proximo = (mudanca: Partial<Omit<Leitura, 'tipo' | 'caminho'>>) =>
      this.consulta(tipo, caminho, { ...estado, ...mudanca });
    const outros = Object.fromEntries(
      OUTROS_ESTREITAMENTOS.map((nome) => [
        nome,
        () => proximo({ outros: [...estado.outros, nome] }),
      ]),
    );
    return {
      ...outros,
      path: caminho,
      select: (...campos: string[]) => proximo({ select: campos }),
      where: (campo: string, op: string, valor: unknown) =>
        proximo({ where: [...estado.where, [campo, op, valor] as const] }),
      orderBy: (campo: unknown) => proximo({ orderBy: [...estado.orderBy, campo] }),
      limit: (n: number) => proximo({ limit: n }),
      startAfter: (cursor: { ref: { path: string } }) => proximo({ startAfter: cursor.ref.path }),
      get: async () => {
        this.leituras.push({ tipo, caminho, ...estado });
        let caminhos = [...this.docs.keys()]
          .filter((p) => {
            const segs = p.split('/');
            if (tipo === 'grupo') return segs.length % 2 === 0 && segs.at(-2) === caminho;
            return p.startsWith(`${caminho}/`) && !p.slice(caminho.length + 1).includes('/');
          })
          .filter((p) =>
            estado.where.every(([campo, op, valor]) => {
              if (op !== '==') throw new Error(`o fake não sabe '${op}'`);
              return this.docs.get(p)?.[campo] === valor;
            }),
          )
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        if (estado.startAfter !== null) caminhos = caminhos.filter((p) => p > estado.startAfter!);
        if (estado.limit !== null) caminhos = caminhos.slice(0, estado.limit);
        const docs = caminhos.map((p) => this.snapshot(p, estado.select));
        await Promise.resolve();
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    };
  }

  private inicial = {
    select: null,
    where: [],
    orderBy: [],
    limit: null,
    startAfter: null,
    outros: [],
  } as const;

  collection(caminho: string) {
    return {
      ...this.consulta('colecao', caminho, this.inicial),
      doc: (id: string) => ({ id, path: `${caminho}/${id}` }),
    };
  }

  collectionGroup(id: string) {
    return this.consulta('grupo', id, this.inicial);
  }

  async getAll(...args: unknown[]) {
    const ultimo = args.at(-1) as { fieldMask?: unknown; path?: string } | undefined;
    const opcoes =
      ultimo && ultimo.path === undefined ? (args.pop() as { fieldMask?: unknown }) : {};
    const refs = args as Array<{ path: string }>;
    const mascara = (opcoes.fieldMask as string[] | undefined) ?? null;
    this.getAlls.push({ caminhos: refs.map((r) => r.path), fieldMask: opcoes.fieldMask });
    return refs.map((r) => ({
      ...this.snapshot(r.path, mascara),
      exists: this.docs.has(r.path),
      data: () => (this.docs.has(r.path) ? this.snapshot(r.path, mascara).data() : undefined),
    }));
  }

  /** A read-only `tx` for a survivor closure, which only reads through it. */
  tx(): Transaction {
    return { get: (alvo: { get: () => Promise<unknown> }) => alvo.get() } as unknown as Transaction;
  }

  get db(): Firestore {
    return this as unknown as Firestore;
  }

  /** The per-root children queries the run sent (read 4). */
  get consultasDeFilhos(): Leitura[] {
    return this.leituras.filter((l) => l.caminho === 'produtos' && l.where.length > 0);
  }
}

interface Linha {
  readonly kind: 'change' | 'skip';
  readonly path: string;
  readonly field: string;
  readonly a: unknown;
  readonly b: unknown;
}

/**
 * A `writer` that fails the test on any access but one: the census never writes through it. Its
 * guarded adds commit in their own transactions and are only COUNTED on it
 * (`registrarCommitExterno`); `registrados` holds that count.
 */
let registrados = 0;
const writerProibido = new Proxy(
  {},
  {
    get(_alvo, prop) {
      if (prop === 'registrarCommitExterno') {
        return (n = 1) => {
          registrados += n;
        };
      }
      throw new Error(`o censo tocou o writer (${String(prop)})`);
    },
  },
) as MigrationContext['writer'];

function contexto(
  mundo: MundoFake,
  modo: { apply?: boolean; reportOnly?: boolean } = {},
): { ctx: MigrationContext; linhas: Linha[] } {
  const linhas: Linha[] = [];
  const apply = modo.apply ?? false;
  const reportOnly = modo.reportOnly ?? false;
  return {
    linhas,
    ctx: {
      db: mundo.db,
      apply,
      reportOnly,
      sink: {
        changes: 0,
        skips: 0,
        change: (path: string, field: string, from: unknown, to: unknown) =>
          linhas.push({ kind: 'change', path, field, a: from, b: to }),
        skip: (path: string, field: string, value: unknown, reason: string) =>
          linhas.push({ kind: 'skip', path, field, a: value, b: reason }),
      } as unknown as MigrationContext['sink'],
      writer: writerProibido,
      args: { projectId: 'p', apply, reportOnly, targets: [] },
    },
  };
}

/** The core, as a spy: answers `true` unless `falsos` names the pair. */
function nucleoEspiao(falsos: ReadonlyArray<readonly [string, string]> = []) {
  const chamadas: Array<{
    produtoId: string;
    contaId: string;
    sentinelas: unknown;
    sobrevivem: unknown;
  }> = [];
  const sobreviventes: Array<{ produtoId: string; contaId: string; closure: unknown }> = [];
  const deps: DependenciasDoCenso = {
    sentinelas: SENTINELAS,
    sobrevivemAnunciosDoProduto: (db, produtoId, contaId) => {
      const closure = sobrevivemAnunciosDoProduto(db, produtoId, contaId);
      sobreviventes.push({ produtoId, contaId, closure });
      return closure;
    },
    adicionarContaSeViva: async (_db, produtoId, contaId, sobrevivem, sentinelas) => {
      chamadas.push({ produtoId, contaId, sentinelas, sobrevivem });
      return !falsos.some(([p, c]) => p === produtoId && c === contaId);
    },
  };
  return { deps, chamadas, sobreviventes };
}

/* --------------------------------- the world ------------------------------ */

const ITEM_ID = 2500139861;

/**
 * Two Shopee contas (S, T), one Mercado Livre (M), one Loja Integrada (L); no conta X exists.
 * Gaps: p1 lacks S (field absent), p2 lacks T (it holds only S), p4's field is a map. p3 is
 * healthy; its second listing is REMOVED. r is a root holding a live listing of S whose children
 * are f1 (lacks S) and f2 (holds S). c is a child (paiId p3) holding its own live listing. Each
 * link and produto also carries a name and a SKU the masks must keep out of every row.
 *
 * Every masked field decides a row here, so a mask that drops one changes the output: `paiId`
 * (c's root, and which produtos are roots), `item_id` (p5's draft), `estadoAnuncio` (p3's removed
 * listing), the conta ref (everything).
 */
function mundo(): MundoFake {
  const m = new MundoFake()
    .seed('integracao/S', { tipo: 5, nome: 'NOME-SECRETO' })
    .seed('integracao/T', { tipo: 5 })
    .seed('integracao/M', { tipo: 1 })
    .seed('integracao/L', { tipo: 3 });
  const link = (over: Dados = {}): Dados => ({
    contaProdutoShopeeOuterRef: 'documents/integracao/S',
    item_id: ITEM_ID,
    estadoAnuncio: 'ativo',
    item_name: 'NOME-SECRETO',
    item_sku: 'SKU-SECRETO',
    ...over,
  });
  const prod = (over: Dados = {}): Dados => ({
    nome: 'NOME-SECRETO',
    sku: 'SKU-SECRETO',
    paiId: null,
    ...over,
  });
  return (
    m
      .seed('produtos/p1', prod())
      .seed('produtos/p1/prodshopee/1', link())
      // A variashopee and a prodAmazon doc the census must never read.
      .seed('produtos/p1/variashopee/z', {
        contaVariacaoShopeeOuterRef: 'documents/integracao/T',
      })
      .seed('produtos/p1/prodAmazon/w', { contaAmazonOuterRef: 'documents/integracao/T' })
      .seed('produtos/p2', prod({ integracoesComProduto: ['S'] }))
      .seed('produtos/p2/prodshopee/2', link({ contaProdutoShopeeOuterRef: 'integracao/T' }))
      .seed('produtos/p3', prod({ integracoesComProduto: ['S'] }))
      .seed('produtos/p3/prodshopee/3', link())
      .seed(
        'produtos/p3/prodshopee/3b',
        link({ contaProdutoShopeeOuterRef: 'integracao/T', estadoAnuncio: 'removido' }),
      )
      .seed('produtos/p4', prod({ integracoesComProduto: { S: true } }))
      .seed('produtos/p4/prodshopee/4', link())
      // A draft, another collection's ref, and a conta whose doc is gone: none is added.
      .seed('produtos/p5', prod({ integracoesComProduto: [] }))
      .seed('produtos/p5/prodshopee/5', link({ item_id: null }))
      .seed(
        'produtos/p5/prodshopee/6',
        link({ contaProdutoShopeeOuterRef: 'documents/categorias/S' }),
      )
      .seed('produtos/p5/prodshopee/9', link({ contaProdutoShopeeOuterRef: 'integracao/X' }))
      .seed('produtos/c', prod({ paiId: 'p3', integracoesComProduto: ['S'] }))
      .seed('produtos/c/prodshopee/10', link())
      .seed('produtos/r', prod({ integracoesComProduto: ['S'] }))
      .seed('produtos/r/prodshopee/11', link())
      .seed('produtos/f1', prod({ paiId: 'r', integracoesComProduto: [] }))
      .seed('produtos/f2', prod({ paiId: 'r', integracoesComProduto: ['S'] }))
      // An orphan link: its produto is gone.
      .seed('produtos/sumiu/prodshopee/8', link())
  );
}

let saida: string[] = [];
beforeEach(() => {
  saida = [];
  registrados = 0;
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    saida.push(args.map(String).join(' '));
  });
});

/* -------------------------------------------------------------------------- */

describe('the reads', () => {
  it('the contas: integracao masked to tipo, no filter, no order', async () => {
    const m = mundo();
    await criarCenso(nucleoEspiao().deps)(contexto(m).ctx);
    expect(m.leituras.filter((l) => l.caminho === 'integracao')).toEqual([
      {
        tipo: 'colecao',
        caminho: 'integracao',
        select: ['tipo'],
        where: [],
        orderBy: [],
        limit: null,
        startAfter: null,
        outros: [],
      },
    ]);
  });

  it('the walk: collectionGroup prodshopee, masked, by document key, limit 300, startAfter the last doc', async () => {
    const m = new MundoFake().seed('integracao/S', { tipo: 5 });
    for (let i = 0; i < 301; i += 1) {
      const id = `p${String(i).padStart(3, '0')}`;
      m.seed(`produtos/${id}`, { integracoesComProduto: ['S'] });
      m.seed(`produtos/${id}/prodshopee/l`, {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: i + 1,
      });
    }
    await criarCenso(nucleoEspiao().deps)(contexto(m).ctx);

    const paginas = m.leituras.filter((l) => l.tipo === 'grupo');
    expect(paginas).toHaveLength(2);
    for (const p of paginas) {
      expect(p).toMatchObject({
        caminho: 'prodshopee',
        select: [...CAMPOS_DO_VINCULO],
        where: [],
        limit: 300,
        outros: [],
      });
      expect(p.orderBy).toEqual([FieldPath.documentId()]);
    }
    expect(paginas[0]!.startAfter).toBeNull();
    expect(paginas[1]!.startAfter).toBe('produtos/p299/prodshopee/l');
    expect(saida.join('\n')).toContain('anuncios-vivos=301');
    expect(saida.join('\n')).toContain('=> PASSA');
  });

  it('the mask is exactly what the two shared readers read', () => {
    expect([...CAMPOS_DO_VINCULO]).toEqual([
      'contaProdutoShopeeOuterRef',
      'item_id',
      'estadoAnuncio',
    ]);
    expect([...CAMPOS_DO_PRODUTO]).toEqual(['integracoesComProduto', 'paiId']);
    expect([...CAMPOS_DO_FILHO]).toEqual(['integracoesComProduto']);
  });

  it('the produtos: getAll masked to integracoesComProduto + paiId, in chunks of at most 200', async () => {
    const m = new MundoFake().seed('integracao/S', { tipo: 5 });
    for (let i = 0; i < 250; i += 1) {
      m.seed(`produtos/q${i}`, { integracoesComProduto: ['S'] });
      m.seed(`produtos/q${i}/prodshopee/l`, {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: i + 1,
      });
    }
    await criarCenso(nucleoEspiao().deps, { semFilhos: true })(contexto(m).ctx);
    expect(m.getAlls.map((g) => g.caminhos.length)).toEqual([200, 50]);
    for (const g of m.getAlls) expect(g.fieldMask).toEqual([...CAMPOS_DO_PRODUTO]);
  });

  it('read 4: one masked paiId equality per existing ROOT with a live listing; nothing else is read', async () => {
    const m = mundo();
    await criarCenso(nucleoEspiao().deps)(contexto(m).ctx);
    const filhos = m.consultasDeFilhos;
    // p1, p2, p3, p4 and r: roots with a live listing of S or T. Not p5 (no live listing of a
    // Shopee conta), not c (a child), not sumiu (gone).
    expect(filhos.map((l) => l.where)).toEqual(
      ['p1', 'p2', 'p3', 'p4', 'r'].map((id) => [['paiId', '==', id]]),
    );
    for (const l of filhos) {
      expect(l).toMatchObject({
        tipo: 'colecao',
        caminho: 'produtos',
        select: [...CAMPOS_DO_FILHO],
        orderBy: [],
        limit: null,
        outros: [],
      });
    }
    // The whole read set: the contas, the walk, the children. Never variashopee, never prodAmazon,
    // never a produto's own subcollection.
    expect(new Set(m.leituras.map((l) => `${l.tipo}:${l.caminho}`))).toEqual(
      new Set(['colecao:integracao', 'grupo:prodshopee', 'colecao:produtos']),
    );
  });
});

describe('dry run and --report-only', () => {
  it('the dry run writes one sorted row per finding, shopee-ausente as a change, and calls no core', async () => {
    const m = mundo();
    const { deps, chamadas } = nucleoEspiao();
    const { ctx, linhas } = contexto(m);
    await criarCenso(deps)(ctx);

    expect(chamadas).toEqual([]);
    expect(linhas.map((l) => [l.kind, l.path, l.kind === 'skip' ? l.b : l.field])).toEqual([
      ['skip', 'produtos/c', CLASSE.shopeeVinculoEmFilho],
      ['skip', 'produtos/f1', CLASSE.shopeeFilhoSemConta],
      ['change', 'produtos/p1', 'integracoesComProduto'],
      ['change', 'produtos/p2', 'integracoesComProduto'],
      ['skip', 'produtos/p4', CLASSE.shopeeCampoInvalido],
      ['skip', 'produtos/p5/prodshopee/6', CLASSE.shopeeContaIlegivel],
      ['skip', 'produtos/p5/prodshopee/9', CLASSE.shopeeContaInexistente],
      ['skip', 'produtos/sumiu/prodshopee/8', CLASSE.shopeeProdutoAusente],
    ]);
    // The change row: from = the stored value, to = the conta.
    expect(linhas.find((l) => l.path === 'produtos/p2')).toMatchObject({ a: ['S'], b: 'T' });
    // No name and no SKU ever reaches a row.
    expect(JSON.stringify(linhas)).not.toMatch(/SECRETO/);

    const texto = saida.join('\n');
    expect(texto).toContain(
      'GATE shopee: ausente=2 campo-invalido=1 contas-shopee=2 anuncios-vivos=6 produtos=7 => BLOQUEIA',
    );
    expect(texto).toContain('AVISO shopee: conta-inexistente=1');
    expect(texto).toContain('DRY-RUN: nada foi escrito.');
    expect(texto).not.toContain('FILHOS: NAO-AVALIADO');
    expect(registrados).toBe(0);
  });

  it('--report-only writes no row and calls no core, and still prints the gate', async () => {
    const m = mundo();
    const { deps, chamadas } = nucleoEspiao();
    const { ctx, linhas } = contexto(m, { reportOnly: true });
    await criarCenso(deps)(ctx);
    expect(linhas).toEqual([]);
    expect(chamadas).toEqual([]);
    expect(saida.join('\n')).toContain('=> BLOQUEIA');
    expect(saida.join('\n')).toContain('REPORT-ONLY: nada foi escrito.');
  });
});

describe('read 4 is optional: never under --apply, skipped on request', () => {
  it('--apply sends no children query, and says the class was not read', async () => {
    const m = mundo();
    await criarCenso(nucleoEspiao().deps)(contexto(m, { apply: true }).ctx);
    expect(m.consultasDeFilhos).toEqual([]);
    expect(saida).toContain(linhaDeFilhosPulados('apply'));
  });

  it.each([[{}], [{ reportOnly: true }]])(
    '--sem-filhos on %j sends no children query, and says so',
    async (modo) => {
      const m = mundo();
      await criarCenso(nucleoEspiao().deps, { semFilhos: true })(contexto(m, modo).ctx);
      expect(m.consultasDeFilhos).toEqual([]);
      expect(saida).toContain(linhaDeFilhosPulados('sem-filhos'));
    },
  );

  it('skipping it changes no gate and no plan; only the shopee-filho-sem-conta rows go', async () => {
    const com = contexto(mundo());
    await criarCenso(nucleoEspiao().deps)(com.ctx);
    const sem = contexto(mundo());
    await criarCenso(nucleoEspiao().deps, { semFilhos: true })(sem.ctx);
    expect(sem.linhas).toEqual(com.linhas.filter((l) => l.b !== CLASSE.shopeeFilhoSemConta));
    expect(com.linhas.some((l) => l.b === CLASSE.shopeeFilhoSemConta)).toBe(true);
  });
});

describe('--apply', () => {
  it('calls the core once per shopee-ausente pair, bound to the SHOPEE survivor read and the sentinels', async () => {
    const m = mundo();
    const { deps, chamadas, sobreviventes } = nucleoEspiao();
    const { ctx, linhas } = contexto(m, { apply: true });
    await criarCenso(deps)(ctx);

    expect(chamadas.map((c) => [c.produtoId, c.contaId])).toEqual([
      ['p1', 'S'],
      ['p2', 'T'],
    ]);
    for (const [i, c] of chamadas.entries()) {
      expect(c.sentinelas).toBe(SENTINELAS);
      // The closure handed to the core is the one the survivor binding built for THIS pair.
      expect(c.sobrevivem).toBe(sobreviventes[i]!.closure);
      expect(sobreviventes[i]).toMatchObject({ produtoId: c.produtoId, contaId: c.contaId });
    }
    expect(linhas.filter((l) => l.field === 'aplicado').map((l) => [l.path, l.b])).toEqual([
      ['produtos/p1', 'S'],
      ['produtos/p2', 'T'],
    ]);
    expect(registrados).toBe(2);
    expect(saida.join('\n')).toContain('adicionados=2 divergentes=0');
  });

  it('a core false is a divergente row, never a change', async () => {
    const m = mundo();
    const { deps } = nucleoEspiao([['p2', 'T']]);
    const { ctx, linhas } = contexto(m, { apply: true });
    await criarCenso(deps)(ctx);
    expect(linhas.filter((l) => l.b === 'divergente').map((l) => [l.path, l.a])).toEqual([
      ['produtos/p2', 'T'],
    ]);
    expect(registrados).toBe(1);
    expect(saida.join('\n')).toContain('adicionados=1 divergentes=1');
  });

  it('anything the core throws aborts the run as is, after the started adds settle', async () => {
    const m = mundo();
    const erro = new Error('UNAVAILABLE');
    const deps: DependenciasDoCenso = {
      ...nucleoEspiao().deps,
      adicionarContaSeViva: async (_db, produtoId) => {
        if (produtoId === 'p2') throw erro;
        return true;
      },
    };
    const { ctx, linhas } = contexto(m, { apply: true });
    await expect(criarCenso(deps)(ctx)).rejects.toBe(erro);
    expect(linhas.filter((l) => l.b === 'falhou').map((l) => l.path)).toEqual(['produtos/p2']);
    expect(saida.join('\n')).toContain('ABORTADO');
  });

  it(`at most ${CONCORRENCIA} produtos at once in the adds`, async () => {
    const m = new MundoFake().seed('integracao/S', { tipo: 5 });
    for (let i = 0; i < 20; i += 1) {
      m.seed(`produtos/g${i}`, {});
      m.seed(`produtos/g${i}/prodshopee/l`, {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: i + 1,
      });
    }
    let emVoo = 0;
    let pico = 0;
    const deps: DependenciasDoCenso = {
      ...nucleoEspiao().deps,
      adicionarContaSeViva: async () => {
        emVoo += 1;
        pico = Math.max(pico, emVoo);
        await new Promise((r) => setTimeout(r, 1));
        emVoo -= 1;
        return true;
      },
    };
    await criarCenso(deps)(contexto(m, { apply: true }).ctx);
    expect(pico).toBe(CONCORRENCIA);
  });
});

describe('the refusals (exit 1, before any write, in every mode)', () => {
  it.each([[{}], [{ apply: true }], [{ reportOnly: true }]])(
    'no Shopee conta ⇒ sem-contas-shopee, before the walk (%j)',
    async (modo) => {
      const m = mundo();
      for (const id of ['S', 'T']) m.docs.delete(`integracao/${id}`);
      const { deps, chamadas } = nucleoEspiao();
      const { ctx, linhas } = contexto(m, modo);
      await expect(criarCenso(deps)(ctx)).rejects.toBeInstanceOf(CensoNaoAvaliado);
      expect(m.leituras.filter((l) => l.tipo === 'grupo')).toEqual([]);
      expect(linhas).toEqual([]);
      expect(chamadas).toEqual([]);
      expect(saida).toContain('GATE shopee: NAO-AVALIADO sem-contas-shopee contas-shopee=0');
    },
  );

  it.each([[{}], [{ apply: true }], [{ reportOnly: true }]])(
    'no live listing judged ⇒ sem-anuncios-vivos, before read 4, with the warning (%j)',
    async (modo) => {
      const m = new MundoFake()
        .seed('integracao/S', { tipo: 5 })
        .seed('produtos/a', {})
        .seed('produtos/a/prodshopee/1', {
          contaProdutoShopeeOuterRef: 'documents/integracao/RECRIADA',
          item_id: 1,
        })
        .seed('produtos/b', {})
        .seed('produtos/b/prodshopee/1', {
          contaProdutoShopeeOuterRef: 'documents/integracao/S',
          item_id: 2,
          estadoAnuncio: 'removido',
        });
      const { deps, chamadas } = nucleoEspiao();
      const { ctx, linhas } = contexto(m, modo);
      const erro = await criarCenso(deps)(ctx).then(
        () => null,
        (e: unknown) => e,
      );
      expect(erro).toBeInstanceOf(CensoNaoAvaliado);
      expect((erro as CensoNaoAvaliado).motivo).toBe('sem-anuncios-vivos');
      expect(m.consultasDeFilhos).toEqual([]);
      expect(linhas).toEqual([]);
      expect(chamadas).toEqual([]);
      const texto = saida.join('\n');
      expect(texto).toContain('GATE shopee: NAO-AVALIADO sem-anuncios-vivos contas-shopee=1');
      expect(texto).toContain('AVISO shopee: conta-inexistente=1');
      expect(texto).toContain('shopee conta=RECRIADA shopee-conta-inexistente=1');
    },
  );
});

describe('the census and the REAL shared survivor read agree', () => {
  /** The world's links, read back as the walk would (masked), and the census over them. */
  async function censoDoMundo(m: MundoFake) {
    const vinculos: VinculoLido[] = (
      await m
        .collectionGroup('prodshopee')
        .select(...CAMPOS_DO_VINCULO)
        .get()
    ).docs.map((d) => ({ caminho: d.ref.path, dados: d.data() }));
    const produtos = new Map(
      produtosDosVinculos(vinculos).map((id) => {
        const dados = m.docs.get(`produtos/${id}`);
        return [
          id,
          {
            existe: dados !== undefined,
            integracoesComProduto: dados?.integracoesComProduto,
            paiId: dados?.paiId,
          },
        ] as const;
      }),
    );
    return censar({
      contas: [
        { id: 'S', tipo: 5 },
        { id: 'T', tipo: 5 },
      ],
      vinculos,
      produtos,
      filhos: null,
    });
  }

  const sobrevive = (m: MundoFake, produtoId: string, contaId: string) =>
    sobrevivemAnunciosDoProduto(m.db, produtoId, contaId)(m.tx());

  it('every shopee-ausente the census reports, the survivor confirms: every stored form', async () => {
    const m = new MundoFake()
      .seed('produtos/c1', {})
      .seed('produtos/c1/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: 1,
      })
      .seed('produtos/c2', {})
      .seed('produtos/c2/prodshopee/1', { contaProdutoShopeeOuterRef: 'integracao/S', item_id: 2 })
      .seed('produtos/c3', {})
      .seed('produtos/c3/prodshopee/1', {
        contaProdutoShopeeOuterRef: '/documents/integracao/S',
        item_id: 3,
      })
      .seed('produtos/c4', {})
      .seed('produtos/c4/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: 4,
        estadoAnuncio: null,
      })
      .seed('produtos/c5', { integracoesComProduto: ['integracao/T'] })
      .seed('produtos/c5/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/T',
        item_id: 5,
        estadoAnuncio: 'pausado',
      });
    const r = await censoDoMundo(m);
    expect(r.plano).toHaveLength(5);
    for (const { produtoId, contaId } of r.plano) {
      expect(await sobrevive(m, produtoId, contaId), `${produtoId}/${contaId}`).toBe(true);
    }
  });

  it('⚠️ NEAR-MISS: a link the census does not count, the survivor does not count either', async () => {
    const m = new MundoFake()
      .seed('produtos/n1', {})
      .seed('produtos/n1/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: 1,
        estadoAnuncio: 'removido',
      })
      .seed('produtos/n2', {})
      .seed('produtos/n2/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: null,
      })
      .seed('produtos/n3', {})
      .seed('produtos/n3/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/S',
        item_id: '3',
      })
      .seed('produtos/n4', {})
      .seed('produtos/n4/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/categorias/S',
        item_id: 4,
      })
      .seed('produtos/n5', {})
      .seed('produtos/n5/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/T',
        item_id: 5,
      })
      // Keeps the census evaluated; not part of the near-miss set.
      .seed('produtos/ok', { integracoesComProduto: ['T'] })
      .seed('produtos/ok/prodshopee/1', {
        contaProdutoShopeeOuterRef: 'documents/integracao/T',
        item_id: 9,
      });
    const r = await censoDoMundo(m);
    const planejados = new Set(r.plano.map((a) => `${a.produtoId}/${a.contaId}`));
    for (const produtoId of ['n1', 'n2', 'n3', 'n4', 'n5']) {
      expect(planejados.has(`${produtoId}/S`), produtoId).toBe(false);
      expect(await sobrevive(m, produtoId, 'S'), produtoId).toBe(false);
    }
    // n5's listing is T's: the census plans T there, and the survivor agrees.
    expect(planejados.has('n5/T')).toBe(true);
    expect(await sobrevive(m, 'n5', 'T')).toBe(true);
  });
});

describe('the bindings', () => {
  it('the default dependencies are the shared core and the shared SHOPEE survivor read', () => {
    expect(DEPENDENCIAS_DO_CENSO.adicionarContaSeViva).toBe(adicionarContaSeViva);
    expect(DEPENDENCIAS_DO_CENSO.sobrevivemAnunciosDoProduto).toBe(sobrevivemAnunciosDoProduto);
    // ⚠️ NEAR-MISS: the Loja Integrada survivor has the same signature and would compile here,
    // while it reads another subcollection and would answer `false` for every Shopee gap.
    expect(DEPENDENCIAS_DO_CENSO.sobrevivemAnunciosDoProduto).not.toBe(
      sobrevivemVinculosDoProdutoLi,
    );
    expect(DEPENDENCIAS_DO_CENSO.sentinelas).toBe(SENTINELAS);
  });

  it('⚠️ the sentinels are not swapped: the add path unions, the remove path removes', () => {
    const s: SentinelasDeArray = SENTINELAS;
    expect((s.arrayUnion('C') as FieldValue).isEqual(FieldValue.arrayUnion('C'))).toBe(true);
    expect((s.arrayRemove('C') as FieldValue).isEqual(FieldValue.arrayRemove('C'))).toBe(true);
    expect((s.arrayUnion('C') as FieldValue).isEqual(FieldValue.arrayRemove('C'))).toBe(false);
  });

  it('logs under the census name', () => {
    expect(NOME_DO_CENSO).toBe('shopee-integracoes-com-produto');
  });
});

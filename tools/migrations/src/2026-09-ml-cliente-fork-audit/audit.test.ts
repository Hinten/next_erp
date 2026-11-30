import { describe, expect, it } from 'vitest';

import { MigrationArgError, type MigrationContext } from '../runner';
import { CAMPOS_DO_CLIENTE, CAMPOS_DO_MIRROR, CAMPOS_DO_PEDIDO, run } from './audit';

/**
 * ⚠️ This suite exists because an audit script is written once and RUN once,
 * months later, under time pressure inside the migration window. A version that
 * only typechecks is a version nobody has ever executed — so the walk itself is
 * driven here against an in-memory Firestore, page boundary included.
 *
 * Importing `audit.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here, so
 * `runMigration` does not fire.
 */

/* ------------------------------ fake Firestore ----------------------------- */

type Dados = Record<string, unknown>;

interface FakeRef {
  readonly path: string;
  readonly id: string;
  readonly parent: { id: string; parent: FakeRef | null };
}

function ref(path: string): FakeRef {
  const segs = path.split('/');
  const id = segs[segs.length - 1]!;
  const colId = segs[segs.length - 2] ?? '';
  const paiPath = segs.slice(0, -2).join('/');
  return {
    path,
    id,
    parent: { id: colId, parent: paiPath === '' ? null : ref(paiPath) },
  };
}

function ehMapa(v: unknown): v is Dados {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * A dotted field read, as `DocumentSnapshot.get` does it: `undefined` as soon as
 * a segment is missing or its parent is not a map.
 */
function lerCampo(dados: Dados | undefined, campo: string): unknown {
  let atual: unknown = dados;
  for (const seg of campo.split('.')) {
    if (!ehMapa(atual)) return undefined;
    atual = atual[seg];
  }
  return atual;
}

/**
 * What a `select(...)` / `fieldMask` hands back: ONLY the listed (dotted)
 * fields, nested the way Firestore nests them — `select('buyer.id')` yields
 * `{ buyer: { id } }`. A listed field that is absent stays absent. `null` means
 * "no projection" and returns the whole document.
 */
function projetar(dados: Dados, campos: readonly string[] | null): Dados {
  if (campos == null) return dados;
  const saida: Dados = {};
  for (const campo of campos) {
    const valor = lerCampo(dados, campo);
    if (valor === undefined) continue;
    const segs = campo.split('.');
    let alvo = saida;
    for (const seg of segs.slice(0, -1)) {
      if (!ehMapa(alvo[seg])) alvo[seg] = {};
      alvo = alvo[seg] as Dados;
    }
    alvo[segs[segs.length - 1]!] = valor;
  }
  return saida;
}

function snap(path: string, bruto: Dados | undefined, campos: readonly string[] | null) {
  // A projected snapshot of an EXISTING document still exists, even when none of
  // the listed fields is on it; a missing document stays missing.
  const dados = bruto === undefined ? undefined : projetar(bruto, campos);
  return {
    id: ref(path).id,
    ref: ref(path),
    exists: dados !== undefined,
    data: () => dados,
    get: (campo: string) => lerCampo(dados, campo),
  };
}

/** One read the script issued, and the projection it asked for. */
interface Leitura {
  readonly via: 'query' | 'getAll';
  /** The collection (group) id, or `pedidos` for a `getAll`. */
  readonly alvo: string;
  /** `null` = the script asked for whole documents. */
  readonly campos: readonly string[] | null;
}

interface FakeOpcoes {
  /**
   * `false` turns projection OFF — every read returns whole documents. The
   * baseline the projected run is compared against.
   */
  readonly projetar?: boolean;
  /**
   * Rewrites the projection the SCRIPT asked for before it is applied — the
   * near-miss hook: drop one field and prove the verdict changes.
   */
  readonly alterarProjecao?: (campos: readonly string[]) => readonly string[];
}

class FakeDb {
  /** Full doc path → data. One flat store; the queries slice it by prefix. */
  readonly docs = new Map<string, Dados>();
  /** Every `.get()` issued, so a page-boundary regression is visible. */
  queries = 0;
  /** Every read with the projection the script REQUESTED (before any rewrite). */
  readonly leituras: Leitura[] = [];

  constructor(private readonly opcoes: FakeOpcoes = {}) {}

  seed(path: string, dados: Dados): void {
    this.docs.set(path, dados);
  }

  /** The projection actually applied, after the options had their say. */
  private aplicada(pedida: readonly string[] | null): readonly string[] | null {
    if (pedida == null || this.opcoes.projetar === false) return null;
    return this.opcoes.alterarProjecao ? this.opcoes.alterarProjecao(pedida) : pedida;
  }

  private query(alvo: string, filtrar: (path: string) => boolean) {
    const self = this;
    let limite: number | null = null;
    let depois: string | null = null;
    let campos: readonly string[] | null = null;
    const q = {
      select: (...fs: string[]) => {
        campos = fs;
        return q;
      },
      orderBy: () => q,
      limit: (n: number) => {
        limite = n;
        return q;
      },
      startAfter: (cursor: { ref: FakeRef }) => {
        depois = cursor.ref.path;
        return q;
      },
      get: async () => {
        self.queries += 1;
        self.leituras.push({ via: 'query', alvo, campos });
        const aplicada = self.aplicada(campos);
        let paths = [...self.docs.keys()].filter(filtrar).sort();
        if (depois != null) paths = paths.filter((p) => p > depois!);
        if (limite != null) paths = paths.slice(0, limite);
        const docs = paths.map((p) => snap(p, self.docs.get(p), aplicada));
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
    return q;
  }

  collection(nome: string) {
    // Top-level collection: exactly two path segments, first one matching.
    return this.query(nome, (p) => {
      const s = p.split('/');
      return s.length === 2 && s[0] === nome;
    });
  }

  collectionGroup(nome: string) {
    // Any depth, as long as the collection segment (second-to-last) matches.
    return this.query(nome, (p) => {
      const s = p.split('/');
      return s.length >= 2 && s[s.length - 2] === nome;
    });
  }

  doc(path: string) {
    return ref(path);
  }

  /**
   * `getAll(...refs, readOptions?)`, as the Admin SDK takes it: a trailing plain
   * object without a `path` is the `ReadOptions`, never a ref.
   */
  async getAll(...args: (FakeRef | { fieldMask?: string[] })[]) {
    this.queries += 1;
    const ultimo = args[args.length - 1];
    const temOpcoes = ultimo !== undefined && !('path' in ultimo);
    const refs = (temOpcoes ? args.slice(0, -1) : args) as FakeRef[];
    const campos = temOpcoes ? ((ultimo as { fieldMask?: string[] }).fieldMask ?? null) : null;
    const alvos = new Set(refs.map((r) => r.parent.id));
    this.leituras.push({ via: 'getAll', alvo: [...alvos].join(','), campos });
    const aplicada = this.aplicada(campos);
    return refs.map((r) => snap(r.path, this.docs.get(r.path), aplicada));
  }
}

/* --------------------------------- harness -------------------------------- */

interface Linha {
  tipo: 'change' | 'skip';
  path: string;
  kind: string;
  extra: unknown;
}

function ctx(fake: FakeDb, over: Partial<MigrationContext> = {}) {
  const linhas: Linha[] = [];
  const sink = {
    changes: 0,
    skips: 0,
    change(path: string, field: string, _from: unknown, to: unknown) {
      sink.changes += 1;
      linhas.push({ tipo: 'change', path, kind: field, extra: to });
    },
    skip(path: string, field: string, _value: unknown, _reason: string) {
      sink.skips += 1;
      linhas.push({ tipo: 'skip', path, kind: field, extra: null });
    },
  };
  const base = {
    db: fake as unknown as MigrationContext['db'],
    apply: false,
    reportOnly: false,
    sink: sink as unknown as MigrationContext['sink'],
    writer: null as unknown as MigrationContext['writer'],
    args: { projectId: 'p', apply: false, reportOnly: false, targets: [] },
    ...over,
  } as MigrationContext;
  return { ctx: base, linhas, sink };
}

/** A pedido with one ML mirror doc naming `buyerId`. */
function seedPedidoMl(
  fake: FakeDb,
  pedidoId: string,
  buyerId: unknown,
  clienteOuterRef: string | null,
): void {
  fake.seed(`pedidos/${pedidoId}`, { clientePedidoOuterRef: clienteOuterRef });
  fake.seed(`pedidos/${pedidoId}/orderML/1`, { buyer: { id: buyerId } });
}

const BUYER = 301110805;

describe('ml-cliente-fork audit — the guard', () => {
  it('⚠️ REJECTS --apply instead of silently ignoring it', async () => {
    const { ctx: c } = ctx(new FakeDb(), { apply: true });
    await expect(run(c)).rejects.toThrow(MigrationArgError);
    await expect(run(c)).rejects.toThrow(/AUDIT, not a migration/);
  });

  it('says WHY — a repair moves pedidos, conversas and endereços', async () => {
    const { ctx: c } = ctx(new FakeDb(), { apply: true });
    await expect(run(c)).rejects.toThrow(/pedidos, conversas and endereços/);
  });
});

describe('ml-cliente-fork audit — the walk', () => {
  it('classifies the four shapes that matter, and writes nothing', async () => {
    const fake = new FakeDb();
    // ok — the pedido's cliente owns the id.
    fake.seed('clientes/cli-ok', { idMercadoLivre: String(BUYER) });
    seedPedidoMl(fake, 'ped-ok', BUYER, 'documents/clientes/cli-ok');
    // fork — the question's cliente owns it, the pedido points elsewhere.
    fake.seed('clientes/cli-pergunta', { idMercadoLivre: '555000111' });
    fake.seed('clientes/cli-pedido', { idMercadoLivre: null });
    seedPedidoMl(fake, 'ped-fork', 555000111, 'documents/clientes/cli-pedido');
    // nao-carimbado — nobody owns it (the common pre-#1407 shape).
    fake.seed('clientes/cli-sozinho', { idMercadoLivre: null });
    seedPedidoMl(fake, 'ped-novo', 777888999, 'documents/clientes/cli-sozinho');
    // dono-duplicado — two clientes carry one id.
    fake.seed('clientes/cli-dup-a', { idMercadoLivre: '111222333' });
    fake.seed('clientes/cli-dup-b', { idMercadoLivre: '111222333' });
    seedPedidoMl(fake, 'ped-dup', 111222333, 'documents/clientes/cli-dup-a');
    // A NON-ML pedido: no mirror, so it must never be fetched or classified.
    fake.seed('pedidos/ped-manual', { clientePedidoOuterRef: 'documents/clientes/cli-ok' });

    const { ctx: c, linhas, sink } = ctx(fake);
    const resumo = await run(c);

    const porPath = new Map(linhas.map((l) => [l.path, l]));
    expect(porPath.get('pedidos/ped-ok')?.kind).toBe('ok');
    expect(porPath.get('pedidos/ped-fork')?.kind).toBe('fork');
    expect(porPath.get('pedidos/ped-novo')?.kind).toBe('nao-carimbado');
    expect(porPath.get('pedidos/ped-dup')?.kind).toBe('dono-duplicado');
    // The manual pedido has no orderML mirror — invisible to this audit.
    expect(porPath.has('pedidos/ped-manual')).toBe(false);

    // The fork row names BOTH documents, which is what makes it actionable.
    expect(porPath.get('pedidos/ped-fork')?.extra).toMatchObject({
      clienteDoPedido: 'cli-pedido',
      donos: ['cli-pergunta'],
    });

    // Findings are `change`, clean rows are `skip`, and the two reconcile with
    // the ML pedido count — the README's verification step.
    expect(resumo.docsScanned).toBe(4);
    // TWO findings, not three: `nao-carimbado` is deliberately not one. It is
    // the big benign background population — it self-heals on the next import
    // once #1407 deploys — and counting it as a finding would drown the forks
    // it is there to make visible. The per-kind tally still reports it.
    expect(resumo.docsChanged).toBe(2);
    expect(sink.changes + sink.skips).toBe(4);
    // Neither `ok` nor `nao-carimbado` may be a finding.
    expect(porPath.get('pedidos/ped-ok')?.tipo).toBe('skip');
    expect(porPath.get('pedidos/ped-novo')?.tipo).toBe('skip');
    expect(porPath.get('pedidos/ped-fork')?.tipo).toBe('change');
    expect(porPath.get('pedidos/ped-dup')?.tipo).toBe('change');
  });

  it('accepts the bare `clientes/<id>` outerRef the legacy corpus also carries', async () => {
    const fake = new FakeDb();
    fake.seed('clientes/cli-legado', { idMercadoLivre: String(BUYER) });
    seedPedidoMl(fake, 'ped-legado', BUYER, 'clientes/cli-legado');

    const { linhas, ctx: c } = ctx(fake);
    await run(c);

    expect(linhas[0]?.kind).toBe('ok');
  });

  it('reads a pedido whose cliente link is missing as pedido-sem-cliente', async () => {
    const fake = new FakeDb();
    seedPedidoMl(fake, 'ped-orfao', BUYER, null);

    const { linhas, ctx: c } = ctx(fake);
    await run(c);

    expect(linhas[0]?.kind).toBe('pedido-sem-cliente');
  });

  it('pages past the 300-doc boundary on BOTH scans', async () => {
    // The cursor is the part of a one-shot script that fails silently: a broken
    // `startAfter` truncates the report at exactly one page and still exits 0,
    // so the number looks plausible. 350 of each forces a second page.
    const fake = new FakeDb();
    for (let i = 0; i < 350; i += 1) {
      const n = String(i).padStart(4, '0');
      fake.seed(`clientes/cli-${n}`, { idMercadoLivre: `9${n}` });
      seedPedidoMl(fake, `ped-${n}`, Number(`9${n}`), `documents/clientes/cli-${n}`);
    }

    const { ctx: c, linhas } = ctx(fake);
    const resumo = await run(c);

    expect(resumo.docsScanned).toBe(350);
    expect(linhas).toHaveLength(350);
    // All of them resolve — a truncated clientes scan would turn the tail into
    // `cliente-ausente`, which is exactly the plausible-looking wrong answer.
    expect(linhas.every((l) => l.kind === 'ok')).toBe(true);
  });

  it('an ORPHANED mirror is debris, not a finding about a pedido that is gone', async () => {
    // `pedidoMeta` declares a cascade over `pedidos/{id}/orderML` and states
    // outright that it is NOT enforced — there is no `onPedidoDeleted` trigger
    // (rejected: `nfev4` holds fiscal records the business must retain), and
    // `caroGenericoTriggers.ts` registers only integracao, int_frete,
    // metodoPagamento and conversa. So every deleted ML pedido still has its
    // mirror on disk, and the Firestore import carries it across the window.
    //
    // `getAll` returns a snapshot for a missing document, so without the
    // `snap.exists` check this classified as `pedido-sem-cliente` — an
    // ACTIONABLE finding, counted in `docsChanged`, about a pedido that does not
    // exist. It would have inflated the one number this audit produces.
    const fake = new FakeDb();
    fake.seed('pedidos/ped-orfao/orderML/1', { buyer: { id: BUYER } });
    // A healthy pedido alongside it, so the count below is not vacuously zero.
    fake.seed('clientes/cli-ok', { idMercadoLivre: String(BUYER) });
    seedPedidoMl(fake, 'ped-vivo', BUYER, 'documents/clientes/cli-ok');

    const { ctx: c, linhas } = ctx(fake);
    const resumo = await run(c);

    const porPath = new Map(linhas.map((l) => [l.path, l]));
    expect(porPath.get('pedidos/ped-orfao')?.kind).toBe('pedido-ausente');
    expect(porPath.get('pedidos/ped-orfao')?.tipo).toBe('skip');
    expect(porPath.get('pedidos/ped-vivo')?.kind).toBe('ok');
    // Both were examined; neither is a finding.
    expect(resumo.docsScanned).toBe(2);
    expect(resumo.docsChanged).toBe(0);
  });

  it('recognises an owner whose stored id is PADDED — the #1087-era hazard', async () => {
    // `buildClienteUpdatePatch` stores the id trimmed precisely because a raw
    // `'  301110805  '` made every later lookup miss. Rows written before that
    // are still on disk, so the index has to fold the same way the cascade leg
    // does — otherwise the owner is invisible and a healthy pedido is reported
    // as `nao-carimbado`, understating the real fork count.
    const fake = new FakeDb();
    fake.seed('clientes/cli-padded', { idMercadoLivre: `  ${BUYER}  ` });
    fake.seed('clientes/cli-pedido', { idMercadoLivre: null });
    seedPedidoMl(fake, 'ped-x', BUYER, 'documents/clientes/cli-pedido');

    const { ctx: c, linhas } = ctx(fake);
    await run(c);

    // Found, and correctly named as the other owner — not missed as unstamped.
    expect(linhas[0]?.kind).toBe('fork');
    expect(linhas[0]?.extra).toMatchObject({ donos: ['cli-padded'] });
  });

  it('a NEAR-MISS stored id is a different buyer, not the same one', async () => {
    // The other half of the fold: trimming must not start folding distinct
    // accounts together. A trailing digit is what a rounded id looks like.
    const fake = new FakeDb();
    fake.seed('clientes/cli-quase', { idMercadoLivre: `${BUYER}0` });
    fake.seed('clientes/cli-pedido', { idMercadoLivre: null });
    seedPedidoMl(fake, 'ped-y', BUYER, 'documents/clientes/cli-pedido');

    const { ctx: c, linhas } = ctx(fake);
    await run(c);

    // Nobody owns THIS id, so it is unstamped — never a fork onto `cli-quase`.
    expect(linhas[0]?.kind).toBe('nao-carimbado');
  });

  it('treats a PACK’s repeated mirrors as one buyer, not as divergence', async () => {
    const fake = new FakeDb();
    fake.seed('clientes/cli-pack', { idMercadoLivre: String(BUYER) });
    fake.seed('pedidos/ped-pack', { clientePedidoOuterRef: 'documents/clientes/cli-pack' });
    fake.seed('pedidos/ped-pack/orderML/1', { buyer: { id: BUYER } });
    fake.seed('pedidos/ped-pack/orderML/2', { buyer: { id: BUYER } });
    fake.seed('pedidos/ped-pack/orderML/3', { buyer: { id: BUYER } });

    const { ctx: c, linhas } = ctx(fake);
    const resumo = await run(c);

    // THREE mirror docs, ONE pedido row — a pack must not be counted per order.
    expect(resumo.docsScanned).toBe(1);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]?.kind).toBe('ok');
  });
});

/* ------------------------------- projections ------------------------------- */

/**
 * Bulk that a projection must drop: what makes an `orderML` mirror and a pedido
 * multi-KiB in production. Seeded on every fixture below so a broken projection
 * is visible as data, not only as a verdict.
 */
const PESO_MIRROR = {
  order_items: [{ item: { id: 'MLB1', title: 'x' }, quantity: 2 }],
  payments: [{ id: 1, total_paid_amount: 10 }],
  shipping: { id: 42 },
};
const PESO_PEDIDO = { itens: { a: { qtd: 1 } }, historicoEstadoPedido: [{ data: 1 }] };

/**
 * Every verdict the walk can reach, plus the read-shape edge cases (legacy bare
 * outerRef, padded stored id, a pack, a non-map `buyer`). The projected run must
 * reproduce the whole-document run row for row.
 */
function seedTodosOsKinds(fake: FakeDb): void {
  const pedido = (id: string, outerRef: string | null) =>
    fake.seed(`pedidos/${id}`, { clientePedidoOuterRef: outerRef, ...PESO_PEDIDO });
  const mirror = (pedidoId: string, n: number, buyer: unknown) =>
    fake.seed(`pedidos/${pedidoId}/orderML/${n}`, { buyer, ...PESO_MIRROR });
  const cliente = (id: string, idMl: unknown) =>
    fake.seed(`clientes/${id}`, { idMercadoLivre: idMl, nome: 'n', telefone: '+55' });

  // ok
  cliente('cli-ok', String(BUYER));
  pedido('ped-ok', 'documents/clientes/cli-ok');
  mirror('ped-ok', 1, { id: BUYER, nickname: 'NICK' });
  // ok via the legacy bare outerRef
  cliente('cli-legado', '444');
  pedido('ped-legado', 'clientes/cli-legado');
  mirror('ped-legado', 1, { id: 444 });
  // ok as a pack: three mirrors, one buyer
  cliente('cli-pack', '555');
  pedido('ped-pack', 'documents/clientes/cli-pack');
  for (const n of [1, 2, 3]) mirror('ped-pack', n, { id: 555 });
  // fork, onto a PADDED stored owner
  cliente('cli-padded', '  666  ');
  cliente('cli-vazio', null);
  pedido('ped-fork', 'documents/clientes/cli-vazio');
  mirror('ped-fork', 1, { id: 666 });
  // dono-duplicado
  cliente('cli-dup-a', '777');
  cliente('cli-dup-b', '777');
  pedido('ped-dup', 'documents/clientes/cli-dup-a');
  mirror('ped-dup', 1, { id: 777 });
  // nao-carimbado
  pedido('ped-novo', 'documents/clientes/cli-vazio');
  mirror('ped-novo', 1, { id: 888 });
  // cliente-com-outro-id
  cliente('cli-outro', '999');
  pedido('ped-outro', 'documents/clientes/cli-outro');
  mirror('ped-outro', 1, { id: 1000 });
  // pedido-ausente: orphan mirror, no parent
  mirror('ped-orfao', 1, { id: BUYER });
  // pedido-sem-cliente
  pedido('ped-sem-cli', null);
  mirror('ped-sem-cli', 1, { id: BUYER });
  // cliente-ausente
  pedido('ped-cli-sumiu', 'documents/clientes/cli-apagado');
  mirror('ped-cli-sumiu', 1, { id: BUYER });
  // sem-buyer-id: absent, null, and a non-map `buyer`
  pedido('ped-sem-buyer', 'documents/clientes/cli-ok');
  mirror('ped-sem-buyer', 1, {});
  pedido('ped-buyer-null', 'documents/clientes/cli-ok');
  mirror('ped-buyer-null', 1, null);
  pedido('ped-buyer-str', 'documents/clientes/cli-ok');
  mirror('ped-buyer-str', 1, 'abc');
  // buyer-id-inseguro
  pedido('ped-inseguro', 'documents/clientes/cli-ok');
  mirror('ped-inseguro', 1, { id: 2 ** 53 + 2 });
  // buyers-divergentes
  pedido('ped-diverge', 'documents/clientes/cli-ok');
  mirror('ped-diverge', 1, { id: BUYER });
  mirror('ped-diverge', 2, { id: 123 });
}

async function rodar(opcoes: FakeOpcoes) {
  const fake = new FakeDb(opcoes);
  seedTodosOsKinds(fake);
  const { ctx: c, linhas } = ctx(fake);
  const resumo = await run(c);
  return { fake, linhas, resumo, porPath: new Map(linhas.map((l) => [l.path, l])) };
}

describe('ml-cliente-fork audit — projections', () => {
  it('asks for exactly one field per document, on EVERY read', async () => {
    // The lists are pinned literally: a list that grows back to whole documents
    // (or silently loses its field) is what this test catches; a field the loop
    // reads without its list is what the near-misses below catch.
    expect([...CAMPOS_DO_CLIENTE]).toEqual(['idMercadoLivre']);
    expect([...CAMPOS_DO_MIRROR]).toEqual(['buyer.id']);
    expect([...CAMPOS_DO_PEDIDO]).toEqual(['clientePedidoOuterRef']);

    const { fake } = await rodar({});
    const porAlvo = (alvo: string) => fake.leituras.filter((l) => l.alvo === alvo);
    expect(porAlvo('clientes').length).toBeGreaterThan(0);
    expect(porAlvo('orderML').length).toBeGreaterThan(0);
    expect(porAlvo('pedidos').length).toBeGreaterThan(0);
    // No read of any other shape, and none unprojected.
    expect(fake.leituras).toHaveLength(
      porAlvo('clientes').length + porAlvo('orderML').length + porAlvo('pedidos').length,
    );
    for (const l of porAlvo('clientes')) {
      expect(l).toMatchObject({ via: 'query', campos: ['idMercadoLivre'] });
    }
    for (const l of porAlvo('orderML')) {
      expect(l).toMatchObject({ via: 'query', campos: ['buyer.id'] });
    }
    for (const l of porAlvo('pedidos')) {
      expect(l).toMatchObject({ via: 'getAll', campos: ['clientePedidoOuterRef'] });
    }
  });

  it('the fake really projects: the bulk is gone, the one field is nested', async () => {
    // Without this the equivalence test below would pass against a fake that
    // ignores `select`, proving nothing.
    const fake = new FakeDb();
    seedTodosOsKinds(fake);
    const espelhos = await fake.collectionGroup('orderML').select('buyer.id').get();
    const ok = espelhos.docs.find((d) => d.ref.path === 'pedidos/ped-ok/orderML/1');
    expect(ok?.data()).toEqual({ buyer: { id: BUYER } });
    // A sibling of the projected leaf is dropped too, not only the top-level bulk.
    expect(ok?.get('buyer.nickname')).toBeUndefined();

    const [pedidoOk, orfao] = await fake.getAll(
      fake.doc('pedidos/ped-ok'),
      fake.doc('pedidos/ped-orfao'),
      { fieldMask: ['clientePedidoOuterRef'] },
    );
    expect(pedidoOk?.data()).toEqual({ clientePedidoOuterRef: 'documents/clientes/cli-ok' });
    // A field mask does not resurrect a deleted pedido.
    expect(orfao?.exists).toBe(false);
  });

  it('the projection changes NO verdict: every kind, row for row', async () => {
    const inteiro = await rodar({ projetar: false });
    const projetado = await rodar({});

    expect(projetado.linhas).toEqual(inteiro.linhas);
    expect(projetado.resumo).toEqual(inteiro.resumo);

    // Not vacuous: the fixture reaches every verdict the predicate has.
    expect(new Set(projetado.linhas.map((l) => l.kind))).toEqual(
      new Set([
        'ok',
        'fork',
        'dono-duplicado',
        'nao-carimbado',
        'cliente-com-outro-id',
        'pedido-ausente',
        'pedido-sem-cliente',
        'cliente-ausente',
        'sem-buyer-id',
        'buyer-id-inseguro',
        'buyers-divergentes',
      ]),
    );
    const k = (p: string) => projetado.porPath.get(`pedidos/${p}`)?.kind;
    expect(k('ped-legado')).toBe('ok');
    expect(k('ped-pack')).toBe('ok');
    expect(k('ped-fork')).toBe('fork');
    expect(projetado.porPath.get('pedidos/ped-fork')?.extra).toMatchObject({
      donos: ['cli-padded'],
    });
    expect(k('ped-orfao')).toBe('pedido-ausente');
    expect(k('ped-buyer-str')).toBe('sem-buyer-id');
  });

  it('NEAR-MISS: a mirror projection without `buyer.id` reads every buyer as absent', async () => {
    const { porPath } = await rodar({
      alterarProjecao: (cs) => cs.map((c) => (c === 'buyer.id' ? 'buyer.nickname' : c)),
    });
    expect(porPath.get('pedidos/ped-ok')?.kind).toBe('sem-buyer-id');
    expect(porPath.get('pedidos/ped-fork')?.kind).toBe('sem-buyer-id');
  });

  it('NEAR-MISS: a clientes projection without `idMercadoLivre` hides every owner', async () => {
    const { porPath } = await rodar({
      alterarProjecao: (cs) => cs.filter((c) => c !== 'idMercadoLivre'),
    });
    expect(porPath.get('pedidos/ped-ok')?.kind).toBe('nao-carimbado');
    expect(porPath.get('pedidos/ped-dup')?.kind).toBe('nao-carimbado');
  });

  it('NEAR-MISS: a pedido mask without `clientePedidoOuterRef` unlinks every pedido', async () => {
    const { porPath } = await rodar({
      alterarProjecao: (cs) => cs.filter((c) => c !== 'clientePedidoOuterRef'),
    });
    expect(porPath.get('pedidos/ped-ok')?.kind).toBe('pedido-sem-cliente');
    // ...while a deleted pedido is still told apart: `exists` is not a field.
    expect(porPath.get('pedidos/ped-orfao')?.kind).toBe('pedido-ausente');
  });
});

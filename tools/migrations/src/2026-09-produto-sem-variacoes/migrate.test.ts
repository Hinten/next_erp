import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MigrationArgError, type MigrationContext } from '../runner';
import {
  CAMPOS_DO_PRODUTO,
  CONCORRENCIA_PADRAO,
  criarRun,
  parseArgsDaConversao,
  run,
} from './migrate';
import { idDoPaiNovo } from './transform';

/**
 * The conversion walk, driven against a fake Firestore.
 *
 * `transform.test.ts` covers the decisions. This covers what the pure module
 * cannot see — **which produto each kit component is repointed at**, which is
 * decided by the walk's own bookkeeping rather than by any single decision.
 *
 * ⛔ The tests that must never regress are the first two. The conversion makes
 * the EXISTING document the sole child, so it keeps its id — and every kit naming
 * it, converted or skipped, must be left exactly as it is. Repointing one at a
 * document the run never creates (`kitEstoqueDisponivel` scores an unresolvable
 * component 0, the sweep pushes that 0, the listing stops selling) is the failure
 * `transform.ts`'s header prices at a listing's sales history, irrecoverably.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here, so
 * `runMigration` does not fire.
 */

interface Escrita {
  tipo: 'set' | 'create' | 'update' | 'updateGuarded';
  path: string;
  data: Record<string, unknown>;
  /** The `commitAtomic` batch it rode in — one per conversion. Absent otherwise. */
  lote?: number;
  /** The precondition a guarded update (or a batch update) carried. Absent otherwise. */
  lastUpdateTime?: unknown;
}

/** One JSONL record the run wrote, in the order it wrote them. */
interface LinhaJsonl {
  kind: 'change' | 'skip';
  path: string;
  field: string;
  reason?: string;
}

/** A produto in the fake corpus. `paiId: null` unless said otherwise. */
const produto = (data: Record<string, unknown> = {}): Record<string, unknown> => ({
  nome: 'p',
  sku: 'p',
  paiId: null,
  filhoUnicoId: null,
  ...data,
});

const kit = (quantidade = 1) => ({ quantidade, limitarEstoque: true, timestamp: null });

interface Mundo {
  /** produto id → stored document. Writes the fake applies land here too. */
  produtos: Record<string, Record<string, unknown>>;
  /** produto id → its estoque rows, `{docId: {quantidade, reservada, depositoId}}`. */
  estoques?: Record<string, Record<string, { q: number; r?: number; dep?: string }>>;
  /** produto ids that carry a `produtoMercadoLivre` link. */
  comVinculoMl?: string[];
  /** produto ids that carry a `prodshopee` link. */
  comVinculoShopee?: string[];
  /** produto ids that carry a `produtolojaintegrada` link. */
  comVinculoLi?: string[];
  /**
   * Children that exist for the FRESH `where('paiId','==',id)` re-read but not in
   * the corpus walk — i.e. a variation created between pass 1 and pass 2. The one
   * divergence the walk is built to survive, and it cannot be expressed by a
   * double that answers both reads from the same store.
   */
  aparecemDepois?: Record<string, string[]>;
}

/**
 * Two distinguishable versions, so a test can pin WHICH read a guarded update's
 * precondition came from: any query snapshot (the pass-1 walk among them) vs a
 * single-document `get()` (a fresh re-read). Equal versions would let a
 * regression that sends a fresh read's version — which defeats tier 1 — stay green.
 */
const VERSAO_DA_CONSULTA = { seconds: 1, origem: 'consulta' };
const VERSAO_DO_GET = { seconds: 2, origem: 'get' };

function fakeDb(mundo: Mundo, leiturasDeEstoque: string[]) {
  const snapshot = (docs: Array<{ id: string; data: Record<string, unknown> }>) => ({
    empty: docs.length === 0,
    size: docs.length,
    docs: docs.map((d) => ({ id: d.id, data: () => d.data, updateTime: VERSAO_DA_CONSULTA })),
  });

  const todosProdutos = () => Object.entries(mundo.produtos).map(([id, data]) => ({ id, data }));

  const collection = (path: string) => {
    const fazer = (
      docs: Array<{ id: string; data: Record<string, unknown> }>,
      limite: number | null,
      primeiraPagina: boolean,
    ): Record<string, unknown> => {
      const q: Record<string, unknown> = {
        select: () => fazer(docs, limite, primeiraPagina),
        orderBy: () => fazer(docs, limite, primeiraPagina),
        limit: (n: number) => fazer(docs, n, primeiraPagina),
        // Small fixtures never fill a page, so the second page is always empty.
        startAfter: () => fazer([], limite, false),
        where: (campo: string, _op: string, valor: unknown) =>
          fazer(
            [
              ...docs.filter((d) => (d.data[campo] ?? null) === valor),
              // Only the FRESH re-read sees these — the corpus walk never does.
              ...(campo === 'paiId'
                ? (mundo.aparecemDepois?.[String(valor)] ?? []).map((id) => ({
                    id,
                    data: produto({ paiId: valor }),
                  }))
                : []),
            ],
            limite,
            primeiraPagina,
          ),
        get: async () => snapshot(limite === null ? docs : docs.slice(0, limite)),
      };
      return q;
    };

    if (path === 'produtos') return fazer(todosProdutos(), null, true);

    const estoque = /^produtos\/(.+)\/estoques$/.exec(path);
    if (estoque) {
      leiturasDeEstoque.push(estoque[1]!);
      const linhas = mundo.estoques?.[estoque[1]!] ?? {};
      return fazer(
        Object.entries(linhas).map(([id, l]) => ({
          id,
          data: {
            depositoOuterRef: `documents/depositos/${l.dep ?? 'dep1'}`,
            quantidade: l.q,
            quantidadeReservada: l.r ?? 0,
          },
        })),
        null,
        true,
      );
    }

    const vinculo = /^produtos\/(.+)\/(produtoMercadoLivre|prodshopee|produtolojaintegrada)$/.exec(
      path,
    );
    if (vinculo) {
      const lista = {
        produtoMercadoLivre: mundo.comVinculoMl,
        prodshopee: mundo.comVinculoShopee,
        produtolojaintegrada: mundo.comVinculoLi,
      }[vinculo[2]!];
      const tem = (lista ?? []).includes(vinculo[1]!);
      return fazer(tem ? [{ id: 'link', data: {} }] : [], null, true);
    }

    return fazer([], null, true);
  };

  const doc = (path: string) => {
    const id = path.replace(/^produtos\//, '');
    return {
      path,
      // LIVE: a document the run minted (or a concurrent writer changed) reads back.
      get: async () => ({
        exists: mundo.produtos[id] !== undefined,
        data: () => mundo.produtos[id],
        updateTime: VERSAO_DO_GET,
      }),
    };
  };

  return { collection, doc } as unknown as MigrationContext['db'];
}

interface OpcoesCtx {
  targets?: string[];
  apply?: boolean;
  /**
   * Per document path, the guarded updates that LOSE their precondition, in
   * order. A non-null entry is the concurrent writer's patch (e.g. the trigger's
   * own repoint), applied to the store as the loss happens.
   */
  perdas?: Record<string, Array<Record<string, unknown> | null>>;
  /**
   * Runs inside each `commitAtomic`, after the batch is built and before it lands
   * — may reject (nothing lands), or mutate the store first.
   */
  aoCommitar?: (paths: string[]) => Promise<void>;
  /** Runs at the start of each guarded update (apply only) — may delay it. */
  aoGuardar?: (path: string) => Promise<void>;
}

function ctx(mundo: Mundo, over: OpcoesCtx = {}) {
  const apply = over.apply ?? true;
  const escritas: Escrita[] = [];
  const jsonl: LinhaJsonl[] = [];
  const leiturasDeEstoque: string[] = [];
  const perdas = new Map(Object.entries(over.perdas ?? {}).map(([k, v]) => [k, [...v]]));
  let lotes = 0;

  /** Top-level produto docs only: the fake store has no estoque documents. */
  const aplicar = (path: string, data: Record<string, unknown>, substituir: boolean) => {
    const m = /^produtos\/([^/]+)$/.exec(path);
    if (!m) return;
    mundo.produtos[m[1]!] = substituir ? { ...data } : { ...mundo.produtos[m[1]!], ...data };
  };

  const contexto: MigrationContext = {
    db: fakeDb(mundo, leiturasDeEstoque),
    apply,
    reportOnly: false,
    sink: {
      changes: 0,
      skips: 0,
      change: (path: string, field: string) => {
        jsonl.push({ kind: 'change', path, field });
      },
      skip: (path: string, field: string, _value: unknown, reason: string) => {
        jsonl.push({ kind: 'skip', path, field, reason });
      },
    } as unknown as MigrationContext['sink'],
    writer: {
      updateGuarded: async (
        ref: { path: string },
        data: Record<string, unknown>,
        lastUpdateTime: unknown,
      ) => {
        if (!apply) return true;
        await (over.aoGuardar?.(ref.path) ?? Promise.resolve());
        const fila = perdas.get(ref.path);
        if (fila !== undefined && fila.length > 0) {
          const concorrente = fila.shift();
          if (concorrente) aplicar(ref.path, concorrente, false);
          return false;
        }
        escritas.push({ tipo: 'updateGuarded', path: ref.path, data, lastUpdateTime });
        aplicar(ref.path, data, false);
        return true;
      },
      commitAtomic: async (
        build: (lote: {
          set: (r: { path: string }, d: Record<string, unknown>, o?: unknown) => void;
          create: (r: { path: string }, d: Record<string, unknown>) => void;
          update: (
            r: { path: string },
            d: Record<string, unknown>,
            o?: { lastUpdateTime?: unknown },
          ) => void;
        }) => number,
      ) => {
        if (!apply) return 0;
        lotes += 1;
        const lote = lotes;
        const doLote: Escrita[] = [];
        const ops = build({
          set: (r, d) => doLote.push({ tipo: 'set', path: r.path, data: d, lote }),
          create: (r, d) => doLote.push({ tipo: 'create', path: r.path, data: d, lote }),
          update: (r, d, o) =>
            doLote.push({
              tipo: 'update',
              path: r.path,
              data: d,
              lote,
              ...(o?.lastUpdateTime !== undefined ? { lastUpdateTime: o.lastUpdateTime } : {}),
            }),
        });
        expect(ops).toBe(doLote.length);
        await (over.aoCommitar?.(doLote.map((e) => e.path)) ?? Promise.resolve());
        // As the server does: a `create` over an existing document fails the WHOLE
        // batch ALREADY_EXISTS (6), and nothing in it lands.
        for (const e of doLote) {
          if (e.tipo === 'create' && mundo.produtos[e.path.replace(/^produtos\//, '')]) {
            throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
          }
        }
        for (const e of doLote) {
          escritas.push(e);
          aplicar(e.path, e.data, e.tipo === 'set' || e.tipo === 'create');
        }
        return ops;
      },
      // ⛔ Nothing may ride the shared buffered batch any more: under concurrency
      // one root's flush would commit another's half-built move. Fail loudly.
      set: () => {
        throw new Error('shared batch used: set');
      },
      update: () => {
        throw new Error('shared batch used: update');
      },
      flush: async () => {},
      committed: 0,
    } as unknown as MigrationContext['writer'],
    args: {
      projectId: 'p',
      apply,
      reportOnly: false,
      targets: over.targets ?? [],
    },
  };
  return { contexto, escritas, jsonl, leiturasDeEstoque };
}

/** The `componentesKit` a run wrote to one produto, or `undefined`. */
const mapaEscrito = (escritas: Escrita[], produtoId: string) =>
  escritas.filter((e) => e.path === `produtos/${produtoId}`).at(-1)?.data.componentesKit;

let linhas: string[] = [];
beforeEach(() => {
  linhas = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    linhas.push(args.map(String).join(' '));
  });
});

/* -------------------------------------------------------------------------- */

describe('phase 2 — where a kit component is repointed', () => {
  /**
   * ⛔ THE test. A produto with an ML link is skipped by the conversion, so it
   * keeps its own stock and its own id — and the kit naming it must be left
   * exactly as it is. Repointing it at the child the run did NOT create is the
   * one failure that costs a live listing.
   */
  it('leaves a kit naming a produto the run SKIPPED for Mercado Livre', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        vendeNoMl: produto(),
        oKit: produto({ ehKit: true, componentesKit: { vendeNoMl: kit() } }),
      },
      estoques: { vendeNoMl: { 'est-vendeNoMl-dep1': { q: 5 } } },
      comVinculoMl: ['vendeNoMl'],
    });

    await run(contexto);

    // Nothing was minted for it...
    expect(escritas.some((e) => e.path === `produtos/${idDoPaiNovo('vendeNoMl')}`)).toBe(false);
    expect(escritas.some((e) => e.path === 'produtos/vendeNoMl')).toBe(false);
    // ...and the kit still names the produto that still holds the stock.
    expect(mapaEscrito(escritas, 'oKit')).toBeUndefined();
  });

  /**
   * ⛔ THE inversion's point. The converted produto keeps its id and IS the
   * sellable unit now, so the kit naming it is already right: the conversion
   * repoints nothing. (The first version rewrote this map to a minted child.)
   */
  it('leaves a kit naming a CONVERTED produto exactly as it is', async () => {
    const { contexto, escritas, jsonl } = ctx({
      produtos: {
        simples: produto(),
        oKit: produto({
          filhoUnicoId: 'oKitFilho',
          ehKit: true,
          componentesKit: { simples: kit(3) },
        }),
        oKitFilho: produto({ paiId: 'oKit' }),
      },
      estoques: { simples: { 'est-simples-dep1': { q: 5 } } },
    });

    await run(contexto);

    // `simples` was converted...
    expect(jsonl).toContainEqual({ kind: 'change', path: 'produtos/simples', field: 'paiId' });
    // ...and no kit map was rewritten anywhere.
    expect(escritas.filter((e) => e.tipo === 'updateGuarded')).toEqual([]);
    expect(linhas.join('\n')).toContain('composições reapontadas: 0');
  });

  /**
   * ⛔ The half a walk loses. A converted KIT gets a NEW parent whose map is a
   * verbatim copy, written after the corpus walk returned. When that map names a
   * family that already existed, phase 2 rewrites the existing document's map —
   * and must rewrite the minted parent's too, or the mirror reads the mismatch as
   * operator divergence and freezes the four kit fields for good.
   */
  it('rewrites the PARENT it just minted when a converted kit names an existing family', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto({ filhoUnicoId: 'unico' }),
        unico: produto({ paiId: 'pai' }),
        kitSimples: produto({ ehKit: true, componentesKit: { pai: kit(2) } }),
      },
    });

    await run(contexto);

    const esperado = { unico: kit(2) };
    expect(mapaEscrito(escritas, 'kitSimples')).toEqual(esperado);
    // ...and the parent minted around `kitSimples` carries the SAME resolved map.
    expect(mapaEscrito(escritas, idDoPaiNovo('kitSimples'))).toEqual(esperado);
    // Neither is rewritten from pass 1's version: the minted parent was never
    // walked, and the conversion itself just moved the converted kit's version.
    const guardadas = escritas.filter((e) => e.tipo === 'updateGuarded');
    expect(guardadas.find((e) => e.path === 'produtos/kitSimples')?.lastUpdateTime).toBe(
      VERSAO_DO_GET,
    );
    expect(
      guardadas.find((e) => e.path === `produtos/${idDoPaiNovo('kitSimples')}`)?.lastUpdateTime,
    ).toBe(VERSAO_DO_GET);
  });

  // ⚠️ A component that is a family of MANY has no single sellable unit, so no
  // script may choose one. It is left alone and counted.
  it('leaves a component that is a family of many exactly where it is', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto(),
        v1: produto({ paiId: 'pai' }),
        v2: produto({ paiId: 'pai' }),
        oKit: produto({ ehKit: true, componentesKit: { pai: kit() } }),
      },
    });

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toBeUndefined();
    expect(linhas.join('\n')).toContain('família de VÁRIOS filhos');
  });

  /**
   * The split is by who OWNS the map, and it reads as a census run after
   * `--apply` would: a converted kit is already a child, and the parent minted
   * around it is the root of a family of one. A dry-run prints the same lines.
   */
  it.each([true, false])('splits the family-of-many warning by role (apply: %s)', async (apply) => {
    const mapa = { ehKit: true, componentesKit: { pai: kit() } };
    const { contexto } = ctx(
      {
        produtos: {
          pai: produto(),
          v1: produto({ paiId: 'pai' }),
          v2: produto({ paiId: 'pai' }),
          modelo: produto(mapa),
          m1: produto({ paiId: 'modelo' }),
          m2: produto({ paiId: 'modelo', ...mapa }),
          exKit: produto({ ...mapa, ehKit: false, paiId: 'modelo' }),
          simples: produto(mapa),
        },
      },
      { apply },
    );

    await run(contexto);

    const papel = (nome: string) => linhas.find((l) => l.startsWith(`  ${nome}: `)) ?? '';
    expect(linhas.join('\n')).toContain('5 componente(s) apontam para uma família de VÁRIOS');
    expect(papel('raiz-de-muitos')).toContain('1 componente(s), 1 produto(s)');
    expect(papel('raiz-de-um')).toContain('1 componente(s), 1 produto(s)');
    expect(papel('raiz-sem-filhos')).toContain('0 componente(s), 0 produto(s)');
    expect(papel('filho')).toContain('2 componente(s), 2 produto(s)');
    expect(papel('nao-kit')).toContain('1 componente(s), 1 produto(s)');
    expect(linhas.join('\n')).toContain('--target familia-de-muitos');
  });

  // This fake does not project, so the list itself is the only witness.
  it('asks the walk for the two kit flags the split reads', () => {
    expect(CAMPOS_DO_PRODUTO).toEqual(expect.arrayContaining(['ehKit', 'ehKitVirtual']));
  });

  /**
   * ⛔ Reviewer-found, and it is the fix producing the bug. "Family of one" is
   * NOT "the child holds the stock" — only the CONVERSION arm makes that true.
   * `estamparPonteiro` deliberately moves nothing, so repointing a pre-existing
   * family whose units are still on the parent breaks a WORKING kit: the two
   * paths that matter have no fallback, so `bulkEstoquePlan` scores the child's
   * missing row 0 and PUSHES it to ML, and the sale creates that row at `0 - qty`
   * while the parent's units sit untouched.
   */
  it('does NOT repoint a pre-existing family whose parent still holds available units', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto({ filhoUnicoId: 'unico' }),
        unico: produto({ paiId: 'pai' }),
        oKit: produto({ filhoUnicoId: 'oKitFilho', ehKit: true, componentesKit: { pai: kit() } }),
        oKitFilho: produto({ paiId: 'oKit' }),
      },
      estoques: { pai: { 'est-pai-dep1': { q: 7 } } },
    });

    await run(contexto);

    expect(escritas.filter((e) => 'componentesKit' in (e.data ?? {}))).toEqual([]);
    expect(linhas.some((l) => l.includes('unidades DISPONÍVEIS'))).toBe(true);
  });

  /**
   * ...and the near-miss that keeps the guard on the right quantity: a RESERVED
   * remainder is not available stock, so the family already satisfies the
   * invariant (*"no **available** stock on the parent"*) and its kits must move.
   * Guarding on "any stock at all" would freeze exactly the families the
   * conversion is designed to leave holding a reserve.
   */
  it('still repoints when the parent holds only RESERVED units', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto({ filhoUnicoId: 'unico' }),
        unico: produto({ paiId: 'pai' }),
        oKit: produto({ filhoUnicoId: 'oKitFilho', ehKit: true, componentesKit: { pai: kit() } }),
        oKitFilho: produto({ paiId: 'oKit' }),
      },
      estoques: { pai: { 'est-pai-dep1': { q: 3, r: 3 } } },
    });

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toEqual({ unico: kit() });
  });

  // A produto this run CONVERTED moves no stock, so it pays no estoque read at all
  // — neither in phase 1 nor in phase 2's residue proof.
  it('reads no estoque for a converted produto', async () => {
    const { contexto, leiturasDeEstoque } = ctx({
      produtos: {
        simples: produto(),
        oKit: produto({
          filhoUnicoId: 'oKitFilho',
          ehKit: true,
          componentesKit: { simples: kit() },
        }),
        oKitFilho: produto({ paiId: 'oKit' }),
      },
      estoques: { simples: { 'est-simples-dep1': { q: 5 } } },
    });

    await run(contexto);

    expect(leiturasDeEstoque).toEqual([]);
  });

  it('repoints at the sole member of a family that already existed', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto({ filhoUnicoId: 'unico' }),
        unico: produto({ paiId: 'pai' }),
        oKit: produto({ ehKit: true, componentesKit: { pai: kit() } }),
      },
    });

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toEqual({ unico: kit() });
  });

  // ⚠️ The near-miss for the pointer: a STORED `filhoUnicoId` that disagrees with
  // the live child set must not be baked into a kit map. The pointer is a
  // denormalisation with nothing keeping it honest; the observed children win.
  it('ignores a stored pointer that the live child set contradicts', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto({ filhoUnicoId: 'fantasma' }),
        v1: produto({ paiId: 'pai' }),
        v2: produto({ paiId: 'pai' }),
        oKit: produto({ ehKit: true, componentesKit: { pai: kit() } }),
      },
    });

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toBeUndefined();
    expect(linhas.join('\n')).toContain('divergentes do conjunto vivo');
  });
});

/* -------------------------------------------------------------------------- */
/*          Phase 1 — the conversion: the existing document becomes the child  */
/* -------------------------------------------------------------------------- */

describe('phase 1 — the conversion writes', () => {
  const simples = (): Mundo => ({
    produtos: { simples: produto({ nome: 'Bandeja', sku: 'BAN-1', precos: { n: { preco: 9 } } }) },
    estoques: { simples: { 'est-simples-dep1': { q: 5, r: 2 } } },
  });
  const P = idDoPaiNovo('simples');

  /**
   * ⛔ The inversion, pinned: ONE batch of exactly two writes — `create` the new
   * parent pointing at the existing document, and give the existing document its
   * `paiId` under the precondition of the read the parent was derived from. No
   * estoque row is written: the units, the reservation and the ledger stay put.
   */
  it('creates the parent and sets paiId in ONE batch of two writes, moving no stock', async () => {
    const { contexto, escritas } = ctx(simples());

    await run(contexto);

    expect(escritas).toEqual([
      expect.objectContaining({
        tipo: 'create',
        path: `produtos/${P}`,
        lote: 1,
        data: expect.objectContaining({
          paiId: null,
          filhoUnicoId: 'simples',
          nome: 'Bandeja',
          sku: 'BAN-1',
          precos: { n: { preco: 9 } },
        }),
      }),
      expect.objectContaining({
        tipo: 'update',
        path: 'produtos/simples',
        lote: 1,
        data: expect.objectContaining({ paiId: P }),
        // The fresh get's version — the read the parent's content came from.
        lastUpdateTime: VERSAO_DO_GET,
      }),
    ]);
    expect(Object.keys(escritas[1]!.data).sort()).toEqual(['paiId', 'ultimaModificacao']);
    expect(escritas.some((e) => e.path.includes('/estoques/'))).toBe(false);
  });

  it('gives the new parent a numeric ultimaModificacao, or /produtos cannot list it', async () => {
    const { contexto, escritas } = ctx(simples());

    await run(contexto);

    expect(typeof escritas[0]!.data.ultimaModificacao).toBe('number');
  });

  /**
   * ⚠️ Idempotence is structural: the existing document is a child now
   * (`nao-e-raiz`) and the parent's pointer already names it (`ja-correto`).
   */
  it('writes nothing on a second run over the same corpus', async () => {
    const mundo = simples();
    await run(ctx(mundo).contexto);

    const segunda = ctx(mundo);
    await run(segunda.contexto);

    expect(segunda.escritas).toEqual([]);
  });

  it('writes nothing in a dry-run, and still logs what --apply would do', async () => {
    const { contexto, escritas, jsonl } = ctx(simples(), { apply: false });

    await run(contexto);

    expect(escritas).toEqual([]);
    expect(jsonl).toContainEqual({ kind: 'change', path: 'produtos/simples', field: 'paiId' });
    expect(jsonl).toContainEqual({ kind: 'change', path: `produtos/${P}`, field: 'filhoUnicoId' });
  });

  /**
   * ⛔ Both channels look for their link on a ROOT. Converting would strand it on
   * the child — so these keep the Produto Simples shape, and are counted.
   */
  it.each([
    ['comVinculoShopee', 'tem-vinculo-shopee'],
    ['comVinculoLi', 'tem-vinculo-loja-integrada'],
  ] as const)('skips a produto listed in %s (%s)', async (campo, motivo) => {
    const { contexto, escritas, jsonl } = ctx({ ...simples(), [campo]: ['simples'] });

    await run(contexto);

    expect(escritas).toEqual([]);
    expect(jsonl).toContainEqual({
      kind: 'skip',
      path: 'produtos/simples',
      field: 'filhoUnicoId',
      reason: motivo,
    });
    expect(linhas.join('\n')).toContain(`pulados (${motivo}): 1`);
  });

  /**
   * Rule 7 tier 1: an edit landing between the read and the commit fails the
   * batch, and the conversion is RE-DERIVED from a fresh read — never the stale
   * parent re-sent. The near-miss: the retry's parent carries the NEW name.
   */
  it('re-derives the parent from a fresh read after a lost precondition', async () => {
    const mundo = simples();
    let tentativas = 0;
    const { contexto, escritas } = ctx(mundo, {
      aoCommitar: async () => {
        tentativas += 1;
        if (tentativas === 1) {
          mundo.produtos.simples = { ...mundo.produtos.simples, nome: 'Bandeja nova' };
          throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
        }
      },
    });

    await run(contexto);

    expect(tentativas).toBe(2);
    expect(escritas.find((e) => e.path === `produtos/${P}`)?.data.nome).toBe('Bandeja nova');
  });

  it('reports a second loss instead of overwriting, and writes nothing', async () => {
    const { contexto, escritas, jsonl } = ctx(simples(), {
      aoCommitar: async () => {
        throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
      },
    });

    await run(contexto);

    expect(escritas).toEqual([]);
    expect(jsonl).toContainEqual({
      kind: 'skip',
      path: 'produtos/simples',
      field: 'paiId',
      reason: 'conversao-conflito',
    });
    expect(linhas.join('\n')).toContain('NÃO convertidos');
  });

  /**
   * A commit that LANDED and lost only its reply comes back refused by its own
   * result. Re-reading the produto recognises it as ours — not a conflict.
   */
  it('recognises its own landed conversion behind a lost reply', async () => {
    const mundo = simples();
    const { contexto, jsonl } = ctx(mundo, {
      aoCommitar: async () => {
        mundo.produtos[P] = produto({ filhoUnicoId: 'simples' });
        mundo.produtos.simples = { ...mundo.produtos.simples, paiId: P };
        throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
      },
    });

    await run(contexto);

    expect(jsonl).toContainEqual({ kind: 'change', path: 'produtos/simples', field: 'paiId' });
    expect(jsonl.some((l) => l.reason === 'pai-ja-existe')).toBe(false);
  });

  it('refuses when another document already sits at the new parent id', async () => {
    const mundo = simples();
    // An occupant that is not the produto's parent — a child of something else,
    // so the run itself leaves it alone.
    mundo.produtos[P] = produto({ paiId: 'outro' });
    const { contexto, escritas, jsonl } = ctx(mundo);

    await run(contexto);

    expect(escritas.filter((e) => e.path === 'produtos/simples')).toEqual([]);
    expect(jsonl).toContainEqual({
      kind: 'skip',
      path: 'produtos/simples',
      field: 'paiId',
      reason: 'pai-ja-existe',
    });
  });

  it('rethrows an error that is not a lost guard', async () => {
    const falha = new Error('UNAVAILABLE');
    const { contexto } = ctx(simples(), {
      aoCommitar: async () => {
        throw falha;
      },
    });

    await expect(run(contexto)).rejects.toBe(falha);
  });
});

describe('phase 1 — the pointer for a family that already exists', () => {
  it('stamps filhoUnicoId on a family of one that has none', async () => {
    const { contexto, escritas } = ctx({
      produtos: { pai: produto(), unico: produto({ paiId: 'pai' }) },
    });

    await run(contexto);

    expect(escritas).toContainEqual(
      expect.objectContaining({
        tipo: 'updateGuarded',
        path: 'produtos/pai',
        data: expect.objectContaining({ filhoUnicoId: 'unico' }),
      }),
    );
  });

  // The near-miss: two children means no single sellable unit, so no pointer.
  it('stamps nothing on a family of many', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto(),
        v1: produto({ paiId: 'pai' }),
        v2: produto({ paiId: 'pai' }),
      },
    });

    await run(contexto);

    expect(escritas.some((e) => 'filhoUnicoId' in (e.data ?? {}))).toBe(false);
  });

  /**
   * ⛔ The window pass 1 cannot see. A variation created between the corpus walk
   * and this re-read makes the snapshot say "one child" for a family of two — and
   * stamping then points every stock reader at one arbitrary variation, which is
   * the precise drift `filhoUnicoId` exists to prevent, written by the tool meant
   * to establish it. The fresh read wins, and the seeded resolution is dropped
   * with it so no kit is repointed at that child either.
   */
  it('drops the seeded unit when a sibling appeared after the walk', async () => {
    const { contexto, escritas } = ctx({
      produtos: {
        pai: produto(),
        v1: produto({ paiId: 'pai' }),
        // Already a settled family of one, so nothing here converts it and the
        // only writes a correct run can make are about `pai`.
        oKit: produto({ filhoUnicoId: 'oKitFilho', ehKit: true, componentesKit: { pai: kit() } }),
        oKitFilho: produto({ paiId: 'oKit' }),
      },
      aparecemDepois: { pai: ['v2'] },
    });

    await run(contexto);

    expect(escritas.filter((e) => e.path === 'produtos/pai')).toEqual([]);
    expect(mapaEscrito(escritas, 'oKit')).toBeUndefined();
  });

  it('writes nothing when the pointer is already right — the re-run case', async () => {
    const { contexto, escritas } = ctx({
      produtos: { pai: produto({ filhoUnicoId: 'unico' }), unico: produto({ paiId: 'pai' }) },
    });

    await run(contexto);

    expect(escritas).toEqual([]);
  });
});

describe('--target', () => {
  /**
   * ⛔ `runner.ts` accepts any string, so a typo would select neither phase, write
   * nothing and exit 0 reporting success — the worst failure this package can
   * have, and the reason the flag cannot be copied without this throw.
   */
  it('throws on an unknown target instead of silently doing nothing', async () => {
    const { contexto } = ctx({ produtos: {} }, { targets: ['kit'] });
    await expect(run(contexto)).rejects.toThrow(MigrationArgError);
  });

  /**
   * ⛔ The seed's own correctness, isolated. With the conversion phase running,
   * the pointer arm re-reads and DELETES a wrong seed, so a seed taken from the
   * stored `filhoUnicoId` would still come out right — masking the bug. Under
   * `--target kits` there is no such arm, and the seed is the only thing deciding
   * where every kit component lands.
   */
  it('ignores a stored pointer under --target kits, where nothing corrects it', async () => {
    const { contexto, escritas } = ctx(
      {
        produtos: {
          pai: produto({ filhoUnicoId: 'fantasma' }),
          v1: produto({ paiId: 'pai' }),
          v2: produto({ paiId: 'pai' }),
          oKit: produto({ ehKit: true, componentesKit: { pai: kit() } }),
        },
      },
      { targets: ['kits'] },
    );

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toBeUndefined();
  });

  it('rewrites kits without converting anything under --target kits', async () => {
    const { contexto, escritas } = ctx(
      {
        produtos: {
          pai: produto({ filhoUnicoId: 'unico' }),
          unico: produto({ paiId: 'pai' }),
          simples: produto(),
          oKit: produto({ ehKit: true, componentesKit: { pai: kit() } }),
        },
        estoques: { simples: { 'est-simples-dep1': { q: 5 } } },
      },
      { targets: ['kits'] },
    );

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toEqual({ unico: kit() });
    // `simples` is a conversion candidate and was NOT touched.
    expect(escritas.some((e) => e.path === `produtos/${idDoPaiNovo('simples')}`)).toBe(false);
    expect(escritas.some((e) => e.path === 'produtos/simples')).toBe(false);
  });

  /**
   * The first version refused to finish here: it moved the available units off
   * every converted produto, so a kit still naming one read 0 until phase 2 ran.
   * Inverted, the converted produto keeps its units and every kit naming it is
   * already right — so `--target conversao` alone is a complete run.
   */
  it('finishes a conversion run under --target conversao alone', async () => {
    const { contexto, escritas } = ctx(
      {
        produtos: {
          simples: produto(),
          oKit: produto({
            filhoUnicoId: 'oKitFilho',
            ehKit: true,
            componentesKit: { simples: kit() },
          }),
          oKitFilho: produto({ paiId: 'oKit' }),
        },
        estoques: { simples: { 'est-simples-dep1': { q: 5 } } },
      },
      { targets: ['conversao'] },
    );

    await expect(run(contexto)).resolves.toBeDefined();
    expect(escritas.some((e) => e.path === `produtos/${idDoPaiNovo('simples')}`)).toBe(true);
  });

  it('is happy converting nothing under --target conversao', async () => {
    const { contexto } = ctx(
      { produtos: { pai: produto({ filhoUnicoId: 'unico' }), unico: produto({ paiId: 'pai' }) } },
      { targets: ['conversao'] },
    );
    await expect(run(contexto)).resolves.toBeDefined();
  });
});

/* -------------------------------------------------------------------------- */
/*            Scan-audit #28 — the residue decision BEFORE the stamp           */
/* -------------------------------------------------------------------------- */

/**
 * ⛔ The stamp is not inert: under `--apply` it fires
 * `onProdutoChanged.reapontarKitsQueReferenciam`, which repoints every kit naming
 * the parent at the child with no stock check. Phase 2's guard ran too late to
 * stop it, so the decision moved into phase 1 — and these pin that the WRITE that
 * would fire the trigger never happens, in dry-run and apply alike.
 */
describe('phase 1 — no pointer move on a kit-named family whose parent holds units', () => {
  const mundoComResiduo = (r = 0): Mundo => ({
    produtos: {
      pai: produto(),
      unico: produto({ paiId: 'pai' }),
      // A settled family of one, so nothing converts it and every write a correct
      // run can make is about `pai`.
      oKit: produto({ filhoUnicoId: 'oKitFilho', ehKit: true, componentesKit: { pai: kit() } }),
      oKitFilho: produto({ paiId: 'oKit' }),
    },
    estoques: { pai: { 'est-pai-dep1': { q: 7, r } } },
  });

  it('stamps nothing and repoints nothing, and says why', async () => {
    const { contexto, escritas, jsonl, leiturasDeEstoque } = ctx(mundoComResiduo());

    await run(contexto);

    expect(escritas.filter((e) => e.path === 'produtos/pai')).toEqual([]);
    expect(escritas.filter((e) => 'componentesKit' in (e.data ?? {}))).toEqual([]);
    expect(jsonl).toContainEqual({
      kind: 'skip',
      path: 'produtos/pai',
      field: 'filhoUnicoId',
      reason: 'residuo-disponivel-no-pai',
    });
    expect(linhas.some((l) => l.includes('NÃO receberam filhoUnicoId'))).toBe(true);
    // ONE read, in phase 1. Phase 2 does not pay for it again: `pai` left
    // `unidades` there.
    expect(leiturasDeEstoque.filter((id) => id === 'pai')).toEqual(['pai']);
  });

  // The dry-run used to report this skip while `--apply` did the opposite through
  // the trigger. Now both are decided by the same planner, before any write.
  it('reports the same decision in a dry-run', async () => {
    const { contexto, jsonl } = ctx(mundoComResiduo(), { apply: false });

    await run(contexto);

    expect(jsonl).toContainEqual(
      expect.objectContaining({ path: 'produtos/pai', reason: 'residuo-disponivel-no-pai' }),
    );
    expect(jsonl.some((l) => l.kind === 'change' && l.path === 'produtos/pai')).toBe(false);
  });

  // The near-miss on the QUANTITY: a reserved remainder is not available stock.
  it('stamps, and repoints the kit, when the parent holds only RESERVED units', async () => {
    const { contexto, escritas } = ctx(mundoComResiduo(7));

    await run(contexto);

    expect(escritas).toContainEqual(
      expect.objectContaining({
        tipo: 'updateGuarded',
        path: 'produtos/pai',
        data: expect.objectContaining({ filhoUnicoId: 'unico' }),
      }),
    );
    expect(mapaEscrito(escritas, 'oKit')).toEqual({ unico: kit() });
  });

  // The near-miss on the SCOPE: no kit names it, so the trigger has nothing to
  // repoint — and the read is not paid at all.
  it('stamps a family with a residue that no kit names, without reading its estoque', async () => {
    const { contexto, escritas, leiturasDeEstoque } = ctx({
      produtos: { pai: produto(), unico: produto({ paiId: 'pai' }) },
      estoques: { pai: { 'est-pai-dep1': { q: 7 } } },
    });

    await run(contexto);

    expect(escritas).toContainEqual(
      expect.objectContaining({ path: 'produtos/pai', tipo: 'updateGuarded' }),
    );
    expect(leiturasDeEstoque).toEqual([]);
  });

  // ...and an already-correct family pays no read in phase 1 (phase 2's guard
  // still proves it, once, because its kit is about to move).
  it('does not read the estoque of an already-correct family in phase 1', async () => {
    const { contexto, leiturasDeEstoque } = ctx(
      {
        produtos: {
          pai: produto({ filhoUnicoId: 'unico' }),
          unico: produto({ paiId: 'pai' }),
          oKit: produto({
            filhoUnicoId: 'oKitFilho',
            ehKit: true,
            componentesKit: { pai: kit() },
          }),
          oKitFilho: produto({ paiId: 'oKit' }),
        },
      },
      { targets: ['conversao'] },
    );

    await run(contexto);

    expect(leiturasDeEstoque).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                 Scan-audit #28 — the kit rewrite is tier 1                  */
/* -------------------------------------------------------------------------- */

describe('phase 2 — the kit rewrite against a concurrent writer (rule 7 tier 1)', () => {
  // `oKit` is itself a settled family, so phase 1 writes nothing to it and every
  // write on its path is the kit rewrite.
  const familiaPronta = (): Mundo => ({
    produtos: {
      pai: produto({ filhoUnicoId: 'unico' }),
      unico: produto({ paiId: 'pai' }),
      oKit: produto({ filhoUnicoId: 'oKitFilho', ehKit: true, componentesKit: { pai: kit() } }),
      oKitFilho: produto({ paiId: 'oKit' }),
    },
  });

  it('writes with the version pass 1 read', async () => {
    const { contexto, escritas } = ctx(familiaPronta());

    await run(contexto);

    expect(escritas.filter((e) => e.path === 'produtos/oKit')).toEqual([
      expect.objectContaining({
        tipo: 'updateGuarded',
        data: expect.objectContaining({
          componentesKit: { unico: kit() },
          componentesKitKeys: ['unico'],
        }),
        // The pass-1 walk's version, never a fresh get's: that would always win.
        lastUpdateTime: VERSAO_DA_CONSULTA,
      }),
    ]);
  });

  // The usual loss: `onProdutoChanged` already computed the same fixpoint. The
  // re-derivation from the FRESH map sees nothing left to move and writes nothing.
  it('writes nothing when the trigger already repointed the kit', async () => {
    const { contexto, escritas, jsonl } = ctx(familiaPronta(), {
      perdas: {
        'produtos/oKit': [{ componentesKit: { unico: kit() }, componentesKitKeys: ['unico'] }],
      },
    });

    await run(contexto);

    expect(escritas.filter((e) => e.path === 'produtos/oKit')).toEqual([]);
    expect(jsonl).toContainEqual(
      expect.objectContaining({ path: 'produtos/oKit', reason: 'kit-ja-reapontado' }),
    );
  });

  /**
   * ⛔ The near-miss that proves it RE-DERIVES rather than re-sends: the
   * concurrent writer added a component, and the pass-1 map does not have it.
   * Re-sending the stale result would silently drop `extra`.
   */
  it('re-derives from the fresh map after a lost precondition, keeping what landed', async () => {
    const { contexto, escritas } = ctx(familiaPronta(), {
      perdas: { 'produtos/oKit': [{ componentesKit: { pai: kit(), extra: kit(2) } }] },
    });

    await run(contexto);

    expect(mapaEscrito(escritas, 'oKit')).toEqual({ unico: kit(), extra: kit(2) });
    // The retry carries the version of the map it re-derived from.
    expect(escritas.find((e) => e.path === 'produtos/oKit')?.lastUpdateTime).toBe(VERSAO_DO_GET);
  });

  it('reports a second loss instead of retrying for ever, and writes nothing', async () => {
    const { contexto, escritas, jsonl } = ctx(familiaPronta(), {
      perdas: { 'produtos/oKit': [null, null] },
    });

    await run(contexto);

    expect(escritas.filter((e) => e.path === 'produtos/oKit')).toEqual([]);
    expect(jsonl).toContainEqual(
      expect.objectContaining({ path: 'produtos/oKit', reason: 'kit-conflito' }),
    );
    expect(linhas.some((l) => l.includes('rode de novo com --target kits'))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*         Scan-audit #27 — bounded concurrency, one batch per produto         */
/* -------------------------------------------------------------------------- */

describe('phase 1 under concurrency', () => {
  const doisSimples = (): Mundo => ({
    produtos: { a: produto(), b: produto() },
    estoques: {
      a: { 'est-a-dep1': { q: 5 } },
      b: { 'est-b-dep1': { q: 3 } },
    },
  });

  /**
   * ⛔ The atomicity the whole design rests on: a produto's new parent and its own
   * `paiId` must not be separable. With two roots in flight, a shared batch would
   * interleave them — so each conversion must be ONE batch of its own, holding
   * both of its writes and none of the other's.
   */
  it('commits each conversion in a batch of its own', async () => {
    const { contexto, escritas } = ctx(doisSimples());

    await criarRun({ concorrencia: 2 })(contexto);

    const lotesDe = (id: string) => {
      const pai = idDoPaiNovo(id);
      const doProduto = escritas.filter(
        (e) => e.path === `produtos/${id}` || e.path === `produtos/${pai}`,
      );
      return { lotes: new Set(doProduto.map((e) => e.lote)), n: doProduto.length };
    };
    const a = lotesDe('a');
    const b = lotesDe('b');
    expect(a.n).toBe(2);
    expect(b.n).toBe(2);
    expect(a.lotes.size).toBe(1);
    expect(b.lotes.size).toBe(1);
    expect([...a.lotes][0]).not.toBe([...b.lotes][0]);
    expect([...a.lotes][0]).toBeDefined();
  });

  /**
   * ⛔ A failed commit must not leave a sibling's commit on the wire while the run
   * exits, and the JSONL must still say what was attempted — in KEY order, not in
   * the order things finished.
   */
  it('rethrows only after the sibling commit settled, logging both intents in key order', async () => {
    let bTerminou = false;
    let avisarB: () => void = () => {};
    const bPronto = new Promise<void>((res) => {
      avisarB = res;
    });
    const falha = new Error('commit de a falhou');
    const { contexto, jsonl, escritas } = ctx(doisSimples(), {
      aoCommitar: async (paths) => {
        if (paths.includes('produtos/a')) {
          await bPronto; // `a` finishes LAST, so completion order is b, a.
          throw falha;
        }
        bTerminou = true;
        avisarB();
      },
    });

    await expect(criarRun({ concorrencia: 2 })(contexto)).rejects.toBe(falha);

    expect(bTerminou).toBe(true);
    expect(escritas.some((e) => e.path === 'produtos/b')).toBe(true);
    expect(escritas.some((e) => e.path === 'produtos/a')).toBe(false);
    const ordem = jsonl
      .filter((l) => l.kind === 'change' && l.field === 'paiId')
      .map((l) => l.path);
    expect(ordem).toEqual(['produtos/a', 'produtos/b']);
    // Phase 2 never ran on a half-done phase 1.
    expect(linhas.some((l) => l.includes('composições reapontadas'))).toBe(false);
  });

  /**
   * The JSONL is in KEY order even when an earlier root finishes LAST. `a` is a
   * family whose pointer stamp waits until `b`'s conversion has committed, so in
   * completion order `b` comes first — logging as things finish would say so.
   */
  it('logs in key order when an earlier root finishes last', async () => {
    let avisarB: () => void = () => {};
    const bPronto = new Promise<void>((res) => {
      avisarB = res;
    });
    const { contexto, jsonl } = ctx(
      {
        produtos: { a: produto(), aFilho: produto({ paiId: 'a' }), b: produto() },
        estoques: { b: { 'est-b-dep1': { q: 3 } } },
      },
      {
        aoGuardar: async (path) => {
          if (path === 'produtos/a') await bPronto;
        },
        aoCommitar: async (paths) => {
          if (paths.includes('produtos/b')) avisarB();
        },
      },
    );

    await criarRun({ concorrencia: 2 })(contexto);

    expect(jsonl.filter((l) => l.kind === 'change').map((l) => l.path)).toEqual([
      'produtos/a',
      `produtos/${idDoPaiNovo('b')}`,
      'produtos/b',
    ]);
  });

  // The near-miss to the tests above: the default run is the SAME pipeline, so
  // concurrency changes scheduling and nothing about what is written.
  it('writes the same documents at concurrency 1 and at the default', async () => {
    const um = ctx(doisSimples());
    await criarRun({ concorrencia: 1 })(um.contexto);
    const padrao = ctx(doisSimples());
    await run(padrao.contexto);

    const caminhos = (es: Escrita[]) => es.map((e) => `${e.tipo} ${e.path}`).sort();
    expect(caminhos(padrao.escritas)).toEqual(caminhos(um.escritas));
    expect(padrao.jsonl).toEqual(um.jsonl);
  });
});

describe('--concorrencia', () => {
  it(`defaults to ${CONCORRENCIA_PADRAO} and leaves every other flag to the shared contract`, () => {
    expect(parseArgsDaConversao(['--project', 'p', '--apply'])).toEqual({
      concorrencia: CONCORRENCIA_PADRAO,
      resto: ['--project', 'p', '--apply'],
    });
  });

  it('is stripped in both spellings', () => {
    expect(parseArgsDaConversao(['--concorrencia', '4', '--project', 'p'])).toEqual({
      concorrencia: 4,
      resto: ['--project', 'p'],
    });
    expect(parseArgsDaConversao(['--concorrencia=16', '--project', 'p'])).toEqual({
      concorrencia: 16,
      resto: ['--project', 'p'],
    });
  });

  // ⚠️ A value that would silently become something else is refused: `0` would
  // make the pool throw mid-run, and a huge one would stampede the triggers.
  it.each([['0'], ['65'], ['x'], ['2.5'], ['-1']])('refuses %s', (bruto) => {
    expect(() => parseArgsDaConversao(['--concorrencia', bruto])).toThrow(MigrationArgError);
  });

  it('refuses a missing value instead of eating the next flag', () => {
    expect(() => parseArgsDaConversao(['--concorrencia', '--apply'])).toThrow(MigrationArgError);
    expect(() => parseArgsDaConversao(['--concorrencia'])).toThrow(MigrationArgError);
  });
});

/* -------------------------------------------------------------------------- */
/*                    Scan-audit #32 — what "scanned" counts                   */
/* -------------------------------------------------------------------------- */

describe('docsScanned', () => {
  /**
   * The produtos the pass-1 walk READ, once each. The old `raizes + kits` counted
   * a root kit twice and a child with no composition not at all — here that would
   * be 3 roots + 2 kits = 5 for a corpus of 4 documents.
   */
  it('counts every produto the walk read, once', async () => {
    const { contexto } = ctx(
      {
        produtos: {
          kitA: produto({ ehKit: true, componentesKit: { simples: kit() } }),
          kitB: produto({ ehKit: true, componentesKit: { simples: kit() } }),
          simples: produto(),
          filho: produto({ paiId: 'simples' }),
        },
      },
      { apply: false },
    );

    expect((await run(contexto)).docsScanned).toBe(4);
  });
});

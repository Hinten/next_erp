import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MigrationArgError, type MigrationContext } from '../runner';
import {
  CAMPOS_BALANCO,
  CAMPOS_ESTOQUE,
  CAMPOS_PEDIDO_RESERVA,
  CAMPOS_PRODUTO_CENSO,
  CAMPOS_PRODUTO_FAMILIA_DE_MUITOS,
  CONCORRENCIA_ESTOQUE,
  JANELA_ESTOQUE,
  run,
} from './audit';

/**
 * The walk, driven against a fake Firestore.
 *
 * `predicate.test.ts` covers the decisions; this covers the three promises the
 * README makes about HOW the walk gets there, none of which the pure module can
 * see: that `--apply` is refused, that a produto which already has children does
 * not pay for an estoque read, and that an unmeasured optional pass reports
 * `null` rather than a zero someone would read as a measurement.
 *
 * Importing `audit.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here, so
 * `runMigration` does not fire.
 */

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
}

interface Registro {
  path: string;
  field: string;
  to: unknown;
}

/** Instrumentation a test can hand the fake. Every field is optional. */
interface Observacao {
  /**
   * `false` makes `select()` a no-op that returns FULL documents — the
   * unprojected baseline the equivalence test compares against. Default: the
   * fake really projects, like Firestore.
   */
  projetar?: boolean;
  /** collection kind (last path segment) → the field list `select()` received. */
  selecoes?: Map<string, readonly string[]>;
  /** collection kind → every top-level key the script touched on `data()`. */
  acessos?: Map<string, Set<string>>;
  /** Awaited inside every `estoques` `get()` — delay it, or throw to fail it. */
  aoLerEstoque?: (path: string) => Promise<void>;
  /** In-flight `estoques` reads, now and at their peak. */
  emVoo?: { atual: number; max: number };
}

/**
 * What a Firestore `select()` hands back: only the listed paths, a dotted one
 * rebuilt as a nested object, and an ABSENT source field stays absent (a stored
 * `null` stays `null`). Deliberately strict, so a field the script reads but
 * forgot to select shows up here as a failing test instead of a silent
 * `undefined` on the real corpus.
 */
function projetar(data: Record<string, unknown>, campos: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const campo of campos) {
    const partes = campo.split('.');
    let origem: unknown = data;
    let existe = true;
    for (const parte of partes) {
      if (typeof origem === 'object' && origem !== null && Object.hasOwn(origem, parte)) {
        origem = (origem as Record<string, unknown>)[parte];
      } else {
        existe = false;
        break;
      }
    }
    if (!existe) continue;
    let destino = out;
    for (const parte of partes.slice(0, -1)) {
      destino[parte] ??= {};
      destino = destino[parte] as Record<string, unknown>;
    }
    destino[partes[partes.length - 1]!] = origem;
  }
  return out;
}

/**
 * Enough of the Admin SDK surface for `pagesByDocId` and the direct
 * subcollection `get()`. Every requested collection path is recorded, which is
 * what makes the "no estoque read for an existing family" promise testable —
 * a cost guarantee is invisible to an assertion about output.
 */
function fakeDb(cols: Record<string, FakeDoc[]>, lidas: string[], obs: Observacao = {}) {
  const gravando = (tipo: string, data: Record<string, unknown>) => {
    const acessos = obs.acessos;
    if (!acessos) return data;
    const anotar = (chave: string | symbol) => {
      if (typeof chave !== 'string') return;
      const set = acessos.get(tipo) ?? new Set<string>();
      set.add(chave);
      acessos.set(tipo, set);
    };
    // `get` covers `data.x`, `getOwnPropertyDescriptor` covers `Object.hasOwn`.
    return new Proxy(data, {
      get: (alvo, chave, receptor) => {
        anotar(chave);
        return Reflect.get(alvo, chave, receptor) as unknown;
      },
      has: (alvo, chave) => {
        anotar(chave);
        return Reflect.has(alvo, chave);
      },
      getOwnPropertyDescriptor: (alvo, chave) => {
        anotar(chave);
        return Reflect.getOwnPropertyDescriptor(alvo, chave);
      },
    });
  };

  const consulta = (path: string, campos: readonly string[] | null) => {
    const tipo = path.split('/').at(-1)!;
    const docs = cols[path] ?? [];
    const ler = (d: FakeDoc) =>
      gravando(tipo, campos && obs.projetar !== false ? projetar(d.data, campos) : d.data);
    const snapshot = (lote: FakeDoc[]) => ({
      empty: lote.length === 0,
      size: lote.length,
      docs: lote.map((d) => ({ id: d.id, data: () => ler(d) })),
    });

    const q: Record<string, unknown> = {
      select: (...lista: string[]) => {
        obs.selecoes?.set(tipo, lista);
        return consulta(path, lista);
      },
      orderBy: () => q,
      limit: () => q,
      // Small fixtures never fill a page, so paging stops after the first get.
      // Returning an empty page keeps that an implementation detail rather than
      // a trap if PAGE_SIZE ever drops.
      startAfter: () => ({ ...q, get: async () => snapshot([]) }),
      get: async () => {
        if (tipo !== 'estoques') return snapshot(docs);
        const emVoo = obs.emVoo;
        if (emVoo) {
          emVoo.atual += 1;
          emVoo.max = Math.max(emVoo.max, emVoo.atual);
        }
        try {
          await obs.aoLerEstoque?.(path);
        } finally {
          if (emVoo) emVoo.atual -= 1;
        }
        return snapshot(docs);
      },
    };
    return q;
  };

  const collection = (path: string) => {
    lidas.push(path);
    return consulta(path, null);
  };

  return { collection } as unknown as MigrationContext['db'];
}

function ctx(over: {
  cols?: Record<string, FakeDoc[]>;
  targets?: string[];
  apply?: boolean;
  lidas?: string[];
  registros?: Registro[];
  obs?: Observacao;
}): MigrationContext {
  const lidas = over.lidas ?? [];
  const registros = over.registros ?? [];
  return {
    db: fakeDb(over.cols ?? {}, lidas, over.obs),
    apply: over.apply ?? false,
    reportOnly: false,
    sink: {
      changes: 0,
      skips: 0,
      change: (path: string, field: string, _from: unknown, to: unknown) => {
        registros.push({ path, field, to });
      },
      skip: () => {},
    } as unknown as MigrationContext['sink'],
    writer: null as unknown as MigrationContext['writer'],
    args: {
      projectId: 'p',
      apply: over.apply ?? false,
      reportOnly: false,
      targets: over.targets ?? [],
    },
  };
}

const produto = (id: string, data: Record<string, unknown> = {}): FakeDoc => ({
  id,
  data: { nome: id, sku: id, paiId: null, ultimaModificacao: 1, ...data },
});

const estoque = (produtoId: string, depositoId: string, quantidade: number): FakeDoc => ({
  id: `est-${produtoId}-${depositoId}`,
  data: {
    depositoOuterRef: `documents/depositos/${depositoId}`,
    quantidade,
    quantidadeReservada: 0,
  },
});

let linhas: string[] = [];

beforeEach(() => {
  linhas = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    linhas.push(args.map(String).join(' '));
  });
});

/** The one stdout line a reader sizes the conversion from. */
const linhaQueContem = (agulha: string) => linhas.find((l) => l.includes(agulha)) ?? '';

describe('produto-sem-variacoes census — the --apply promise', () => {
  it('⚠️ REJECTS --apply instead of silently ignoring it', async () => {
    await expect(run(ctx({ apply: true }))).rejects.toThrow(MigrationArgError);
    await expect(run(ctx({ apply: true }))).rejects.toThrow(/CENSUS, not a migration/);
  });

  it('says WHY, naming the window — so nobody assumes the flag just needs a retry', async () => {
    await expect(run(ctx({ apply: true }))).rejects.toThrow(/cutover window/);
  });
});

describe('produto-sem-variacoes census — the walk', () => {
  const corpus = {
    produtos: [
      produto('simples', { sku: 'S1' }),
      produto('familia'),
      produto('filho-1', { paiId: 'familia' }),
      produto('orfao-1', { paiId: 'pai-que-sumiu' }),
    ],
    'produtos/simples/estoques': [estoque('simples', 'dep-1', 20)],
    'produtos/familia/estoques': [estoque('familia', 'dep-1', 7)],
  };

  it('derives "has children" from the children themselves, with no per-candidate query', async () => {
    const lidas: string[] = [];
    const registros: Registro[] = [];
    const summary = await run(ctx({ cols: corpus, lidas, registros }));

    // One pass over `produtos`, not one query per candidate.
    expect(lidas.filter((p) => p === 'produtos')).toHaveLength(1);
    expect(summary.docsScanned).toBe(4);

    const vereditos = Object.fromEntries(registros.map((r) => [r.path, r.field]));
    expect(vereditos['produtos/simples']).toBe('simples-com-estoque');
    expect(vereditos['produtos/orfao-1']).toBe('orfao');
  });

  // ⚠️ The cost guarantee. `familia` already has a child, so reading its estoques
  // would be one wasted subcollection read per existing family across the whole
  // catalogue — invisible in the output, visible on the Enterprise invoice.
  it('does NOT read estoques for a produto that already has children', async () => {
    const lidas: string[] = [];
    await run(ctx({ cols: corpus, lidas }));
    expect(lidas).toContain('produtos/simples/estoques');
    expect(lidas).not.toContain('produtos/familia/estoques');
    // Nor for children, which are not candidates either.
    expect(lidas).not.toContain('produtos/filho-1/estoques');
  });

  it('reads them under --target residuais, and reports the family holding stock', async () => {
    const lidas: string[] = [];
    const registros: Registro[] = [];
    await run(ctx({ cols: corpus, lidas, registros, targets: ['residuais'] }));
    expect(lidas).toContain('produtos/familia/estoques');
    expect(registros.map((r) => r.path)).toContain('produtos/familia');
  });

  // The reporting policy the run also prints: `filho` is counted, never written
  // out. A reader must not mistake the JSONL's row count for the corpus size.
  it('counts a filho but does not give it a JSONL row', async () => {
    const registros: Registro[] = [];
    const summary = await run(ctx({ cols: corpus, registros }));
    expect(summary.docsScanned).toBe(4);
    expect(registros.map((r) => r.path)).not.toContain('produtos/filho-1');
    expect(summary.docsChanged).toBe(registros.length);
  });

  // ⚠️ "we did not look" and "we looked and found none" must never be the same
  // value in a report someone sizes a migration from.
  it('reports null for an optional pass that did not run, and a number when it did', async () => {
    const semAlvo: Registro[] = [];
    await run(ctx({ cols: corpus, registros: semAlvo }));
    const linha = semAlvo.find((r) => r.path === 'produtos/simples')?.to as Record<string, unknown>;
    expect(linha.nPedidosAbertosQueReservam).toBeNull();
    expect(linha.emBalancoAberto).toBeNull();

    const comAlvo: Registro[] = [];
    const lidas: string[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          pedidos: [
            { id: 'ped-1', data: { estoqueAplicado: { reservado: { simples: 3 } } } },
            // Zero must not count as a held reservation.
            { id: 'ped-2', data: { estoqueAplicado: { reservado: { simples: 0 } } } },
          ],
          // `estado: null` IS "aberto" (balanco.ts:95-108).
          balanco: [{ id: 'bal-1', data: { estado: null, depositoOuterRef: 'depositos/dep-1' } }],
        },
        lidas,
        registros: comAlvo,
        targets: ['pedidos', 'balancos'],
      }),
    );
    const medida = comAlvo.find((r) => r.path === 'produtos/simples')?.to as Record<
      string,
      unknown
    >;
    expect(medida.nPedidosAbertosQueReservam).toBe(1);
    expect(medida.emBalancoAberto).toBe(true);

    // A produto nothing reserves against reports 0, not null — it WAS measured.
    const orfao = comAlvo.find((r) => r.path === 'produtos/orfao-1')?.to as Record<string, unknown>;
    expect(orfao.nPedidosAbertosQueReservam).toBe(0);
  });

  it('ignores a FINALIZED balanço when flagging open ones', async () => {
    const registros: Registro[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          balanco: [
            {
              id: 'bal-1',
              data: { estado: 'finalizado', depositoOuterRef: 'depositos/dep-1' },
            },
          ],
        },
        registros,
        targets: ['balancos'],
      }),
    );
    const linha = registros.find((r) => r.path === 'produtos/simples')?.to as Record<
      string,
      unknown
    >;
    expect(linha.emBalancoAberto).toBe(false);
  });

  it('carries the kit reference count from the same single pass', async () => {
    const registros: Registro[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          produtos: [
            ...corpus.produtos,
            produto('kit-1', { ehKit: true, componentesKitKeys: ['simples'] }),
            produto('kit-2', { ehKit: true, componentesKitKeys: ['simples', 'outro'] }),
          ],
        },
        registros,
      }),
    );
    const linha = registros.find((r) => r.path === 'produtos/simples')?.to as Record<
      string,
      unknown
    >;
    expect(linha.nKitsQueReferenciam).toBe(2);
  });
});

/**
 * ⚠️ The headline number must not depend on which flags were passed. `--target
 * residuais` reports on produtos that ALREADY have children — the conversion
 * mints no sole child for one of those and relocates none of its units — so
 * folding them in made the same corpus answer 20 or 27 depending on invocation.
 */
describe('produto-sem-variacoes census — the conversion total is flag-independent', () => {
  const corpus = {
    produtos: [produto('simples'), produto('familia'), produto('filho-1', { paiId: 'familia' })],
    'produtos/simples/estoques': [estoque('simples', 'dep-1', 20)],
    'produtos/familia/estoques': [estoque('familia', 'dep-1', 7)],
  };

  it('reports the same converted-produto units with and without --target residuais', async () => {
    await run(ctx({ cols: corpus }));
    const semAlvo = linhaQueContem('a conversão não move estoque');
    expect(semAlvo).toContain(': 20');

    await run(ctx({ cols: corpus, targets: ['residuais'] }));
    const comAlvo = linhaQueContem('a conversão não move estoque');
    expect(comAlvo).toContain(': 20');
  });

  it('reports the família residual on its own line, as units outside the conversion', async () => {
    await run(ctx({ cols: corpus, targets: ['residuais'] }));
    const residual = linhaQueContem('RESÍDUO (fora da conversão)');
    expect(residual).toContain('1 família');
    expect(residual).toContain('7 unidade');
  });
});

/**
 * ⚠️ `estoqueAplicado` is server-owned and written ONLY by
 * `sincronizarEstoquePedido`, and a Firestore import fires no triggers — so on
 * the imported corpus this census exists to measure, NO pedido carries one.
 * Keying on it alone reported a confident `0` for every produto: "we measured,
 * nothing reserves against this", about a corpus whose reservations are real.
 */
describe('produto-sem-variacoes census — reservations on an imported corpus', () => {
  const corpus = {
    produtos: [produto('simples')],
    'produtos/simples/estoques': [estoque('simples', 'dep-1', 20)],
  };

  const linhaDoSimples = (registros: Registro[]) =>
    registros.find((r) => r.path === 'produtos/simples')?.to as Record<string, unknown>;

  it('counts a legacy pedido that carries NO estoqueAplicado snapshot', async () => {
    const registros: Registro[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          pedidos: [
            {
              id: 'ped-legado',
              data: {
                // Stock made unavailable, never removed — the reservation is open.
                dataIndisponivelEstoque: 1_700_000_000_000_000,
                dataRemocaoEstoque: null,
                itens: { simples: [{ quantidade: 2 }] },
              },
            },
          ],
        },
        registros,
        targets: ['pedidos'],
      }),
    );
    expect(linhaDoSimples(registros).nPedidosAbertosQueReservam).toBe(1);
    expect(linhaQueContem('via o marcador legado')).toContain('1 via o marcador legado');
  });

  // The other half of the marker: stock already removed is no longer reserved.
  it('does NOT count a legacy pedido whose stock was already removed', async () => {
    const registros: Registro[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          pedidos: [
            {
              id: 'ped-enviado',
              data: {
                dataIndisponivelEstoque: 1_700_000_000_000_000,
                dataRemocaoEstoque: 1_700_000_500_000_000,
                itens: { simples: [{ quantidade: 2 }] },
              },
            },
          ],
        },
        registros,
        targets: ['pedidos'],
      }),
    );
    expect(linhaDoSimples(registros).nPedidosAbertosQueReservam).toBe(0);
  });

  // ⚠️ A snapshot that exists and reserves nothing is a MEASURED zero for that
  // pedido — the legacy fallback must not second-guess it and re-add the line.
  it('does not let the legacy marker override an existing empty snapshot', async () => {
    const registros: Registro[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          pedidos: [
            {
              id: 'ped-sincronizado',
              data: {
                estoqueAplicado: { reservado: {} },
                dataIndisponivelEstoque: 1_700_000_000_000_000,
                dataRemocaoEstoque: null,
                itens: { simples: [{ quantidade: 2 }] },
              },
            },
          ],
        },
        registros,
        targets: ['pedidos'],
      }),
    );
    expect(linhaDoSimples(registros).nPedidosAbertosQueReservam).toBe(0);
  });

  // ⚠️ "we did not look" must never read as "we looked and found none".
  it('reports null, not 0, when the pedidos collection is empty', async () => {
    const registros: Registro[] = [];
    await run(ctx({ cols: corpus, registros, targets: ['pedidos'] }));
    expect(linhaDoSimples(registros).nPedidosAbertosQueReservam).toBeNull();
  });

  it('ignores the "NONE" placeholder key on a legacy pedido', async () => {
    const registros: Registro[] = [];
    await run(
      ctx({
        cols: {
          ...corpus,
          pedidos: [
            {
              id: 'ped-sem-produto',
              data: {
                dataIndisponivelEstoque: 1_700_000_000_000_000,
                dataRemocaoEstoque: null,
                itens: { NONE: [{ quantidade: 1 }], '': [{ quantidade: 1 }] },
              },
            },
          ],
        },
        registros,
        targets: ['pedidos'],
      }),
    );
    expect(linhaDoSimples(registros).nPedidosAbertosQueReservam).toBe(0);
  });
});

/**
 * The kit-exposure headline. `referenciasDeKit` was built on the pass-1 walk from
 * the day this script was written and reached only the per-row
 * `nKitsQueReferenciam` — so the two numbers a human needs before the window were
 * in the JSONL and nowhere a person reads first.
 */
describe('produto-sem-variacoes census — kit exposure', () => {
  const comKeys = (id: string, chaves: string[], data: Record<string, unknown> = {}) =>
    produto(id, { ehKit: true, componentesKitKeys: chaves, ...data });

  /**
   * ⚠️ The max is a property of the CORPUS, counted above the `relatar` gate. A
   * produto whose verdict earns no JSONL row — a variation `filho`, a settled
   * `ja-familia` — can still be the one sitting in two thousand kits, and that is
   * exactly the number deciding whether the repoint cascade fits inline.
   */
  it('reports the worst fan-out even for a produto that gets no JSONL row', async () => {
    const contexto = ctx({
      cols: {
        produtos: [
          produto('pai'),
          // A `filho`: reported nowhere, referenced by three kits.
          produto('alvo', { paiId: 'pai' }),
          comKeys('k1', ['alvo']),
          comKeys('k2', ['alvo']),
          comKeys('k3', ['alvo']),
        ],
      },
    });

    await run(contexto);

    expect(linhaQueContem('pior fan-out')).toContain('alvo');
    expect(linhaQueContem('pior fan-out')).toContain('3 kit(s)');
  });

  // ⚠️ The near-miss: the line counts references to the produtos the conversion
  // converts, and only those — a reference to a family that already exists is a
  // different population (the pointer arm's), and folding it in would blur both.
  it('counts only the references pointing at a produto the conversion converts', async () => {
    const contexto = ctx({
      cols: {
        produtos: [
          produto('vaiConverter'),
          produto('paiDeFamilia'),
          produto('filhoDele', { paiId: 'paiDeFamilia' }),
          comKeys('k1', ['vaiConverter']),
          comKeys('k2', ['paiDeFamilia']),
        ],
      },
    });

    await run(contexto);

    expect(linhaQueContem('nomeiam um produto a converter')).toContain(
      '1 referência(s) — continuam válidas',
    );
  });

  it('says so plainly when no produto is a kit component', async () => {
    const contexto = ctx({ cols: { produtos: [produto('a')] } });
    await run(contexto);
    expect(linhaQueContem('nenhum produto é componente de kit')).not.toBe('');
  });
});

/**
 * #31 — every walk is a `.select()` projection. The fake above really projects,
 * so a field the script reads but did not select comes back ABSENT here, exactly
 * as it would on Firestore. These pin the two ways that can go wrong silently.
 */
describe('produto-sem-variacoes census — the projections', () => {
  const pesado = { fotos: ['a.jpg', 'b.jpg'], precos: { varejo: 10 }, anexos: [{ x: 1 }] };
  const { ultimaModificacao: _semStamp, ...semStampBase } = produto('semStamp').data;

  /** A corpus that drives EVERY field each reader can touch, plus heavy extras. */
  const rico: Record<string, FakeDoc[]> = {
    produtos: [
      produto('simples', { sku: 'S1', ehKit: false, publicado: true, ...pesado }),
      // ⚠️ ABSENT vs stored null: only the first is the #1213 finding.
      { id: 'semStamp', data: { ...semStampBase, ...pesado } },
      produto('stampNulo', { ultimaModificacao: null }),
      produto('familia'),
      produto('filho-1', { paiId: 'familia' }),
      produto('orfao-1', { paiId: 'pai-que-sumiu' }),
      produto('kit-1', { ehKit: true, componentesKitKeys: ['simples'], publicado: false }),
    ],
    'produtos/simples/estoques': [
      {
        ...estoque('simples', 'dep-1', 20),
        data: { ...estoque('simples', 'dep-1', 20).data, historico: [1, 2] },
      },
    ],
    'produtos/familia/estoques': [estoque('familia', 'dep-1', 7)],
    'produtos/semStamp/estoques': [estoque('semStamp', 'dep-2', 0)],
    pedidos: [
      {
        id: 'ped-snapshot',
        data: {
          estoqueAplicado: { reservado: { simples: 3 }, baixado: { simples: 9 } },
          cliente: { nome: 'x' },
        },
      },
      {
        id: 'ped-legado',
        data: {
          dataIndisponivelEstoque: 1_700_000_000_000_000,
          dataRemocaoEstoque: null,
          itens: { semStamp: [{ quantidade: 1 }] },
          endereco: { cep: '1' },
        },
      },
      {
        // `estoqueAplicado` without `reservado` ⇒ the legacy marker answers.
        id: 'ped-sem-reservado',
        data: {
          estoqueAplicado: { baixado: {} },
          dataIndisponivelEstoque: 1_700_000_000_000_000,
          dataRemocaoEstoque: null,
          itens: { stampNulo: [{ quantidade: 1 }] },
        },
      },
      { id: 'ped-vazio', data: { estoqueAplicado: { reservado: {} } } },
    ],
    balanco: [
      { id: 'bal-1', data: { estado: null, depositoOuterRef: 'depositos/dep-1', itens: { a: 1 } } },
      { id: 'bal-2', data: { estado: 'finalizado', depositoOuterRef: 'depositos/dep-2' } },
    ],
  };
  const todos = ['pedidos', 'balancos', 'residuais'];
  const topo = (campos: readonly string[]) => new Set(campos.map((c) => c.split('.')[0]!));

  it('passes each walk its closed field list', async () => {
    const selecoes = new Map<string, readonly string[]>();
    await run(ctx({ cols: rico, targets: todos, obs: { selecoes } }));
    expect(selecoes.get('produtos')).toEqual(CAMPOS_PRODUTO_CENSO);
    expect(selecoes.get('pedidos')).toEqual(CAMPOS_PEDIDO_RESERVA);
    expect(selecoes.get('balanco')).toEqual(CAMPOS_BALANCO);
    expect(selecoes.get('estoques')).toEqual(CAMPOS_ESTOQUE);
  });

  // ⚠️ The sync pin. Run UNPROJECTED (full documents, heavy extras included) and
  // record every top-level key the script touches: each must be in its walk's
  // list, or the real, projected run reads it as absent. Equality, not subset —
  // a listed field nothing reads is dead weight on the wire and a sign the list
  // and the readers have drifted.
  it('selects exactly the top-level fields the readers touch', async () => {
    const acessos = new Map<string, Set<string>>();
    await run(ctx({ cols: rico, targets: todos, obs: { projetar: false, acessos } }));
    expect(acessos.get('produtos')).toEqual(topo(CAMPOS_PRODUTO_CENSO));
    expect(acessos.get('pedidos')).toEqual(topo(CAMPOS_PEDIDO_RESERVA));
    expect(acessos.get('balanco')).toEqual(topo(CAMPOS_BALANCO));
    expect(acessos.get('estoques')).toEqual(topo(CAMPOS_ESTOQUE));
  });

  it('produces the same JSONL and the same stdout projected and unprojected', async () => {
    const cheio: Registro[] = [];
    await run(ctx({ cols: rico, targets: todos, registros: cheio, obs: { projetar: false } }));
    const logCheio = [...linhas];
    linhas.length = 0;

    const projetado: Registro[] = [];
    await run(ctx({ cols: rico, targets: todos, registros: projetado }));

    expect(projetado).toEqual(cheio);
    expect(linhas).toEqual(logCheio);
    // Not vacuous: the corpus really reaches both reservation sources.
    expect(linhaQueContem('via o marcador legado')).toContain(
      '1 via estoqueAplicado, 2 via o marcador legado',
    );
  });

  it('still tells an ABSENT ultimaModificacao from a stored null through the projection', async () => {
    const registros: Registro[] = [];
    await run(ctx({ cols: rico, registros }));
    const linha = (id: string) =>
      registros.find((r) => r.path === `produtos/${id}`)?.to as Record<string, unknown>;
    expect(linha('semStamp').semUltimaModificacao).toBe(true);
    // The near-miss that must stay distinct.
    expect(linha('stampNulo').semUltimaModificacao).toBe(false);
    expect(linha('simples').semUltimaModificacao).toBe(false);
  });

  // `estoqueAplicado.reservado` is a DOTTED projection. A snapshot lacking the
  // leaf must still fall through to the legacy marker; an empty leaf must stay a
  // measured zero (`does not let the legacy marker override…` above).
  it('falls back to the legacy marker when estoqueAplicado has no reservado', async () => {
    const registros: Registro[] = [];
    await run(ctx({ cols: rico, registros, targets: ['pedidos'] }));
    const linha = registros.find((r) => r.path === 'produtos/stampNulo')?.to as Record<
      string,
      unknown
    >;
    expect(linha.nPedidosAbertosQueReservam).toBe(1);
  });
});

/**
 * #29 — the estoque reads are prefetched `CONCORRENCIA_ESTOQUE` at a time, per
 * window of `JANELA_ESTOQUE` produtos, and then processed SERIALLY in corpus
 * order. The output must be byte-for-byte what the old one-await-per-produto
 * loop produced, whatever order the reads come back in.
 */
describe('produto-sem-variacoes census — bounded estoque prefetch', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `r${String(i).padStart(4, '0')}`);

  /** `n` childless roots, each holding `i + 1` units — every one gets a JSONL row. */
  const raizes = (n: number, extra: FakeDoc[] = []): Record<string, FakeDoc[]> => {
    const cols: Record<string, FakeDoc[]> = {
      produtos: [...ids(n).map((id) => produto(id)), ...extra],
    };
    ids(n).forEach((id, i) => {
      cols[`produtos/${id}/estoques`] = [estoque(id, 'dep-1', i + 1)];
    });
    return cols;
  };
  const espera = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /**
   * Settles the estoque reads in a FIXED out-of-order sequence, with no clock.
   * Every read parks until the pool is saturated — every read that can still be
   * in flight is parked — and then the one LATEST in `corpus` order is released.
   * The newest read therefore always finishes first, and the first one last.
   *
   * ⚠️ Not staggered `setTimeout`s (#2266). Those made the order a function of
   * the runner's load: with 42 reads over 32 slots, `r0039` cannot start until
   * eight reads settle, so one event-loop stall of ~50 ms let all 32 first
   * timers fall due together, fire as one burst, and settle `r0000` before
   * `r0039` had even started — `main` red on an unchanged suite.
   */
  const liberarDoFimParaOInicio = (corpus: readonly string[]) => {
    const parados: Array<{ ordem: number; soltar: () => void }> = [];
    let soltos = 0;
    const soltarSeSaturado = () => {
      while (
        parados.length > 0 &&
        parados.length === Math.min(CONCORRENCIA_ESTOQUE, corpus.length - soltos)
      ) {
        parados.sort((a, b) => a.ordem - b.ordem);
        soltos += 1;
        // Resolve on a fresh microtask: a read released from inside its OWN
        // arrival is not awaited yet, so resolving it inline would queue its
        // continuation AFTER every read released later in this same sweep.
        queueMicrotask(parados.pop()!.soltar);
      }
    };
    return (path: string) =>
      new Promise<void>((soltar, recusar) => {
        const ordem = corpus.indexOf(path);
        // An unexpected read would leave the pool short of saturation forever:
        // fail it loudly instead of hanging until the test times out.
        if (ordem < 0) {
          recusar(new RangeError(`estoque read outside the corpus: ${path}`));
          return;
        }
        parados.push({ ordem, soltar });
        soltarSeSaturado();
      });
  };

  it('logs in CORPUS order and keeps every total when reads resolve in REVERSE', async () => {
    const n = 40;
    // Two kits each naming r0005 and r0030 twice: a fan-out TIE, which the serial
    // loop broke in favour of the first in corpus order.
    const kits = [
      produto('kit-a', { ehKit: true, componentesKitKeys: ['r0005', 'r0030'] }),
      produto('kit-b', { ehKit: true, componentesKitKeys: ['r0005', 'r0030'] }),
    ];
    const cols = raizes(n, kits);

    const emOrdem: Registro[] = [];
    const lidas: string[] = [];
    await run(ctx({ cols, registros: emOrdem, lidas }));
    const logEmOrdem = [...linhas];
    linhas.length = 0;

    // The scheduler needs the exact read set: pin it, so a drift fails here
    // instead of leaving the pool unsaturated.
    const corpus = lidas.filter((p) => p.endsWith('/estoques'));
    expect(corpus).toEqual([...ids(n), 'kit-a', 'kit-b'].map((id) => `produtos/${id}/estoques`));
    const soltar = liberarDoFimParaOInicio(corpus);

    const invertido: Registro[] = [];
    const resolvidos: string[] = [];
    await run(
      ctx({
        cols,
        registros: invertido,
        obs: {
          aoLerEstoque: async (path) => {
            await soltar(path);
            resolvidos.push(path);
          },
        },
      }),
    );

    // Not vacuous: the reads really did come back out of order — every one of
    // them, `r0000` last, and `r0039` (which only starts once a slot frees)
    // ahead of it.
    expect(resolvidos).toHaveLength(corpus.length);
    expect(resolvidos[0]).not.toBe('produtos/r0000/estoques');
    expect(resolvidos.at(-1)).toBe('produtos/r0000/estoques');
    expect(resolvidos.indexOf('produtos/r0039/estoques')).toBeLessThan(
      resolvidos.indexOf('produtos/r0000/estoques'),
    );

    expect(invertido.map((r) => r.path)).toEqual([
      ...ids(n).map((id) => `produtos/${id}`),
      'produtos/kit-a',
      'produtos/kit-b',
    ]);
    expect(invertido).toEqual(emOrdem);
    expect(linhas).toEqual(logEmOrdem);
    // Σ (i + 1) for i in 0..39.
    expect(linhaQueContem('a conversão não move estoque')).toContain(': 820');
    expect(linhaQueContem('pior fan-out')).toContain('r0005');
  });

  it(`keeps at most ${CONCORRENCIA_ESTOQUE} reads in flight — and more than one`, async () => {
    const emVoo = { atual: 0, max: 0 };
    await run(
      ctx({
        cols: raizes(CONCORRENCIA_ESTOQUE + 8),
        obs: { emVoo, aoLerEstoque: () => espera(2) },
      }),
    );
    // Both directions: the bound holds, AND the reads really overlap.
    expect(emVoo.max).toBe(CONCORRENCIA_ESTOQUE);
    expect(emVoo.atual).toBe(0);
  });

  it('stays ordered and complete across a window boundary', async () => {
    const n = JANELA_ESTOQUE + 5;
    const lidas: string[] = [];
    const registros: Registro[] = [];
    const emVoo = { atual: 0, max: 0 };
    await run(ctx({ cols: raizes(n), lidas, registros, obs: { emVoo } }));

    expect(registros.map((r) => r.path)).toEqual(ids(n).map((id) => `produtos/${id}`));
    // Each subcollection read exactly once — no window re-reads or skips one.
    const estoquesLidos = lidas.filter((p) => p.endsWith('/estoques'));
    expect(estoquesLidos).toHaveLength(n);
    expect(new Set(estoquesLidos).size).toBe(n);
    expect(emVoo.max).toBeLessThanOrEqual(CONCORRENCIA_ESTOQUE);
  });

  class ErroDeLeitura extends Error {}

  // ⚠️ A failed read stops the run at THAT produto, in corpus order: the rows
  // before it are logged (the prefix the serial loop left), none after it.
  it('on a failed read, logs exactly the corpus-order prefix and rethrows that error', async () => {
    const registros: Registro[] = [];
    const falha = new ErroDeLeitura('estoques indisponível');
    await expect(
      run(
        ctx({
          cols: raizes(10),
          registros,
          obs: {
            aoLerEstoque: async (path) => {
              // r0006 fails FIRST, while the earlier roots are still in flight —
              // completion order and corpus order disagree on purpose.
              if (path === 'produtos/r0006/estoques') throw falha;
              await espera(5);
            },
          },
        }),
      ),
    ).rejects.toBe(falha);
    expect(registros.map((r) => r.path)).toEqual(ids(6).map((id) => `produtos/${id}`));
  });
});

describe('produto-sem-variacoes census — --target familia-de-muitos', () => {
  const mapa = (...ids: string[]) => ({
    componentesKit: Object.fromEntries(ids.map((id) => [id, { quantidade: 2 }])),
    componentesKitKeys: ids,
  });
  const kit = (id: string, data: Record<string, unknown>) => produto(id, { ehKit: true, ...data });
  const corpus = {
    produtos: [
      // Component families: two of many, one of one.
      produto('camisa'),
      produto('camisa-p', { paiId: 'camisa' }),
      produto('camisa-m', { paiId: 'camisa' }),
      produto('calca'),
      produto('calca-p', { paiId: 'calca' }),
      produto('calca-m', { paiId: 'calca' }),
      produto('bone'),
      produto('bone-un', { paiId: 'bone' }),
      // (a) the template, and (d) one of its two children.
      kit('kit-a', mapa('camisa')),
      kit('kit-a-1', { paiId: 'kit-a', ...mapa('camisa-p') }),
      kit('kit-a-2', { paiId: 'kit-a', ...mapa('camisa') }),
      // (b) a family of one and its sole child, which carry the same map.
      kit('kit-b', mapa('calca')),
      kit('kit-b-un', { paiId: 'kit-b', ...mapa('calca') }),
      // (c) a childless root; the family-of-one component is not a finding.
      kit('kit-c', { ...mapa('camisa', 'bone'), ehKit: false, ehKitVirtual: true }),
      // A leftover map on a produto that is not a kit.
      produto('ex-kit', { ehKit: false, ...mapa('calca') }),
      // A component that does not bound the kit today.
      kit('kit-livre', {
        componentesKit: { calca: { quantidade: 1, limitarEstoque: false } },
        componentesKitKeys: ['calca'],
      }),
    ],
    'produtos/camisa/estoques': [estoque('camisa', 'dep-1', 9)],
    'produtos/calca/estoques': [estoque('calca', 'dep-1', 0)],
  };
  const ALVO = ['familia-de-muitos'];
  const doAlvo = (registros: Registro[]) =>
    registros.filter((r) => r.field === 'kit-com-familia-de-muitos');

  it('lists only the roles to review, with the component parent stock', async () => {
    const registros: Registro[] = [];
    const lidas: string[] = [];
    const summary = await run(ctx({ cols: corpus, registros, lidas, targets: ALVO }));

    const achados = doAlvo(registros).map((r) => r.to as Record<string, unknown>);
    expect(
      achados.map((a) => [a.kitId, a.papel, a.componenteId, a.disponivelNoPaiDoComponente]),
    ).toEqual([
      ['kit-a-2', 'filho', 'camisa', 9],
      ['kit-b', 'raiz-de-um', 'calca', 0],
      ['kit-b-un', 'filho', 'calca', 0],
      ['kit-c', 'raiz-sem-filhos', 'camisa', 9],
      ['kit-livre', 'raiz-sem-filhos', 'calca', 0],
    ]);
    expect(achados.map((a) => a.kitEhFilhoUnico)).toEqual([false, false, true, false, false]);
    expect(achados[0]).toMatchObject({ kitSku: 'kit-a-2', componenteSku: 'camisa', quantidade: 2 });
    expect(summary.docsChanged).toBe(registros.length);

    // One walk, and one estoque read per DISTINCT component parent.
    expect(lidas.filter((p) => p === 'produtos')).toHaveLength(1);
    expect(lidas.filter((p) => p === 'produtos/camisa/estoques')).toHaveLength(1);
    expect(lidas.filter((p) => p === 'produtos/calca/estoques')).toHaveLength(1);
  });

  it('prints the split and the stock symptom of the rows to review', async () => {
    await run(ctx({ cols: corpus, targets: ALVO }));
    expect(linhaQueContem('VÁRIOS filhos')).toContain('7 componente(s)');
    expect(linhaQueContem('raiz-de-muitos:')).toContain('1 componente(s)');
    expect(linhaQueContem('nao-kit:')).toContain('1 componente(s)');
    const revisar = linhaQueContem('a REVISAR: ');
    expect(revisar).toContain('a REVISAR: 5 componente(s)');
    expect(revisar).toContain('Em 2 o pai do componente tem unidades');
    expect(revisar).toContain('em 2 não tem');
    expect(revisar).toContain('em 1 limitarEstoque=false');
    expect(linhaQueContem('no filho único de um kit')).toContain('desses, 1 ');
  });

  it('adds rows only: without the target every other row is the same, and no map is read', async () => {
    const sem: Registro[] = [];
    const selecoes = new Map<string, readonly string[]>();
    const lidas: string[] = [];
    await run(ctx({ cols: corpus, registros: sem, lidas, obs: { selecoes } }));
    expect(selecoes.get('produtos')).toEqual(CAMPOS_PRODUTO_CENSO);
    expect(lidas).not.toContain('produtos/camisa/estoques');
    expect(linhaQueContem('use --target familia-de-muitos')).not.toBe('');

    const com: Registro[] = [];
    await run(ctx({ cols: corpus, registros: com, targets: ALVO }));
    expect(com.filter((r) => r.field !== 'kit-com-familia-de-muitos')).toEqual(sem);
  });

  it('projects every field it reads', async () => {
    const acessos = new Map<string, Set<string>>();
    await run(ctx({ cols: corpus, targets: ALVO, obs: { acessos } }));
    for (const campo of acessos.get('produtos') ?? []) {
      expect(CAMPOS_PRODUTO_FAMILIA_DE_MUITOS).toContain(campo);
    }
  });

  it('rethrows a failed component-parent read unchanged', async () => {
    const falha = new TypeError('estoque');
    const aoLerEstoque = async (path: string) => {
      if (path === 'produtos/calca/estoques') throw falha;
    };
    await expect(run(ctx({ cols: corpus, targets: ALVO, obs: { aoLerEstoque } }))).rejects.toBe(
      falha,
    );
  });
});

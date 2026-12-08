import type { WriteStream } from 'node:fs';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { TIPO_CLIENTE } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { BatchWriter, ChangeSink, ESCRITAS_PADRAO, type MigrationContext } from '../runner';
import { run, TARGETS, type TelefoneTarget } from './migrate';
import { CAMPOS_DE_CONTEXTO, planTelefoneParaAlvo, readNested, SKIP_REASON } from './transform';

/**
 * The backfill's I/O, driven against a hand-written fake Firestore and the REAL
 * `BatchWriter` / `ChangeSink`.
 *
 * `transform.test.ts` covers the decisions. This covers what the pure module
 * cannot see: the exact read shape (the projected key walk on its declared
 * index), that the fake's APPLIED projection never changes a verdict, the
 * bounded write pool, the JSONL order, and how a failure surfaces.
 *
 * The fake applies every `select`, so a projection missing a field the decision
 * reads would change a verdict here.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

type Dados = Record<string, unknown>;

/** Firestore `select()` semantics: keep only the listed (dotted) paths. */
function projetar(data: Dados, campos: readonly string[]): Dados {
  const out: Dados = {};
  for (const campo of campos) {
    const path = campo.split('.');
    const valor = readNested(data, path);
    if (valor === undefined) continue;
    let alvo = out;
    for (const seg of path.slice(0, -1)) {
      alvo[seg] ??= {};
      alvo = alvo[seg] as Dados;
    }
    alvo[path.at(-1)!] = valor;
  }
  return out;
}

/** Apply an `update()` patch with dotted keys, as Firestore does. */
function aplicarPatch(data: Dados, patch: Dados): Dados {
  const out = structuredClone(data);
  for (const [chave, valor] of Object.entries(patch)) {
    const path = chave.split('.');
    let alvo = out;
    for (const seg of path.slice(0, -1)) {
      if (alvo[seg] === null || typeof alvo[seg] !== 'object') alvo[seg] = {};
      alvo = alvo[seg] as Dados;
    }
    alvo[path.at(-1)!] = valor;
  }
  return out;
}

interface Leitura {
  readonly grupo: string;
  readonly select: readonly string[] | null;
  readonly orderBy: readonly unknown[];
  readonly limit: number | null;
  readonly startAfter: string | null;
  readonly outros: readonly string[];
}

/** What a fake `ref.update` does for a given path. */
type Comportamento = 'ok' | 'conflito' | Error;

class MundoFake {
  readonly docs = new Map<string, { dados: Dados; versao: number }>();
  readonly leituras: Leitura[] = [];
  readonly updates: Array<{ path: string; patch: Dados }> = [];
  readonly comportamento = new Map<string, Comportamento>();
  emVoo = 0;
  pico = 0;

  seed(path: string, dados: Dados): this {
    this.docs.set(path, { dados, versao: 1 });
    return this;
  }

  private ref(path: string) {
    return {
      path,
      update: async (patch: Dados, pre: { lastUpdateTime: { versao: number } }) => {
        this.updates.push({ path, patch });
        const c = this.comportamento.get(path) ?? 'ok';
        if (c instanceof Error) throw c;
        this.emVoo += 1;
        this.pico = Math.max(this.pico, this.emVoo);
        // Yield to the timer queue so the other started writes overlap this one.
        await new Promise((r) => setTimeout(r, 0));
        this.emVoo -= 1;
        const atual = this.docs.get(path)!;
        if (c === 'conflito' || atual.versao !== pre.lastUpdateTime.versao) {
          throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
        }
        this.docs.set(path, { dados: aplicarPatch(atual.dados, patch), versao: atual.versao + 1 });
      },
    };
  }

  private consulta(grupo: string, estado: Omit<Leitura, 'grupo'>) {
    const proximo = (m: Partial<Omit<Leitura, 'grupo'>>) =>
      this.consulta(grupo, { ...estado, ...m });
    const outros = Object.fromEntries(
      ['where', 'offset', 'startAt', 'endAt', 'endBefore', 'limitToLast'].map((nome) => [
        nome,
        () => proximo({ outros: [...estado.outros, nome] }),
      ]),
    );
    return {
      ...outros,
      select: (...campos: string[]) => proximo({ select: campos }),
      orderBy: (campo: unknown) => proximo({ orderBy: [...estado.orderBy, campo] }),
      limit: (n: number) => proximo({ limit: n }),
      startAfter: (cursor: { ref: { path: string } }) => proximo({ startAfter: cursor.ref.path }),
      get: async () => {
        this.leituras.push({ grupo, ...estado });
        let paths = [...this.docs.keys()]
          .filter((p) => {
            const segs = p.split('/');
            return segs.length % 2 === 0 && segs.at(-2) === grupo;
          })
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        if (estado.startAfter !== null) paths = paths.filter((p) => p > estado.startAfter!);
        if (estado.limit !== null) paths = paths.slice(0, estado.limit);
        const docs = paths.map((p) => {
          const { dados, versao } = this.docs.get(p)!;
          const vista = estado.select === null ? dados : projetar(dados, estado.select);
          return { ref: this.ref(p), data: () => structuredClone(vista), updateTime: { versao } };
        });
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    };
  }

  collectionGroup(grupo: string) {
    return this.consulta(grupo, {
      select: null,
      orderBy: [],
      limit: null,
      startAfter: null,
      outros: [],
    });
  }

  get db(): Firestore {
    return this as unknown as Firestore;
  }
}

interface Linha {
  kind: 'change' | 'skip';
  path: string;
  field: string;
  from?: unknown;
  to?: unknown;
  value?: unknown;
  reason?: string;
}

/** `--escritas` for the pool tests: below the page size, so the bound binds. */
const LARGURA = 16;

function contexto(mundo: MundoFake, apply: boolean, targets: string[], escritas?: number) {
  const linhas: Linha[] = [];
  const stream = { write: (s: string) => linhas.push(JSON.parse(s) as Linha) };
  const writer = new BatchWriter(mundo.db, apply);
  const ctx: MigrationContext = {
    db: mundo.db,
    apply,
    reportOnly: false,
    sink: new ChangeSink(stream as unknown as WriteStream),
    writer,
    args: {
      projectId: 'demo-erp',
      apply,
      reportOnly: false,
      targets,
      ...(escritas === undefined ? {} : { escritas }),
    },
  };
  return { ctx, linhas, writer };
}

const ALVO = (nome: string): TelefoneTarget => TARGETS.find((t) => t.name === nome)!;

describe('projection (finding 21)', () => {
  it('every target selects its own phone field and every context field the decision reads', () => {
    for (const t of TARGETS) {
      expect(t.select, t.name).toContain(t.field.join('.'));
      for (const campo of CAMPOS_DE_CONTEXTO[t.name]) expect(t.select, t.name).toContain(campo);
    }
    // Spelled out: without these two the international branch dies silently.
    expect(ALVO('clientes').select).toEqual(
      expect.arrayContaining(['telefone', 'tipo', 'telefoneGerenciado']),
    );
  });

  it('the projected document gives the SAME verdict as the full one, for every target', () => {
    const telefones = [
      '+1 415 555 2671',
      '14155552671',
      '4722345678',
      '11999998888',
      '5511999998888',
      null,
    ];
    const contextos: Dados[] = [
      {},
      { tipo: TIPO_CLIENTE.estrangeiro },
      { tipo: TIPO_CLIENTE.pessoaJuridica },
      { telefoneGerenciado: true },
    ];
    for (const t of TARGETS) {
      for (const telefone of telefones) {
        for (const ctx of contextos) {
          const cheio = aplicarPatch(
            { nome: 'Fulano', outro: { x: 1 }, ...ctx },
            {
              [t.field.join('.')]: telefone,
            },
          );
          const projetado = projetar(cheio, t.select);
          expect(
            planTelefoneParaAlvo(t.name, projetado, readNested(projetado, t.field)),
            `${t.name} ${String(telefone)} ${JSON.stringify(ctx)}`,
          ).toEqual(planTelefoneParaAlvo(t.name, cheio, readNested(cheio, t.field)));
        }
      }
    }
  });

  it('near-miss: a clientes projection WITHOUT tipo would change a verdict', () => {
    // Proves the equivalence test above can fail: the field set matters. A
    // foreign number whose bare digits are ALSO a plausible BR number (`47` is
    // a real DDD), so the BR path changes it instead of refusing it.
    const cheio = { telefone: '4722345678', tipo: TIPO_CLIENTE.estrangeiro };
    const semTipo = projetar(cheio, ['telefone', 'telefoneGerenciado']);
    expect(planTelefoneParaAlvo('clientes', cheio, cheio.telefone)).toMatchObject({
      action: 'skip',
    });
    expect(planTelefoneParaAlvo('clientes', semTipo, semTipo.telefone)).toMatchObject({
      action: 'change',
      to: '554722345678',
    });
  });
});

describe('run — read shape', () => {
  it('walks each group by key, projected, 300 per page, with a startAfter cursor and no filter', async () => {
    const mundo = new MundoFake();
    for (let i = 0; i < 301; i += 1) {
      mundo.seed(`clientes/c${String(i).padStart(4, '0')}`, { telefone: '11999998888' });
    }
    mundo.seed('filiais/f1', { sede: { telefone: '1133334444' } });
    const { ctx } = contexto(mundo, false, ['clientes', 'filial']);

    const resumo = await run(ctx);

    expect(resumo).toEqual({ docsScanned: 302, docsChanged: 302 });
    expect(mundo.leituras).toEqual([
      {
        grupo: 'clientes',
        select: ALVO('clientes').select,
        orderBy: [FieldPath.documentId()],
        limit: 300,
        startAfter: null,
        outros: [],
      },
      {
        grupo: 'clientes',
        select: ALVO('clientes').select,
        orderBy: [FieldPath.documentId()],
        limit: 300,
        startAfter: 'clientes/c0299',
        outros: [],
      },
      {
        grupo: 'filiais',
        select: ['sede.telefone'],
        orderBy: [FieldPath.documentId()],
        limit: 300,
        startAfter: null,
        outros: [],
      },
    ]);
  });
});

describe('run — writes (finding 19)', () => {
  it('dry-run performs zero writes and logs every intended change in document order', async () => {
    const mundo = new MundoFake()
      .seed('clientes/a', { telefone: '11999998888' })
      .seed('clientes/b', { telefone: '5511999998888' })
      .seed('clientes/c', { telefone: '(11) 3333-4444' });
    const { ctx, linhas } = contexto(mundo, false, []);

    await run(ctx);

    expect(mundo.updates).toEqual([]);
    expect(linhas.map((l) => [l.kind, l.path])).toEqual([
      ['change', 'clientes/a'],
      ['skip', 'clientes/b'],
      ['change', 'clientes/c'],
    ]);
  });

  it('logs mixed change / lost-race / skip lines in DOCUMENT order, whatever order writes settle', async () => {
    const mundo = new MundoFake()
      .seed('clientes/a', { telefone: '11999998888' })
      .seed('clientes/b', { telefone: '11*****8888' })
      .seed('clientes/c', { telefone: '11988887777' })
      .seed('clientes/d', {})
      .seed('clientes/e', { telefone: '+1 415 555 2671' })
      .seed('clientes/f', { telefone: '123' });
    mundo.comportamento.set('clientes/c', 'conflito');
    const { ctx, linhas, writer } = contexto(mundo, true, []);

    const resumo = await run(ctx);

    expect(linhas).toEqual([
      {
        kind: 'change',
        path: 'clientes/a',
        field: 'telefone',
        from: '11999998888',
        to: '5511999998888',
      },
      {
        kind: 'skip',
        path: 'clientes/b',
        field: 'telefone',
        value: '11*****8888',
        reason: SKIP_REASON.masked,
      },
      {
        kind: 'skip',
        path: 'clientes/c',
        field: 'telefone',
        value: '11988887777',
        reason: 'documento alterado depois da leitura',
      },
      {
        kind: 'change',
        path: 'clientes/e',
        field: 'telefone',
        from: '+1 415 555 2671',
        to: '14155552671',
      },
      {
        kind: 'skip',
        path: 'clientes/f',
        field: 'telefone',
        value: '123',
        reason: SKIP_REASON.invalid,
      },
    ]);
    expect(resumo).toEqual({ docsScanned: 6, docsChanged: 2 });
    expect(writer.committed).toBe(2);
    // The international change carries its context marker in the SAME guarded update.
    expect(mundo.updates.find((u) => u.path === 'clientes/e')?.patch).toEqual({
      telefone: '14155552671',
      telefoneGerenciado: true,
    });
    expect(mundo.docs.get('clientes/c')?.dados).toEqual({ telefone: '11988887777' });
  });

  it(`keeps at most --escritas (${LARGURA}) writes in flight — and does overlap them`, async () => {
    const mundo = new MundoFake();
    for (let i = 0; i < 40; i += 1) {
      mundo.seed(`enderecos/e${String(i).padStart(2, '0')}`, { telefone: '11999998888' });
    }
    const { ctx, linhas } = contexto(mundo, true, ['endereco'], LARGURA);

    await run(ctx);

    expect(mundo.pico).toBe(LARGURA);
    expect(linhas.map((l) => l.path)).toEqual(
      [...mundo.docs.keys()].sort((a, b) => (a < b ? -1 : 1)),
    );
  });

  it(`without --escritas the width is ESCRITAS_PADRAO (${ESCRITAS_PADRAO}), no longer 16`, async () => {
    const mundo = new MundoFake();
    for (let i = 0; i < 120; i += 1) {
      mundo.seed(`enderecos/e${String(i).padStart(3, '0')}`, { telefone: '11999998888' });
    }
    const { ctx, linhas } = contexto(mundo, true, ['endereco']);

    await run(ctx);

    expect(mundo.pico).toBe(ESCRITAS_PADRAO);
    expect(linhas).toHaveLength(120);
  });

  it('a non-precondition fault propagates AFTER the page settles, and is never logged as a change', async () => {
    const mundo = new MundoFake();
    for (let i = 0; i < 40; i += 1) {
      mundo.seed(`enderecos/e${String(i).padStart(2, '0')}`, { telefone: '11999998888' });
    }
    const falha = new Error('UNAVAILABLE');
    mundo.comportamento.set('enderecos/e05', falha);
    const { ctx, linhas, writer } = contexto(mundo, true, ['endereco'], LARGURA);

    await expect(run(ctx)).rejects.toBe(falha);

    // e05 fails at once while the first 16 are on the wire: no NEW write starts,
    // every started one settles and is logged, in document order.
    const iniciados = Array.from(
      { length: LARGURA },
      (_, i) => `enderecos/e${String(i).padStart(2, '0')}`,
    );
    expect(mundo.updates.map((u) => u.path)).toEqual(iniciados);
    expect(linhas.map((l) => [l.kind, l.path])).toEqual(
      iniciados.filter((p) => p !== 'enderecos/e05').map((p) => ['change', p]),
    );
    expect(writer.committed).toBe(LARGURA - 1);
  });
});

describe('run — convergence (finding 22, end to end)', () => {
  it('a second --apply over its own output writes nothing, and a short +foreign endereço keeps its +', async () => {
    const mundo = new MundoFake()
      .seed('clientes/a', { telefone: '+1 415 555 2671' })
      .seed('clientes/b', { telefone: '14155552671', tipo: TIPO_CLIENTE.estrangeiro })
      .seed('clientes/c', { telefone: '11999998888', tipo: TIPO_CLIENTE.pessoaFisica })
      .seed('clientes/a/enderecos/x', { telefone: '+1 415 555 2671' })
      .seed('clientes/c/enderecos/y', { telefone: '(11) 99999-8888' })
      .seed('filiais/f', { sede: { telefone: '+44 20 7946 0958', cidade: 'Londres' } });
    const alvos = ['clientes', 'endereco', 'filial'];

    const primeiro = contexto(mundo, true, alvos);
    await run(primeiro.ctx);
    const segundo = contexto(mundo, true, alvos);
    const resumo = await run(segundo.ctx);

    expect(resumo.docsChanged).toBe(0);
    expect(segundo.linhas.filter((l) => l.kind === 'change')).toEqual([]);
    expect(mundo.docs.get('clientes/a/enderecos/x')?.dados).toEqual({
      telefone: '+1 415 555 2671',
    });
    expect(segundo.linhas).toContainEqual({
      kind: 'skip',
      path: 'clientes/a/enderecos/x',
      field: 'telefone',
      value: '+1 415 555 2671',
      reason: SKIP_REASON.ambiguousInternational,
    });
    // The Estrangeiro cliente was never prefixed: `tipo` reached the decision through the projection.
    expect(mundo.docs.get('clientes/b')?.dados.telefone).toBe('14155552671');
    // A dotted update touched only the leaf.
    expect(mundo.docs.get('filiais/f')?.dados).toEqual({
      sede: { telefone: '442079460958', cidade: 'Londres' },
    });
  });
});

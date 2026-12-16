import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

import type { MigrationContext } from '../runner';
import {
  apagarSeOrfao,
  CAMPO_DO_PRODUTO,
  criarPassagem,
  type Dependencias,
  ROTULO_DO_REGISTRO,
  TAMANHO_DA_PAGINA,
  TetoDeOrfaosExcedido,
} from './migrate';
import { CAMPOS_DO_VINCULO, TETO_DE_ORFAOS, VEREDICTO, type Orfao } from './transform';

/**
 * The pass's I/O, driven against a hand-written fake Firestore. `transform.test.ts` covers the
 * decisions; this covers the shape of every read (the key walk on its declared index, the masked
 * point reads), that a dry run deletes nothing, that `--apply` deletes only orphans and re-checks
 * each one inside its own transaction, the ceiling, and the abort contract.
 *
 * Mock data only: made-up ids, never a real store's.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares `import.meta.url` to
 * `process.argv[1]`, which is the vitest binary here, so `runMigration` does not fire.
 */

type Dados = Record<string, unknown>;

interface Leitura {
  readonly grupo: string;
  readonly select: readonly string[] | null;
  readonly ordemPorChave: boolean;
  readonly limit: number | null;
  readonly startAfter: string | null;
}

function aplicarMascara(dados: Dados, campos: readonly string[] | null): Dados {
  if (campos === null) return { ...dados };
  return Object.fromEntries(Object.entries(dados).filter(([k]) => campos.includes(k)));
}

class MundoFake {
  readonly docs = new Map<string, Dados>();
  readonly leituras: Leitura[] = [];
  readonly getAlls: Array<{ caminhos: string[]; fieldMask: unknown }> = [];
  readonly transacoes: string[][] = [];
  /** Runs inside a transaction, just before its reads: a concurrent writer. */
  aoAbrirTransacao: ((caminhos: string[]) => void) | null = null;

  ref(caminho: string) {
    return { path: caminho, id: caminho.split('/').at(-1) as string };
  }

  snapshot(caminho: string, campos: readonly string[] | null) {
    const dados = this.docs.get(caminho);
    return {
      id: caminho.split('/').at(-1) as string,
      ref: this.ref(caminho),
      exists: dados !== undefined,
      data: () => (dados === undefined ? undefined : aplicarMascara(dados, campos)),
    };
  }

  collection(caminho: string) {
    return { doc: (id: string) => this.ref(`${caminho}/${id}`) };
  }

  collectionGroup(grupo: string) {
    const mundo = this;
    const estado = {
      select: null as string[] | null,
      ordemPorChave: false,
      limit: null as number | null,
      startAfter: null as string | null,
    };
    const q = {
      select(...campos: string[]) {
        estado.select = campos;
        return q;
      },
      orderBy(campo: unknown) {
        estado.ordemPorChave = campo instanceof FieldPath && campo.isEqual(FieldPath.documentId());
        return q;
      },
      limit(n: number) {
        estado.limit = n;
        return q;
      },
      startAfter(snap: { ref: { path: string } }) {
        estado.startAfter = snap.ref.path;
        return q;
      },
      get: async () => {
        mundo.leituras.push({ grupo, ...estado });
        let caminhos = [...mundo.docs.keys()]
          .filter((c) => {
            const partes = c.split('/');
            return partes.length % 2 === 0 && partes.at(-2) === grupo;
          })
          .sort();
        if (estado.startAfter !== null) caminhos = caminhos.filter((c) => c > estado.startAfter!);
        if (estado.limit !== null) caminhos = caminhos.slice(0, estado.limit);
        const docs = caminhos.map((c) => mundo.snapshot(c, estado.select));
        return { docs, size: docs.length };
      },
    };
    return q;
  }

  async getAll(...args: unknown[]) {
    const opcoes = args.at(-1) as { fieldMask?: string[] };
    const refs = args.slice(0, -1) as Array<{ path: string }>;
    this.getAlls.push({ caminhos: refs.map((r) => r.path), fieldMask: opcoes.fieldMask });
    return refs.map((r) => this.snapshot(r.path, opcoes.fieldMask ?? null));
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const apagar: string[] = [];
    const tx = {
      getAll: async (...args: unknown[]) => {
        const opcoes = args.at(-1) as { fieldMask?: string[] };
        const refs = args.slice(0, -1) as Array<{ path: string }>;
        const caminhos = refs.map((r) => r.path);
        this.aoAbrirTransacao?.(caminhos);
        this.transacoes.push(caminhos);
        return refs.map((r) => this.snapshot(r.path, opcoes.fieldMask ?? null));
      },
      delete: (ref: { path: string }) => {
        apagar.push(ref.path);
      },
    };
    const resultado = await fn(tx);
    for (const c of apagar) this.docs.delete(c);
    return resultado;
  }

  get db(): Firestore {
    return this as unknown as Firestore;
  }
}

const CONTA = 'documents/integracao/contaA';

function vinculo(mundo: MundoFake, produtoId: string, idLi: number, extra: Dados = {}) {
  mundo.docs.set(`produtos/${produtoId}/produtolojaintegrada/l1`, {
    contaLojaIntegrada: CONTA,
    id: idLi,
    sku: `SKU-${produtoId}`,
    nome: `Nome ${produtoId}`,
    ...extra,
  });
}

function produto(mundo: MundoFake, produtoId: string) {
  mundo.docs.set(`produtos/${produtoId}`, { nome: `Produto ${produtoId}`, paiId: null });
}

function contexto(mundo: MundoFake, apply: boolean) {
  const sink = { change: vi.fn(), skip: vi.fn() };
  const writer = { registrarCommitExterno: vi.fn() };
  const ctx = {
    db: mundo.db,
    apply,
    reportOnly: false,
    sink,
    writer,
    args: { projectId: 'demo', apply, reportOnly: false, targets: [] },
  } as unknown as MigrationContext;
  return { ctx, sink, writer };
}

/** A live produto with its link, an orphan it covers, and an orphan nobody covers. */
function mundoBasico(): MundoFake {
  const mundo = new MundoFake();
  produto(mundo, 'vivo');
  vinculo(mundo, 'vivo', 101);
  vinculo(mundo, 'mortoCoberto', 101);
  vinculo(mundo, 'mortoSozinho', 202);
  return mundo;
}

const silenciar = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);

describe('the reads', () => {
  it('walks the group by document key on the projected fields, page after page', async () => {
    silenciar();
    const mundo = new MundoFake();
    for (let i = 0; i < TAMANHO_DA_PAGINA + 1; i++)
      vinculo(mundo, `p${String(i).padStart(4, '0')}`, i + 1);
    const { ctx } = contexto(mundo, false);
    await criarPassagem({ somenteCobertos: false })(ctx);

    expect(mundo.leituras).toHaveLength(2);
    for (const l of mundo.leituras) {
      expect(l).toMatchObject({
        grupo: 'produtolojaintegrada',
        select: [...CAMPOS_DO_VINCULO],
        ordemPorChave: true,
        limit: TAMANHO_DA_PAGINA,
      });
    }
    expect(mundo.leituras[0]?.startAfter).toBeNull();
    expect(mundo.leituras[1]?.startAfter).toBe(
      `produtos/p${String(TAMANHO_DA_PAGINA - 1).padStart(4, '0')}/produtolojaintegrada/l1`,
    );
  });

  it('reads each named produto once, masked to one field', async () => {
    silenciar();
    const mundo = mundoBasico();
    const { ctx } = contexto(mundo, false);
    await criarPassagem({ somenteCobertos: false })(ctx);
    expect(mundo.getAlls).toEqual([
      {
        caminhos: ['produtos/mortoCoberto', 'produtos/mortoSozinho', 'produtos/vivo'],
        fieldMask: [...CAMPO_DO_PRODUTO],
      },
    ]);
  });
});

describe('dry run', () => {
  it('logs every orphan as a change and deletes nothing', async () => {
    silenciar();
    const mundo = mundoBasico();
    const antes = new Map(mundo.docs);
    const { ctx, sink, writer } = contexto(mundo, false);
    const resumo = await criarPassagem({ somenteCobertos: false })(ctx);

    expect(mundo.docs).toEqual(antes);
    expect(mundo.transacoes).toEqual([]);
    expect(writer.registrarCommitExterno).not.toHaveBeenCalled();
    expect(sink.change.mock.calls).toEqual([
      [
        'produtos/mortoCoberto/produtolojaintegrada/l1',
        ROTULO_DO_REGISTRO,
        { contaId: 'contaA', idLi: 101, coberto: true },
        null,
      ],
      [
        'produtos/mortoSozinho/produtolojaintegrada/l1',
        ROTULO_DO_REGISTRO,
        { contaId: 'contaA', idLi: 202, coberto: false },
        null,
      ],
    ]);
    expect(resumo).toEqual({ docsScanned: 6, docsChanged: 2 });
  });

  it('never carries a link name or SKU into the log', async () => {
    silenciar();
    const mundo = mundoBasico();
    const { ctx, sink } = contexto(mundo, false);
    await criarPassagem({ somenteCobertos: false })(ctx);
    expect(JSON.stringify(sink.change.mock.calls)).not.toMatch(/SKU-|Nome /);
  });
});

describe('--apply', () => {
  it('deletes the orphans, and only them', async () => {
    silenciar();
    const mundo = mundoBasico();
    const { ctx, sink, writer } = contexto(mundo, true);
    const resumo = await criarPassagem({ somenteCobertos: false })(ctx);

    expect([...mundo.docs.keys()].sort()).toEqual([
      'produtos/vivo',
      'produtos/vivo/produtolojaintegrada/l1',
    ]);
    expect(writer.registrarCommitExterno).toHaveBeenCalledTimes(2);
    expect(sink.change).toHaveBeenCalledTimes(2);
    expect(resumo.docsChanged).toBe(2);
    // Each transaction re-read the produto AND the link.
    expect(mundo.transacoes).toContainEqual([
      'produtos/mortoSozinho',
      'produtos/mortoSozinho/produtolojaintegrada/l1',
    ]);
  });

  it('⚠️ a produto re-created after the walk keeps its link', async () => {
    silenciar();
    const mundo = mundoBasico();
    mundo.aoAbrirTransacao = (caminhos) => {
      if (caminhos[0] === 'produtos/mortoSozinho') produto(mundo, 'mortoSozinho');
    };
    const { ctx, sink, writer } = contexto(mundo, true);
    await criarPassagem({ somenteCobertos: false })(ctx);

    expect(mundo.docs.has('produtos/mortoSozinho/produtolojaintegrada/l1')).toBe(true);
    expect(mundo.docs.has('produtos/mortoCoberto/produtolojaintegrada/l1')).toBe(false);
    expect(writer.registrarCommitExterno).toHaveBeenCalledTimes(1);
    expect(sink.skip).toHaveBeenCalledWith(
      'produtos/mortoSozinho/produtolojaintegrada/l1',
      ROTULO_DO_REGISTRO,
      { contaId: 'contaA', idLi: 202, coberto: false },
      VEREDICTO.produtoExiste,
    );
  });

  it('a link already deleted by someone else is skipped, never counted', async () => {
    silenciar();
    const mundo = mundoBasico();
    mundo.aoAbrirTransacao = (caminhos) => {
      if (caminhos[1]) mundo.docs.delete(caminhos[1]);
    };
    const { ctx, writer } = contexto(mundo, true);
    const resumo = await criarPassagem({ somenteCobertos: false })(ctx);
    expect(writer.registrarCommitExterno).not.toHaveBeenCalled();
    expect(resumo.docsChanged).toBe(0);
  });

  it('--somente-cobertos keeps the orphan no live link covers', async () => {
    silenciar();
    const mundo = mundoBasico();
    const { ctx, sink } = contexto(mundo, true);
    await criarPassagem({ somenteCobertos: true })(ctx);

    expect(mundo.docs.has('produtos/mortoSozinho/produtolojaintegrada/l1')).toBe(true);
    expect(mundo.docs.has('produtos/mortoCoberto/produtolojaintegrada/l1')).toBe(false);
    expect(sink.skip).toHaveBeenCalledWith(
      'produtos/mortoSozinho/produtolojaintegrada/l1',
      ROTULO_DO_REGISTRO,
      { contaId: 'contaA', idLi: 202, coberto: false },
      'sem-outro-vinculo-mantido',
    );
  });

  it('refuses above the ceiling, before any delete', async () => {
    silenciar();
    const mundo = new MundoFake();
    for (let i = 0; i <= TETO_DE_ORFAOS; i++)
      vinculo(mundo, `m${String(i).padStart(4, '0')}`, i + 1);
    const { ctx } = contexto(mundo, true);
    await expect(criarPassagem({ somenteCobertos: false })(ctx)).rejects.toBeInstanceOf(
      TetoDeOrfaosExcedido,
    );
    expect(mundo.transacoes).toEqual([]);
    expect(mundo.docs.size).toBe(TETO_DE_ORFAOS + 1);
  });

  it('a failure logs every settled delete in plan order, then rethrows', async () => {
    silenciar();
    const mundo = mundoBasico();
    const falha = new Error('simulated');
    const deps: Dependencias = {
      apagarSeOrfao: async (db, o: Orfao) => {
        if (o.produtoId === 'mortoSozinho') throw falha;
        return apagarSeOrfao(db, o);
      },
    };
    const { ctx, sink, writer } = contexto(mundo, true);
    await expect(criarPassagem({ somenteCobertos: false }, deps)(ctx)).rejects.toBe(falha);

    expect(writer.registrarCommitExterno).toHaveBeenCalledTimes(1);
    expect(sink.change).toHaveBeenCalledWith(
      'produtos/mortoCoberto/produtolojaintegrada/l1',
      ROTULO_DO_REGISTRO,
      { contaId: 'contaA', idLi: 101, coberto: true },
      null,
    );
    expect(sink.skip).toHaveBeenCalledWith(
      'produtos/mortoSozinho/produtolojaintegrada/l1',
      ROTULO_DO_REGISTRO,
      { contaId: 'contaA', idLi: 202, coberto: false },
      'falhou',
    );
  });
});

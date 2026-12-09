import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  idLocalMercadoLivre,
  UPTIN_DESTINATION_TAG,
  UPTIN_SOURCE_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { toOuterRef } from '@delfrance/schemas';

import { idDocFamiliaUptin } from '../importacao/uptinVinculos';
import { executarReparo, type DepsDoReparo } from './aplicar';
import { executarCenso, unidadesReparaveis } from './censo';
import { ContaLimitadaError } from './evidenciaProvedor';
import type { Evidencia } from './jsonl';
import { caminhoDoRecibo } from './planejar';
import { registroDePreImagens } from './preImagem';
import { executarRestauracao, preImagensDoArquivo } from './restaurar';
import type { EvidenciaProvedor } from './tipos';

/**
 * An in-memory Firestore for the UPtin repair's I/O tests (#2094) — just the
 * surface the repair touches, with the one behaviour its correctness rests on:
 * OPTIMISTIC CONCURRENCY. A transaction records every document and query it
 * read; at commit, if any of them changed, the callback runs again (like the
 * Admin SDK's retry), so a test can interleave a concurrent writer with
 * {@link MundoFake.antesDoCommit} and watch the repair re-plan.
 *
 * Commits are atomic: a `create` on an existing document fails the whole
 * commit with gRPC ALREADY_EXISTS (code 6) and nothing is applied.
 */
type Data = Record<string, unknown>;

interface Filtro {
  campo: string;
  op: '==' | 'in';
  valor: unknown;
}

const vivo = (v: unknown): unknown => (v === undefined ? undefined : structuredClone(v));

class MundoFake {
  readonly docs = new Map<string, Data>();
  private readonly versoes = new Map<string, number>();
  private relogio = 0;
  /** A concurrent writer, run once right before the NEXT commit attempt validates. */
  antesDoCommit: (() => void) | null = null;
  /** Fail the next N commits that carry writes (an interrupted run). */
  falharCommits = 0;
  tentativas = 0;
  commits = 0;

  set(path: string, data: Data): void {
    this.docs.set(path, structuredClone(data));
    this.versoes.set(path, ++this.relogio);
  }

  remover(path: string): void {
    this.docs.delete(path);
    this.versoes.set(path, ++this.relogio);
  }

  versao(path: string): number {
    return this.versoes.get(path) ?? 0;
  }

  /* ------------------------------- references ------------------------------ */

  referencia(path: string) {
    const parts = path.split('/');
    const ref = {
      path,
      id: parts.at(-1)!,
      parent: { id: parts.at(-2), parent: { id: parts.at(-3) } },
      get: async () => this.snapshot(path),
      create: async (data: Data) => this.commitar([{ tipo: 'create', path, data }]),
    };
    return ref;
  }

  collection(path: string) {
    return {
      doc: (id: string) => this.referencia(`${path}/${id}`),
      ...this.consulta({ colecao: path, grupo: null, filtros: [] }),
    };
  }

  collectionGroup(grupo: string) {
    return this.consulta({ colecao: null, grupo, filtros: [] });
  }

  async getAll(...refs: Array<{ path: string }>) {
    return refs.map((r) => this.snapshot(r.path));
  }

  snapshot(path: string) {
    const data = this.docs.get(path);
    return {
      id: path.split('/').at(-1)!,
      ref: this.referencia(path),
      exists: data !== undefined,
      data: () => vivo(data) as Data | undefined,
    };
  }

  /* --------------------------------- queries -------------------------------- */

  private consulta(spec: {
    colecao: string | null;
    grupo: string | null;
    filtros: Filtro[];
    depois?: string | null;
    limite?: number | null;
  }) {
    const mundo = this;
    const q = {
      __consulta: true as const,
      spec,
      where: (campo: string, op: Filtro['op'], valor: unknown) =>
        mundo.consulta({ ...spec, filtros: [...spec.filtros, { campo, op, valor }] }),
      orderBy: () => q,
      select: () => q,
      limit: (limite: number) => mundo.consulta({ ...spec, limite }),
      startAfter: (ref: { path: string }) => mundo.consulta({ ...spec, depois: ref.path }),
      caminhos: () => mundo.executar(spec),
      get: async () => ({
        docs: mundo.executar(spec).map((p) => mundo.snapshot(p)),
        get empty() {
          return this.docs.length === 0;
        },
      }),
      count: () => ({
        get: async () => ({ data: () => ({ count: mundo.executar(spec).length }) }),
      }),
    };
    return q;
  }

  private executar(spec: {
    colecao: string | null;
    grupo: string | null;
    filtros: Filtro[];
    depois?: string | null;
    limite?: number | null;
  }): string[] {
    let paths = [...this.docs.keys()].filter((path) => {
      const parts = path.split('/');
      if (spec.colecao != null) return parts.slice(0, -1).join('/') === spec.colecao;
      return parts.at(-2) === spec.grupo;
    });
    paths = paths.filter((path) =>
      spec.filtros.every((f) => {
        const v = this.docs.get(path)![f.campo];
        return f.op === 'in' ? (f.valor as unknown[]).includes(v) : v === f.valor;
      }),
    );
    paths.sort();
    if (spec.depois != null) paths = paths.filter((p) => p > spec.depois!);
    if (spec.limite != null) paths = paths.slice(0, spec.limite);
    return paths;
  }

  /* ------------------------------ transactions ----------------------------- */

  private async commitar(
    escritas: Array<{ tipo: 'create' | 'set' | 'update' | 'delete'; path: string; data?: Data }>,
  ): Promise<void> {
    for (const e of escritas) {
      if (e.tipo === 'create' && this.docs.has(e.path)) {
        throw Object.assign(new Error(`ALREADY_EXISTS: ${e.path}`), { code: 6 });
      }
      if (e.tipo === 'update' && !this.docs.has(e.path)) {
        throw Object.assign(new Error(`NOT_FOUND: ${e.path}`), { code: 5 });
      }
    }
    for (const e of escritas) {
      if (e.tipo === 'delete') this.remover(e.path);
      else if (e.tipo === 'update') this.set(e.path, { ...this.docs.get(e.path), ...e.data });
      else this.set(e.path, e.data!);
    }
    if (escritas.length > 0) this.commits += 1;
  }

  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    for (let tentativa = 1; tentativa <= 5; tentativa += 1) {
      this.tentativas += 1;
      const lidos = new Map<string, number>();
      const consultas: Array<{ refazer: () => string[]; vistos: string }> = [];
      const escritas: Array<{
        tipo: 'create' | 'set' | 'update' | 'delete';
        path: string;
        data?: Data;
      }> = [];
      const ler = (path: string) => {
        lidos.set(path, this.versao(path));
        return this.snapshot(path);
      };
      const tx = {
        get: async (alvo: { path?: string; __consulta?: true; caminhos?: () => string[] }) => {
          if (alvo.__consulta) {
            const paths = alvo.caminhos!();
            consultas.push({ refazer: alvo.caminhos!, vistos: paths.join('\n') });
            return { docs: paths.map(ler) };
          }
          return ler(alvo.path!);
        },
        getAll: async (...refs: Array<{ path: string }>) => refs.map((r) => ler(r.path)),
        create: (ref: { path: string }, data: Data) =>
          escritas.push({ tipo: 'create', path: ref.path, data: structuredClone(data) }),
        set: (ref: { path: string }, data: Data) =>
          escritas.push({ tipo: 'set', path: ref.path, data: structuredClone(data) }),
        update: (ref: { path: string }, data: Data) =>
          escritas.push({ tipo: 'update', path: ref.path, data: structuredClone(data) }),
        delete: (ref: { path: string }) => escritas.push({ tipo: 'delete', path: ref.path }),
      };
      const resultado = await fn(tx);
      if (this.antesDoCommit) {
        const concorrente = this.antesDoCommit;
        this.antesDoCommit = null;
        concorrente();
      }
      const mudou =
        [...lidos].some(([p, v]) => this.versao(p) !== v) ||
        consultas.some((c) => c.refazer().join('\n') !== c.vistos);
      if (mudou) continue;
      if (this.falharCommits > 0 && escritas.length > 0) {
        this.falharCommits -= 1;
        throw new Error('commit interrompido');
      }
      await this.commitar(escritas);
      return resultado;
    }
    throw Object.assign(new Error('ABORTED: contenção demais'), { code: 10 });
  }
}

const S = 'MLB100';
const FAMILY = '9000';
const FONTE = 'produtos/base/produtoMercadoLivre/old';
const OLD_LEFT = 'produtos/left/variacaoMercadoLivre/old-left';
const OLD_RIGHT = 'produtos/right/variacaoMercadoLivre/old-right';
const FAM = 'produtos/base/produtoMercadoLivre/fam';
const FAM_NOVA = `produtos/base/produtoMercadoLivre/${idDocFamiliaUptin(FAMILY)}`;
const MEMBRO_LEFT = 'produtos/left/variacaoMercadoLivre/m201';
const MEMBRO_RIGHT = 'produtos/right/variacaoMercadoLivre/m202';
const NOVO_RIGHT = `produtos/right/variacaoMercadoLivre/${idLocalMercadoLivre(idDocFamiliaUptin(FAMILY), 'MLB202')}`;
const CONTA_REF = toOuterRef('integracao/conta');

class EvidenciaMemoria implements Evidencia {
  readonly linhas: Record<string, unknown>[] = [];
  constructor(readonly caminho = 'memoria') {}
  escrever(linha: Record<string, unknown>): void {
    this.linhas.push(structuredClone(linha));
  }
  concluir(): void {}
  abortar(): void {}
  de(kind: string) {
    return this.linhas.filter((l) => l.kind === kind);
  }
}

function destino(id: string): MlItem {
  return {
    id,
    seller_id: 42,
    family_id: FAMILY,
    family_name: 'Família',
    user_product_id: `UP-${id}`,
    status: 'active',
    tags: [UPTIN_DESTINATION_TAG],
  };
}

const fonteMl: MlItem = {
  id: S,
  seller_id: 42,
  status: 'closed',
  tags: [UPTIN_SOURCE_TAG],
  variations: [{ id: 111 }, { id: 222 }],
};

function provedor(): EvidenciaProvedor {
  return {
    ok: true,
    fonte: fonteMl,
    relatorio: {
      item_id: S,
      activation_completed: '2026-10-01T12:00:00Z',
      new_items: [
        { variation_id: 111, new_item_id: 'MLB201' },
        { variation_id: 222, new_item_id: 'MLB202' },
      ],
    },
    destinos: new Map([
      ['MLB201', destino('MLB201')],
      ['MLB202', destino('MLB202')],
    ]),
    moderacoes: new Map(),
  };
}

/**
 * The imported corpus. `zumbi`: the legacy RETRY shape (members linked, source
 * surviving). `semMembros`: the legacy FIRST-RUN throw (nothing linked).
 */
function mundo(variante: 'zumbi' | 'semMembros'): MundoFake {
  const m = new MundoFake();
  m.set('integracao/conta', { tipo: 1, ativo: true, user_id: 42 });
  m.set('produtos/base', { nome: 'Base', marketplaceIds: [S] });
  m.set('produtos/left', { paiId: 'base', marketplaceIds: ['111'] });
  m.set('produtos/right', { paiId: 'base' });
  m.set(FONTE, { id: S, contaOuterRef: 'integracao/conta', estado: 'am', descricao: 'Texto' });
  m.set(OLD_LEFT, { id: 111, sku: 'sku-left', produtoMercadoLivreOuterRef: FONTE });
  m.set(OLD_RIGHT, { id: 222, produtoMercadoLivreOuterRef: toOuterRef(FONTE) });
  if (variante === 'zumbi') {
    m.set(FAM, { id: FAMILY, isUserProductModel: true, contaOuterRef: CONTA_REF, estado: 'p' });
    m.set(MEMBRO_LEFT, {
      itemId: 'MLB201',
      contaOuterRef: CONTA_REF,
      produtoMercadoLivreOuterRef: toOuterRef(FAM),
    });
    m.set(MEMBRO_RIGHT, {
      itemId: 'MLB202',
      contaOuterRef: CONTA_REF,
      produtoMercadoLivreOuterRef: toOuterRef(FAM),
    });
  }
  return m;
}

/** A fake ML api for the census: multiget of the legacy links + the catalogue scan. */
function apiDoCenso(catalogo: MlItem[] = []) {
  const todos = new Map<string, MlItem>([[S, fonteMl], ...catalogo.map((i) => [i.id, i] as const)]);
  return {
    getItemsByIds: vi.fn(async (ids: readonly string[]) =>
      ids.map((id) =>
        todos.has(id) ? { code: 200, body: todos.get(id) } : { code: 404, body: {} },
      ),
    ),
    scanSellerItems: vi.fn(async (_seller: number, scroll?: string | null) =>
      scroll ? { results: [] } : { results: catalogo.map((i) => i.id), scroll_id: 's1' },
    ),
    getItem: vi.fn(),
    getMigrationLiveListing: vi.fn(),
    getLastModeration: vi.fn(),
  };
}

async function censo(m: MundoFake, catalogo: MlItem[] = []) {
  const evidencia = new EvidenciaMemoria();
  const resumo = await executarCenso({
    db: m as unknown as Firestore,
    now: () => 1,
    evidencia,
    abrirConta: async () => ({ api: apiDoCenso(catalogo) as never }),
    catalogo: catalogo.length > 0,
    lerProvedor: async () => provedor(),
  });
  return { evidencia, resumo };
}

function depsDoReparo(m: MundoFake, apply: boolean, extra: Partial<DepsDoReparo> = {}) {
  const evidencia = new EvidenciaMemoria();
  const preImagensEv = new EvidenciaMemoria('preimagens');
  const adicionarConta = vi.fn(async () => true);
  const deps: DepsDoReparo = {
    db: m as unknown as Firestore,
    now: () => 2,
    apply,
    evidencia,
    preImagens: registroDePreImagens(preImagensEv),
    abrirConta: async () => ({ api: {} as never }),
    lerProvedor: async () => provedor(),
    adicionarConta,
    ...extra,
  };
  return { deps, evidencia, preImagensEv, adicionarConta };
}

describe('census → apply → census, on the imported corpus', () => {
  it('prunes the zombie source once, and a second census finds nothing to do', async () => {
    const m = mundo('zumbi');
    const primeiro = await censo(m);
    const plano = unidadesReparaveis(primeiro.evidencia.linhas);
    expect(plano).toHaveLength(1);
    expect(primeiro.evidencia.de('unidade')[0]).toMatchObject({
      resultado: 'reparar',
      idsLegados: 2,
    });

    const { deps, evidencia, preImagensEv, adicionarConta } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 1, divergentes: 0 });
    expect([FONTE, OLD_LEFT, OLD_RIGHT].some((p) => m.docs.has(p))).toBe(false);
    expect([FAM, MEMBRO_LEFT, MEMBRO_RIGHT].every((p) => m.docs.has(p))).toBe(true);
    expect(m.docs.get(caminhoDoRecibo('conta', S))).toMatchObject({ completed: true });
    // ERP produtos are never touched — not even the inert legacy arrays.
    expect(m.docs.get('produtos/base')).toEqual({ nome: 'Base', marketplaceIds: [S] });
    expect(m.commits).toBe(1);
    expect(adicionarConta).toHaveBeenCalledWith(m, 'base', 'conta');
    expect(evidencia.de('unidade')[0]).toMatchObject({ resultado: 'reparado', ancora: 'base' });
    expect(
      preImagensEv
        .de('intencao')
        .map((l) => l.path)
        .sort(),
    ).toEqual([FONTE, OLD_LEFT, OLD_RIGHT].sort());
    expect(preImagensEv.de('confirmado')).toHaveLength(1);

    const segundo = await censo(m);
    expect(unidadesReparaveis(segundo.evidencia.linhas)).toEqual([]);
    expect(segundo.evidencia.de('unidade')).toEqual([]);
  });

  it('links never-linked replacements, and the second census is clean', async () => {
    const m = mundo('semMembros');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    const { deps } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 1 });
    expect(m.docs.get(FAM_NOVA)).toMatchObject({ id: FAMILY, isUserProductModel: true });
    expect(m.docs.get(NOVO_RIGHT)).toMatchObject({
      itemId: 'MLB202',
      produtoMercadoLivreOuterRef: toOuterRef(FAM_NOVA),
    });
    expect(m.docs.has(FONTE)).toBe(false);
    expect((await censo(m)).evidencia.de('unidade')).toEqual([]);
  });

  it('a dry-run apply writes nothing and confirms the reviewed plan still holds', async () => {
    const m = mundo('semMembros');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    const { deps, evidencia } = depsDoReparo(m, false);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparaveis: 1, reparados: 0 });
    expect(m.commits).toBe(0);
    expect(evidencia.de('unidade')[0]).toMatchObject({ resultado: 'reparavel' });
  });

  it('reports linked and unlinked UPtin destinations from the provider catalogue', async () => {
    const m = mundo('zumbi');
    const orfao = destino('MLB900');
    const { evidencia } = await censo(m, [destino('MLB201'), destino('MLB202'), orfao]);
    expect(evidencia.de('sem-origem')).toEqual([
      expect.objectContaining({ itemId: 'MLB900', familyId: FAMILY }),
    ]);
    expect(evidencia.de('catalogo')[0]).toMatchObject({
      itens: 3,
      destinosUptin: 3,
      destinosVinculados: 2,
      destinosSemVinculo: 1,
    });
  });

  it('counts links stored under a ref form no conta walk reads', async () => {
    const m = mundo('zumbi');
    m.set('produtos/x/produtoMercadoLivre/estranho', {
      id: 'MLB5',
      contaOuterRef: '/integracao/conta',
    });
    const { evidencia } = await censo(m);
    expect(evidencia.de('completude')[0]).toMatchObject({ foraDasContasAtivas: 1 });
  });
});

describe('apply under live traffic — every interleaving ends written once or not at all', () => {
  it('a webhook moving the family status between census and apply is NOT overwritten', async () => {
    const m = mundo('zumbi');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    m.set(FAM, { ...m.docs.get(FAM), estado: 'pa', status: 'paused', ultimaModificacao: 999 });
    const { deps } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 1 });
    expect(m.docs.get(FAM)).toMatchObject({
      estado: 'pa',
      status: 'paused',
      ultimaModificacao: 999,
    });
  });

  it('an operator deleting a member link before apply makes the unit divergent, untouched', async () => {
    const m = mundo('zumbi');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    m.remover(MEMBRO_RIGHT);
    const { deps, evidencia } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 0, divergentes: 1 });
    expect([FONTE, OLD_LEFT, OLD_RIGHT].every((p) => m.docs.has(p))).toBe(true);
    expect(m.docs.has(NOVO_RIGHT)).toBe(false);
    expect(m.commits).toBe(0);
    expect(evidencia.de('unidade')[0]).toMatchObject({ resultado: 'divergente' });
  });

  it('a member linked concurrently INSIDE the window re-plans and never gets overwritten', async () => {
    const m = mundo('semMembros');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    const concorrente = { itemId: 'MLB202', contaOuterRef: CONTA_REF, sku: 'do-publish' };
    m.antesDoCommit = () => m.set(NOVO_RIGHT, concorrente);
    const { deps } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 0, divergentes: 1 });
    expect(m.tentativas).toBeGreaterThan(1);
    expect(m.docs.get(NOVO_RIGHT)).toEqual(concorrente);
    expect(m.docs.has(FONTE)).toBe(true);
    expect(m.commits).toBe(0);
  });

  it('a source deleted concurrently is never resurrected', async () => {
    const m = mundo('zumbi');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    m.antesDoCommit = () => m.remover(FONTE);
    const { deps } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 0, divergentes: 1 });
    expect(m.docs.has(FONTE)).toBe(false);
    expect(m.docs.has(caminhoDoRecibo('conta', S))).toBe(false);
  });

  it('an interrupted commit leaves nothing half-written, and a re-run repairs exactly once', async () => {
    const m = mundo('semMembros');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    m.falharCommits = 1;
    const primeira = depsDoReparo(m, true);
    await expect(executarReparo(primeira.deps, plano)).rejects.toThrow('commit interrompido');
    expect([FONTE, OLD_LEFT, OLD_RIGHT].every((p) => m.docs.has(p))).toBe(true);
    expect(m.docs.has(FAM_NOVA)).toBe(false);
    // The intent was recorded before the failed commit; restore is create-only,
    // so an unconfirmed intent is harmless.
    expect(primeira.preImagensEv.de('intencao').length).toBeGreaterThan(0);
    expect(primeira.preImagensEv.de('confirmado')).toEqual([]);

    const segunda = depsDoReparo(m, true);
    expect(await executarReparo(segunda.deps, plano)).toMatchObject({ reparados: 1 });
    expect(m.commits).toBe(1);
  });

  it('a rate-limited conta stops calling ML and reports its units as not attempted', async () => {
    const m = mundo('zumbi');
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    const { deps, evidencia } = depsDoReparo(m, true, {
      lerProvedor: async () => {
        throw new ContaLimitadaError('conta');
      },
    });
    expect(await executarReparo(deps, plano)).toMatchObject({ naoTentados: 1, reparados: 0 });
    expect(evidencia.de('unidade')[0]).toMatchObject({
      resultado: 'nao-tentado',
      motivo: 'conta-limitada',
    });
    expect(m.commits).toBe(0);
  });

  it('keeps accounts apart: another conta binding the same family is never read as ours', async () => {
    const m = mundo('semMembros');
    m.set('integracao/outra', { tipo: 1, ativo: true, user_id: 77 });
    const deOutra = 'produtos/alheio/produtoMercadoLivre/f';
    m.set(deOutra, {
      id: FAMILY,
      isUserProductModel: true,
      contaOuterRef: toOuterRef('integracao/outra'),
    });
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    expect(plano).toHaveLength(1);
    const { deps } = depsDoReparo(m, true);
    expect(await executarReparo(deps, plano)).toMatchObject({ reparados: 1 });
    expect(m.docs.get(deOutra)).toEqual({
      id: FAMILY,
      isUserProductModel: true,
      contaOuterRef: toOuterRef('integracao/outra'),
    });
  });
});

describe('restaurar — create-only recovery from the pre-images', () => {
  it('puts the deleted documents back exactly, and never overwrites', async () => {
    const m = mundo('zumbi');
    const antes = new Map([FONTE, OLD_LEFT, OLD_RIGHT].map((p) => [p, m.docs.get(p)]));
    const plano = unidadesReparaveis((await censo(m)).evidencia.linhas);
    const { deps, preImagensEv } = depsDoReparo(m, true);
    await executarReparo(deps, plano);

    const preImagens = preImagensDoArquivo(preImagensEv.linhas);
    const evidencia = new EvidenciaMemoria();
    const db = m as unknown as Firestore;
    expect(await executarRestauracao({ db, apply: true, evidencia }, preImagens)).toEqual({
      restaurados: 3,
      jaExistiam: 0,
    });
    for (const [path, data] of antes) expect(m.docs.get(path)).toEqual(data);

    m.set(FONTE, { mudado: true });
    expect(await executarRestauracao({ db, apply: true, evidencia }, preImagens)).toEqual({
      restaurados: 0,
      jaExistiam: 3,
    });
    expect(m.docs.get(FONTE)).toEqual({ mudado: true });
  });
});

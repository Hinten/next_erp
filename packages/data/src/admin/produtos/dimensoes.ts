/**
 * The Admin loader behind every server send path's kit weight and box (#2358):
 * reads what `dimensoesEfetivas` (`@delfrance/schemas`) needs and hands it the
 * map. A kit's weight and box are computed from its components at the moment
 * they are used — never read from the kit — and this is where the components
 * come from.
 *
 * ## Waves
 *
 * The loader does not hard-code its waves; it loops on the pure
 * `idsFaltandoParaDimensoes`, so it reads exactly what the reader looks up and
 * the two cannot drift. In practice that is: the roots → their components (and a
 * non-kit root's parent, under the pedido rule `precisaDoPaiNoPedido`) → the parents those
 * components fall back to and any sub-kit's components → … down to
 * `PROFUNDIDADE_MAX_KIT`. One masked `getAll` per wave (chunked at
 * {@link MAX_PRODUTOS_POR_LEITURA_DIMENSOES}), never a query: one billed read per
 * document, no index, no scan.
 *
 * ## Memo — for the life of ONE instance only
 *
 * Every read is memoized in the instance, so a bulk send that keeps ONE
 * {@link CarregadorDimensoes} for its whole batch reads a component shared by
 * thousands of kits once (ADR 0014's ~2 000 kits on the same two components),
 * and every kit RECIPE is computed once (`chaveComposicao`).
 *
 * ## Seed — what the caller already read
 *
 * A send path usually holds its roots in full already (the publish read the
 * produto and its children). {@link CarregadorDimensoes.conhecer} hands those
 * documents in, so the first wave reads only components, parents and sub-kits —
 * never a second, billed copy of a root. Seed only a document read in THIS
 * request: the memo's freshness rule applies to it unchanged.
 *
 * ⚠️ Deliberately NOT `@delfrance/data/admin/cache`. A process-scoped TTL cache
 * would serve a warm instance a component's PRE-EDIT weight and publish it — the
 * staleness IS the defect (ADR 0012). Create an instance per request/batch and
 * drop it; never hoist one to module scope.
 *
 * ## Failure
 *
 * A read failure propagates. A missing produto reads `null` (a component then
 * takes the 0.3/0.25 kg fallback, as legacy did), and only a read that
 * SUCCEEDED may say so.
 */
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import {
  CAMPOS_PRODUTO_PARA_DIMENSOES,
  chaveComposicao,
  componentesValidosDoKit,
  dimensoesEfetivas,
  idsFaltandoParaDimensoes,
  medidasEfetivasParaMapa,
  normalizeProdutoId,
  produtoParaDimensoesArmazenado,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type DimensoesEfetivasOptions,
  type MedidasEfetivas,
  type ProdutoParaDimensoes,
} from '@delfrance/schemas';

import { produtoCollection } from '../collections';

/** The most produtos one masked `getAll` names. */
export const MAX_PRODUTOS_POR_LEITURA_DIMENSOES = 300;

/**
 * Safety net, not a tuning knob: each wave reads only ids absent from the map
 * and nesting is bounded, so a real catalogue converges in a handful of waves.
 * Exceeding this means the reader and the loader disagree — a bug to surface,
 * not a loop to keep paying for.
 */
const MAX_ONDAS = 16;

/** Keyed by produto id; `null` = the read succeeded and the produto does not exist. */
export type MapaParaDimensoes = Record<string, ProdutoParaDimensoes | null>;

function lerSnapshot(snap: DocumentSnapshot | undefined): ProdutoParaDimensoes | null {
  if (snap === undefined || !snap.exists) return null;
  return produtoParaDimensoesArmazenado(snap.data());
}

/** Distinct, normalized (a legacy `produtos/<id>` path reads as `<id>`), first-seen order. */
function idsNormalizados(ids: readonly (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const raw of ids) {
    const id = normalizeProdutoId(raw);
    if (id) out.add(id);
  }
  return [...out];
}

/**
 * Per-request loader + memo — see the module doc. Usage:
 *
 * ```ts
 * const dims = new CarregadorDimensoes(db);
 * dims.conhecer(jaLidos); // optional: docs this request already read
 * await dims.carregar(ids);
 * const efetiva = dims.dimensoes(id, { exigirCaixa: true });
 * ```
 */
export class CarregadorDimensoes {
  /**
   * Prototype-less on purpose: the pure reader asks `id in mapa`, and on a plain
   * object an id like `constructor` would read as loaded. Mutated in place as
   * waves land, so no wave re-copies the whole map.
   */
  private readonly porId: MapaParaDimensoes = Object.create(null) as MapaParaDimensoes;
  private readonly porComposicao = new Map<string, DimensoesEfetivas>();
  /** Documents read so far (one billed read each). */
  leituras = 0;
  /** `getAll` round-trips so far. */
  ondas = 0;

  constructor(private readonly db: Firestore) {}

  /**
   * Seed documents the caller already read in this request (raw `data()`; `null`
   * = read, does not exist), so {@link carregar} never re-reads them. An id
   * already loaded keeps its entry. Costs no read and is not counted in
   * {@link leituras}.
   */
  conhecer(produtos: ReadonlyArray<{ readonly id: string; readonly data: unknown }>): this {
    for (const p of produtos) {
      const id = normalizeProdutoId(p.id);
      if (!id || Object.hasOwn(this.porId, id)) continue;
      this.porId[id] = p.data == null ? null : produtoParaDimensoesArmazenado(p.data);
    }
    return this;
  }

  /**
   * Read everything {@link dimensoes} needs for `raizIds` (bare ids or legacy
   * full paths; `null` and repeats welcome). Already-loaded ids are never read
   * again, so calling it per item of a batch costs the same as once.
   */
  async carregar(raizIds: readonly (string | null | undefined)[]): Promise<void> {
    const raizes = idsNormalizados(raizIds);
    for (let onda = 0; ; onda++) {
      const faltando = idsFaltandoParaDimensoes(raizes, this.porId);
      if (faltando.length === 0) return;
      if (onda >= MAX_ONDAS) {
        throw new Error(
          `CarregadorDimensoes: ${MAX_ONDAS} ondas sem convergir (faltando: ${faltando.slice(0, 10).join(',')})`,
        );
      }
      await this.lerOnda(faltando);
    }
  }

  /** What every pure reader takes: the loaded id → produto record (a snapshot copy). */
  mapa(): MapaParaDimensoes {
    return { ...this.porId };
  }

  /**
   * `dimensoesEfetivas` for one LOADED id. A kit recipe already computed in this
   * instance is answered from the memo — a successful computation depends only
   * on the components, and the map only ever grows.
   */
  dimensoes(id: string, opts: DimensoesEfetivasOptions = {}): DimensoesEfetivas {
    const alvo = normalizeProdutoId(id) ?? id;
    const p = this.porId[alvo];
    if (!temComposicaoDeKit(p)) return dimensoesEfetivas(alvo, this.porId, opts);
    const chave = `${opts.exigirCaixa === true ? 'caixa' : 'livre'}|${chaveComposicao(
      Object.fromEntries(componentesValidosDoKit(p?.componentesKit)),
    )}`;
    const memo = this.porComposicao.get(chave);
    if (memo) return memo;
    const r = dimensoesEfetivas(alvo, this.porId, opts);
    // Only a SUCCESS is shared: a refusal names this kit's own chain (`ciclo`,
    // `profundidade`) or may still clear with more reads (`naoCarregado`).
    if (r.origem !== 'recusado') this.porComposicao.set(chave, r);
    return r;
  }

  /** `medidasEfetivasParaMapa` over everything loaded — the pedido freight estimators' map. */
  medidasEfetivas(): MedidasEfetivas {
    return medidasEfetivasParaMapa(this.porId);
  }

  private async lerOnda(ids: readonly string[]): Promise<void> {
    const faltantes = ids.filter((id) => !(id in this.porId));
    for (let i = 0; i < faltantes.length; i += MAX_PRODUTOS_POR_LEITURA_DIMENSOES) {
      const fatia = faltantes.slice(i, i + MAX_PRODUTOS_POR_LEITURA_DIMENSOES);
      const snaps = await this.db.getAll(
        ...fatia.map((id) => produtoCollection.docRef(this.db, {}, id)),
        { fieldMask: [...CAMPOS_PRODUTO_PARA_DIMENSOES] },
      );
      this.ondas += 1;
      this.leituras += fatia.length;
      fatia.forEach((id, n) => {
        this.porId[id] = lerSnapshot(snaps[n]);
      });
    }
  }
}

/**
 * One-shot convenience: load and compute the effective weight and box of every
 * id, keyed by normalized id. For a batch that also needs the raw map (e.g.
 * `medidasEfetivasParaMapa`), hold a {@link CarregadorDimensoes} instead.
 */
export async function carregarDimensoesEfetivas(
  db: Firestore,
  ids: readonly (string | null | undefined)[],
  opts: DimensoesEfetivasOptions = {},
): Promise<Map<string, DimensoesEfetivas>> {
  const carregador = new CarregadorDimensoes(db);
  await carregador.carregar(ids);
  const out = new Map<string, DimensoesEfetivas>();
  for (const id of idsNormalizados(ids)) out.set(id, carregador.dimensoes(id, opts));
  return out;
}

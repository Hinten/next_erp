import {
  componentesValidosDoKit,
  dimensoesEfetivas,
  idsFaltandoParaDimensoes,
  produtoParaDimensoesArmazenado,
  PROFUNDIDADE_MAX_KIT,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type DimensoesEfetivasOptions,
  type ProdutoParaDimensoes,
  type RecusaDimensoes,
} from '@delfrance/schemas';
import { stripKitForSave } from './kitDraft';

/**
 * A kit's weight and box as the produto FORM would have them (#2358) — the
 * live recipe the operator is editing, not the one stored on the document.
 *
 * The pure reader (`dimensoesEfetivas`) computes from a map keyed by produto id;
 * here the root entry is the form's draft and every other entry (components,
 * the parents they fall back to, sub-kits) comes from Firestore. Used by the
 * "Dimensões e peso" tab's read-only line (`PesoField`), the "Preço e custo"
 * recalc (`PrecoCustoManager`) and the assistant's price suggestion
 * (`assistente/precos.ts`), so all three answer with the SAME number the
 * marketplace sends and the freight quote compute.
 */

/**
 * The root key of a draft with no document yet (create mode). Firestore
 * reserves ids matching `__.*__`, so this can never collide with a real
 * produto — and therefore never with a component id in the map.
 */
export const ID_RASCUNHO_SEM_DOCUMENTO = '__rascunho__';

/** The form values the draft reads — all optional, all tolerated as junk. */
export interface ValoresDoRascunho {
  /** The produto doc id — a transient form field in edit mode; absent in create mode. */
  id?: unknown;
  ehKit?: unknown;
  /** The form's `componentesKit`: may carry staged removals (`_delete`). */
  componentesKit?: unknown;
  paiId?: unknown;
  pesoBrutoKg?: unknown;
  pesoLiquidoKg?: unknown;
  alturaCm?: unknown;
  larguraCm?: unknown;
  profundidadeCm?: unknown;
}

export interface RascunhoParaDimensoes {
  /** The key the draft takes in the reader's map — the real id when known, so a self-reference reads as `ciclo`. */
  raizId: string;
  produto: ProdutoParaDimensoes;
}

/** Project the form values into the reader's shape. Staged component removals are dropped. */
export function rascunhoParaDimensoes(valores: ValoresDoRascunho): RascunhoParaDimensoes {
  const raizId =
    typeof valores.id === 'string' && valores.id.length > 0
      ? valores.id
      : ID_RASCUNHO_SEM_DOCUMENTO;
  return {
    raizId,
    produto: produtoParaDimensoesArmazenado({
      ...valores,
      componentesKit: stripKitForSave(valores.componentesKit),
    }),
  };
}

/**
 * The ids to read for a draft kit: its valid components (the loaders expand
 * from there). Empty for a draft that is not a kit with components — its own
 * form values are the answer and nothing needs reading.
 */
export function idsParaDimensoesDoRascunho(produto: ProdutoParaDimensoes): string[] {
  if (!temComposicaoDeKit(produto)) return [];
  return componentesValidosDoKit(produto.componentesKit).map(([id]) => id);
}

type MapaLido = Readonly<Record<string, ProdutoParaDimensoes | null | undefined>>;

/**
 * Compute the draft against `mapa` (what the loader read). The draft always
 * wins over a stored copy of itself — the reader must see the recipe on screen.
 */
export function dimensoesDoRascunho(
  { raizId, produto }: RascunhoParaDimensoes,
  mapa: MapaLido,
  opts: DimensoesEfetivasOptions = {},
): DimensoesEfetivas {
  // Prototype-less: the reader asks `id in mapa`, and on a plain object an id
  // like `constructor` would read as loaded.
  const completo = Object.assign(Object.create(null) as Record<string, unknown>, mapa, {
    [raizId]: produto,
  }) as Record<string, ProdutoParaDimensoes | null>;
  return dimensoesEfetivas(raizId, completo, opts);
}

/**
 * Safety net, not a tuning knob — each round reads only ids absent from the map
 * and nesting is bounded by `PROFUNDIDADE_MAX_KIT`; the browser loader uses the
 * same bound.
 */
const MAX_ONDAS = 16;

/**
 * Read what the draft needs and compute it, looping on
 * `idsFaltandoParaDimensoes` exactly as the two shared loaders do. `ler` reads
 * produtos by id; an id absent from its result is "read, does not exist".
 *
 * ⚠️ `ler` must not fall back to a local cache on a miss (`getDocsByIds` with
 * `{ source: 'server' }`): a component that silently reads as absent takes the
 * 0.3/0.25 kg fallback — a plausible WRONG weight.
 *
 * A draft that is not a kit with components reads nothing and answers
 * `proprio` with its own form values.
 */
export async function carregarDimensoesDoRascunho(
  rascunho: RascunhoParaDimensoes,
  ler: (ids: string[]) => Promise<ReadonlyMap<string, unknown>>,
  opts: DimensoesEfetivasOptions = {},
): Promise<DimensoesEfetivas> {
  const { raizId, produto } = rascunho;
  if (!temComposicaoDeKit(produto)) return dimensoesEfetivas(raizId, { [raizId]: produto }, opts);
  const mapa = Object.create(null) as Record<string, ProdutoParaDimensoes | null>;
  mapa[raizId] = produto;
  for (let onda = 0; ; onda++) {
    const faltando = idsFaltandoParaDimensoes([raizId], mapa);
    if (faltando.length === 0) return dimensoesEfetivas(raizId, mapa, opts);
    if (onda >= MAX_ONDAS) {
      throw new Error(
        `carregarDimensoesDoRascunho: ${MAX_ONDAS} ondas sem convergir (faltando: ${faltando.slice(0, 10).join(',')})`,
      );
    }
    const lidos = await ler(faltando);
    for (const id of faltando) {
      const p = lidos.get(id);
      mapa[id] = p == null ? null : produtoParaDimensoesArmazenado(p);
    }
  }
}

/**
 * Wrap a by-id produto reader so that, within ONE calculation, no id is read
 * twice — the kit cost and the kit weight need the same components and
 * parents. Per call site, never module-level: a longer-lived memo would serve a
 * pre-edit weight. Ids the reader did not return stay absent on every later
 * call too.
 */
export function memoizarLeituraDeProdutos<T>(
  ler: (ids: string[]) => Promise<ReadonlyMap<string, T>>,
): (ids: string[]) => Promise<ReadonlyMap<string, T>> {
  const lidos = new Map<string, T | null>();
  return async (ids) => {
    const faltando = [...new Set(ids)].filter((id) => !lidos.has(id));
    if (faltando.length > 0) {
      const novos = await ler(faltando);
      for (const id of faltando) lidos.set(id, novos.get(id) ?? null);
    }
    const out = new Map<string, T>();
    for (const id of ids) {
      const p = lidos.get(id);
      if (p != null) out.set(id, p);
    }
    return out;
  };
}

/** One sentence for an operator, naming what to fix — never a number. */
export function descreverRecusaDimensoes(recusa: RecusaDimensoes): string {
  const ids = recusa.ids.join(', ');
  switch (recusa.motivo) {
    case 'naoCarregado':
      return `não foi possível ler os produtos ${ids}.`;
    case 'ciclo':
      return `o kit contém a si mesmo (${recusa.ids.join(' → ')}).`;
    case 'profundidade':
      return `há kits dentro de kits além de ${PROFUNDIDADE_MAX_KIT + 1} níveis (${recusa.ids.join(' → ')}).`;
    case 'semCaixa':
      return `nenhum componente tem altura, largura e profundidade cadastradas — meça um destes: ${ids}.`;
  }
}

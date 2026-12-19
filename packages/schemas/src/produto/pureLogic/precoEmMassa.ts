import type { ListaDePrecos } from '../../listaDePrecos';
import type { ComponentesKit } from '../collection/embedded/kit';
import {
  componentesValidosDoKit,
  dimensoesEfetivas,
  type ProdutoParaDimensoes,
  type RecusaDimensoes,
} from './dimensoesKit';
import { calcularPreco, type PrecosMap, custoDoKit, type CustoKitResult } from './precoCalculo';

/** Slim projection of a parent `Produto` — everything `calcularPreco` and the
 * kit cost/weight helpers need, nothing else (so a page of docs can be
 * dropped as soon as it's mapped). */
export interface ProdutoPrecoRow {
  id: string;
  sku: string | null;
  nome: string;
  custo: number | null;
  precos: PrecosMap;
  /** Trailing doc id of `categoriaProdutoOuterRef` (`documents/categorias/<id>`),
   * or `null` when the produto has no category. */
  categoriaId: string | null;
  pesoBrutoKg: number | null;
  pesoLiquidoKg: number | null;
  ehKit: boolean;
  componentesKit: ComponentesKit | null;
}

/** The four maps `custoDoKit`/`pesoDoKit` (and their `resolveComponent*`
 * building blocks) need to resolve a kit's components, keyed by component
 * produto id. `paiByProdutoId` maps a component id to its `paiId` (or `null`)
 * so a variation-child component with no own cost/weight can fall back to its
 * parent's — the parent's data is expected to already be present (parents are
 * exactly the rows `pageParentProdutos` streams). */
export interface KitResolucao {
  custoByProdutoId: Record<string, number | null | undefined>;
  pesoBrutoByProdutoId: Record<string, number | null | undefined>;
  pesoLiquidoByProdutoId: Record<string, number | null | undefined>;
  paiByProdutoId: Record<string, string | null | undefined>;
  /**
   * The REAL reader map, when the caller read the kit through a dimension
   * loader (`fetchMedidasParaDimensoes` in apps/web, `CarregadorDimensoes` /
   * `dimensoesNaTransacao` on a server), keyed by produto id. Present ⇒ the
   * weight is computed from it as every send path computes it — a sub-kit by
   * its own recipe, a component's parent as read — and the four maps above
   * feed the COST only. Absent ⇒ the legacy synthetic map ({@link mapaDaResolucao}).
   */
  dimensoesByProdutoId?: Readonly<Record<string, ProdutoParaDimensoes | null>> | null;
}

/**
 * One computed row of the bulk price-recalculation table (#544) — port of the
 * Flutter `PrecoAlterado` (`.old/lib/canaisDeVenda/pages/recalcularPrecos.dart:381-397`).
 * `precoAtual` is the produto's existing price under the target lista (`null`
 * when it has none there yet); `precoNovo` is the freshly computed price
 * (`null` when the cost/weight resolution or the formula engine itself
 * couldn't produce one — `erro` then explains why).
 */
export interface PrecoAlteracao {
  produtoId: string;
  sku: string | null;
  nome: string;
  custo: number | null;
  precoAtual: number | null;
  precoNovo: number | null;
  erro: string | null;
  /**
   * Flags a computed price that falls outside a configured min/max band.
   * Consumed by the sibling PR #545 (limit guardrails) — this PR never sets
   * it, so it stays optional/undefined on every row it produces.
   */
  foraDosLimites?: boolean;
  /** The produto's CURRENT `precos` map, untouched — carried through so the
   * apply step can diff/merge without a second Firestore read. */
  precos: PrecosMap;
}

/**
 * Effective cost — port of the kit branch of Flutter's
 * `Produto.custoProdutoContabilizandoKit` via the pure `custoDoKit` engine.
 * Non-kit produtos use their own `custo` as-is (never "missing" here — a null/
 * absent custo is a valid value the caller reports as an error upstream, same
 * as the legacy `custo == null` check in `alterarPrecoMassa2.dart:400`).
 */
export function custoEfetivo(p: ProdutoPrecoRow, r: KitResolucao): CustoKitResult {
  if (!p.ehKit) return { custo: p.custo, faltando: [] };
  return custoDoKit(p.componentesKit, r.custoByProdutoId, r.paiByProdutoId);
}

/**
 * Effective weight fed into `calcularPreco`'s `pesoKg` — the legacy fallback
 * chain `getPesoBrutoKg() ?? getPesoLiquidoKg() ?? 0.25`
 * (`alterarPrecoMassa2.dart:426-430`, `recalcularPrecos.dart:460`).
 *
 * Routed through the on-demand kit reader ({@link dimensoesEfetivas}, #2358) so
 * the price screens apply the SAME kit rule as every send path:
 *
 * - a kit with components weighs what its components weigh (`pesoDoKit`, never
 *   `null` — an unresolved component takes `KIT_PESO_*_FALLBACK_KG`), so the
 *   chain stops at the computed bruto;
 * - a non-kit, AND a kit with no components (#2358 owner decision 4), uses its
 *   own stored `pesoBrutoKg ?? pesoLiquidoKg ?? 0.25`;
 * - a malformed recipe entry (non-numeric `quantidade`) is skipped instead of
 *   turning the weight into `NaN`.
 *
 * {@link KitResolucao} carries no component recipe, so a component is weighed by
 * its stored value — as before — and every component or parent missing from
 * its maps takes the crude per-component fallback, exactly as `pesoDoKit` did
 * on the raw maps. The one refusal left reachable is a kit listing ITSELF as a
 * component (`ciclo`), which reads the crude 0.25 kg rather than a number
 * computed from a loop.
 */
export function pesoEfetivoKg(p: ProdutoPrecoRow, r: KitResolucao): number {
  const peso = pesoEfetivoOuRecusa(p, r);
  return 'recusa' in peso ? 0.25 : peso.pesoKg;
}

/**
 * {@link pesoEfetivoKg} WITHOUT the crude 0.25 kg on a refused kit: a kit whose
 * weight the reader refuses (a cycle, nesting too deep, a component the loader
 * did not read) answers its {@link RecusaDimensoes}, so the price row says
 * "weight not computed" instead of pricing a number nobody computed (#2358).
 * {@link computeRecalculoRow} reads this one.
 *
 * With {@link KitResolucao.dimensoesByProdutoId} the map is the loader's, with
 * the ROW as the root (its own weights decide a non-kit, as before); without it,
 * the synthetic {@link mapaDaResolucao}.
 */
export function pesoEfetivoOuRecusa(
  p: ProdutoPrecoRow,
  r: KitResolucao,
): { readonly pesoKg: number } | { readonly recusa: RecusaDimensoes } {
  const mapa = r.dimensoesByProdutoId
    ? // Prototype-less: the reader asks `id in mapa`.
      (Object.assign(Object.create(null) as Record<string, unknown>, r.dimensoesByProdutoId, {
        [p.id]: raizDaLinha(p),
      }) as Record<string, ProdutoParaDimensoes | null>)
    : mapaDaResolucao(p, r);
  const efetiva = dimensoesEfetivas(p.id, mapa);
  if (efetiva.origem === 'recusado') return { recusa: efetiva };
  return { pesoKg: efetiva.dimensoes.pesoBrutoKg ?? efetiva.dimensoes.pesoLiquidoKg ?? 0.25 };
}

/** The price row as the reader's root: its own weights and recipe, no box, no parent. */
function raizDaLinha(p: ProdutoPrecoRow): ProdutoParaDimensoes {
  return {
    pesoBrutoKg: p.pesoBrutoKg,
    pesoLiquidoKg: p.pesoLiquidoKg,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: null,
    ehKit: p.ehKit,
    componentesKit: p.componentesKit,
  };
}

/**
 * {@link KitResolucao} reshaped into the reader's map: the row as the root, and
 * every component (plus every parent a component names) as a non-kit entry
 * carrying only its weights. Nothing is ever ABSENT — an id the maps lack reads
 * all-`null`, which takes the same per-component fallback `pesoDoKit` applied
 * to an `undefined` before — so the reader's coverage guard cannot fire on the
 * price screen, whose loaders never promised parents.
 */
function mapaDaResolucao(
  p: ProdutoPrecoRow,
  r: KitResolucao,
): Record<string, ProdutoParaDimensoes | null> {
  const mapa: Record<string, ProdutoParaDimensoes | null> = {};
  const componente = (id: string): ProdutoParaDimensoes => ({
    pesoBrutoKg: r.pesoBrutoByProdutoId[id] ?? null,
    pesoLiquidoKg: r.pesoLiquidoByProdutoId[id] ?? null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: r.paiByProdutoId[id] ?? null,
    ehKit: false,
    componentesKit: null,
  });
  for (const [id] of componentesValidosDoKit(p.componentesKit)) {
    const c = componente(id);
    mapa[id] = c;
    if (c.paiId !== null && !(c.paiId in mapa)) mapa[c.paiId] = componente(c.paiId);
  }
  // The root goes in LAST: a kit naming itself as a component must read as the
  // kit (and be refused as a cycle), not as a plain component.
  mapa[p.id] = raizDaLinha(p);
  return mapa;
}

/**
 * Pure engine for the bulk price-recalculation screen (#544) — port of the
 * Flutter `calcularPrecos` stream body
 * (`.old/lib/produtos/pages/alterarPrecoMassa2.dart:388-467`). Error strings
 * are matched verbatim (including the `'Sem Sku'` fallback) so support tickets
 * referencing the legacy message still make sense.
 */

type ListaFormulas = Pick<ListaDePrecos, 'formulasCalculoPreco' | 'formulasPorCategoria'>;

/**
 * Whether a lista de preços has ANY usable formula — the default bucket, or
 * any per-categoria bucket. Broader than `temFormulas` (which checks one
 * specific categoria): this is the up-front gate before recalculating a whole
 * catalog against the lista.
 */
export function listaTemAlgumaFormula(lista: ListaFormulas): boolean {
  const padraoNaoVazia = (lista.formulasCalculoPreco?.length ?? 0) > 0;
  if (padraoNaoVazia) return true;
  return Object.values(lista.formulasPorCategoria ?? {}).some(
    (bucket) => (bucket.formulasCalculoPreco?.length ?? 0) > 0,
  );
}

/** `sku ?? 'Sem Sku'` — the exact legacy null-sku fallback used in every error string. */
function skuOuSemSku(sku: string | null): string {
  return sku ?? 'Sem Sku';
}

/**
 * Compute one produto's recalculated price under `lista` — pure port of the
 * per-produto body of the legacy stream (L398-454). `precoAtual` is read
 * straight off the produto's own `precos` map; a `precoNovo !== precoAtual`
 * is NOT treated as an error here — the apply-mode filter (`deveAplicar`)
 * decides which rows are worth writing.
 */
export function computeRecalculoRow(
  p: ProdutoPrecoRow,
  r: KitResolucao,
  listaId: string,
  lista: ListaFormulas,
): PrecoAlteracao {
  const precoAtual = p.precos?.[listaId]?.valor ?? null;
  // `custoEfetivo` reports a missing KIT COMPONENT cost the same way as a
  // produto with no own cost — both surface as `custo: null` here.
  const { custo } = custoEfetivo(p, r);

  if (custo === null) {
    return {
      produtoId: p.id,
      sku: p.sku,
      nome: p.nome,
      custo: null,
      precoAtual,
      precoNovo: null,
      erro: `Produto sem custo ${skuOuSemSku(p.sku)} - ${p.nome}`,
      precos: p.precos,
    };
  }

  if (custo <= 0) {
    return {
      produtoId: p.id,
      sku: p.sku,
      nome: p.nome,
      custo,
      precoAtual,
      precoNovo: null,
      erro: `Produto com custo no valor de ${custo} - ${skuOuSemSku(p.sku)} - ${p.nome}`,
      precos: p.precos,
    };
  }

  const peso = pesoEfetivoOuRecusa(p, r);
  if ('recusa' in peso) {
    return {
      produtoId: p.id,
      sku: p.sku,
      nome: p.nome,
      custo,
      precoAtual,
      precoNovo: null,
      erro: `Peso do kit não calculado (${peso.recusa.motivo}: ${peso.recusa.ids.join(' → ')}) - ${skuOuSemSku(p.sku)} - ${p.nome}`,
      precos: p.precos,
    };
  }

  const preco = calcularPreco(lista, custo, {
    idCategoria: p.categoriaId,
    pesoKg: peso.pesoKg,
  });

  if (preco === null) {
    return {
      produtoId: p.id,
      sku: p.sku,
      nome: p.nome,
      custo,
      precoAtual,
      precoNovo: null,
      erro: `Preço nulo para o produto ${skuOuSemSku(p.sku)} - ${p.nome}`,
      precos: p.precos,
    };
  }

  return {
    produtoId: p.id,
    sku: p.sku,
    nome: p.nome,
    custo,
    precoAtual,
    precoNovo: preco.valor,
    erro: null,
    precos: p.precos,
  };
}

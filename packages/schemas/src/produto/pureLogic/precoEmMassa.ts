import type { ListaDePrecos } from '../../listaDePrecos';
import type { ComponentesKit } from '../collection/embedded/kit';
import {
  chaveComposicao,
  dimensoesEfetivas,
  temComposicaoDeKit,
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

/** What a dimension loader read, keyed by produto id (`null` = read, does not exist). */
export type MapaDimensoesPreco = Readonly<Record<string, ProdutoParaDimensoes | null>>;

/**
 * The maps `custoDoKit` (and its `resolveComponentCusto` building block) needs
 * to resolve a kit's COST, keyed by component produto id. `paiByProdutoId` maps
 * a component id to its `paiId` (or `null`) so a variation-child component with
 * no own cost can fall back to its parent's.
 *
 * A kit's WEIGHT never comes from here (#2358): it is computed by the kit reader
 * from {@link KitResolucaoComDimensoes.dimensoesByProdutoId}.
 */
export interface KitResolucao {
  custoByProdutoId: Record<string, number | null | undefined>;
  paiByProdutoId: Record<string, string | null | undefined>;
  /**
   * @deprecated Not read by anything since #2358 — a component's weight comes
   * from {@link KitResolucaoComDimensoes.dimensoesByProdutoId}, where a sub-kit
   * is weighed by its own recipe instead of its stored copy. Still required
   * only because `loadComponents` (apps/functions `catalogKit.ts`) writes into
   * it by index; drop both maps together with those writes.
   */
  pesoBrutoByProdutoId: Record<string, number | null | undefined>;
  /** @deprecated See {@link KitResolucao.pesoBrutoByProdutoId}. */
  pesoLiquidoByProdutoId: Record<string, number | null | undefined>;
}

/**
 * {@link KitResolucao} plus the REAL reader map, read through a dimension
 * loader — `fetchMedidasParaDimensoes` in apps/web, `CarregadorDimensoes` /
 * `dimensoesNaTransacao` on a server — so a kit row's weight is computed as
 * every send path computes it: a sub-kit by its own recipe (recursively), a
 * component's parent as read, and anything the loader did not read REFUSED
 * (`naoCarregado`) instead of guessed. Required by every weight consumer, so a
 * caller cannot price a kit without having read its components.
 */
export interface KitResolucaoComDimensoes extends KitResolucao {
  dimensoesByProdutoId: MapaDimensoesPreco;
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
 * (`alterarPrecoMassa2.dart:426-430`, `recalcularPrecos.dart:460`), routed
 * through the on-demand kit reader ({@link dimensoesEfetivas}, #2358) so the
 * price screens apply the SAME kit rule as every send path:
 *
 * - a kit with components weighs what its components weigh — a sub-kit by its
 *   own recipe, never its stored copy; an unresolved component takes
 *   `KIT_PESO_*_FALLBACK_KG` — so the chain stops at the computed bruto;
 * - a non-kit, AND a kit with no components (#2358 owner decision 4), uses its
 *   own stored `pesoBrutoKg ?? pesoLiquidoKg ?? 0.25`;
 * - a kit the reader REFUSES (a cycle, nesting too deep, a component the loader
 *   did not read) answers its {@link RecusaDimensoes} — "weight not computed",
 *   never the crude 0.25 kg. {@link computeRecalculoRow} turns it into an error
 *   row naming the kit.
 *
 * The ROW is the reader's root (its own recipe decides, so cost and weight read
 * the same composition); everything below it comes from `dimensoesByProdutoId`.
 */
export function pesoEfetivoOuRecusa(
  p: ProdutoPrecoRow,
  r: Pick<KitResolucaoComDimensoes, 'dimensoesByProdutoId'>,
): { readonly pesoKg: number } | { readonly recusa: RecusaDimensoes } {
  const raiz = raizDaLinha(p);
  const efetiva = dimensoesEfetivas(p.id, mapaComRaiz(r.dimensoesByProdutoId, p.id, raiz));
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
 * `mapa` with `raiz` as the entry for `id`, WITHOUT copying the loader's map
 * per row — a whole catalogue prices thousands of kits against one map, and a
 * copy each would be quadratic.
 *
 * - A non-kit root needs nothing else: the reader answers its own values.
 * - A kit root the loader already read with the SAME composition (the price
 *   screen passes its kit rows as the loader's roots) computes identically
 *   from the loaded entry: a kit with components is weighed from its recipe
 *   alone, never from its own stored values.
 * - Otherwise (the root is not in the map — an MCP root or a draft — or the
 *   doc changed between the two reads) a prototype-less copy with the row on
 *   top, so the weight reads the recipe the cost read.
 */
function mapaComRaiz(
  mapa: MapaDimensoesPreco,
  id: string,
  raiz: ProdutoParaDimensoes,
): MapaDimensoesPreco {
  const novo = (): Record<string, ProdutoParaDimensoes | null> =>
    // Prototype-less: the reader asks for own entries, and `id` may be any string.
    Object.create(null) as Record<string, ProdutoParaDimensoes | null>;
  if (!temComposicaoDeKit(raiz)) return Object.assign(novo(), { [id]: raiz });
  const lido = Object.hasOwn(mapa, id) ? mapa[id] : undefined;
  if (
    lido != null &&
    temComposicaoDeKit(lido) &&
    chaveComposicao(lido.componentesKit) === chaveComposicao(raiz.componentesKit)
  )
    return mapa;
  return Object.assign(novo(), mapa, { [id]: raiz });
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
  r: KitResolucaoComDimensoes,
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

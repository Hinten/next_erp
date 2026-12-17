import type { ListaDePrecos } from '../../listaDePrecos';
import type { ComponentesKit } from '../collection/embedded/kit';
import {
  calcularPreco,
  type PrecosMap,
  custoDoKit,
  pesoDoKit,
  KIT_PESO_BRUTO_FALLBACK_KG,
  KIT_PESO_LIQUIDO_FALLBACK_KG,
  type CustoKitResult,
} from './precoCalculo';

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
 * For a kit, each side of that chain is itself the KIT's summed weight
 * (`pesoDoKit` over bruto, then over líquido) rather than the produto's own
 * field — `pesoDoKit` returns `null` ONLY when `componentesKit` is empty/
 * absent (an unresolved individual component weight uses its own
 * `KIT_PESO_*_FALLBACK_KG` internally and never propagates as "missing"), so
 * the outer chain only reaches the crude 0.25kg default when the kit has no
 * components at all.
 */
export function pesoEfetivoKg(p: ProdutoPrecoRow, r: KitResolucao): number {
  if (!p.ehKit) {
    return p.pesoBrutoKg ?? p.pesoLiquidoKg ?? 0.25;
  }
  const bruto = pesoDoKit(
    p.componentesKit,
    r.pesoBrutoByProdutoId,
    r.paiByProdutoId,
    KIT_PESO_BRUTO_FALLBACK_KG,
  );
  if (bruto !== null) return bruto;
  const liquido = pesoDoKit(
    p.componentesKit,
    r.pesoLiquidoByProdutoId,
    r.paiByProdutoId,
    KIT_PESO_LIQUIDO_FALLBACK_KG,
  );
  if (liquido !== null) return liquido;
  return 0.25;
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

  const preco = calcularPreco(lista, custo, {
    idCategoria: p.categoriaId,
    pesoKg: pesoEfetivoKg(p, r),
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

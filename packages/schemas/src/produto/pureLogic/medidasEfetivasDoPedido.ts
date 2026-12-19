/**
 * The pedido view of a loaded {@link ProdutoParaDimensoes} map (#2358): what `pesoPedido` and
 * `estimarDimensoes` (`./volumePadrao`, `./dimensoes`) take to build a pedido's default freight
 * Volume, plus what they must NOT be handed silently — a kit whose weight cannot be computed, a kit
 * with no derivable box.
 *
 * A kit order line weighs and boxes as its COMPONENTS do: the kit's stored five fields are a legacy
 * copy nothing may read, so its entry is the value `dimensoesDoKit` computes (through
 * {@link medidasEfetivasParaMapa}, `paiId: null`). The kit line is deliberately NOT expanded into its
 * components, so the 0.7 packing allowance stays applied once, at pedido level. A non-kit line keeps
 * its stored values and its `paiId` — the pedido parent rule (both weights null-or-zero, or the box
 * incomplete) is untouched.
 *
 * Pure and total, so every surface that builds the Volume shares it: the server one (the Loja
 * Integrada order importer, through `lerMedidasDoPedidoAdmin` in `@delfrance/data/admin/produtos`)
 * calls it over the Admin loader's map. ⚠️ `apps/web`'s Frete tab (`produtoPeso.ts`) still holds its
 * own copy of this rule (`medidasDoPedido`); it should import this one instead.
 */
import type { ProdutoMedidas } from './dimensoes';
import {
  medidasEfetivasParaMapa,
  temComposicaoDeKit,
  type ProdutoParaDimensoes,
  type RecusaDimensoes,
} from './dimensoesKit';

export interface MedidasEfetivasDoPedido {
  /**
   * The map `pesoPedido` and `estimarDimensoes` take, keyed by normalized id. Non-kits: their stored
   * values, `paiId` kept. Kits: computed, `paiId: null`. A refused kit reads all `null`: check
   * {@link recusas} first.
   */
  readonly medidas: Record<string, ProdutoMedidas | null>;
  /**
   * Pedido lines whose weight cannot be computed, by the line's produto id: a kit refused by the
   * reader (`ciclo`, `profundidade`, `naoCarregado`), or a non-kit variation that would fall back
   * to such a kit parent. A Volume built over these would carry a fabricated number.
   */
  readonly recusas: Readonly<Record<string, RecusaDimensoes>>;
  /**
   * Kit lines whose box is not derivable (no component, nor its parent, has all three axes `> 0`).
   * The kit contributes no box — the estimator's standard package covers a pedido where nothing has
   * one — and the operator must be told WHICH kit to measure. Never the kit's stored box.
   */
  readonly kitsSemCaixa: readonly string[];
}

function caixaCompleta(m: ProdutoMedidas | null | undefined): boolean {
  if (!m) return false;
  const { alturaCm: a, larguraCm: l, profundidadeCm: p } = m;
  return a != null && l != null && p != null && a > 0 && l > 0 && p > 0;
}

/**
 * Would `pesoPedido` or `estimarDimensoes` consult this non-kit line's parent? Their own rules: the
 * weight half is `pesoPedido`'s (both weights null-or-zero), the box half `medidasDo`'s (own box
 * incomplete). Not the kit-component rule (`precisaDoPaiNoRollup`); the two stay apart.
 */
function consultaOPai(m: ProdutoMedidas): boolean {
  if (!m.paiId) return false;
  const semPeso = (m.pesoBrutoKg ?? 0) === 0 && (m.pesoLiquidoKg ?? 0) === 0;
  return semPeso || !caixaCompleta(m);
}

/**
 * The pedido view of `mapa` (every produto the loader read for the lines `raizIds`, normalized ids)
 * — see the module doc.
 */
export function medidasEfetivasDoPedido(
  raizIds: readonly string[],
  mapa: Readonly<Record<string, ProdutoParaDimensoes | null | undefined>>,
): MedidasEfetivasDoPedido {
  const { medidas, recusas: recusasDoMapa } = medidasEfetivasParaMapa(mapa);
  const recusas: Record<string, RecusaDimensoes> = {};
  const kitsSemCaixa: string[] = [];
  for (const id of new Set(raizIds)) {
    const recusa = Object.hasOwn(recusasDoMapa, id) ? recusasDoMapa[id] : undefined;
    if (recusa) {
      recusas[id] = recusa;
      continue;
    }
    const p = Object.hasOwn(mapa, id) ? mapa[id] : undefined;
    if (p == null) continue;
    if (temComposicaoDeKit(p)) {
      if (!caixaCompleta(medidas[id])) kitsSemCaixa.push(id);
      continue;
    }
    // A non-kit variation leaning on a REFUSED kit parent would read that parent's all-null entry
    // and take `pesoPedido`'s 1 kg guess.
    const proprio = Object.hasOwn(medidas, id) ? medidas[id] : undefined;
    const recusaDoPai =
      p.paiId && Object.hasOwn(recusasDoMapa, p.paiId) ? recusasDoMapa[p.paiId] : undefined;
    if (proprio && recusaDoPai && consultaOPai(proprio)) recusas[id] = recusaDoPai;
  }
  return { medidas, recusas, kitsSemCaixa };
}

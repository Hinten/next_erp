/**
 * **A kit's weight and box on a Shopee listing — computed, never stored**
 * (#2358). The PURE half; the read is `carregarDimensoesDoAnuncio` in
 * `publicarAnuncio.ts`, over the shared Admin loader (`CarregadorDimensoes`,
 * `@delfrance/data/admin/produtos`).
 *
 * A kit's stored `pesoBrutoKg`/`pesoLiquidoKg`/`alturaCm`/`larguraCm`/
 * `profundidadeCm` is a legacy copy nothing may trust. Every Shopee surface that
 * reads a parcel — the ordinary listing's `add_item`/`update_item`, its channel
 * fit, the draft editor's `canais` route and the native kit's
 * `add_kit_item`/`update_kit_item` — goes through ONE projection
 * (`produtoParaPublicar`/`produtoParaMedidas` + {@link aplicarDimensoesShopee}),
 * so `pesoParaPublicar`/`dimensaoParaPublicar` stay the one weight and box rule
 * and never learn what a kit is.
 *
 * ## Which produtos are computed ({@link planoDeDimensoesShopee})
 *
 * - **A family with at least one kit-model child** (a child for which the
 *   shared `temComposicaoDeKit` holds — its own recipe; the `paiId` arm covers a
 *   kit-variation child whose `ehKit` is unreliable): Shopee takes ONE
 *   item-level weight and box, so the listing sends the heaviest/largest member
 *   (`maisPesadoDaFamilia`, owner decision 5) — every SELLABLE member: every
 *   child, plus the parent only when it is a plain non-kit (not flagged `ehKit`,
 *   no recipe — its stored values are a real measurement a non-kit child may
 *   inherit). A kit parent is left out either way: with no recipe of its own (a
 *   native-kit import's K) its stored copy is what nobody maintains; WITH one
 *   (`kitVariacoes`), that recipe names the BARE component parents
 *   ("Camiseta"/"Estampa") whose variations the children use — it is no model,
 *   and folding it in would refuse the family over a box no model ships. The
 *   same membership as ML's legacy `variations[]` (`planejarDimensoesPublicacao`).
 * - **A produto that is itself a kit with components**: its own recipe.
 * - **Anything else** — a non-kit, or a kit with NO components (owner decision
 *   4: a normal produto): `null`, and its stored values stand, byte-identical to
 *   before #2358.
 *
 * ## Refusals — never a fabricated number
 *
 * A computed weight is never missing (a component with none takes the shared
 * 0.3/0.25 kg fallback — owner decision 2, Shopee included). The box may be:
 * the loader asks for it (`exigirCaixa`), and a kit with no derivable box is
 * refused `semCaixa`, naming the components to measure. A cycle, nesting past
 * `PROFUNDIDADE_MAX_KIT` or an unloadable component refuses both. Each refusal
 * surfaces as the existing `sem-peso` / `sem-dimensoes` problem on `weight` /
 * `dimension`, with {@link mensagemDeMedidasDoKit}'s sentence instead of the
 * one that points at the produto's own (hidden, for a kit) fields.
 */
import {
  maisPesadoDaFamilia,
  produtoParaDimensoesArmazenado,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type RecusaDimensoes,
} from '@delfrance/schemas';

import type { ProdutoParaPublicar } from './montagemAnuncio';

/** The computed parcel of a listing — see the module header. */
export interface DimensoesCalculadasShopee {
  /** `kit` — the produto's own recipe; `familia` — the envelope of its members. */
  readonly fonte: 'kit' | 'familia';
  readonly pesoBrutoKg: number | null;
  readonly pesoLiquidoKg: number | null;
  readonly alturaCm: number | null;
  readonly larguraCm: number | null;
  readonly profundidadeCm: number | null;
  /** Why a value is missing — `null` when every value the loader could compute is here. */
  readonly recusa: RecusaDimensoes | null;
}

/** One produto document as a publish read it: its id and its raw data. */
export interface ProdutoCruShopee {
  readonly id: string;
  readonly raw: Record<string, unknown>;
}

/** What {@link planoDeDimensoesShopee} decided: which ids are computed, or nothing. */
export type PlanoDeDimensoesShopee = {
  readonly fonte: 'kit' | 'familia';
  readonly membros: readonly string[];
} | null;

/**
 * Whether the listing's parcel is computed, and from which produtos — pure, over
 * the documents the publish ALREADY read (so a non-kit pays no extra read).
 */
export function planoDeDimensoesShopee(
  produto: ProdutoCruShopee,
  filhos: readonly ProdutoCruShopee[],
): PlanoDeDimensoesShopee {
  const raiz = produtoParaDimensoesArmazenado(produto.raw);
  const raizEhKit = temComposicaoDeKit(raiz);
  const algumFilhoKit = filhos.some((f) =>
    temComposicaoDeKit(produtoParaDimensoesArmazenado(f.raw)),
  );
  if (algumFilhoKit) {
    const membros = filhos.map((f) => f.id);
    // Only a plain non-kit parent joins (its stored values are real). A kit
    // parent's recipe — if any — is no sellable model (see the module header).
    if (!raizEhKit && raiz.ehKit !== true) membros.unshift(produto.id);
    return { fonte: 'familia', membros };
  }
  if (raizEhKit) return { fonte: 'kit', membros: [produto.id] };
  return null;
}

/**
 * Fold the loader's per-member answers into the listing's parcel: the weight
 * from the box-free reading (a kit without a box still has a weight), the box
 * from the box-required one, and the refusal — if any — from the latter (a
 * `ciclo`/`profundidade`/`naoCarregado` refuses both readings alike).
 */
export function dimensoesDaListagemShopee(
  fonte: 'kit' | 'familia',
  livres: readonly DimensoesEfetivas[],
  comCaixa: readonly DimensoesEfetivas[],
): DimensoesCalculadasShopee {
  const livre = maisPesadoDaFamilia(livres);
  const caixa = maisPesadoDaFamilia(comCaixa);
  const peso = livre === null || livre.origem === 'recusado' ? null : livre.dimensoes;
  const box = caixa === null || caixa.origem === 'recusado' ? null : caixa.dimensoes;
  return {
    fonte,
    pesoBrutoKg: peso?.pesoBrutoKg ?? null,
    pesoLiquidoKg: peso?.pesoLiquidoKg ?? null,
    alturaCm: box?.alturaCm ?? null,
    larguraCm: box?.larguraCm ?? null,
    profundidadeCm: box?.profundidadeCm ?? null,
    recusa:
      caixa !== null && caixa.origem === 'recusado'
        ? caixa
        : livre !== null && livre.origem === 'recusado'
          ? livre
          : null,
  };
}

/**
 * The projection with the computed parcel in place of the stored one — the ONE
 * overlay every Shopee surface applies. `null` leaves the produto untouched.
 */
export function aplicarDimensoesShopee(
  produto: ProdutoParaPublicar,
  dimensoes: DimensoesCalculadasShopee | null,
): ProdutoParaPublicar {
  if (dimensoes === null) return produto;
  return {
    ...produto,
    pesoBrutoKg: dimensoes.pesoBrutoKg,
    pesoLiquidoKg: dimensoes.pesoLiquidoKg,
    alturaCm: dimensoes.alturaCm,
    larguraCm: dimensoes.larguraCm,
    profundidadeCm: dimensoes.profundidadeCm,
    dimensoesCalculadas: dimensoes,
  };
}

function lista(ids: readonly string[]): string {
  return ids.join(', ');
}

/**
 * The sentence of a `sem-peso` (`eixo: 'peso'`) or `sem-dimensoes`
 * (`eixo: 'caixa'`) refusal of a COMPUTED parcel — naming the components, never
 * the kit's own fields (hidden on a kit). `null` when the parcel was not
 * computed: the caller keeps its own sentence.
 */
export function mensagemDeMedidasDoKit(
  dimensoes: DimensoesCalculadasShopee | null | undefined,
  eixo: 'peso' | 'caixa',
): string | null {
  if (dimensoes == null) return null;
  const familia = dimensoes.fonte === 'familia';
  // The contracted preposition pt-BR requires (`do kit`, `das variações`), never `de o`.
  const doQuem = familia ? 'das variações do kit' : 'do kit';
  const recusa = dimensoes.recusa;
  if (recusa !== null) {
    switch (recusa.motivo) {
      case 'semCaixa':
        return (
          `o peso e as medidas ${doQuem} são calculados pelos componentes, e nenhum componente ` +
          `tem altura, largura e profundidade — cadastre as medidas dos componentes ` +
          `${lista(recusa.ids)} (aba Kit)`
        );
      case 'ciclo':
        return (
          `a composição ${doQuem} forma um ciclo (${recusa.ids.join(' → ')}) — o peso e as ` +
          'medidas não podem ser calculados; corrija os componentes na aba Kit'
        );
      case 'profundidade':
        return (
          `a composição ${doQuem} aninha kits demais (${recusa.ids.join(' → ')}) — o peso e as ` +
          'medidas não podem ser calculados; corrija os componentes na aba Kit'
        );
      case 'naoCarregado':
        return (
          `o peso e as medidas ${doQuem} são calculados pelos componentes, e não foi possível ` +
          `ler ${lista(recusa.ids)} — nada foi enviado; tente de novo`
        );
    }
  }
  return eixo === 'peso'
    ? `${familia ? 'as variações do kit não têm' : 'o kit não tem'} peso calculável pelos componentes — confira os componentes na aba Kit`
    : `nenhum componente ${doQuem} tem altura, largura e profundidade — cadastre as medidas ` +
        'dos componentes (aba Kit)';
}

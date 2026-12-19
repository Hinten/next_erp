/**
 * Which weight and box a Mercado Livre publish sends, and where (#2358) — PURE,
 * and shared: `apps/mercado-livre`'s publish (`dimensoesPublicacao.ts`
 * re-exports it under its historical names) and the web ML tab
 * (`MercadoLivreEditor`), which shows exactly what publish will send. One
 * function, so the screen and the payload cannot drift (#1369).
 *
 * A kit's weight and box are computed from its components at the moment they
 * are used — never read from the kit's stored `pesoBrutoKg`/`pesoLiquidoKg`/
 * `alturaCm`/`larguraCm`/`profundidadeCm`, a legacy copy nothing maintains any
 * more. The caller loads what {@link dimensoesEfetivas} needs and hands this
 * module a lookup.
 *
 * The rules (#2358 owner decisions):
 *
 *  - a non-kit, or a kit with NO components, ships its own stored values —
 *    byte-for-byte what publish sent before;
 *  - a kit ships its computed values; one with no computable box (no component
 *    nor its parent has all three axes) is REFUSED, naming the components to
 *    measure — never the stored box, never an estimated one;
 *  - a cycle, kits nested past `PROFUNDIDADE_MAX_KIT` or an unloaded component
 *    are refused too — never a fabricated number;
 *  - User Products: each kit member ships ITS OWN values (a member attribute
 *    overrides the família's by id); non-kit members inherit the família's,
 *    as before;
 *  - legacy `variations[]`: ML takes ONE item-level package, so a família with
 *    a kit member sends the heaviest/largest SELLABLE member
 *    (`maisPesadoDaFamilia`): every variation, plus the parent when it is a
 *    plain non-kit (not flagged `ehKit`) — its stored values are a real
 *    measurement a non-kit variation inherits. A kit parent never joins: its
 *    recipe (if any) names the bare component parents, no model ships it. The
 *    same membership as Shopee's item level (`planoDeDimensoesShopee`).
 */
import {
  DIMENSOES_KIT_INDEFINIDAS,
  PROFUNDIDADE_MAX_KIT,
  maisPesadoDaFamilia,
  type DimensoesEfetivas,
  type DimensoesKit,
  type RecusaDimensoes,
} from './dimensoesKit';

/** How the listing carries weight and box — decides which produto's values go where. */
export type FormaDimensoesMl =
  /** One ML item with no ERP variations: the produto's own values. */
  | 'simples'
  /** One ML item with a `variations[]` array: ONE item-level package. */
  | 'variacoes-legado'
  /** A User-Products família: one ML item per member. */
  | 'user-products';

export interface ProdutoDoPlanoDimensoesMl {
  id: string;
  nome: string;
}

export interface PlanoDimensoesMl {
  /** Blocking issues — publish throws them as a `MercadoLivrePublishError`. */
  issues: string[];
  /** The five values the PARENT/família level ships (`buildParentAttributes`). */
  pai: DimensoesKit;
  /**
   * User Products only: the members that are kits, with their OWN computed
   * values — each ships them as member attributes. A member absent here
   * inherits {@link pai}.
   */
  membros: Map<string, DimensoesKit>;
}

/**
 * The operator-facing reason a produto's weight/box cannot be published.
 * Names the components to fix — the ids the reader reported.
 */
export function issueRecusaDimensoesMl(nome: string, recusa: RecusaDimensoes): string {
  const ids = recusa.ids.join(', ');
  switch (recusa.motivo) {
    case 'semCaixa':
      return `kit "${nome}": nenhum componente tem altura, largura e profundidade preenchidas, então a caixa do kit não pode ser calculada — preencha as medidas dos componentes (${ids}) e confira a aba Kit`;
    case 'ciclo':
      return `kit "${nome}": a composição contém o próprio kit (${recusa.ids.join(' → ')}) — corrija os componentes na aba Kit`;
    case 'profundidade':
      return `kit "${nome}": kits dentro de kits além de ${PROFUNDIDADE_MAX_KIT} níveis (${recusa.ids.join(' → ')}) — simplifique a composição na aba Kit`;
    case 'naoCarregado':
      return `kit "${nome}": não foi possível ler os componentes para calcular peso e caixa (${ids}) — tente de novo`;
  }
}

function valores(e: Exclude<DimensoesEfetivas, RecusaDimensoes>): DimensoesKit {
  return {
    pesoBrutoKg: e.dimensoes.pesoBrutoKg,
    pesoLiquidoKg: e.dimensoes.pesoLiquidoKg,
    alturaCm: e.dimensoes.alturaCm,
    larguraCm: e.dimensoes.larguraCm,
    profundidadeCm: e.dimensoes.profundidadeCm,
  };
}

/**
 * Decide the weight/box of a publish. `efetiva(id)` must answer with
 * `exigirCaixa: true` — a marketplace cannot use a kit without a box.
 *
 * A refusal is raised only for values the payload actually USES: a parent kit
 * whose values every member overrides (UP) or that the heaviest member replaces
 * (legacy kit família) does not block the publish.
 */
export function planejarDimensoesPublicacaoMl(args: {
  forma: FormaDimensoesMl;
  /** `ehKit` as stored: only a plain non-kit parent joins a legacy kit família's envelope. */
  pai: ProdutoDoPlanoDimensoesMl & { ehKit: boolean | null | undefined };
  filhos: readonly ProdutoDoPlanoDimensoesMl[];
  efetiva: (id: string) => DimensoesEfetivas;
}): PlanoDimensoesMl {
  const issues: string[] = [];
  const membros = new Map<string, DimensoesKit>();
  const efPai = args.efetiva(args.pai.id);

  /** The parent's own values; a refusal is an issue and ships nothing. */
  const doPai = (): DimensoesKit => {
    if (efPai.origem === 'recusado') {
      issues.push(issueRecusaDimensoesMl(args.pai.nome, efPai));
      return DIMENSOES_KIT_INDEFINIDAS;
    }
    return valores(efPai);
  };

  if (args.forma === 'simples' || args.filhos.length === 0) {
    return { issues, pai: doPai(), membros };
  }

  const efFilhos = args.filhos.map((f) => ({ filho: f, ef: args.efetiva(f.id) }));
  for (const { filho, ef } of efFilhos) {
    if (ef.origem === 'recusado') issues.push(issueRecusaDimensoesMl(filho.nome, ef));
  }

  if (args.forma === 'user-products') {
    let algumHerda = false;
    for (const { filho, ef } of efFilhos) {
      if (ef.origem === 'kit') membros.set(filho.id, valores(ef));
      else if (ef.origem === 'proprio') algumHerda = true;
    }
    // Only an inheriting member ships the família's values; with none, a
    // refused parent kit sends nothing and blocks nothing.
    if (algumHerda || efPai.origem !== 'recusado') return { issues, pai: doPai(), membros };
    return { issues, pai: DIMENSOES_KIT_INDEFINIDAS, membros };
  }

  // Legacy `variations[]`: one item-level package for the whole família.
  const algumKit = efFilhos.some(({ ef }) => ef.origem !== 'proprio');
  if (!algumKit) return { issues, pai: doPai(), membros };
  // A plain non-kit parent's stored values are what a non-kit variation that
  // measures nothing of its own ships — dropping them would declare a lighter,
  // smaller package than that variation's real one.
  const paiEntra = efPai.origem === 'proprio' && args.pai.ehKit !== true;
  const familia = maisPesadoDaFamilia([
    ...(paiEntra ? [efPai] : []),
    ...efFilhos.map(({ ef }) => ef),
  ]);
  if (familia == null || familia.origem === 'recusado') {
    // Every refused member already raised its own issue above.
    return { issues, pai: DIMENSOES_KIT_INDEFINIDAS, membros };
  }
  return { issues, pai: valores(familia), membros };
}

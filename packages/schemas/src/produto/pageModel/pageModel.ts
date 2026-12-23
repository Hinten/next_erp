import { z } from 'zod';
import { produtoSchema } from '../collection/produto';
import { produtoExtraDataSchema } from '../collection/extraData';
import { estoqueProdutoSchema } from '../collection/estoque';
import { impostoProdutoSchema } from '../../impostoProduto';
import { issuesDeEmissaoDasLinhas } from '../../imposto/problemasDeEmissao';

/**
 * # Produto page model
 *
 * The **aggregate** Zod model for the whole Produto object view — the produto
 * document plus the related documents the screen edits as one unit (extraData
 * singleton, per-depósito estoques, imposto subcollection; `componentesKit` and
 * `anexos` already live on the produto doc). It exists so the screen's
 * cross-document validation lives in ONE place (`produtoPageIssues`) instead of
 * being scattered across per-tab managers, and so a future agent (MCP) can
 * validate/save a produto without the React front-end.
 *
 * It is **not** the `ObjectView` resolver schema: `ObjectView` keeps validating
 * the produto document with `produtoSchema` (it only writes the produto doc).
 * The page assembles this aggregate from the form values + the subcollection
 * managers and runs `produtoPageIssues` through `ObjectView`'s `validate` hook,
 * so cross-document errors surface in the existing per-tab error UI. The domain
 * use-case layer (`@delfrance/data`) consumes the refined `produtoPageSchema`.
 *
 * Page models get their own `pageModel/` folder; per-collection schemas stay at
 * the package root.
 */
export const produtoPageBaseSchema = produtoSchema
  .extend({
    // The produto doc id — transient validation context (never written to the
    // doc; it IS the doc id). Lets the cross-document rules check self/cyclic
    // kit references. Null on create (no id yet).
    id: z.string().nullable().default(null),

    // Related documents the page edits alongside the produto doc.
    extraData: produtoExtraDataSchema.nullable().default(null),
    estoques: z.array(estoqueProdutoSchema).nullable().default(null),
    impostos: z.array(impostoProdutoSchema).nullable().default(null),
  })
  .passthrough();

/** Loose view of the aggregate the cross-document rules read. */
export interface ProdutoPageValidationInput {
  id?: string | null;
  ehKit?: boolean | null;
  /**
   * Kit-status of this produto's PARENT, when it's a variation child (resolved
   * from `paiId`). Drives the child-edit guard "a kit parent ⟹ its children are
   * kits" — the direction the parent-save auto-sync (`propagateKitStatusToChildren`)
   * doesn't cover. Absent/null for a parent produto (no `paiId`).
   */
  parentIsKit?: boolean | null;
  componentesKit?: Record<string, { quantidade: number }> | null;
  /**
   * Ids among `componentesKit` whose produto is itself a kit (`ehKit === true`) —
   * a kit-of-kit, which is forbidden. Resolving these needs the component docs,
   * which the React UI does NOT fetch at validate time (the KitManager picker
   * already excludes kits and re-checks on add), so this stays empty in the UI;
   * it's populated by the agent/MCP save path, which has no picker.
   */
  componentKitIds?: string[] | null;
  /**
   * The kit's REAL variations with the recipe each one will have after the save
   * ({@link variacoesComComposicao} builds it). Absent/null = the caller did not
   * supply the family, so nothing is checked. Not a stored field: named apart from
   * one, because `produtoPageSchema` passes unknown document keys through.
   */
  variacoesDoKit?: readonly VariacaoComComposicao[] | null;
  estoques?: Array<{ quantidade?: number | null; quantidadeReservada?: number | null }> | null;
  impostos?: Array<{ NCM?: string | null; CEST?: string | null }> | null;
}

/** One real variation of a kit, as the "every variation has a recipe" rule reads it. */
export interface VariacaoComComposicao {
  /** How the message names it (SKU and name). */
  rotulo: string;
  componentesKit?: Record<string, unknown> | null;
}

/** A family member as a caller holds it, before the exceptions are applied. */
export interface MembroParaComposicao {
  sku?: string | null;
  nome?: string | null;
  /** The hidden member of a produto without variations (`ehMembroUnicoImplicito`). */
  membroImplicito?: boolean;
  /** Staged for deletion: it will not exist after the save. */
  excluida?: boolean;
  componentesKit?: Record<string, unknown> | null;
}

/**
 * The members the recipe rule applies to. The hidden sole member mirrors the
 * parent's recipe, and a member staged for deletion is going away: neither needs
 * one of its own. A variation staged but not saved yet DOES.
 */
export function variacoesComComposicao(
  membros: readonly MembroParaComposicao[],
): VariacaoComComposicao[] {
  return membros
    .filter((m) => !m.membroImplicito && !m.excluida)
    .map((m) => ({
      rotulo: [m.sku, m.nome].filter(Boolean).join(' – ') || 'Variação sem nome',
      componentesKit: m.componentesKit ?? null,
    }));
}

/** The variations with no component at all. An empty map is the same as none. */
export function variacoesSemComposicao(
  variacoes: readonly VariacaoComComposicao[],
): VariacaoComComposicao[] {
  return variacoes.filter((v) => Object.keys(v.componentesKit ?? {}).length === 0);
}

const MAX_VARIACOES_NOMEADAS = 10;

/** The operator's message for kit variations without components. */
export function mensagemVariacoesSemComposicao(
  faltando: readonly Pick<VariacaoComComposicao, 'rotulo'>[],
): string {
  const resto = faltando.length - MAX_VARIACOES_NOMEADAS;
  return (
    'Preencha os componentes de todas as variações do kit. Sem componentes: ' +
    faltando
      .slice(0, MAX_VARIACOES_NOMEADAS)
      .map((v) => v.rotulo)
      .join(', ') +
    (resto > 0 ? ` e mais ${resto}` : '') +
    '.'
  );
}

/** One cross-document validation problem, keyed by a dotted field path. */
export interface ProdutoPageIssue {
  path: string;
  message: string;
}

/**
 * The single source of the produto screen's **cross-document / cross-field**
 * rules (the per-field shape lives in each collection schema). Returns the
 * problems as `{ path, message }` so both the `ObjectView` `validate` hook and
 * the refined schema below share exactly one rule set. Replaces the old Flutter
 * provider's scattered `validou*` flags.
 */
export function produtoPageIssues(data: ProdutoPageValidationInput): ProdutoPageIssue[] {
  const issues: ProdutoPageIssue[] = [];

  const componentes = data.componentesKit ?? {};
  const componentKeys = Object.keys(componentes);

  // A kit must have components; a non-kit's components are cleared on save
  // (handled by the save use-case), so they are not validated here.
  if (data.ehKit && componentKeys.length === 0) {
    issues.push({
      path: 'componentesKit',
      message: 'Um kit precisa de ao menos um componente.',
    });
  }

  // Every real variation of a kit needs a recipe of its own: the variation is what
  // sells, and a kit with no components moves NO stock. "Has one" is all this
  // checks — the generated recipe («Gerar Variações») is a suggestion, so a recipe
  // that differs from it is not an error. An empty parent already has its own
  // message above, and filling it is the first step anyway.
  if (data.ehKit && componentKeys.length > 0 && data.variacoesDoKit) {
    const faltando = variacoesSemComposicao(data.variacoesDoKit);
    if (faltando.length > 0) {
      issues.push({ path: 'componentesKit', message: mensagemVariacoesSemComposicao(faltando) });
    }
  }

  // A produto cannot be a component of itself (would loop the kit cost).
  if (data.id && componentKeys.includes(data.id)) {
    issues.push({
      path: 'componentesKit',
      message: 'Um produto não pode ser componente de si mesmo.',
    });
  }

  // A variation child of a kit must itself be a kit. The parent-save auto-sync
  // (`propagateKitStatusToChildren`) covers the parent-edit direction; this
  // guards the CHILD-edit direction (editing a child directly, or the agent path).
  if (data.parentIsKit && data.ehKit !== true) {
    issues.push({
      path: 'ehKit',
      message: 'Esta variação pertence a um kit; ela também precisa ser um kit.',
    });
  }

  // A kit cannot contain another kit as a component (no kit-of-kit). The UI
  // enforces this at the picker; this rule covers the agent/MCP save path and
  // documents the invariant. `componentKitIds` is empty in the UI (the picker
  // already guards add-time), so the rule only fires on the agent path. Gated on
  // `ehKit` like the other component rules: a non-kit's `componentesKit` is
  // cleared on save, so its (stale) components are not validated here.
  const componentKitIds = data.componentKitIds ?? [];
  if (data.ehKit && componentKitIds.length > 0) {
    issues.push({
      path: 'componentesKit',
      message: `Um kit não pode conter outro kit como componente: ${componentKitIds.join(', ')}.`,
    });
  }

  // Reserved stock can never be negative, and can never exceed the quantity on
  // hand. Two independent statements, so both can fire on the same row.
  (data.estoques ?? []).forEach((estoque, i) => {
    const { quantidade, quantidadeReservada } = estoque ?? {};

    // ⚠️ The negative case is the DANGEROUS one, and it had no surface at all
    // until #931. `disponivel = quantidade − quantidadeReservada`, so a negative
    // reservation *increases* availability (`8 − (−2) = 10`) — the one failure
    // direction that makes Mercado Livre sell stock the store does not have.
    // `reservaEfetiva` floors it wherever it is calculated, so such a row is
    // harmless to availability; it is still a real data defect, and until this
    // rule the ONLY trace was a `console.warn`. This is the point where a human
    // finally sees it.
    //
    // The schema deliberately does NOT constrain the field (a `.min(0)` there
    // failed the whole document in `parseSoftRead` and discarded every default —
    // see the field's own comment). Surfacing it here instead keeps the stored
    // value visible rather than laundering it.
    if (typeof quantidadeReservada === 'number' && quantidadeReservada < 0) {
      issues.push({
        path: `estoques.${i}.quantidadeReservada`,
        message:
          'A quantidade reservada não pode ser negativa. Corrija com um balanço na aba Estoque.',
      });
    }

    if (
      typeof quantidade === 'number' &&
      typeof quantidadeReservada === 'number' &&
      quantidadeReservada > quantidade
    ) {
      issues.push({
        path: `estoques.${i}.quantidadeReservada`,
        message: 'A quantidade reservada não pode ser maior que a quantidade em estoque.',
      });
    }
  });

  // Imposto fiscal codes have fixed lengths when present (the collection schema
  // stays lenient so legacy docs still read; the form is the enforcement point).
  (data.impostos ?? []).forEach((imposto, i) => {
    const ncm = imposto?.NCM;
    const cest = imposto?.CEST;
    if (typeof ncm === 'string' && ncm !== '' && ncm.length !== 8) {
      issues.push({ path: `impostos.${i}.NCM`, message: 'O NCM deve ter 8 dígitos.' });
    }
    if (typeof cest === 'string' && cest !== '' && cest.length !== 7) {
      issues.push({ path: `impostos.${i}.CEST`, message: 'O CEST deve ter 7 dígitos.' });
    }
  });

  // A tax config the NF-e engine would refuse from the config alone (#1655) —
  // a half-filled ICMSSN XSD group, a PIS/COFINS CST without its rate, … The
  // rules are `regrasDeEmissao.ts`'s verdicts; only a row the engine would
  // actually read (it parses as a tier: `origem` set, well-formed codes) is
  // checked. `impostos` stays null until the Impostos tab seeds it, so a save
  // that never opened the tab checks nothing.
  issues.push(...issuesDeEmissaoDasLinhas(data.impostos, 'impostos'));

  return issues;
}

/** `superRefine` body wiring {@link produtoPageIssues} into Zod. */
export function refineProdutoPage(data: ProdutoPageValidationInput, ctx: z.RefinementCtx): void {
  for (const issue of produtoPageIssues(data)) {
    ctx.addIssue({
      code: 'custom',
      message: issue.message,
      path: issue.path.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
    });
  }
}

/**
 * The full aggregate (a `ZodEffects`) — base shape + cross-document rules. The
 * domain use-case layer parses with this before persisting. Do NOT call
 * `.pick()/.omit()` on it: Zod 4 throws on refined objects at runtime
 * (see the `zod4-pick-refine-runtime-crash` note) — derive from
 * `produtoPageBaseSchema` instead.
 */
export const produtoPageSchema = produtoPageBaseSchema.superRefine(refineProdutoPage);

export type ProdutoPageBase = z.infer<typeof produtoPageBaseSchema>;
export type ProdutoPage = z.infer<typeof produtoPageSchema>;

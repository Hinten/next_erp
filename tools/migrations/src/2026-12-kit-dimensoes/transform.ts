import {
  CAMPOS_DIMENSOES_KIT,
  chaveComposicao,
  componentesCobertos,
  componentesKitSchema,
  dimensoesDoKit,
  lerValoresRollup,
  patchDimensoes,
  precisaDoPaiNoRollup,
  projetarMedidas,
  type CampoDimensoesKit,
  type ComponentesKit,
  type DimensoesKit,
  type ProdutoMedidas,
  type ValoresRollup,
} from '@delfrance/schemas';

/**
 * The pure half of the kit weight/box backfill (#1192, a #1208 step). Every
 * DECISION lives here; `migrate.ts` only reads and writes.
 *
 * ⚠️ It computes nothing of its own. The derivation is `dimensoesDoKit`, and
 * the read/diff rules around it (`lerValoresRollup`, `projetarMedidas`,
 * `chaveComposicao`, `patchDimensoes`, `componentesCobertos`,
 * `idsPaisParaResolver`) are the ones the `recalcularDimensoesKit` task runs —
 * all from `@delfrance/schemas`. A backfill that computed even slightly
 * differently would make the stored value flap the next time an operator edits
 * a component and the task recomputes it. What is NEW here is only what a
 * one-shot walk over the whole corpus needs and a per-component task does not:
 * reading the kit set, ordering nested kits, and the log rows.
 */

/** The fields the walk projects off every produto — the plan reads nothing else. */
export const CAMPOS_DO_KIT = ['ehKit', 'componentesKit', 'paiId', ...CAMPOS_DIMENSOES_KIT] as const;

/**
 * The fields read off a COMPONENT (and a component's parent) — the same mask
 * the trigger's `CacheMedidas` uses: the five rollup values plus `paiId`.
 */
export const CAMPOS_DO_COMPONENTE = [...CAMPOS_DIMENSOES_KIT, 'paiId'] as const;

/** One kit the walk found, in the shape the plan needs. */
export interface KitLido {
  readonly id: string;
  readonly componentes: ComponentesKit;
  /** The five values as stored — what the patch is diffed against. */
  readonly valores: ValoresRollup;
  /** The kit seen as a component of ANOTHER kit (nested kits, #239). */
  readonly medidas: ProdutoMedidas;
}

export const LEITURA_KIT = {
  /** Not a kit (`ehKit !== true`) — the overwhelming majority, counted only. */
  naoKit: 'naoKit',
  /** A kit with no components: nothing to derive. Logged — it quotes 1 kg. */
  semComponentes: 'semComponentes',
  /** `componentesKit` does not parse — nothing is computed from a shape we cannot read. */
  invalido: 'invalido',
  kit: 'kit',
} as const satisfies Record<string, string>;

export type LeituraKit =
  | { tipo: typeof LEITURA_KIT.naoKit }
  | { tipo: typeof LEITURA_KIT.semComponentes }
  | { tipo: typeof LEITURA_KIT.invalido; motivo: string }
  | { tipo: typeof LEITURA_KIT.kit; kit: KitLido };

/**
 * Classify one projected produto document.
 *
 * `componentesKit` goes through `componentesKitSchema`, where the trigger casts
 * the raw value. Both agree on every shape the legacy `Kit` writer produces
 * (it always writes `quantidade`); on anything else the backfill refuses and
 * logs instead of computing a weight from a `quantidade` it cannot read.
 */
export function lerKit(id: string, data: Record<string, unknown>): LeituraKit {
  if (data.ehKit !== true) return { tipo: LEITURA_KIT.naoKit };
  const raw = data.componentesKit;
  if (raw == null) return { tipo: LEITURA_KIT.semComponentes };
  const parsed = componentesKitSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      tipo: LEITURA_KIT.invalido,
      motivo: parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .slice(0, 3)
        .join('; '),
    };
  }
  if (Object.keys(parsed.data).length === 0) return { tipo: LEITURA_KIT.semComponentes };
  return {
    tipo: LEITURA_KIT.kit,
    kit: {
      id,
      componentes: parsed.data,
      valores: lerValoresRollup(data),
      medidas: projetarMedidas(data),
    },
  };
}

/**
 * The kits of the set whose values {@link dimensoesDoKit} reads when it plans
 * `kit` — so they must be planned first.
 *
 * Two kinds, because the derivation reads two kinds of entry from the medidas
 * map: every component, AND the parent of a component that leans on it
 * (`precisaDoPaiNoRollup` — both fallbacks read `medidas[component.paiId]`, one
 * level). The second is easy to miss: a kit listing variation `v` whose parent
 * `z` is itself a kit being backfilled reads `z`'s values without listing `z`,
 * and ordering on components alone plans it against `z`'s STALE stored ones.
 *
 * ⚠️ For a component that is itself a kit of the set, "leans on its parent" is
 * judged on its STORED values, the same rule the second read wave uses. Its
 * patch only ever fills fields in (never a `null`), so this can add an edge the
 * planned values would not need — never miss one. The cost of the excess is a
 * kit wrongly reported on a cycle, logged for a human; the cost of a missing
 * edge is a wrong weight written silently.
 */
export function dependenciasDoKit(
  kit: KitLido,
  doConjunto: ReadonlySet<string>,
  medidas: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): string[] {
  const deps = new Set<string>();
  for (const id of Object.keys(kit.componentes)) {
    if (doConjunto.has(id)) deps.add(id);
    const m = medidas[id];
    if (m?.paiId && doConjunto.has(m.paiId) && precisaDoPaiNoRollup(m)) deps.add(m.paiId);
  }
  return [...deps];
}

/**
 * Order the kit set so a kit is computed AFTER every kit whose values it reads
 * ({@link dependenciasDoKit}: its kit components, and the kit parents its
 * components fall back to).
 *
 * #239 forbids a kit-of-kit and the editor enforces it, but the migrated corpus
 * can still hold one (legacy `getPesoBrutoKg` was recursive), and a kit can be a
 * variation family's root. The trigger converges those through its nested
 * cascade; a one-shot walk in key order would instead read the other kit's
 * STALE stored values and leave this one wrong — failing the staging "second
 * pass reports zero changes" check. So the kit read is computed first and its
 * new values are what the reader sees.
 *
 * `medidas` must already hold both read waves (the components and the parents
 * they lean on) plus every kit's stored values — the edges come from it, so the
 * order is computed AFTER the reads.
 *
 * Kahn's algorithm, ties broken by input order (stable runs, stable logs).
 * `bloqueados` are the kits that sit on a cycle — self-reference included — or
 * depend on one: their values are never derivable, so they are logged and
 * left alone.
 */
export function ordenarKits(
  kits: readonly KitLido[],
  medidas: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): {
  ordem: KitLido[];
  bloqueados: KitLido[];
} {
  const porId = new Map(kits.map((k) => [k.id, k]));
  const doConjunto = new Set(porId.keys());
  const pendentesDe = new Map<string, number>();
  const dependentes = new Map<string, string[]>();
  for (const kit of kits) {
    const internos = dependenciasDoKit(kit, doConjunto, medidas);
    pendentesDe.set(kit.id, internos.length);
    for (const interno of internos) {
      const lista = dependentes.get(interno) ?? [];
      lista.push(kit.id);
      dependentes.set(interno, lista);
    }
  }

  const ordem: KitLido[] = [];
  const prontos = kits.filter((k) => pendentesDe.get(k.id) === 0).map((k) => k.id);
  const posicao = new Map(kits.map((k, i) => [k.id, i]));
  while (prontos.length > 0) {
    const id = prontos.shift()!;
    ordem.push(porId.get(id)!);
    const liberados: string[] = [];
    for (const dep of dependentes.get(id) ?? []) {
      const resta = pendentesDe.get(dep)! - 1;
      pendentesDe.set(dep, resta);
      if (resta === 0) liberados.push(dep);
    }
    if (liberados.length > 0) {
      prontos.push(...liberados);
      prontos.sort((a, b) => posicao.get(a)! - posicao.get(b)!);
    }
  }
  const feitos = new Set(ordem.map((k) => k.id));
  return { ordem, bloqueados: kits.filter((k) => !feitos.has(k.id)) };
}

/** Why a kit got no write at all. */
export const RECUSA = {
  /**
   * A component id is absent from the medidas map — never loaded. Computing
   * anyway would hand it the 0.3/0.25 kg fallback and write a plausible wrong
   * weight. Unreachable when the loader works; the backstop if it does not.
   */
  componentesNaoCarregados: 'componentes-nao-carregados',
} as const satisfies Record<string, string>;

export type PlanoKit =
  | {
      acao: 'recusar';
      motivo: (typeof RECUSA)[keyof typeof RECUSA];
      ids: string[];
    }
  | {
      acao: 'calcular';
      derivado: DimensoesKit;
      /** Only the fields that differ; never a `null`. Empty = already correct. */
      patch: Partial<Record<CampoDimensoesKit, number>>;
      /** Components whose produto does not exist (read returned nothing). */
      componentesInexistentes: string[];
      /** No component resolved a full box, so the three axes are not written. */
      semCaixa: boolean;
    };

/**
 * Plan one kit against the medidas map.
 *
 * `memo` is keyed by `chaveComposicao`, exactly as the trigger keys its page:
 * ADR 0014 measured ~2 000 kits sharing the same two components, so the run
 * computes each distinct composition once. That is only sound because no
 * value the derivation reads changes once a kit using it has been planned —
 * {@link ordenarKits} guarantees it for the one case where they do (a kit of
 * the set gets its new values before any kit reading them — as a component or
 * as a component's parent — is planned).
 */
export function planejarKit(
  kit: KitLido,
  medidas: Readonly<Record<string, ProdutoMedidas | null>>,
  memo: Map<string, DimensoesKit>,
): PlanoKit {
  if (!componentesCobertos(kit.componentes, medidas)) {
    return {
      acao: 'recusar',
      motivo: RECUSA.componentesNaoCarregados,
      ids: Object.keys(kit.componentes).filter((id) => !(id in medidas)),
    };
  }
  const chave = chaveComposicao(kit.componentes);
  let derivado = memo.get(chave);
  if (derivado === undefined) {
    derivado = dimensoesDoKit(kit.componentes, medidas);
    memo.set(chave, derivado);
  }
  return {
    acao: 'calcular',
    derivado,
    patch: patchDimensoes(kit.valores, derivado),
    componentesInexistentes: Object.keys(kit.componentes).filter((id) => medidas[id] === null),
    semCaixa: derivado.alturaCm === null,
  };
}

/**
 * What the kit will hold once its patch lands — what a kit listing it as a
 * component must read. A field the patch leaves out keeps its stored value,
 * which is what the document will still say.
 */
export function medidasAposPatch(
  kit: KitLido,
  patch: Partial<Record<CampoDimensoesKit, number>>,
): ProdutoMedidas {
  return { ...kit.medidas, ...patch };
}

/**
 * The component ids the loader must read: every component of every kit that
 * is not itself in the kit set (those are served from the walk, and must be —
 * a re-read would return their STALE stored values, not the planned ones).
 */
export function idsDeComponentesALer(kits: readonly KitLido[]): string[] {
  const doConjunto = new Set(kits.map((k) => k.id));
  const ids = new Set<string>();
  for (const kit of kits) {
    for (const id of Object.keys(kit.componentes)) if (!doConjunto.has(id)) ids.add(id);
  }
  return [...ids];
}

/**
 * Plan every kit, in {@link ordenarKits} order, against one medidas map.
 *
 * `medidas` must already hold every kit of `ordem` (their stored values) plus
 * both read waves for the rest. It is copied, then each planned kit's
 * {@link medidasAposPatch} is written into the copy, so a kit listing it reads
 * the value it is about to hold. Dry-run and apply plan identically.
 */
export function planejarTodos(
  ordem: readonly KitLido[],
  medidas: Readonly<Record<string, ProdutoMedidas | null>>,
): Array<{ kit: KitLido; plano: PlanoKit }> {
  const mapa: Record<string, ProdutoMedidas | null> = { ...medidas };
  const memo = new Map<string, DimensoesKit>();
  return ordem.map((kit) => {
    const plano = planejarKit(kit, mapa, memo);
    if (plano.acao === 'calcular') mapa[kit.id] = medidasAposPatch(kit, plano.patch);
    return { kit, plano };
  });
}

/** One `out/` log record, ready for `ChangeSink.change` / `ChangeSink.skip`. */
export type LinhaLog =
  | { kind: 'change'; field: string; from: unknown; to: unknown }
  | { kind: 'skip'; field: string; value: unknown; reason: string };

/** The `change` rows for a patch that landed — one per field, in field order. */
export function linhasDeMudanca(
  kit: KitLido,
  patch: Partial<Record<CampoDimensoesKit, number>>,
): LinhaLog[] {
  return CAMPOS_DIMENSOES_KIT.filter((campo) => campo in patch).map((campo) => ({
    kind: 'change',
    field: campo,
    from: kit.valores[campo],
    to: patch[campo],
  }));
}

export const AVISO = {
  inexistente:
    'componente-inexistente: o produto não existe; o peso usa o fallback 0,3/0,25 kg do legado, ' +
    'igual ao gatilho, e o componente não entra na caixa',
  semCaixa:
    'sem-caixa-derivavel: nenhum componente (nem o pai) tem as três medidas; alturaCm, ' +
    'larguraCm e profundidadeCm não são gravadas — um humano mede o kit',
  semComponentes:
    'kit-sem-componentes: ehKit sem componentesKit; nada a derivar e o frete usa 1 kg por unidade',
  invalido: 'componentesKit-invalido: forma não lida pelo schema; kit não calculado',
  bloqueado:
    'kit-aninhado-em-ciclo: o kit faz parte de (ou depende de) um ciclo de kits; não calculado',
  naoCarregados: 'componentes-nao-carregados: componente nunca lido; kit não calculado',
} as const satisfies Record<string, string>;

/**
 * The reviewable rows for a planned kit — logged on EVERY run, whether or not
 * the kit was written, because they describe the data, not the write. The
 * staging idempotence check counts `change` rows; these are `skip`s.
 */
export function linhasDeAviso(kit: KitLido, plano: PlanoKit): LinhaLog[] {
  if (plano.acao === 'recusar') {
    return [
      { kind: 'skip', field: 'componentesKit', value: plano.ids, reason: AVISO.naoCarregados },
    ];
  }
  const linhas: LinhaLog[] = [];
  if (plano.componentesInexistentes.length > 0) {
    linhas.push({
      kind: 'skip',
      field: 'componentesKit',
      value: plano.componentesInexistentes,
      reason: AVISO.inexistente,
    });
  }
  if (plano.semCaixa) {
    linhas.push({
      kind: 'skip',
      field: 'alturaCm,larguraCm,profundidadeCm',
      value: Object.keys(kit.componentes),
      reason: AVISO.semCaixa,
    });
  }
  return linhas;
}

/** The skip row for a kit that sits on (or behind) a cycle. */
export function linhaDeBloqueio(kit: KitLido): LinhaLog {
  return {
    kind: 'skip',
    field: 'componentesKit',
    value: Object.keys(kit.componentes),
    reason: AVISO.bloqueado,
  };
}

/** What happened to one guarded write. */
export const VEREDITO = {
  gravado: 'landed',
  /** `lastUpdateTime` failed: another writer won; a re-run re-reads it. */
  alteradoDesdeLeitura: 'changed-since-read',
  /** The kit was deleted after the walk read it. */
  apagado: 'deleted',
} as const satisfies Record<string, string>;

export type Veredito = (typeof VEREDITO)[keyof typeof VEREDITO];

/** The rows for one write's verdict: field changes when it landed, one skip otherwise. */
export function linhasDoVeredito(
  kit: KitLido,
  patch: Partial<Record<CampoDimensoesKit, number>>,
  veredito: Veredito,
): LinhaLog[] {
  if (veredito === VEREDITO.gravado) return linhasDeMudanca(kit, patch);
  return [{ kind: 'skip', field: '*', value: patch, reason: veredito }];
}

'use client';

/**
 * The save decision for the filial's Simples Nacional panel — pure, so the part
 * that can be wrong is the part vitest can reach. The Firestore half is
 * `simplesConfigPort.ts`.
 *
 * Modelled on `saveNfeConfig`, including its central idea: **there is no force
 * flag.** Re-applying after a conflict passes the version the operator just
 * reviewed as the new `baseline`, and the comparison still runs — so a third
 * writer landing meanwhile raises the modal again instead of being overwritten.
 */
import {
  ANEXO_SIMPLES,
  C_ATIV_SN,
  RECUSA_IBS_CBS_SIMPLES_LABELS,
  competenciaDe,
  resolverIbsCbsSimples,
  type AnexoSimplesWire,
  type CAtivSN,
  type RecusaIbsCbsSimples,
  type SimplesNacionalConfig,
} from '@delfrance/schemas';

/**
 * The fields this panel writes. Everything else on the document belongs to the
 * monthly runner, and a UI write would clobber a figure the operator cannot see
 * — `rbt12`, `aliquotaEfetiva`, `faixa`, the counters.
 */
export const PAINEL_SIMPLES_KEYS = [
  'anexo',
  'aliquotaDeclarada',
  'competenciaAliquotaDeclarada',
  'recalculoAutomatico',
  'enviarIbsCbsNaNfe',
  'cAtivSN',
] as const;

export type PainelSimplesKey = (typeof PAINEL_SIMPLES_KEYS)[number];

/**
 * Thrown when the config changed remotely on a field this save also writes.
 * Carries the remote doc so the UI can show the diff and offer an override that
 * re-baselines on the version just reviewed.
 */
export class SimplesConfigConflictError extends Error {
  constructor(
    readonly current: SimplesNacionalConfig,
    readonly fields: PainelSimplesKey[],
  ) {
    super(
      'A configuração do Simples Nacional foi alterada por outra pessoa desde que você a abriu.',
    );
    this.name = 'SimplesConfigConflictError';
  }
}

/**
 * Thrown when the panel believed it was CREATING the document and someone else
 * created it first. A create is not a merge: proceeding would silently discard
 * whatever they configured.
 */
export class SimplesConfigJaExisteError extends Error {
  constructor(readonly current: SimplesNacionalConfig) {
    super(
      'Outra pessoa configurou o Simples Nacional desta filial enquanto esta tela estava aberta.',
    );
    this.name = 'SimplesConfigJaExisteError';
  }
}

/**
 * Thrown when the document this save would produce makes the emission refuse
 * every sale of the filial. The panel blocks that on screen; this is the case it
 * cannot see, two people editing different fields that are valid only together
 * (one clears the rate, the other turns the switch on).
 */
export class SimplesConfigRecusadaError extends Error {
  constructor(readonly motivos: readonly RecusaIbsCbsSimples[]) {
    super(
      'Não foi salvo: com o envio do IBS/CBS ligado, nenhuma venda desta filial seria emitida — ' +
        motivos.map((m) => RECUSA_IBS_CBS_SIMPLES_LABELS[m]).join('; ') +
        '.',
    );
    this.name = 'SimplesConfigRecusadaError';
  }
}

export interface SimplesConfigSavePort {
  /**
   * Re-read the config doc and apply `nextFor` atomically. `nextFor` receives
   * the CURRENT doc (null when absent) and `nfeconfig`'s
   * `emitirReformaTributaria`, read in the same transaction, and returns the full
   * document to store; throwing aborts the transaction.
   */
  update(
    nextFor: (
      current: SimplesNacionalConfig | null,
      emitirReformaTributaria: boolean,
    ) => SimplesNacionalConfig,
  ): Promise<void>;
  /** Millisecond clock — `ultimaModificacao` is ms on this document. */
  now(): number;
}

export interface SaveSimplesConfigArgs {
  /** Local edits. `null` means "the operator did not touch this". */
  anexo: AnexoSimplesWire | null;
  /**
   * ⚠️ **Three-valued, unlike its neighbours**: `undefined` is "not touched",
   * and `null` is "the operator CLEARED it".
   *
   * The other two cannot be cleared — `anexo` renders with
   * `allowDeselect={false}` and the switch is a boolean — so `null` is free to
   * mean untouched there. Here it is not: `DecimalInput` emits `null` for an
   * empty field, so folding the two together made "the accountant withdrew the
   * figure" unrepresentable. The document models it (`.nullable()`), and once a
   * rate had been typed the only way off it was another rate (#1546 review).
   */
  aliquotaDeclarada: number | null | undefined;
  recalculoAutomatico: boolean | null;
  /** The month of `aliquotaDeclarada`. Clearable too: absent = untouched, `null` = cleared. */
  competenciaAliquotaDeclarada?: string | null;
  /** The NT 2026.005 pair. Neither can be cleared; absent = untouched. */
  enviarIbsCbsNaNfe?: boolean;
  cAtivSN?: CAtivSN;
  /**
   * The doc the panel rendered from — the concurrency baseline. `null` means
   * the panel rendered the "not configured yet" state and is CREATING.
   */
  baseline: SimplesNacionalConfig | null;
}

/** Panel-owned fields whose stored value differs from the baseline. */
function mudouRemotamente(
  baseline: SimplesNacionalConfig,
  current: SimplesNacionalConfig,
): PainelSimplesKey[] {
  return PAINEL_SIMPLES_KEYS.filter((k) => baseline[k] !== current[k]);
}

/**
 * The document a first-time configuration creates.
 *
 * ⚠️ Every runner-owned field starts `null` / `[]`, never a guess. An invented
 * `aliquotaEfetiva` would be published to emission as though it had been
 * apurada, and a wrong rate that LOOKS apurada is worse than an absent one.
 */
function documentoInicial(args: SaveSimplesConfigArgs, agora: number): SimplesNacionalConfig {
  return {
    anexo: args.anexo ?? ANEXO_SIMPLES.comercio,
    aliquotaDeclarada: args.aliquotaDeclarada ?? null,
    competenciaAliquotaDeclarada: args.competenciaAliquotaDeclarada ?? null,
    recalculoAutomatico: args.recalculoAutomatico ?? false,
    enviarIbsCbsNaNfe: args.enviarIbsCbsNaNfe ?? false,
    cAtivSN: args.cAtivSN ?? C_ATIV_SN.mercadoriaAnexoI,
    rbt12: null,
    aliquotaEfetiva: null,
    faixa: null,
    competencia: null,
    estadoApuracao: null,
    calculadoEm: null,
    notasIlegiveis: null,
    notasNeutras: null,
    filiaisConsolidadas: [],
    ultimaModificacao: agora,
  };
}

/**
 * Persist the panel's edits, or refuse and say why.
 *
 * ⚠️ The patch touches ONLY panel-owned keys. The runner's fields are carried
 * through from the transaction-fresh document, never from the baseline the
 * panel rendered — an apuração that landed while the form sat open must survive
 * the save, not be rolled back to what the screen happened to show.
 *
 * ⚠️ The NF-e switch, the rate, the anexo and the Reforma Tributária switch are
 * valid only in combination, so the RESULT is judged here, with the emission's
 * own rule, on what the transaction read. The panel's check ran on the document
 * it rendered. Turning the switch off is always possible.
 */
export async function saveSimplesConfig(
  port: SimplesConfigSavePort,
  args: SaveSimplesConfigArgs,
): Promise<void> {
  const { baseline } = args;

  // What this save actually writes. An untouched field is not written, so it
  // cannot lose a race it never entered — nor raise a conflict.
  const edicoes: Partial<Pick<SimplesNacionalConfig, PainelSimplesKey>> = {
    ...(args.anexo !== null ? { anexo: args.anexo } : {}),
    // ⚠️ `!== undefined`, not `!== null`: a CLEARED field is an edit to write.
    ...(args.aliquotaDeclarada !== undefined ? { aliquotaDeclarada: args.aliquotaDeclarada } : {}),
    ...(args.competenciaAliquotaDeclarada !== undefined
      ? { competenciaAliquotaDeclarada: args.competenciaAliquotaDeclarada }
      : {}),
    ...(args.recalculoAutomatico !== null ? { recalculoAutomatico: args.recalculoAutomatico } : {}),
    ...(args.enviarIbsCbsNaNfe !== undefined ? { enviarIbsCbsNaNfe: args.enviarIbsCbsNaNfe } : {}),
    ...(args.cAtivSN !== undefined ? { cAtivSN: args.cAtivSN } : {}),
  };

  const proximo = (current: SimplesNacionalConfig | null, agora: number): SimplesNacionalConfig => {
    if (baseline === null) {
      // The panel rendered "not configured". Someone creating it first is not a
      // merge conflict — it is a different document than the one being made.
      if (current !== null) throw new SimplesConfigJaExisteError(current);
      return documentoInicial(args, agora);
    }

    if (current === null) {
      // Deleted under us. Re-creating from a stale baseline would resurrect a
      // document nobody asked for, so treat it as the create path instead.
      return documentoInicial(args, agora);
    }

    const colidiram = mudouRemotamente(baseline, current).filter((k) => k in edicoes);
    if (colidiram.length > 0) throw new SimplesConfigConflictError(current, colidiram);

    return {
      // ⚠️ Spread the TX-FRESH document, not the baseline: the runner may have
      // published an apuração while this form was open, and those fields must
      // survive untouched.
      ...current,
      ...edicoes,
      ultimaModificacao: agora,
    };
  };

  await port.update((current, emitirReformaTributaria) => {
    const agora = port.now();
    const next = proximo(current, agora);
    const r = resolverIbsCbsSimples({
      config: next,
      emitirReformaTributaria,
      ano: Number(competenciaDe(agora).slice(0, 4)),
    });
    if (r.tipo === 'recusado') throw new SimplesConfigRecusadaError(r.motivos);
    return next;
  });
}

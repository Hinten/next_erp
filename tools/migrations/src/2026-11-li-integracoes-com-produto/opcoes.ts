import { type MigrationArgs, parseArgs } from '../runner';

/**
 * The census's own flag, and which runs pay for read 4. Pure: it runs BEFORE any credential or
 * handle exists, and the body only asks it a question. Runbook:
 * `tools/migrations/li-integracoes-com-produto.README.md`.
 *
 * ## Why read 4 is optional
 *
 * Read 4 is three unfiltered reads of each Loja Integrada produto's OWN `produtoMercadoLivre`,
 * `variacaoMercadoLivre` and `prodshopee` docs. It feeds the report-only `ml-*` / `shopee-*`
 * cross-check classes and nothing else: the gate, the `li-ausente` plan and every `li-*` row are
 * decided from reads 1 to 3. How Enterprise plans those per-parent reads is not measured (the
 * runbook's rehearsal measures it), and its bad case scans the whole collection group per produto.
 * The window runs this census four times; the cross-check needs reading once.
 *
 * - `--apply` never reads it: the dry run right before it has just reported those classes, and
 *   the apply writes Loja Integrada contas only.
 * - `--sem-outros-canais` skips it on a dry run or `--report-only`: the pre-flight count, the
 *   verification dry run after the apply, or any run once the Mercado Livre and Shopee censuses
 *   have run (their own gates cover those classes).
 */

/** The flag that skips read 4 on a dry run or `--report-only`. */
export const FLAG_SEM_OUTROS_CANAIS = '--sem-outros-canais';

export interface ArgsDoCenso {
  /** The shared contract's parse of what remains (`--project`, `--apply`, …). */
  readonly args: MigrationArgs;
  readonly semOutrosCanais: boolean;
  /** The arguments handed on to the runner: everything but {@link FLAG_SEM_OUTROS_CANAIS}. */
  readonly resto: readonly string[];
}

/**
 * Take {@link FLAG_SEM_OUTROS_CANAIS} out, and parse the rest with the shared `parseArgs`, so
 * `--project` stays required and an unknown flag (`--sem-outros-canais=1` among them) is refused
 * here, before anything runs.
 */
export function parseArgsDoCenso(argv: readonly string[]): ArgsDoCenso {
  const resto: string[] = [];
  let semOutrosCanais = false;
  for (const arg of argv) {
    if (arg === FLAG_SEM_OUTROS_CANAIS) semOutrosCanais = true;
    else resto.push(arg);
  }
  return { args: parseArgs(resto), semOutrosCanais, resto };
}

/** Why read 4 was not paid for. */
export type MotivoSemOutrosCanais = 'apply' | 'sem-outros-canais';

export type LeituraDeOutrosCanais =
  | { readonly ler: true }
  | { readonly ler: false; readonly motivo: MotivoSemOutrosCanais };

/**
 * Does this run pay for read 4? Never under `--apply`; otherwise unless opted out. `--apply` wins
 * the motive when both are given, since it would skip the read on its own.
 */
export function leituraDeOutrosCanais(modo: {
  readonly apply: boolean;
  readonly semOutrosCanais: boolean;
}): LeituraDeOutrosCanais {
  if (modo.apply) return { ler: false, motivo: 'apply' };
  if (modo.semOutrosCanais) return { ler: false, motivo: 'sem-outros-canais' };
  return { ler: true };
}

/**
 * The line a run that skipped read 4 prints in place of the `ml-*` / `shopee-*` counts, so their
 * absence from the table is never read as zero.
 */
export function linhaDeOutrosCanaisPulados(motivo: MotivoSemOutrosCanais): string {
  const porque =
    motivo === 'apply'
      ? '--apply não lê os outros canais (o dry-run anterior já relatou as classes)'
      : `${FLAG_SEM_OUTROS_CANAIS}`;
  return `OUTROS-CANAIS ml/shopee: NAO-AVALIADO (${porque}). As classes ml-* e shopee-* não foram lidas; o GATE li não depende delas.`;
}

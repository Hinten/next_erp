import { type MigrationArgs, parseArgs } from '../runner';

/**
 * The census's own flag, and which runs pay for read 4. Pure: it runs BEFORE any credential or
 * handle exists, and the body only asks it a question. Runbook:
 * `tools/migrations/shopee-integracoes-com-produto.README.md`.
 *
 * ## Why read 4 is optional
 *
 * Read 4 is one `paiId == <root>` query per root produto holding a live Shopee listing: its
 * children, masked to `integracoesComProduto`. It feeds the report-only `shopee-filho-sem-conta`
 * class and nothing else: the gate, the `shopee-ausente` plan and every other row are decided from
 * reads 1 to 3. The window runs this census several times; the class needs reading once.
 *
 * - `--apply` never reads it: the dry run right before it has just reported the class, and the
 *   apply never touches a child.
 * - `--sem-filhos` skips it on a dry run or `--report-only`: the pre-flight count and the
 *   verification dry run after the apply.
 */

/** The flag that skips read 4 on a dry run or `--report-only`. */
export const FLAG_SEM_FILHOS = '--sem-filhos';

export interface ArgsDoCenso {
  /** The shared contract's parse of what remains (`--project`, `--apply`, …). */
  readonly args: MigrationArgs;
  readonly semFilhos: boolean;
  /** The arguments handed on to the runner: everything but {@link FLAG_SEM_FILHOS}. */
  readonly resto: readonly string[];
}

/**
 * Take {@link FLAG_SEM_FILHOS} out, and parse the rest with the shared `parseArgs`, so `--project`
 * stays required and an unknown flag (`--sem-filhos=1` among them) is refused here, before
 * anything runs.
 */
export function parseArgsDoCenso(argv: readonly string[]): ArgsDoCenso {
  const resto: string[] = [];
  let semFilhos = false;
  for (const arg of argv) {
    if (arg === FLAG_SEM_FILHOS) semFilhos = true;
    else resto.push(arg);
  }
  return { args: parseArgs(resto), semFilhos, resto };
}

/** Why read 4 was not paid for. */
export type MotivoSemFilhos = 'apply' | 'sem-filhos';

export type LeituraDeFilhos =
  | { readonly ler: true }
  | { readonly ler: false; readonly motivo: MotivoSemFilhos };

/**
 * Does this run pay for read 4? Never under `--apply`; otherwise unless opted out. `--apply` wins
 * the motive when both are given, since it would skip the read on its own.
 */
export function leituraDeFilhos(modo: {
  readonly apply: boolean;
  readonly semFilhos: boolean;
}): LeituraDeFilhos {
  if (modo.apply) return { ler: false, motivo: 'apply' };
  if (modo.semFilhos) return { ler: false, motivo: 'sem-filhos' };
  return { ler: true };
}

/**
 * The line a run that skipped read 4 prints in place of the `shopee-filho-sem-conta` count, so its
 * absence from the table is never read as zero.
 */
export function linhaDeFilhosPulados(motivo: MotivoSemFilhos): string {
  const porque =
    motivo === 'apply'
      ? '--apply não lê os filhos (o dry-run anterior já relatou a classe)'
      : FLAG_SEM_FILHOS;
  return `FILHOS: NAO-AVALIADO (${porque}). A classe shopee-filho-sem-conta não foi lida; o GATE shopee não depende dela.`;
}

import { cmunDocId } from '@delfrance/schemas';

/**
 * The import's read-only pre-flight over the TARGET's `CMUN`.
 *
 * The import is idempotent only against rows keyed by `cmunDocId` — its own and
 * the ViaCEP write-back's. The legacy seeder (`.old/lib/clientes/etc.dart`)
 * used Firestore AUTO-ids, so a target holding the legacy corpus (production
 * after the cutover, a project restored from a raw export) would get an exact
 * second copy of every faixa under the 8-digit id: lookups still answer the same
 * `cMun`, but the table permanently holds overlapping faixas — against the
 * resolver's disjoint-faixa assumption, and fatal to a later `validateDump`.
 *
 * Pure: `import.ts` walks the target and feeds the docs here.
 */
export interface DocAlvo {
  readonly id: string;
  /** Raw `cepInicial` as stored — anything, the walk does not trust it. */
  readonly cepInicial: unknown;
}

/**
 * Target docs whose id is NOT `cmunDocId(cepInicial)` — rows the import's
 * deterministic ids cannot land on, so `set` would duplicate rather than
 * overwrite them.
 *
 * The comparison is exact string equality against the zero-padded 8-digit id,
 * with no fold: `'01310100'` (cepInicial 1310100) is ours; `'1310100'` (the same
 * CEP unpadded) is foreign; a STRING `cepInicial` (`'01310100'`) is foreign even
 * when the id matches, because the import never writes one and `cmunDocId` is
 * defined over integers only.
 */
export function idsEstrangeiros(docs: readonly DocAlvo[]): DocAlvo[] {
  return docs.filter(
    (doc) =>
      typeof doc.cepInicial !== 'number' ||
      !Number.isInteger(doc.cepInicial) ||
      cmunDocId(doc.cepInicial) !== doc.id,
  );
}

/**
 * Whether `--apply` must refuse. Deletion is deliberately NOT offered: on
 * production the auto-id rows ARE the legacy corpus.
 */
export function recusarApply(
  estrangeiros: number,
  options: { readonly apply: boolean; readonly allowForeignIds: boolean },
): boolean {
  return options.apply && estrangeiros > 0 && !options.allowForeignIds;
}

/** Count + a bounded sample, for the pre-flight log and the refusal message. */
export function formatIdsEstrangeiros(estrangeiros: readonly DocAlvo[], amostra = 10): string {
  const linhas = estrangeiros
    .slice(0, amostra)
    .map(
      (doc) =>
        `  ${doc.id}  (cepInicial=${
          doc.cepInicial === undefined ? 'ausente' : JSON.stringify(doc.cepInicial)
        })`,
    );
  const resto = estrangeiros.length - linhas.length;
  return (
    `${estrangeiros.length} doc(s) em CMUN com id diferente de cmunDocId(cepInicial):\n` +
    linhas.join('\n') +
    (resto > 0 ? `\n  … e mais ${resto}.` : '')
  );
}

export class IdsEstrangeirosError extends Error {
  readonly total: number;

  constructor(projectId: string, estrangeiros: readonly DocAlvo[]) {
    super(
      `Recusando --apply em "${projectId}": ${formatIdsEstrangeiros(estrangeiros)}\n` +
        'O import gravaria uma SEGUNDA cópia dessas faixas sob o id de 8 dígitos ' +
        '(o seeder legado usava auto-ids). Confirme o projeto; se a duplicação for ' +
        'intencional, reexecute com --allow-foreign-ids.',
    );
    this.name = 'IdsEstrangeirosError';
    this.total = estrangeiros.length;
  }
}

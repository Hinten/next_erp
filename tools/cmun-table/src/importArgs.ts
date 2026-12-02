/**
 * The import's own flags. `parseArgs` (shared with the migrations) rejects
 * unknown flags, so these are pulled out of `argv` before the rest is handed
 * over.
 */
export const IN_FLAG = '--in';

/**
 * Lets `--apply` write over a target whose `CMUN` holds rows not keyed by
 * `cmunDocId` (`src/foreignIds.ts`). Boolean, no `=value` form: a
 * `--allow-foreign-ids=…` spelling is left in `rest`, where `parseArgs` rejects
 * it as unknown rather than guessing what it meant.
 */
export const ALLOW_FOREIGN_IDS_FLAG = '--allow-foreign-ids';

export interface ImportArgs {
  readonly input: string | null;
  readonly allowForeignIds: boolean;
  readonly rest: string[];
}

export function extractImportArgs(argv: readonly string[]): ImportArgs {
  const rest: string[] = [];
  let input: string | null = null;
  let allowForeignIds = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === IN_FLAG) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--'))
        throw new Error(`${IN_FLAG} requires a value.`);
      input = value;
      i += 1;
    } else if (arg.startsWith(`${IN_FLAG}=`)) {
      input = arg.slice(IN_FLAG.length + 1);
    } else if (arg === ALLOW_FOREIGN_IDS_FLAG) {
      allowForeignIds = true;
    } else {
      rest.push(arg);
    }
  }
  return { input, allowForeignIds, rest };
}

import type { CmunDumpRow } from './validate';

/**
 * Doc → JSONL-line mapping of the `CMUN` dump, kept pure so the dump stays I/O.
 *
 * The collection holds TWO shapes of the state column, and both survive the
 * cutover (root `CLAUDE.md` rule 8 — the legacy corpus arrives as it is):
 *
 *  - legacy `TabelaoCmun` rows (`.old/packages/clientes/lib/src/models.dart:1135`)
 *    store it as **`uf`** — the whole imported corpus;
 *  - every row THIS repo writes stores it as **`estado`** (`cmunSchema`): this
 *    tool's own import, and the NF-e resolver's ViaCEP write-back
 *    (`registrarFaixa` in `@delfrance/data/admin`). Nothing renames `uf` →
 *    `estado`, so a post-cutover production holds both, and a staging seeded by
 *    the import holds only `estado`.
 *
 * The JSONL key stays `uf`, so the file format — and `validateDump`'s contract —
 * is unchanged, and a legacy row maps byte-for-byte as it always did. Reading
 * only `uf` used to write every `estado` row with NO state at all: the dump
 * reported success over a lossy copy, and the loss surfaced only at import time
 * as `uf desconhecida undefined`.
 *
 * `origem` rides along when the row has one, so a dump → import round trip keeps
 * a ViaCEP-learned single-CEP faixa labelled `viacep` instead of relabelling it
 * as an authoritative `tabelao` row. Legacy rows carry none, so their lines are
 * unchanged.
 */
export interface CmunDumpLinha extends CmunDumpRow {
  readonly docId: string;
}

export interface LinhaMapeada {
  readonly linha: CmunDumpLinha;
  /**
   * Why this line could NOT represent the row's state faithfully, or `null`.
   * The dump refuses to write the file when any line has one: this dump is the
   * durable copy of the dataset, and a copy that silently drops a column is the
   * defect this module exists to remove.
   */
  readonly problema: string | null;
}

/**
 * The fold the two state columns are compared under: uppercase only, exactly
 * what `validateDump` applies to `uf` before validating it. `'sp'` ≡ `'SP'`;
 * `'SP'` and `'SC'` stay distinct; no trimming.
 */
function dobraUf(value: string): string {
  return value.toUpperCase();
}

function descrever(value: unknown): string {
  return value === undefined ? 'ausente' : JSON.stringify(value);
}

export function linhaDoDump(docId: string, data: Readonly<Record<string, unknown>>): LinhaMapeada {
  const legado = typeof data.uf === 'string' ? data.uf : null;
  const atual = typeof data.estado === 'string' ? data.estado : null;

  let uf: unknown;
  let problema: string | null = null;
  if (legado !== null && atual !== null) {
    // Both present: the legacy column wins the line (byte-identical to the old
    // mapping), but a disagreement means one of them is about to be dropped.
    uf = legado;
    if (dobraUf(legado) !== dobraUf(atual)) {
      problema = `${docId}: uf ${JSON.stringify(legado)} ≠ estado ${JSON.stringify(atual)}`;
    }
  } else if (legado !== null) {
    uf = legado;
  } else if (atual !== null) {
    uf = atual;
    if (data.uf !== undefined) {
      // A PRESENT but non-string `uf` (35, null, an object) would be replaced by
      // `estado` on the line and drop out of the backup unseen. The old mapping
      // carried it raw (and the import then failed on it), so refuse rather than
      // silently launder it. An ABSENT `uf` is the normal shape of every row this
      // repo writes (`cmunSchema` has no `uf`), so it is not a problem.
      problema = `${docId}: uf não textual ${descrever(data.uf)} ao lado de estado ${JSON.stringify(atual)}`;
    }
  } else {
    // Neither is a string: keep the raw `uf` (faithful), and refuse the file.
    uf = data.uf;
    problema = `${docId}: sem UF (uf=${descrever(data.uf)}, estado=${descrever(data.estado)})`;
  }

  const origem = data.origem;
  const linha: CmunDumpLinha = {
    docId,
    cepInicial: data.cepInicial,
    cepFinal: data.cepFinal,
    cMun: data.cMun,
    nomeMunicipio: data.nomeMunicipio,
    uf,
    // Only when present, so a legacy row's line stays byte-identical. An
    // unknown value is carried RAW — `validateDump` rejects it at import.
    ...(origem === undefined || origem === null ? {} : { origem }),
  };
  return { linha, problema };
}

/**
 * The next command the dump prints. `--in` is spelled out when the file went
 * somewhere other than the default `data/`, because the import's no-argument
 * path (`newestDump`) scans only that directory — it would miss the new file, or
 * silently pick an OLDER default dump.
 *
 * ⚠️ `run import`, never bare `import`: `import` is a pnpm BUILT-IN (it
 * generates `pnpm-lock.yaml` from an npm/yarn lockfile), and pnpm resolves
 * built-ins before package scripts, so `pnpm --filter … import` never reaches
 * this package's `import` script. `dump` is not a built-in, but the import line
 * is the one this prints. No ` -- ` before the flags (`pnpm-run-args.test.js`).
 *
 * The path is wrapped in plain double quotes, not `JSON.stringify`, which would
 * double every backslash of a Windows path.
 */
export function proximoPasso(outPath: string, outExplicito: boolean): string {
  const base = 'pnpm --filter @delfrance/cmun-table run import --project <id-do-alvo>';
  const entrada = outExplicito ? ` --in "${outPath}"` : '';
  return `${base}${entrada}   # dry-run; acrescente --apply para gravar`;
}

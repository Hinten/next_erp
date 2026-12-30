import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Cap V8's young generation in a deployed functions codebase.
 *
 * WHY. V8 sizes its heap once, at process start, from the memory it thinks the
 * machine has. When it sees about 2 GiB it lets the space for short-lived objects
 * grow to 64 MiB, and every page a job touches there stays resident. On a 256 MiB
 * function that is a quarter of the limit, for garbage.
 *
 * Measured on 2026-12-29, after the Mercado Livre price job ran out of memory: its
 * bundle, locally on Linux, 550 tasks against fake services. Resident memory at the
 * end: 197 MiB when V8 sees 256 MiB, 269 MiB when it sees 2 GiB, and 206 MiB when it
 * sees 2 GiB with `--max-semi-space-size=4`. The live heap after a forced GC stays
 * near 52 MiB in all three, so nothing leaks.
 *
 * ⚠️ That V8 sees about 2 GiB in production is INFERRED from the matching curve
 * (gVisor reports at least 2 GiB of total memory), not read from a deployed function.
 *
 * WHY HERE, as `NODE_OPTIONS`. The flag only works when the process starts with it.
 * `v8.setFlagsFromString('--max-semi-space-size=…')` from our own code is accepted and
 * changes nothing, because the heap already exists. `--max-old-space-size` does not
 * help either: it bounds the other generation. firebase-tools applies the artifact's
 * `.env` to every function of the codebase, so this line reaches the process start.
 */

/** A `NODE_OPTIONS` assignment that dotenv would read; a commented one is not. */
const NODE_OPTIONS_RE = /^\s*(?:export\s+)?NODE_OPTIONS\s*=/m;

/**
 * Add `NODE_OPTIONS=<value>` to the env files `copyDeployEnv` put in the artifact.
 * Call it AFTER that copy.
 *
 * ⚠️ It never CREATES a file. firebase-tools carries a function's live variables over
 * only when the deploy has no dotenv file for that project
 * (`inferDetailsFromExisting`), so a file holding just our line would drop every
 * variable set outside the repo, feature flags included. For the same reason, with
 * only `.env.<project-id>` files present, each of them gets the line and no `.env`
 * appears: it would count for every OTHER project too.
 *
 * An operator value always wins: a file that already sets `NODE_OPTIONS` is left
 * alone, and firebase-tools layers `.env.<project-id>` over `.env`.
 *
 * @param {string} deployDir  e.g. <root>/.deploy/mercado-livre-functions
 * @param {string} value      e.g. `--max-semi-space-size=4`
 * @returns {string[]} the files that got the line; empty when none did.
 */
export function addRuntimeNodeOptions(deployDir, value) {
  const files = existsSync(join(deployDir, '.env'))
    ? ['.env']
    : readdirSync(deployDir)
        .filter((name) => name.startsWith('.env.'))
        .sort();

  return files.filter((name) => {
    const file = join(deployDir, name);
    const current = readFileSync(file, 'utf8');
    if (NODE_OPTIONS_RE.test(current)) return false;

    // Without this, a file that does not end in a newline would glue our line onto
    // the operator's last value.
    const separator = current === '' || current.endsWith('\n') ? '' : '\n';
    writeFileSync(file, `${current}${separator}NODE_OPTIONS=${value}\n`);
    return true;
  });
}

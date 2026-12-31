// Shared pieces for the guards that EXECUTE a lane's gate: they cut the
// `Verdict` step out of a workflow and run its real script under bash, with
// synthetic job results and a stubbed `gh`.
//
// ## Why this module exists
//
// `ci-nfe-sefaz-probe.test.js` was the first guard to run a gate instead of
// reading it, and carried these three functions itself. `e2e-shard-gates.test.js`
// needs the same cut, and two parsers of one YAML shape are two answers to "what
// does the gate read" — the defect `workflow-scan.js` was written to end.
//
// ⚠️ Like `workflow-scan.js`, every function here expects LF-normalised source.

import { existsSync } from 'node:fs';

/**
 * A bash that can run a gate, or `null`. On Linux (CI) that is plain `bash`; on
 * Windows it must be Git Bash — `bash` on a Windows PATH can be the WSL
 * launcher, which cannot see the temp paths a harness writes.
 */
export function findBash() {
  if (process.platform !== 'win32') return 'bash';
  return (
    [
      process.env.GATE_TEST_BASH,
      'C:/Program Files/Git/bin/bash.exe',
      'C:/Program Files/Git/usr/bin/bash.exe',
    ].find((p) => p && existsSync(p)) ?? null
  );
}

/**
 * The Verdict step's `env:` block: `stat` holds the literal values (a `|` block
 * scalar such as `JOBS` included, dedented), `dynamic` the keys whose value is a
 * `${{ … }}` expression — the inputs a harness has to supply.
 */
export function gateEnv(gateBody) {
  const lines = gateBody.split('\n');
  const at = lines.findIndex((l) => /^\s+env:\s*$/.test(l));
  const indent = lines
    .slice(at + 1)
    .find((l) => /^\s+[A-Z_]+:/.test(l))
    ?.match(/^\s*/)[0];
  const stat = {};
  const dynamic = new Set();
  let heredocKey = null;
  let heredoc = [];
  for (const line of lines.slice(at + 1)) {
    if (heredocKey) {
      if (line.trim() === '' || line.match(/^\s*/)[0].length > indent.length) {
        heredoc.push(line);
        continue;
      }
      const deeper = Math.min(
        ...heredoc.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length),
      );
      stat[heredocKey] =
        heredoc
          .map((l) => l.slice(deeper))
          .join('\n')
          .trim() + '\n';
      heredocKey = null;
    }
    if (/^\s+run:/.test(line)) break;
    if (!line.startsWith(indent) || /^\s*#/.test(line) || !line.trim()) continue;
    // Digits are part of a key: the shard gates read `RESULT_SHARD_1`.
    const m = line.match(/^\s+([A-Z][A-Z0-9_]*):\s*(.*)$/);
    if (!m) continue;
    if (m[2] === '|') {
      heredocKey = m[1];
      heredoc = [];
    } else if (m[2].includes('${{')) dynamic.add(m[1]);
    else stat[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return { stat, dynamic };
}

/** The Verdict step's `run: |` script, dedented. */
export function gateScript(gateBody) {
  const lines = gateBody.split('\n');
  const at = lines.findIndex((l) => /^\s+run:\s*\|\s*$/.test(l));
  const body = lines.slice(at + 1);
  const indent = body.find((l) => l.trim()).match(/^\s*/)[0].length;
  const out = [];
  for (const line of body) {
    if (line.trim() && line.match(/^\s*/)[0].length < indent) break;
    out.push(line.slice(indent));
  }
  return out.join('\n');
}

import type { z } from 'zod';
import type { DomainSchema } from '@delfrance/schemas';
import { resolvePermissions, type ClaimCheck } from './claims-map';
import { clausesForSchema } from './constraints';
import type { ReadGuard } from './readGuards';
import type { WriteGuard } from './writeGuards';

/**
 * Assembles the ruleset body: the `p()` claim helper, whitelisted field
 * validators, one flat match block per DomainSchema, hand-written extra
 * blocks, and one collection-group read block per subcollection leaf.
 *
 * Everything is sorted (validators by name, blocks by path, group blocks by
 * leaf) so output is deterministic — the committed firestore.rules diff and
 * the snapshot test are the review artifacts for any schema change.
 */
export interface ExtraMatchBlock {
  path: string;
  body: ReadonlyArray<string>;
}

const SEGMENT_LITERAL = /^[A-Za-z0-9_-]+$/;
const SEGMENT_PLACEHOLDER = /^\{[A-Za-z][A-Za-z0-9]*\}$/;

export function emitRules(
  domains: ReadonlyArray<DomainSchema<z.ZodTypeAny>>,
  extraBlocks: ReadonlyArray<ExtraMatchBlock>,
  validatorWhitelist: ReadonlySet<string>,
  writeGuards: ReadonlyMap<string, WriteGuard> = new Map(),
  readGuards: ReadonlyMap<string, ReadGuard> = new Map(),
): string {
  validatePaths(domains);

  const validators = new Map<string, string[]>(); // name -> clause exprs
  const flatBlocks: string[][] = [];
  const groupReads = new Map<string, ClaimCheck[]>(); // leaf -> read checks (union)
  const topLevel = new Set<string>(); // single-segment collection names

  // Extra blocks are hand-written top-level collections (e.g. grupoEconomico);
  // count their first segment so a leaf can never silently collide with them.
  for (const extra of extraBlocks) topLevel.add(extra.path.split('/')[0]!);

  const known = new Set(domains.map((d) => d.meta.collectionPath));
  for (const path of writeGuards.keys()) {
    if (!known.has(path)) {
      throw new Error(`write guard for '${path}' names no registered collection`);
    }
  }
  for (const [path, readGuard] of readGuards) {
    if (!known.has(path)) {
      throw new Error(`read guard for '${path}' names no registered collection`);
    }
    // Rules are not filters: a list condition is judged for the query, never
    // applied per document, so one that depends on `resource` narrows nothing.
    if (RESOURCE_WORD.test(readGuard.list)) {
      throw new Error(
        `${path}: a read guard's list condition must not read 'resource' — ` +
          `it has to be decidable from the request alone.`,
      );
    }
    // …and it must not reach `resource` through a helper either: the guard's
    // functions take the stored document as a PARAMETER (only `get` passes it).
    if (readGuard.functions.some((line) => !isComment(line) && RESOURCE_WORD.test(line))) {
      throw new Error(
        `${path}: a read guard's functions must take the document as a parameter, ` +
          `not read the 'resource' global — the list condition could reach it through them.`,
      );
    }
    // Firestore ORs every matching `allow`, so a second block on the same
    // documents can only widen the read the guard narrows.
    for (const extra of extraBlocks) {
      if (extraBlockReaches(extra.path, path)) {
        throw new Error(
          `extra block '${extra.path}' reaches the read-guarded collection '${path}' — ` +
            `its allows would be ORed with the guard. Put the condition in the read guard.`,
        );
      }
    }
  }

  for (const domain of [...domains].sort(byPath)) {
    const { collectionPath } = domain.meta;
    const perms = resolvePermissions(domain.meta);
    const serverOwned = domain.meta.serverOwned ?? false;

    if (serverOwned && validatorWhitelist.has(collectionPath)) {
      throw new Error(
        `${collectionPath}: serverOwned collections cannot be validator-whitelisted — ` +
          `Admin SDK writes bypass rules entirely, so a field validator would never run.`,
      );
    }
    const guard = writeGuards.get(collectionPath) ?? null;
    if (serverOwned && guard) {
      throw new Error(
        `${collectionPath}: serverOwned collections cannot carry a write guard — ` +
          `every client write is already denied, so the guard would never run.`,
      );
    }
    if (serverOwned && (domain.meta.serverOwnedFields?.length ?? 0) > 0) {
      throw new Error(
        `${collectionPath}: serverOwned is exclusive with serverOwnedFields — the whole ` +
          `collection is already client-write-denied, a per-field guard is meaningless.`,
      );
    }

    let validatorName: string | null = null;
    if (!serverOwned && validatorWhitelist.has(collectionPath)) {
      validatorName = `v_${collectionPath
        .split('/')
        .filter((s) => !s.startsWith('{'))
        .join('_')}`;
      const clauses = clausesForSchema(domain.schema);
      if (clauses.length === 0) {
        throw new Error(`${collectionPath}: whitelisted for validation but emitted no clauses`);
      }
      validators.set(
        validatorName,
        clauses.map((cl) => cl.expr),
      );
    }

    const readGuard = readGuards.get(collectionPath) ?? null;
    flatBlocks.push(
      matchBlock(
        collectionPath,
        perms,
        validatorName,
        domain.meta.serverOwnedFields ?? [],
        serverOwned,
        guard,
        readGuard,
      ),
    );

    if (collectionPath.includes('/') && !domain.meta.noCollectionGroupRead) {
      // Firestore ORs every matching `allow`: the `{path=**}/<leaf>` block below
      // carries the bare read permission, so it would grant every read the
      // guard narrows.
      if (readGuard) {
        throw new Error(
          `${collectionPath}: a read-guarded subcollection cannot emit a collection-group ` +
            `read — set noCollectionGroupRead on its metadata.`,
        );
      }
      const leaf = collectionPath.split('/').at(-1)!;
      // Distinct collections may share a subcollection leaf name — the
      // legacy-aligned `produtos/{id}/imposto` + `categorias/{id}/imposto`
      // both end in `imposto`. A `{path=**}/<leaf>` group block cannot tell
      // the parents apart, so its read check is the UNION of every owning
      // collection's read claim: holding ANY of them group-reads ALL docs
      // under that leaf name. Deliberate, read-only widening (writes only
      // exist on the flat per-parent blocks above); claims are deduped here
      // and sorted at emission for deterministic output.
      const checks = groupReads.get(leaf) ?? [];
      if (!checks.some((c) => c.claim === perms.read.claim && c.k === perms.read.k)) {
        checks.push(perms.read);
      }
      groupReads.set(leaf, checks);
    } else if (!collectionPath.includes('/')) {
      topLevel.add(collectionPath);
    }
  }

  // rules_version '2' recursive wildcards match an empty prefix, so a
  // `match /{path=**}/<leaf>/{docId}` group-read block ALSO matches a top-level
  // collection literally named <leaf> — granting it the leaf's read bit. Today
  // no leaf collides; make that structural so a future colliding top-level
  // collection fails generation instead of silently widening reads on deploy.
  for (const leaf of groupReads.keys()) {
    if (topLevel.has(leaf)) {
      throw new Error(
        `collection-group leaf '${leaf}' collides with a top-level collection of the same name; ` +
          `the recursive '{path=**}/${leaf}' read block would also grant reads on /${leaf}/{docId}. ` +
          `Rename one of them before this can be deployed.`,
      );
    }
  }

  const lines: string[] = [];
  lines.push("rules_version = '2';");
  lines.push('service cloud.firestore {');
  lines.push('  match /databases/{database}/documents {');
  lines.push('    // Claim bit test without bitwise operators (rules CEL has none):');
  lines.push('    // d_* claims are small ints, k is 1 (read), 2 (write) or 4 (delete).');
  lines.push('    function p(d, k) {');
  lines.push('      return request.auth != null && (request.auth.token.get(d, 0) / k) % 2 == 1;');
  lines.push('    }');
  lines.push('');
  lines.push('    // Break-glass super user: the dedicated `su` claim short-circuits the');
  lines.push('    // permission + tenancy checks below (field validators still apply). Minted');
  lines.push('    // server-side only for usuario.isSuperUser accounts — never self-grantable.');
  lines.push('    function isSuperUser() {');
  lines.push("      return request.auth != null && request.auth.token.get('su', false) == true;");
  lines.push('    }');

  for (const name of [...validators.keys()].sort()) {
    const clauses = validators.get(name)!;
    lines.push('');
    lines.push(`    // d = incoming document, c = touched keys (keys() on create,`);
    lines.push(`    // diff().affectedKeys() on update — legacy docs stay updatable).`);
    lines.push(`    function ${name}(d, c) {`);
    lines.push(`      return ${clauses.join('\n        && ')};`);
    lines.push('    }');
  }

  for (const path of [...writeGuards.keys()].sort()) {
    lines.push('');
    for (const fnLine of writeGuards.get(path)!.functions) {
      lines.push(fnLine ? `    ${fnLine}` : '');
    }
  }

  for (const path of [...readGuards.keys()].sort()) {
    lines.push('');
    for (const fnLine of readGuards.get(path)!.functions) {
      lines.push(fnLine ? `    ${fnLine}` : '');
    }
  }

  for (const block of flatBlocks) {
    lines.push('');
    lines.push(...block);
  }

  for (const extra of [...extraBlocks].sort((a, b) => a.path.localeCompare(b.path))) {
    lines.push('');
    lines.push(`    match /${extra.path} {`);
    for (const bodyLine of extra.body) lines.push(`      ${bodyLine}`);
    lines.push('    }');
  }

  if (groupReads.size > 0) {
    lines.push('');
    lines.push('    // Collection-group reads (client groupQuery / collectionGroup).');
    lines.push('    // A leaf shared by several collections carries the UNION of their');
    lines.push('    // read claims (see the dedupe note in emitRules).');
    for (const leaf of [...groupReads.keys()].sort()) {
      const checks = [...groupReads.get(leaf)!].sort(
        (a, b) => a.claim.localeCompare(b.claim) || a.k - b.k,
      );
      const ors = checks.map((c) => `p('${c.claim}', ${c.k})`).join(' || ');
      lines.push(`    match /{path=**}/${leaf}/{docId} {`);
      lines.push(`      allow read: if isSuperUser() || ${ors};`);
      lines.push('    }');
    }
  }

  lines.push('  }');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function matchBlock(
  collectionPath: string,
  perms: { read: ClaimCheck; write: ClaimCheck; delete: ClaimCheck | null },
  validatorName: string | null,
  serverOwnedFields: ReadonlyArray<string>,
  serverOwned: boolean,
  guard: WriteGuard | null,
  readGuard: ReadGuard | null,
): string[] {
  const lines: string[] = [];
  const r = `p('${perms.read.claim}', ${perms.read.k})`;
  lines.push(`    match /${collectionPath}/{docId} {`);
  if (readGuard) {
    // A read guard NARROWS the read permission, inside the su branch (a super
    // user reads everything) — see `readGuards.ts`. get and list are split
    // because only get may look at the stored document.
    lines.push(`      allow get: if isSuperUser() || (${r} && ${operand(readGuard.get)});`);
    lines.push(`      allow list: if isSuperUser() || (${r} && ${operand(readGuard.list)});`);
  } else {
    lines.push(`      allow read: if isSuperUser() || ${r};`);
  }

  if (serverOwned) {
    // Written EXCLUSIVELY by the Admin SDK (a trigger, never a client) — no
    // su bypass, unlike the per-field serverOwnedFields guard below.
    lines.push('      // Server-owned collection — Admin SDK only, no su bypass.');
    lines.push('      allow create, update, delete: if false;');
    lines.push('    }');
    return lines;
  }

  // Super user bypasses the write-permission check; the field validator (when
  // present) is ANDed OUTSIDE the bypass, so even a super user writes valid data.
  const w = `(isSuperUser() || p('${perms.write.claim}', ${perms.write.k}))`;

  // Server-owned fields (meta.serverOwnedFields): clients may CREATE them only
  // as null (the client parse fills `.default(null)`) and may never touch them
  // on UPDATE — only the Admin SDK (rules-bypassing) writes real values. Like
  // the validators, ANDed OUTSIDE the su bypass.
  const owned = [...serverOwnedFields].sort();
  const ownedList = owned.map((f) => `'${f}'`).join(', ');
  const createGuard = owned
    .map(
      (f) =>
        `(!request.resource.data.keys().hasAny(['${f}']) || request.resource.data.get('${f}', null) == null)`,
    )
    .join(' && ');
  const updateGuard =
    owned.length > 0
      ? `!request.resource.data.diff(resource.data).affectedKeys().hasAny([${ownedList}])`
      : '';

  // Every extra condition is ANDed after the permission check, outside the su
  // bypass: validator, then the server-owned-field guard, then the write guard.
  const createConds = [w];
  const updateConds = [w];
  if (validatorName) {
    createConds.push(`${validatorName}(request.resource.data, request.resource.data.keys())`);
    updateConds.push(
      `${validatorName}(request.resource.data, request.resource.data.diff(resource.data).affectedKeys())`,
    );
  }
  if (owned.length > 0) {
    createConds.push(createGuard);
    updateConds.push(updateGuard);
  }
  if (guard) {
    createConds.push(guard.create);
    updateConds.push(guard.update);
  }

  if (createConds.length > 1) {
    lines.push(`      allow create: if ${createConds.join(' && ')};`);
    lines.push(`      allow update: if ${updateConds.join(' && ')};`);
  } else {
    lines.push(
      `      allow create, update: if isSuperUser() || p('${perms.write.claim}', ${perms.write.k});`,
    );
  }
  if (perms.delete === null) {
    // Explicit rather than relying on implicit default-deny: this is a domain
    // policy, and the generated diff must make the missing `su` bypass visible.
    lines.push('      // Client delete disabled by collection metadata — no su bypass.');
    lines.push('      allow delete: if false;');
  } else {
    lines.push(
      `      allow delete: if isSuperUser() || p('${perms.delete.claim}', ${perms.delete.k});`,
    );
  }
  lines.push('    }');
  return lines;
}

const isPlaceholder = (segment: string): boolean => segment.startsWith('{');
const isRecursive = (segment: string): boolean => segment.endsWith('=**}');

/**
 * Whether a hand-written block at `extraPath` matches the documents of
 * `collectionPath` BY NAME: the same segments (a name against the same name, a
 * wildcard against a wildcard) down to the document, or a recursive wildcard
 * that takes over on the way there.
 *
 * ⚠️ A block that puts a single-segment wildcard where the collection has a
 * name — the e2e namespace block, `{nsColl}/{document=**}` — is NOT judged
 * here: whether it matches depends on its own condition, which this function
 * cannot read. `generate.test.ts` and the emulator suite pin that case.
 */
function extraBlockReaches(extraPath: string, collectionPath: string): boolean {
  const extra = extraPath.split('/');
  const guarded = [...collectionPath.split('/'), '{docId}'];
  for (let i = 0; i < extra.length; i += 1) {
    const segment = extra[i]!;
    if (isRecursive(segment)) return true;
    const target = guarded[i];
    // Deeper than the documents: a subcollection of them, another collection.
    if (target === undefined) return false;
    if (isPlaceholder(segment) !== isPlaceholder(target)) return false;
    if (!isPlaceholder(segment) && segment !== target) return false;
  }
  return extra.length === guarded.length;
}

const RESOURCE_WORD = /\bresource\b/;
const isComment = (line: string): boolean => line.trimStart().startsWith('//');
/** One call with no nested parentheses, optionally negated: `p('d_x', 1)`. */
const SINGLE_CALL = /^!?[A-Za-z_][A-Za-z0-9_.]*\([^()]*\)$/;

/**
 * `expr` as an operand of `&&`: parenthesized unless it is a single call, so a
 * guard condition written as `a || b` cannot regroup the rule it is ANDed into.
 */
export function operand(expr: string): string {
  return SINGLE_CALL.test(expr) ? expr : `(${expr})`;
}

function validatePaths(domains: ReadonlyArray<DomainSchema<z.ZodTypeAny>>): void {
  const seen = new Set<string>();
  for (const { meta } of domains) {
    const path = meta.collectionPath;
    if (seen.has(path)) throw new Error(`duplicate collectionPath: ${path}`);
    seen.add(path);
    for (const segment of path.split('/')) {
      if (segment === '{docId}') {
        throw new Error(`${path}: '{docId}' is reserved for the generated document wildcard`);
      }
      if (!SEGMENT_LITERAL.test(segment) && !SEGMENT_PLACEHOLDER.test(segment)) {
        throw new Error(`${path}: segment '${segment}' is not a literal or {placeholder}`);
      }
    }
  }
}

function byPath(a: DomainSchema<z.ZodTypeAny>, b: DomainSchema<z.ZodTypeAny>): number {
  return a.meta.collectionPath.localeCompare(b.meta.collectionPath);
}

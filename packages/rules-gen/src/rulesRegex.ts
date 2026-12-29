/**
 * A JavaScript regex SOURCE, as the pattern of a rules `matches()` call.
 *
 * A rule that prints a pattern from a TypeScript constant is only the same test
 * when both engines read the source the same way. Rules use RE2 and JavaScript
 * uses its own engine, and they differ in more places than they agree on by
 * accident (`\d`, `\s`, `\b`, lookaround, named groups, an empty class). So a
 * source reaches a ruleset through this ONE function, which accepts a small
 * subset both engines read identically and throws on anything else. It converts
 * nothing: every accepted source is emitted as written.
 *
 * What it requires:
 *
 * - `^` first and `$` last, and neither anywhere else (`^` also opens a negated
 *   class). `$` means "end of the string" in both engines (neither is in
 *   multi-line mode).
 * - No `|` outside a group. A rules `matches()` tests the WHOLE string;
 *   JavaScript's `test()` searches, and the two anchors make it a whole-string
 *   test only while they bind the entire pattern. `^a|b$` is `(^a)|(b$)` in
 *   JavaScript — "starts with a, or ends with b" — and "exactly a, or exactly b"
 *   in a rule. Written as `^(a|b)$` both engines agree.
 * - Only literal letters, digits, `_`, `-`, `/`, `,` and the operators
 *   `. * + ? ( ) [ ] { } |`. No backslash, so no escape class either engine
 *   could read its own way; no quote, so the pattern cannot end the rules string
 *   it is printed in.
 * - No `(?` group syntax, no empty class, no `[` inside a class (RE2 reads
 *   `[[:name:]]` as a named class), no brace that is not a repetition, and
 *   repetition counts within RE2's limit of {@link MAX_REPEAT}.
 * - `.` and a negated class only directly under `*` or `+`. Both stand for "any
 *   character", which JavaScript (no `u` flag) counts in UTF-16 code units and
 *   RE2 in code points: one character outside the Basic Multilingual Plane is
 *   two to the first and one to the second, so `^.$` and `^[^/]{2}$` disagree
 *   on it, in either direction. "Any number of them" is the same set of strings
 *   in both.
 *
 * ⚠️ The one difference left: line terminators under `.`. JavaScript's stops at
 * `\n`, `\r`, U+2028 and U+2029; RE2's stops at `\n` only. A value holding one
 * of the other three can match in a rule and not in JavaScript — never the
 * reverse. A caller that needs the two to agree on such a value must not use
 * `.`.
 *
 * The engine facts above are run on the emulator, next to JavaScript, by
 * `test/rules-regex.rules.test.ts`.
 */
export const MAX_REPEAT = 1000;

const ALLOWED = /^[A-Za-z0-9_\-/,.*+?()[\]{}|^$]+$/;
/** `{n}`, `{n,}` or `{n,m}`. */
const REPEAT = /\{(\d+)(?:,(\d*))?\}/g;

export function rulesPatternFromJs(source: string): string {
  const refuse = (why: string): never => {
    throw new Error(`regex source ${JSON.stringify(source)} cannot be printed in a rule: ${why}`);
  };

  if (source.length < 2 || !source.startsWith('^') || !source.endsWith('$')) {
    return refuse('it must start with ^ and end with $');
  }
  if (!ALLOWED.test(source)) {
    return refuse('it holds a character outside the subset RE2 and JavaScript read alike');
  }
  for (let i = 1; i < source.length; i += 1) {
    if (source[i] === '^' && source[i - 1] !== '[') return refuse('^ is only allowed first');
    if (source[i] === '$' && i !== source.length - 1) return refuse('$ is only allowed last');
  }
  if (source.includes('(?')) return refuse('group syntax (?…) is not portable');
  if (source.includes('[]') || source.includes('[^]')) return refuse('an empty class');
  // One pass over the structure: classes, group depth, and the two constructs
  // that stand for "any character".
  const unbounded = (i: number): boolean => source[i + 1] === '*' || source[i + 1] === '+';
  let inClass = false;
  let negatedClass = false;
  let depth = 0;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (inClass) {
      if (char === '[') return refuse('a [ inside a class');
      if (char === ']') {
        inClass = false;
        if (negatedClass && !unbounded(i)) {
          return refuse('a negated class is only allowed directly under * or +');
        }
      }
      continue;
    }
    if (char === '[') {
      inClass = true;
      negatedClass = source[i + 1] === '^';
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (char === '|' && depth <= 0) {
      return refuse('a | outside a group makes ^ and $ bind one alternative each');
    } else if (char === '.' && !unbounded(i)) {
      return refuse('. is only allowed directly under * or +');
    }
  }
  for (const [, min, max] of source.matchAll(REPEAT)) {
    if (Number(min) > MAX_REPEAT || Number(max ?? 0) > MAX_REPEAT) {
      return refuse(`a repetition count above ${String(MAX_REPEAT)}`);
    }
  }
  if (/[{}]/.test(source.replace(REPEAT, ''))) return refuse('a brace that is not a repetition');
  try {
    new RegExp(source);
  } catch (err) {
    if (err instanceof SyntaxError) return refuse(err.message);
    throw err;
  }
  return source;
}

/** `<valueExpr>.matches('<pattern>')`, with the pattern passed through {@link rulesPatternFromJs}. */
export function rulesMatches(valueExpr: string, source: string): string {
  return `${valueExpr}.matches('${rulesPatternFromJs(source)}')`;
}

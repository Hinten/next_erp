#!/usr/bin/env node
// PreToolUse/Bash+PowerShell hook: refuse destructive Git/GitHub operations
// regardless of where their flags appear.
//
// Native Codex rules remain useful for approval UX, but they match command
// prefixes. This hook is the order-independent backstop for force-pushes,
// history rewriting, destructive branch operations, direct mutation of
// `main` and `production`, PR merges, workflow dispatches, secret
// and variable changes, and writes made through `gh api`. The exceptions are
// answering and resolving a pull request review thread and, in a cloud
// session, opening a pull request.
//
// It guards against accidents and against the command shapes an agent types
// by habit. It is not a sandbox: the branch rulesets on GitHub are the control
// that holds for a command this file cannot read. So when the hook cannot tell
// which branch a command is on or which branch it pushes to, it lets the
// command through and the rulesets decide.

import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

// Shells that take a command line as an argument: how that line is read, and
// the flag that introduces it. `-File`, `-Topic` and the like are not it.
const POSIX_COMMAND_FLAG = /^-[a-z]*c$/;
const CMD_COMMAND_FLAG = /^\/[ck]$/i;
const POWERSHELL_COMMAND_FLAG = /^-c(?:o(?:m(?:m(?:a(?:nd?)?)?)?)?)?$/i;
const POWERSHELL_FILE_FLAG = /^-f(?:i(?:le?)?)?$/i;
// Shell options that take a value, which is therefore no script file:
// `bash -o pipefail`, `powershell -ExecutionPolicy Bypass` and its short forms.
const POSIX_SHELL_VALUE_FLAG = /^(?:[-+][A-Za-z]*[oO]|--rcfile|--init-file)$/;
const POWERSHELL_VALUE_FLAG = /^-(?:ex\w*|ep|w\w*|o\w*|inp\w*|if|config\w*|settings\w*)$/i;
// Commands whose arguments are what the next command of a pipe reads.
// The letters that stand for a line break, a carriage return and a tab after
// the escape character: a backslash inside `$'…'`, a `printf` format and
// `echo -e`, a backtick in PowerShell.
const SPACING_ESCAPES = new Map([
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
]);
const NESTED_SHELLS = new Map([
  ['bash', { dialect: 'posix', flag: POSIX_COMMAND_FLAG }],
  ['sh', { dialect: 'posix', flag: POSIX_COMMAND_FLAG }],
  ['zsh', { dialect: 'posix', flag: POSIX_COMMAND_FLAG }],
  ['cmd', { dialect: 'posix', flag: CMD_COMMAND_FLAG }],
  ['pwsh', { dialect: 'powershell', flag: POWERSHELL_COMMAND_FLAG }],
  ['powershell', { dialect: 'powershell', flag: POWERSHELL_COMMAND_FLAG }],
]);
// Shell keywords that stand in front of a command.
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
const XARGS_VALUE_FLAGS = [
  '-I',
  '-n',
  '-P',
  '-d',
  '-L',
  '-s',
  '-E',
  '-a',
  '--max-args',
  '--max-procs',
  '--max-lines',
  '--max-chars',
  '--delimiter',
  '--arg-file',
];
// Programs that run the command given after their own flags: the flags of
// theirs that take a value, and how many operands come before the command
// (the duration of `timeout`).
const WRAPPERS = new Map([
  ['command', { values: [], operands: 0 }],
  ['builtin', { values: [], operands: 0 }],
  ['exec', { values: ['-a'], operands: 0 }],
  ['nohup', { values: [], operands: 0 }],
  ['time', { values: [], operands: 0 }],
  ['nice', { values: ['-n', '--adjustment'], operands: 0 }],
  ['stdbuf', { values: ['-i', '-o', '-e'], operands: 0 }],
  ['winpty', { values: [], operands: 0 }],
  ['timeout', { values: ['-k', '--kill-after', '-s', '--signal'], operands: 1 }],
  ['env', { values: ['-C', '--chdir', '-S', '--split-string', '-u', '--unset'], operands: 0 }],
  ['sudo', { values: ['-C', '-g', '-h', '-p', '-R', '-T', '-u'], operands: 0 }],
  ['xargs', { values: XARGS_VALUE_FLAGS, operands: 0 }],
]);
// Words that introduce shell assignments (`export B=x`).
const ASSIGNMENT_WORDS = new Set(['export', 'local', 'readonly', 'declare', 'typeset']);
const DIRECTORY_CHANGES = new Set(['cd', 'chdir', 'set-location', 'sl']);
const DIRECTORY_PUSHES = new Set(['pushd', 'push-location']);
const DIRECTORY_POPS = new Set(['popd', 'pop-location']);
// Branches the task checkout must not switch to.
const PROTECTED_BRANCHES = new Set(['main', 'master']);
// Branches an agent must not push to or delete. A push to `production` starts
// the production deploy workflows, so it is write-protected here; it stays out
// of PROTECTED_BRANCHES because checking it out to read it is harmless. The
// release path is a pull request: `gh pr create --base production`.
const WRITE_PROTECTED_BRANCHES = new Set([...PROTECTED_BRANCHES, 'production']);
// `git push` long flags that consume the next token. Their values are dropped
// before anything else is read, so a value such as `--push-option --dry-run`
// is never mistaken for the flag it spells. `-o` is read by `pushWords`.
const PUSH_VALUE_FLAGS = new Set(['--push-option', '--repo', '--receive-pack', '--exec']);
const CHECKOUT_CREATE_FLAGS = new Set([
  '-b',
  '-B',
  '-c',
  '-C',
  '--create',
  '--force-create',
  '--orphan',
]);
const CHECKOUT_VALUE_FLAGS = new Set([...CHECKOUT_CREATE_FLAGS, '--conflict']);
// `git branch` flags whose value is not a flag: `--sort -refname`.
const BRANCH_VALUE_FLAGS = new Set(['--sort', '--format', '--color', '--column']);
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--config-env',
  '--exec-path',
  '--git-dir',
  '--namespace',
  '--super-prefix',
  '--work-tree',
]);
// The commands that print the checked-out branch. A refspec built from one of
// them, or from a variable set to one, names that branch.
const CURRENT_BRANCH_COMMAND =
  /^git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+(?:HEAD|@)|symbolic-ref\s+(?:(?:--quiet|-q)\s+)?--short\s+(?:(?:--quiet|-q)\s+)?HEAD)$/;
const CURRENT_BRANCH = Symbol('the checked-out branch');
// The target of a PowerShell assignment: `$x`, `$env:X`, `$o.p`, `[string]$x`,
// `$h["key"]` (which the tokenizer hands over as `$h[key]`).
const POWERSHELL_TYPE = String.raw`(?:\[[\w.,[\]]+\])?`;
const POWERSHELL_TARGET = String.raw`${POWERSHELL_TYPE}\$[\w:.{}]+(?:\[[^\]]*\])*`;
const POWERSHELL_ASSIGNED = new RegExp(`^${POWERSHELL_TARGET}$`);
const POWERSHELL_ASSIGNED_GLUED = new RegExp(`^${POWERSHELL_TARGET}[+-]?=(.*)$`);
// A plain PowerShell variable, with or without a type in front of it.
const POWERSHELL_VARIABLE = new RegExp(String.raw`^${POWERSHELL_TYPE}\$(\w+)$`);
const POWERSHELL_VARIABLE_GLUED = new RegExp(String.raw`^${POWERSHELL_TYPE}\$(\w+)=(.+)$`);
// How many readings of one command its loop variables may multiply into.
const MAX_READINGS = 64;
// An open `case` and an open `( … )` among the open loops of a command line.
const CASE = Symbol('an open case');
const SUBSHELL = Symbol('an open subshell');
const BLOCKS = new Set([CASE, SUBSHELL]);
// What a heredoc leaves in the command text once its body is taken out: a
// redirection no shell syntax spells, numbering the body.
const HEREDOC_MARK = '\u0001';
const HEREDOC_MARKED = new RegExp(`<${HEREDOC_MARK}(\\d+)${HEREDOC_MARK}`);
const GH_GLOBAL_VALUE_FLAGS = new Set(['-R', '--repo', '--hostname']);
// Value-taking flags of the refused `gh` commands, pooled. `--help` exempts a
// command only when it is a flag of its own, never when it is one of these
// flags' values.
const GH_VALUE_FLAGS = new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  '-b',
  '--body',
  '-F',
  '--body-file',
  '--field',
  '-f',
  '--raw-field',
  '--env-file',
  '-t',
  '--subject',
  '-A',
  '--author-email',
  '--match-head-commit',
  '-r',
  '--ref',
  '--repos',
  '-e',
  '--env',
  '-o',
  '--org',
  '-v',
  '--visibility',
  '-a',
  '--app',
]);
// `gh repo edit -h <url>` sets the homepage: there `-h` takes a value and only
// `--help` asks for help.
const GH_REPO_EDIT = 'repo edit';
const GH_REPO_EDIT_VALUE_FLAGS = new Set([
  ...GH_VALUE_FLAGS,
  '-h',
  '--homepage',
  '-d',
  '--description',
  '--add-topic',
  '--remove-topic',
  '--default-branch',
]);
const OWNER_ONLY_SETTING =
  'Agents must not change repository secrets or variables; ask the repository owner.';
const OWNER_ONLY_WORKFLOW_SWITCH =
  'Agents must not enable or disable workflows; ask the repository owner.';
const OWNER_ONLY_REPOSITORY =
  'Agents must not change repository settings or delete a repository; ask the repository owner.';
// `gh <group> <action>` pairs an agent never runs. `gh run rerun` is not one
// of them (repository owner's decision): agents re-run a flaky check once to
// classify it, and the command asks first because no allow entry covers it.
const GH_FORBIDDEN_COMMANDS = new Map([
  [
    'pr merge',
    'Agents must not merge pull requests; leave the final merge to the repository owner.',
  ],
  ['workflow run', 'Agents must not dispatch workflows; ask the repository owner to run it.'],
  ['workflow enable', OWNER_ONLY_WORKFLOW_SWITCH],
  ['workflow disable', OWNER_ONLY_WORKFLOW_SWITCH],
  ['secret set', OWNER_ONLY_SETTING],
  ['secret delete', OWNER_ONLY_SETTING],
  ['secret remove', OWNER_ONLY_SETTING],
  ['variable set', OWNER_ONLY_SETTING],
  ['variable delete', OWNER_ONLY_SETTING],
  ['variable remove', OWNER_ONLY_SETTING],
  [GH_REPO_EDIT, OWNER_ONLY_REPOSITORY],
  ['repo delete', OWNER_ONLY_REPOSITORY],
]);
// `gh api` flags that consume a value, by what the value means to this hook.
const GH_API_LONG_VALUE_FLAGS = new Map([
  ['--method', 'method'],
  ['--raw-field', 'field'],
  ['--field', 'field'],
  ['--input', 'input'],
  ['--header', 'other'],
  ['--jq', 'other'],
  ['--template', 'other'],
  ['--preview', 'other'],
  ['--cache', 'other'],
  ['--hostname', 'other'],
]);
const GH_API_SHORT_VALUE_FLAGS = new Map([
  ['X', 'method'],
  ['f', 'field'],
  ['F', 'field'],
  ['H', 'other'],
  ['q', 'other'],
  ['t', 'other'],
  ['p', 'other'],
]);

// ── Reading a command line ───────────────────────────────────────────────────

/**
 * Drop PowerShell here-strings: from a line ending in `@'` or `@"` to the line
 * that starts with the matching `'@` or `"@`. Whatever follows the closing
 * mark on that line is a command again and is kept. The opening mark stands
 * after a space, `=`, `(` or `,`, and outside a string and a comment: a
 * string that merely ends in `@` (`"ops@"`, `"ping @"`) opens nothing, so the
 * lines after it are still commands.
 */
function stripHereStrings(command) {
  let output = '';
  let quote = null;
  let wordStart = true;
  const orEnd = (found) => (found === -1 ? command.length : found);

  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    const next = command[index + 1];

    if (quote !== null) {
      // A doubled quote (`'it''s'`) closes the string and opens it again.
      output += character;
      if (character === '`' && quote === '"' && next !== undefined) output += command[++index];
      else if (character === quote) quote = null;
      continue;
    }
    if (wordStart && (character === '#' || (character === '<' && next === '#'))) {
      // A comment, to the end of its line or to `#>`: a quote in it opens nothing.
      const line = character === '#';
      const close = line ? command.indexOf('\n', index) : command.indexOf('#>', index + 2);
      const stop = orEnd(close) + (line || close === -1 ? 0 : 2);
      output += command.slice(index, stop);
      index = stop - 1;
      continue;
    }
    if (character === '`' && next !== undefined) {
      output += character + command[++index];
      wordStart = false;
      continue;
    }
    if (
      character === '@' &&
      (next === '"' || next === "'") &&
      (index === 0 || /[\s=(,]/.test(command[index - 1]))
    ) {
      const lineEnd = orEnd(command.indexOf('\n', index + 2));
      if (/^[ \t]*$/.test(command.slice(index + 2, lineEnd))) {
        const closing = `\n${next}@`;
        const end = command.indexOf(closing, lineEnd);
        output += "''";
        // With no closing mark the rest of the text is the body.
        index = end === -1 ? command.length : end + closing.length - 1;
        wordStart = false;
        continue;
      }
    }
    if (character === '"' || character === "'") quote = character;
    output += character;
    wordStart = /[\s;|&(){}]/.test(character);
  }
  return output;
}

// `<<`, an optional `-`, and the delimiter: quoted text or a bare word.
const HEREDOC_OPENER = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()'"]+))/;

/**
 * Take POSIX heredoc bodies out of the command text. A body is data, so a
 * commit message or a file that merely mentions a refused command must not
 * trip the hook; it is a script only when the command it feeds is a shell
 * reading standard input (`bash <<'EOF'`). Each body is therefore kept in
 * `heredocs`, as its lines, and its opener is replaced by a mark with the
 * body's number, for the caller that knows which command it belongs to.
 *
 * `<<` opens a heredoc only where the shell reads it as one: outside quotes
 * and comments, and outside arithmetic (`$(( 1 << n ))`). It does open one
 * inside a command substitution, quoted or not (`"$(cat <<'EOF' …)"`). The
 * delimiter is a bare word or any quoted text (`'END OF BODY'`); the body
 * ends at a line that is exactly the delimiter (after leading tabs for `<<-`),
 * and several heredocs opened on one line follow one another. `<<<` is a
 * here-string on one line and opens nothing. A substitution inside double
 * quotes is followed for `$( … )` only; one in backticks is read again when
 * its body is checked as a command line of its own.
 */
function stripHeredocs(command, heredocs) {
  let output = '';
  // Open contexts, innermost last: a quote character, `C` for `$'…'` (where a
  // backslash escapes the apostrophe), `(` for a command substitution or
  // group, `A` for arithmetic.
  const open = [];
  const pending = [];
  let wordStart = true;

  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    const next = command[index + 1];
    const top = open.at(-1);

    if (character === '\n') {
      output += character;
      wordStart = true;
      while (pending.length > 0 && index < command.length - 1) {
        const { delimiter, tabs, body } = pending.shift();
        for (let closed = false; !closed && index < command.length - 1; ) {
          const end = command.indexOf('\n', index + 1);
          const raw = command.slice(index + 1, end === -1 ? command.length : end);
          const line = tabs ? raw.replace(/^\t+/, '') : raw;
          index = end === -1 ? command.length - 1 : end;
          closed = line === delimiter;
          if (!closed) body.push(line);
        }
      }
      continue;
    }
    output += character;
    if (top === "'") {
      if (character === "'") open.pop();
      continue;
    }
    if (top === 'C') {
      if (character === '\\' && next !== undefined) output += command[++index];
      else if (character === "'") open.pop();
      continue;
    }
    if (character === '\\') {
      if (next !== undefined && next !== '\n') output += command[++index];
      wordStart = false;
      continue;
    }
    if (top === 'A') {
      if (character === '(') open.push('A');
      else if (character === ')') open.pop();
      continue;
    }
    if (character === '$' && next === '(') {
      const arithmetic = command[index + 2] === '(';
      open.push(...(arithmetic ? ['A', 'A'] : ['(']));
      output += arithmetic ? '((' : '(';
      index += arithmetic ? 2 : 1;
      wordStart = true;
      continue;
    }
    if (top === '"') {
      if (character === '"') open.pop();
      continue;
    }

    // Command text: the top level, or a substitution or group.
    if (character === '$' && next === "'") {
      open.push('C');
      output += command[++index];
      wordStart = false;
      continue;
    }
    if (character === '#' && wordStart) {
      const end = command.indexOf('\n', index);
      output += command.slice(index + 1, end === -1 ? command.length : end);
      index = (end === -1 ? command.length : end) - 1;
      continue;
    }
    // The third `<` of `<<<` is no delimiter, so a here-string matches nothing.
    const opener =
      character === '<' && next === '<' && command[index - 1] !== '<'
        ? command.slice(index).match(HEREDOC_OPENER)
        : null;
    const delimiter = opener?.[2] ?? opener?.[3] ?? opener?.[4]?.replaceAll('\\', '');
    if (delimiter) {
      const body = [];
      pending.push({ delimiter, tabs: opener[1] === '-', body });
      output += `${HEREDOC_MARK}${heredocs.push(body) - 1}${HEREDOC_MARK}`;
      index += opener[0].length - 1;
      wordStart = false;
      continue;
    }
    if (character === "'" || character === '"') open.push(character);
    else if (character === '(') open.push(...(next === '(' && wordStart ? ['A'] : ['(']));
    else if (character === ')' && top === '(') open.pop();
    wordStart = /[\s;|&()]/.test(character);
  }
  return output;
}

/**
 * Index of the `)` that closes a `$(` opened just before `from`. With `ansi`,
 * `$'…'` is read as POSIX shells read it: a backslash escapes the apostrophe.
 */
function closingParenthesis(command, from, ansi) {
  let depth = 1;
  let quote = null;
  let escapes = false;
  for (let index = from; index < command.length; index++) {
    const character = command[index];
    if (quote !== null) {
      if (character === '\\' && escapes) index++;
      else if (character === quote) quote = null;
    } else if (character === '\\') index++;
    else if (character === '"' || character === "'") {
      quote = character;
      escapes = character === '"' || (ansi && command[index - 1] === '$');
    } else if (character === '(') depth++;
    else if (character === ')' && --depth === 0) return index;
  }
  return command.length;
}

/** Index of the backtick that closes one opened just before `from`. */
function closingBacktick(command, from) {
  for (let index = from; index < command.length; index++) {
    if (command[index] === '\\') index++;
    else if (command[index] === '`') return index;
  }
  return command.length;
}

/**
 * Split a command line into entries: a string is one word with its quotes
 * removed, `{ separator }` ends a command, and `{ embedded }` is the body of a
 * `$( … )` or backtick substitution found inside a word, which the shell runs
 * as a command line of its own. The word keeps the substitution's own text.
 *
 * The two dialects differ where it matters for hiding or inventing a command:
 * POSIX escapes with a backslash (inside double quotes only before `"`, `\`,
 * `$` and a backtick; inside `$'…'` before any character, the apostrophe
 * included, and `\n` there is a line break) and substitutes with backticks;
 * PowerShell escapes with a backtick (`` `n `` is a line break), has
 * `<# … #>` comments, and opens a script block with `{`
 * wherever it stands, except in `${name}` and `@{…}`. In both, the escape
 * character before a line break continues the line, and a `#` that starts a
 * word starts a comment that runs to the end of the line. A doubled quote
 * inside a PowerShell string (`'it''s'`) reads as two strings side by side,
 * which is the same word.
 */
function tokenize(command, dialect) {
  const powershell = dialect === 'powershell';
  const escape = powershell ? '`' : '\\';
  const entries = [];
  let current = '';
  let started = false;
  let quote = null;
  let literalBraces = 0;

  const add = (text) => {
    current += text;
    started = true;
  };
  const push = () => {
    if (started) entries.push(current);
    current = '';
    started = false;
  };
  const separate = (separator) => {
    push();
    entries.push({ separator });
  };
  const substitute = (index, bodyStart, end) => {
    entries.push({ embedded: command.slice(bodyStart, end) });
    add(command.slice(index, end + 1));
    return end;
  };

  for (let index = 0; index < command.length; index++) {
    const character = command[index];
    const next = command[index + 1];

    if (character === escape && quote !== "'") {
      // Before a line break it continues the line; as the last character it
      // escapes nothing. Neither leaves a trace.
      if (next === '\n' || next === undefined) index++;
      else if (!powershell && quote === '"' && !'"\\$`'.includes(next)) add(character);
      else {
        // PowerShell writes a line break as `` `n ``: it stays inside the word.
        add((powershell && SPACING_ESCAPES.get(next)) || next);
        index++;
      }
      continue;
    }
    if (!powershell && character === '`' && quote !== "'") {
      index = substitute(index, index + 1, closingBacktick(command, index + 1));
      continue;
    }
    if (character === '$' && next === '(' && quote !== "'") {
      index = substitute(index, index + 2, closingParenthesis(command, index + 2, !powershell));
      continue;
    }

    if (quote !== null) {
      if (character === quote) quote = null;
      else add(character);
      continue;
    }

    if (!powershell && character === '$' && next === "'") {
      // `$'…'`: the string ends at the first apostrophe no backslash escapes.
      started = true;
      for (index += 2; index < command.length && command[index] !== "'"; index++) {
        const escaped = command[index] === '\\' && index + 1 < command.length;
        if (escaped) index++;
        current += (escaped && SPACING_ESCAPES.get(command[index])) || command[index];
      }
      continue;
    }

    if (!started && character === '#') {
      const end = command.indexOf('\n', index);
      index = (end === -1 ? command.length : end) - 1;
      continue;
    }
    if (powershell && !started && character === '<' && next === '#') {
      const end = command.indexOf('#>', index + 2);
      index = end === -1 ? command.length : end + 1;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      started = true;
      continue;
    }
    if (character === '\n') {
      separate('\n');
      continue;
    }
    if (/\s/.test(character)) {
      push();
      continue;
    }
    if (character === '&') {
      // `2>&1` and `&>file` are redirections; any other `&` ends a command.
      const previous = command[index - 1];
      if (previous === '>' || previous === '<' || next === '>') add(character);
      else separate(character);
      continue;
    }
    if (';|()'.includes(character)) {
      separate(character);
      continue;
    }
    if (powershell && (character === '{' || character === '}')) {
      const literal = character === '{' ? '$@'.includes(command[index - 1]) : literalBraces > 0;
      if (literal) {
        literalBraces += character === '{' ? 1 : -1;
        add(character);
      } else separate(character);
      continue;
    }
    add(character);
  }

  push();
  return entries;
}

/**
 * Group entries into commands. A lone `{` or `}` groups commands in a POSIX
 * shell and separates them. There `( … )` is a subshell, reported as
 * `{ subshell }` marks so the caller can give back the directory it started
 * in; PowerShell parentheses only group an expression. Each command carries
 * `after`, the separators that stand between it and the command before.
 */
function splitCommands(entries, powershell) {
  const commands = [];
  let current = null;
  let after = [];
  const begin = () => (current ??= { words: [], embedded: [], after });
  const flush = () => {
    if (current) {
      commands.push(current);
      after = [];
    }
    current = null;
  };

  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (entry === '{' || entry === '}') flush();
      else begin().words.push(entry);
    } else if (entry.embedded !== undefined) begin().embedded.push(entry.embedded);
    else {
      flush();
      after.push(entry.separator);
      if (!powershell && entry.separator === '(') commands.push({ subshell: 'open' });
      if (!powershell && entry.separator === ')') commands.push({ subshell: 'close' });
    }
  }
  flush();
  return commands;
}

function skipAssignments(tokens, index) {
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index++;
  return index;
}

/** `git`, whether it was typed as `git`, `git.exe` or a full path. */
function executableName(word) {
  return word
    .replaceAll('\\', '/')
    .split('/')
    .at(-1)
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat)$/, '');
}

/**
 * The words of a command from its executable on: environment assignments,
 * a PowerShell assignment (`$out = git push …`, `[string]$out = …`,
 * `$h["out"] = …`), shell keywords and wrappers such as `time`, `timeout 60`,
 * `env`, `sudo` and `xargs` are stepped over.
 */
function commandWords(tokens) {
  const words = [...tokens];
  let index = 0;
  for (;;) {
    index = skipAssignments(words, index);
    const word = words[index];
    if (word === undefined) break;

    if (POWERSHELL_ASSIGNED.test(word) && /^[+-]?=$/.test(words[index + 1] ?? '')) {
      index += 2;
      continue;
    }
    const assigned = word.match(POWERSHELL_ASSIGNED_GLUED);
    if (assigned) {
      if (assigned[1]) words[index] = assigned[1];
      else index++;
      continue;
    }

    const name = executableName(word);
    const wrapper = WRAPPERS.get(name);
    if (!wrapper && !KEYWORDS.has(name)) break;
    index++;
    if (!wrapper) continue;
    while (words[index]?.startsWith('-')) {
      const option = words[index++];
      if (wrapper.values.includes(option)) index++;
    }
    index += wrapper.operands;
  }
  return words.slice(index);
}

function skipOptions(tokens, index, valueFlags) {
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const option = tokens[index];
    index++;
    if (valueFlags.has(option)) index++;
  }
  return index;
}

function isHelp(args) {
  return args.includes('--help') || args.includes('-h');
}

/** Drop the token after each value-taking flag, so a value is never read as a flag or a refspec. */
function withoutFlagValues(args, valueFlags) {
  const kept = [];
  for (let index = 0; index < args.length; index++) {
    kept.push(args[index]);
    if (valueFlags.has(args[index])) index++;
  }
  return kept;
}

// A redirection, and one whose target is the next word (`> push.log`).
const REDIRECTION = /^(?:\d+|[*&])?(?:>>?|<)/;
const BARE_REDIRECTION = /^(?:\d+|[*&])?(?:>>?|<)$/;

/** Drop redirections (`2>&1`, `> push.log`, `2>$null`): they are not arguments. */
function withoutRedirections(args) {
  const kept = [];
  for (let index = 0; index < args.length; index++) {
    if (!REDIRECTION.test(args[index])) kept.push(args[index]);
    else if (BARE_REDIRECTION.test(args[index])) index++;
  }
  return kept;
}

// ── What the command line itself says about variables ────────────────────────

/** The command inside `$( … )` or backticks, when the text is exactly one substitution. */
function substitutedCommand(text) {
  const match = text.match(/^\$\(\s*([^]*?)\s*\)$/) ?? text.match(/^`\s*([^]*?)\s*`$/);
  return match ? match[1].replace(/\s+/g, ' ') : null;
}

/** True when a word still holds something the shell fills in at run time. */
function expands(word) {
  return /[$`]/.test(word);
}

/** True when a command asks Git for the checked-out branch, wherever it sends its errors. */
function asksForBranch(command) {
  const words = withoutRedirections(command.trim().split(/\s+/));
  return CURRENT_BRANCH_COMMAND.test(words.join(' '));
}

/**
 * Remember a variable this command line sets: `B=claude/x`, `export B=…`,
 * `$b = "claude/x"`, `[string]$b = …`. Only three kinds of value are kept,
 * because only they can be read from the text: a literal, the checked-out
 * branch (`B=$(git branch --show-current)`, `$b = git branch --show-current`)
 * and the names a loop goes through (`for b in main production`,
 * `foreach ($b in 'main', 'production')`), kept as a list. Any other value is
 * kept as the text it was written as, which still expands or holds several
 * words and so names no branch. Names are folded to lower case, as PowerShell
 * reads them.
 *
 * PowerShell may give the value in parentheses, which the tokenizer hands
 * over as the next command: `$b = (git branch --show-current).Trim()`,
 * `foreach ($b in @('main'))`. The function returned, if any, takes that
 * command's words as the value.
 */
function recordAssignments(tokens, variables) {
  // `do for b in …`, `then B=…`: the keyword in front changes nothing.
  const first = tokens.findIndex((word) => !KEYWORDS.has(word));
  const words = first === -1 ? [] : tokens.slice(first);
  const remember = (name, value) => {
    const text = value.join(' ');
    // PowerShell assigns a command's output with no `$( )` around it.
    const command = substitutedCommand(text) ?? (value.length > 1 ? text : '');
    variables.set(name.toLowerCase(), asksForBranch(command) ? CURRENT_BRANCH : text);
  };
  // A loop that runs no turn leaves its variable as it was, so what the
  // variable held before can stay as one more reading. A value an assignment
  // gave it always stays: the loop may stand where it never runs (inside a
  // condition, another loop, a pipe). The names of an earlier loop stay
  // unless this one has a literal name, which gives it a turn. A list with no
  // names has none, a name the shell still expands may come out empty, and
  // PowerShell's quotes are gone by here, so a word there may be a command
  // with no output. `assigned` counts the values that came from an assignment.
  const loop = (name, values, unquoted = false) => {
    const key = name.toLowerCase();
    const before = variables.get(key);
    const listed = Array.isArray(before);
    const runs = !unquoted && values.some((value) => !expands(value));
    const single = before === undefined ? [] : [before];
    const assigned = listed ? before.slice(0, before.assigned) : single;
    const looped = listed && !runs ? before.slice(before.assigned) : [];
    const names = [...assigned, ...looped, ...values];
    if (names.length > 0) variables.set(key, Object.assign(names, { assigned: assigned.length }));
  };
  const listed = (value) => value.flatMap((word) => word.split(',')).filter(Boolean);

  const assignments = ASSIGNMENT_WORDS.has(words[0]) ? words.slice(1) : words;
  if (assignments.length > 0 && skipAssignments(assignments, 0) === assignments.length) {
    for (const word of assignments) {
      remember(word.slice(0, word.indexOf('=')), [word.slice(word.indexOf('=') + 1)]);
    }
    return null;
  }
  if (words[0] === 'for' && words[2] === 'in' && /^[A-Za-z_]\w*$/.test(words[1])) {
    loop(words[1], words.slice(3));
    return null;
  }
  // PowerShell: `$name = value …`, `$name=value …` and `$name in value, …`
  const glued = words[0]?.match(POWERSHELL_VARIABLE_GLUED);
  if (glued) {
    remember(glued[1], [glued[2], ...words.slice(1)]);
    return null;
  }
  const name = words[0]?.match(POWERSHELL_VARIABLE)?.[1];
  if (name === undefined) return null;
  if (words[1] === '=') {
    remember(name, words.slice(2));
    return words.length === 2 ? (value) => remember(name, value) : null;
  }
  if (words[1]?.toLowerCase() === 'in') {
    const values = listed(words.slice(2));
    const array = values.length === 1 && values[0] === '@';
    loop(name, array ? [] : values, true);
    return array ? (value) => loop(name, listed(value), true) : null;
  }
  return null;
}

/**
 * Follow where a POSIX loop begins and ends, so that its variable stands for
 * every name only inside the loop. After `done` it holds the last name: the
 * last literal one, with the names after it that the shell still expands and
 * that may come out empty. A loop left early (`break`, `continue 2`) may end
 * on any name, so there they all stay; and a value the body itself gave the
 * variable is newer than the names and stays too. `while`, `until`, `select`
 * and a `for` with no list end with `done` as well, and are counted so that
 * each `done` closes its own loop. A `case` is counted for the same reason:
 * between it and its `esac` a line may begin with a pattern, and a pattern
 * spelled `done` closes nothing. A `( … )` is counted because it is another
 * process: a `break` in there leaves no loop outside it.
 *
 * PowerShell loops are not followed: a word in their list may be a command
 * (see `recordAssignments`), so no name there is sure to be the last one.
 */
function followLoops(tokens, context) {
  const open = context.loops;
  const first = tokens.findIndex((word) => !KEYWORDS.has(word));
  const words = first === -1 ? [] : tokens.slice(first);
  for (const word of first === -1 ? tokens : tokens.slice(0, first)) {
    if (word === 'while' || word === 'until') open.push(null);
  }
  if (words[0] === 'for' || words[0] === 'select') {
    const key = words[1]?.toLowerCase();
    const names = context.variables.get(key);
    const values = words.slice(3);
    const last = values.findLastIndex((value) => !expands(value));
    const listed = words[0] === 'for' && words[2] === 'in' && Array.isArray(names) && last !== -1;
    // What an assignment gave the variable stays (see `recordAssignments`).
    const settled = listed && [...names.slice(0, names.assigned), ...values.slice(last)];
    open.push(
      listed
        ? { key, names, settled: Object.assign(settled, { assigned: names.assigned }), left: false }
        : null,
    );
  } else if (words[0] === 'break' || words[0] === 'continue') {
    // `break` leaves the loop it stands in, `break 2` the one around it too;
    // `continue 2` leaves one loop and goes on with the second. A count that
    // is no positive number, or that the shell still expands, may leave all.
    const one = words.length === 1 || words[1] === '1';
    const count = one ? 1 : /^[1-9]\d*$/.test(words[1]) ? Number(words[1]) : Infinity;
    let leaving = words[0] === 'break' ? count : count - 1;
    for (let index = open.length - 1; index >= 0 && leaving > 0; index--) {
      if (open[index] === SUBSHELL) break;
      if (open[index] === CASE) continue;
      if (open[index]) open[index].left = true;
      leaving--;
    }
  } else if (words[0] === 'case') open.push(CASE);
  else if (words[0] === 'esac') {
    const opened = open.lastIndexOf(CASE);
    if (opened > open.lastIndexOf(SUBSHELL)) open.splice(opened);
  } else if (words[0] === 'done' && !BLOCKS.has(open.at(-1))) {
    const loop = open.pop();
    if (loop && !loop.left && context.variables.get(loop.key) === loop.names) {
      context.variables.set(loop.key, loop.settled);
    }
  }
}

/**
 * The readings of the variables a command may be run with: a loop variable
 * stands for each of its names in turn, so a command that uses it is judged
 * once per name. A name the shell still has to expand (`$(ls)`, `$FILES`)
 * says nothing, and the variable stays as written for that reading.
 */
function readings(variables) {
  let all = [variables];
  for (const [name, value] of variables) {
    if (!Array.isArray(value)) continue;
    all = all
      .flatMap((reading) =>
        value.map((one) => {
          const next = new Map(reading);
          // An earlier value may be the checked-out branch, which is no text.
          if (typeof one === 'string' && expands(one)) next.delete(name);
          else next.set(name, one);
          return next;
        }),
      )
      .slice(0, MAX_READINGS);
  }
  return all;
}

/**
 * Fill in what this command line itself defines: a variable it set to a
 * literal, and the checked-out branch where the text asks Git for it. What
 * stays unknown is left as written, and the caller lets it through.
 */
function resolveExpansions(word, variables, branchHere) {
  let branch;
  const current = (whole) => (branch ??= branchHere() ?? '') || whole;
  return word
    .replace(/\$\(\s*([^()]*?)\s*\)|`\s*([^`]*?)\s*`/g, (whole, dollar, backtick) =>
      asksForBranch(dollar ?? backtick) ? current(whole) : whole,
    )
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (whole, braced, bare) => {
      const value = variables.get((braced ?? bare).toLowerCase());
      return value === CURRENT_BRANCH ? current(whole) : (value ?? whole);
    });
}

// ── Where a command runs, and on which branch ────────────────────────────────

/** A path as Node and git.exe read it: `~` and `$HOME` expanded, Git Bash's `/c/…` as `c:/…`. */
function localPath(path) {
  const expanded = path.replace(
    /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME)(?=$|[\\/])/i,
    () => homedir(),
  );
  if (process.platform !== 'win32') return expanded;
  return expanded.replace(/^\/([A-Za-z])(?=\/|$)/, (_, drive) => `${drive}:`);
}

/**
 * Follow a `cd`, `pushd`, `popd` or their PowerShell names. `cd -` goes back
 * to the directory the line was in before, and `popd` to the one `pushd`
 * left; when this line has no record of either, the directory is unknown
 * (null). A target the shell still has to expand (`$WT`, `wt-*`) becomes a
 * path that does not exist. In both cases Git cannot answer there and the
 * caller lets the command through.
 */
function changeDirectory(context, executable, args) {
  const leaving = context.cwd;
  const named = args.find((arg) => !arg.startsWith('-') && arg.toLowerCase() !== '/d');
  if (DIRECTORY_POPS.has(executable)) context.cwd = context.stack.pop() ?? null;
  else if (args.length === 1 && args[0] === '-') context.cwd = context.previous ?? null;
  else {
    if (DIRECTORY_PUSHES.has(executable)) context.stack.push(leaving);
    const target = named === undefined ? null : localPath(named);
    if (target === null) context.cwd = null;
    else if (isAbsolute(target)) context.cwd = resolve(target);
    else context.cwd = leaving === null ? null : resolve(leaving, target);
  }
  context.previous = leaving;
}

/**
 * Ask Git a question where the command runs. Null means Git could not answer:
 * the directory is unknown or missing, it is not a repository, the answer is
 * "no", or Git is unavailable. spawnSync reports all of those through its
 * result, so nothing here throws.
 */
function git(cwd, directories, args) {
  const base = cwd ?? (directories.length > 0 && isAbsolute(directories[0]) ? process.cwd() : null);
  if (base === null) return null;
  const result = spawnSync(
    'git',
    [
      '-c',
      'safe.directory=*',
      ...directories.flatMap((directory) => ['-C', directory]),
      ...args,
    ],
    { cwd: base, encoding: 'utf8', timeout: 5000, windowsHide: true },
  );
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

/** The branch checked out where the command runs, or null (detached HEAD, see `git`). */
function currentBranch(cwd, directories) {
  return git(cwd, directories, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || null;
}

/**
 * The working tree a command runs in, named by its top directory. A checkout
 * belongs to its working tree, not to the directory or the subshell it was
 * typed in: it still holds after `cd apps/web`, and it says nothing about
 * another working tree. Where Git cannot answer (see `git`) the place is named
 * by the directory and the `-C` options as they were written, so a checkout
 * there holds for a push typed in the same place and nowhere else.
 */
function workingTree(cwd, directories) {
  return (
    git(cwd, directories, ['rev-parse', '--show-toplevel']) ||
    `unnamed: ${cwd}\n${directories.join('\n')}`
  );
}

/**
 * What a `git checkout` / `git switch` does to the checked-out branch: null
 * when it moves nothing (a path checkout), otherwise a move to record. Words
 * after `--` are paths; a trailing `--` only says the word before it is a
 * branch. A lone word is only a candidate: it may be a branch, a path, a tag
 * or a commit, and `branchAfter` asks Git which. The caller adds `before`,
 * the move this line made earlier in the same working tree, which
 * `git checkout -` undoes.
 */
function checkoutMove(allArgs) {
  const separator = allArgs.indexOf('--');
  if (separator !== -1 && separator < allArgs.length - 1) return null;
  const args = separator === -1 ? allArgs : allArgs.slice(0, separator);
  for (const [at, arg] of args.entries()) {
    const glued = arg.match(/^--(?:create|force-create|orphan)=(.+)$/);
    if (glued) return { branch: glued[1], created: true };
    if (CHECKOUT_CREATE_FLAGS.has(arg)) {
      return args[at + 1] ? { branch: args[at + 1], created: true } : null;
    }
  }

  const positionals = withoutFlagValues(args, CHECKOUT_VALUE_FLAGS).filter(
    (arg) => arg === '-' || !arg.startsWith('-'),
  );
  // Nothing named, or a tree-ish followed by paths: the branch stays.
  if (positionals.length !== 1) return null;
  const [word] = positionals;
  // `--track origin/production` creates and checks out `production`.
  if (args.some((arg) => arg === '-t' || /^--track(?:=|$)/.test(arg))) {
    return { branch: word.slice(word.indexOf('/') + 1) };
  }
  const previous = word === '-' ? 1 : Number(word.match(/^@\{-(\d+)\}$/)?.[1] ?? 0);
  return previous > 0 ? { previous } : { candidate: word };
}

/**
 * The branch checked out after a recorded move, or after none (the branch Git
 * reports now). A candidate that is no branch moved nothing, so the answer is
 * whatever held before it.
 */
function branchAfter(move, cwd, directories) {
  if (!move) return currentBranch(cwd, directories);
  if (move.branch) return move.branch;
  // `git checkout -` right after a checkout on this line returns to where
  // that one started; with no such record the reflog knows.
  if (move.previous === 1 && move.before) return branchAfter(move.before.before, cwd, directories);
  if (move.previous) {
    return git(cwd, directories, ['rev-parse', '--abbrev-ref', `@{-${move.previous}}`]) || null;
  }
  // A local branch, or the one remote-tracking branch Git would create it from.
  const local = git(cwd, directories, [
    'show-ref',
    '--verify',
    '--quiet',
    `refs/heads/${move.candidate}`,
  ]);
  const known =
    local !== null ||
    git(cwd, directories, [
      'for-each-ref',
      '--count=1',
      '--format=%(refname)',
      `refs/remotes/*/${move.candidate}`,
    ]);
  return known ? move.candidate : branchAfter(move.before, cwd, directories);
}

// ── Git ──────────────────────────────────────────────────────────────────────

function hasForcePush(args) {
  return args.some(
    (arg) =>
      (arg.startsWith('+') && arg.length > 1) ||
      arg === '-f' ||
      /^-[^-]*f/.test(arg) ||
      /^--force(?:$|=|-with-lease(?:$|=)|-if-includes(?:$|=))/.test(arg),
  );
}

/** A branch name without the `refs/heads/` or `heads/` in front of it. */
function shortBranch(name) {
  return name.replace(/^(?:refs\/)?heads\//, '');
}

/**
 * The protected branch an argument list names as a destination, or null.
 * Reads the part after the last colon, so every refspec spelling resolves the
 * same way: `production`, `HEAD:production`, `claude/x:refs/heads/production`,
 * `+main`, and the deleting form `:production`.
 */
function protectedTarget(args, branches) {
  for (const arg of args) {
    const branch = shortBranch(arg.split(':').at(-1).replace(/^\+/, ''));
    if (branches.has(branch)) return branch;
  }
  return null;
}

function pushDenial(branch) {
  return branch === 'production'
    ? 'Direct pushes to `production` are forbidden because a push there starts a production deploy; open a pull request with `gh pr create --base production` instead.'
    : 'Direct pushes to `main` or `master` are forbidden; push the task branch instead.';
}

function isDryRun(args) {
  return args.includes('--dry-run') || args.some((arg) => /^-[^-]*n/.test(arg));
}

/**
 * `git push` arguments without the values of its value-taking flags. `-o`
 * takes the rest of its word as the value (`-oci.skip`, `-uoci.skip`) or,
 * when nothing is left, the next word, so the letters of a push option are
 * never read as the flags they spell.
 */
function pushWords(args) {
  const kept = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const option = /^-[^-]/.test(arg) ? arg.indexOf('o') : -1;
    kept.push(option === -1 ? arg : arg.slice(0, option + 1));
    if (PUSH_VALUE_FLAGS.has(arg) || (option !== -1 && option === arg.length - 1)) index++;
  }
  return kept;
}

function dangerousPush(args, directories, context) {
  const pushArgs = pushWords(args);
  if (isHelp(pushArgs) || isDryRun(pushArgs)) return null;
  if (hasForcePush(pushArgs))
    return 'Force-pushing is forbidden; push an ordinary follow-up commit instead.';

  // The branch checked out where this push runs: the one an earlier checkout
  // in this command line left this working tree on, else the one Git reports
  // now. Git is asked once, however many readings the command has.
  let branch;
  const branchHere = () => {
    if (branch !== undefined) return branch;
    const move = context.moves.size > 0 && context.moves.get(workingTree(context.cwd, directories));
    return (branch = branchAfter(move || null, context.cwd, directories));
  };
  for (const variables of readings(context.variables)) {
    const reason = pushRefusal(pushArgs, variables, branchHere);
    if (reason) return reason;
  }
  return null;
}

/** Why a push is refused under one reading of the command line's variables, or null. */
function pushRefusal(pushArgs, variables, branchHere) {
  // A branch name written with a variable or a substitution is filled in where
  // the command line itself says what it is. What stays unknown names no
  // protected branch below, so it passes.
  const resolved = pushArgs.map((arg) =>
    expands(arg) ? resolveExpansions(arg, variables, branchHere) : arg,
  );
  const target = protectedTarget(resolved, WRITE_PROTECTED_BRANCHES);
  if (target) {
    const literal = protectedTarget(pushArgs, WRITE_PROTECTED_BRANCHES) !== null;
    return literal
      ? pushDenial(target)
      : `${pushDenial(target)} (The branch name in this command resolves to \`${target}\` here.)`;
  }

  // Forms that name no destination still have one. `--all`, `--branches`,
  // `--mirror` (Git accepts unambiguous prefixes of each), a wildcard refspec
  // and the matching refspec `:` push every local branch, protected ones
  // included.
  const positionals = resolved.filter((arg) => !arg.startsWith('-'));
  if (
    pushArgs.some((arg) => /^--(?:al|b|m)/.test(arg)) ||
    positionals.some((arg) => arg.includes('*') || arg === ':')
  ) {
    return 'Pushing every branch at once is forbidden because it can include `main` or `production`; push the task branch by name.';
  }

  // With no refspec, or with `HEAD`, the destination is the checked-out
  // branch; `--tags` alone sends tags and no branch. When the branch cannot
  // be named (an unknown directory, a detached HEAD) the push is allowed.
  const refspecs = positionals.slice(1).map((arg) => arg.replace(/^\+/, ''));
  const implicit =
    refspecs.length === 0
      ? !pushArgs.includes('--tags')
      : refspecs.some((refspec) => refspec === 'HEAD' || refspec === '@');
  if (implicit) {
    const branch = branchHere();
    if (WRITE_PROTECTED_BRANCHES.has(branch)) return pushDenial(branch);
  }
  return null;
}

function dangerousGit(words, context) {
  let index = 1;
  const directories = [];
  while (index < words.length && words[index].startsWith('-')) {
    const option = words[index++];
    if (option === '-C' && words[index]) directories.push(localPath(words[index]));
    if (GIT_GLOBAL_VALUE_FLAGS.has(option)) index++;
  }
  const subcommand = words[index++];
  const args = withoutRedirections(words.slice(index));

  if (subcommand === 'push' || subcommand === 'send-pack') {
    return dangerousPush(args, directories, context);
  }

  if (isHelp(args)) return null;
  if (subcommand === 'rebase') {
    if (args.some((arg) => ['--abort', '--continue', '--quit', '--skip'].includes(arg))) return null;
    return 'Rebasing is forbidden on shared task branches; merge the base branch or ask the repository owner.';
  }
  if (
    subcommand === 'pull' &&
    args.some((arg) => arg === '-r' || /^--rebase(?:$|=(?!false$))/.test(arg))
  ) {
    return '`git pull --rebase` is forbidden on shared task branches; pull without rebasing.';
  }
  if (subcommand === 'reset' && args.includes('--hard')) {
    return '`git reset --hard` is forbidden because it can discard workspace changes.';
  }
  if (subcommand === 'branch') {
    const flags = withoutFlagValues(args, BRANCH_VALUE_FLAGS);
    const deletesBranch = flags.some((arg) => ['-d', '-D', '--delete'].includes(arg));
    const forcesBranch = flags.some(
      (arg) => arg === '--force' || arg === '-f' || /^-[^-]*[Df]/.test(arg),
    );
    if (deletesBranch && forcesBranch) {
      return 'Force-deleting branches is forbidden.';
    }
    if (forcesBranch) {
      return 'Force-moving or replacing branches is forbidden.';
    }
    const deleted = deletesBranch ? protectedTarget(args, WRITE_PROTECTED_BRANCHES) : null;
    if (deleted) return `Deleting \`${deleted}\` is forbidden.`;
  }
  if (subcommand === 'checkout' || subcommand === 'switch') {
    const move = checkoutMove(args);
    // Only a branch move is refused: `git checkout main -- path` restores
    // files, and a create flag starts a new branch that merely has the name.
    const target = move && !move.created ? (move.branch ?? move.candidate) : null;
    if (target && PROTECTED_BRANCHES.has(shortBranch(target)))
      return 'Switching this task checkout to `main` or `master` is forbidden.';
    // Remember where this command leaves its working tree, so a push later in
    // the same command line is judged against that branch.
    if (move) {
      const tree = workingTree(context.cwd, directories);
      move.before = context.moves.get(tree) ?? null;
      context.moves.set(tree, move);
    }
  }
  return null;
}

// ── GitHub CLI ───────────────────────────────────────────────────────────────

/** Read `gh api` arguments in any order, in each spelling a flag accepts. */
function parseGhApi(args) {
  const parsed = { help: false, methods: [], fields: [], inputs: [], positionals: [] };
  const record = (kind, value) => {
    if (kind === 'method') parsed.methods.push(String(value ?? '').toUpperCase());
    else if (kind === 'field') parsed.fields.push(String(value ?? ''));
    else if (kind === 'input') parsed.inputs.push(String(value ?? ''));
  };

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg.startsWith('--')) {
      // --method POST and --method=POST
      const equals = arg.indexOf('=');
      const name = equals === -1 ? arg : arg.slice(0, equals);
      // `--help=false` asks for no help: the request is sent.
      if (name === '--help' && (equals === -1 || /^(?:1|t|true)$/i.test(arg.slice(equals + 1))))
        parsed.help = true;
      const kind = GH_API_LONG_VALUE_FLAGS.get(name);
      if (kind) record(kind, equals === -1 ? args[++index] : arg.slice(equals + 1));
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      // -X POST, -XPOST, -X=POST, and a cluster such as -iX POST
      for (let position = 1; position < arg.length; position++) {
        if (arg[position] === 'h') parsed.help = true;
        const kind = GH_API_SHORT_VALUE_FLAGS.get(arg[position]);
        if (!kind) continue;
        const attached = arg.slice(position + 1).replace(/^=/, '');
        record(kind, attached || args[++index]);
        break;
      }
      continue;
    }
    parsed.positionals.push(arg);
  }
  return parsed;
}

// The only GraphQL writes an agent may make (repository owner's decision):
// answering a pull request review thread and resolving one. Neither has a
// `gh pr` command, so `gh api graphql` is the one way to do them.
const GH_ALLOWED_MUTATIONS = new Set(['addPullRequestReviewThreadReply', 'resolveReviewThread']);
const GRAPHQL_MUTATION_REFUSED =
  'GraphQL mutations through `gh api graphql` are forbidden, except answering a pull request review thread (`addPullRequestReviewThreadReply`) and resolving one (`resolveReviewThread`).';
const GRAPHQL_MUTATION_UNCHECKED =
  'GraphQL mutations through `gh api graphql` are checked field by field, and this one cannot be: ';
const GRAPHQL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const GRAPHQL_CLOSERS = new Map([
  ['(', ')'],
  ['{', '}'],
  ['[', ']'],
]);

/**
 * Null when the call is one mutation whose every root field is in
 * GH_ALLOWED_MUTATIONS, else the reason it is refused.
 *
 * The text is read as GitHub reads it or not at all: one `query` field and no
 * loose word, one operation, no fragment, no directive and no comment outside
 * the argument lists and selection sets, which are skipped as balanced groups.
 * A root field is judged by its name, never by its alias.
 *
 * This file sees a word after the shell removed its quotes, so it cannot tell
 * `'… $id …'` from `"… $id …"`, which the shell fills in. So a `$` inside a
 * string literal is refused, every `$name` must be a variable the call
 * supplies with `-f` or `-F`, and it must not be a variable this command line
 * itself sets. A block string is refused too: its quotes pair differently
 * from the single-line strings blanked here, so text after one could hide.
 */
function reviewThreadMutationRefusal(queries, positionals, fields, variables) {
  const unchecked = (why) => GRAPHQL_MUTATION_UNCHECKED + why;
  if (queries.length !== 1 || positionals.length !== 1) {
    return unchecked('pass the whole document as one `-f query=…` value.');
  }
  const [query] = queries;
  if (query.includes('"""')) {
    return unchecked('it holds a block string; pass the text as a variable (`-f body=…`).');
  }
  const blanked = query.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
  if (blanked.split('$').length !== query.split('$').length) {
    return unchecked(
      'a string literal holds `$`; pass that text as a variable (`-f body=…`) and name it in the query.',
    );
  }
  const tokens =
    blanked
      .replaceAll(',', ' ')
      .match(/""|\.\.\.|[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\S/g) ?? [];
  const known = (token) =>
    token === '""' ||
    token === '...' ||
    GRAPHQL_NAME.test(token) ||
    /^-?\d/.test(token) ||
    '{}()[]:!$=@'.includes(token);
  if (!tokens.every(known)) {
    return unchecked('it holds a comment, an unclosed string or a character GraphQL does not use.');
  }

  let at = 0;
  const name = () => (GRAPHQL_NAME.test(tokens[at] ?? '') ? tokens[at++] : null);
  /** Step over the group opened at `at`; false when its brackets do not pair up. */
  const skipGroup = () => {
    const closers = [];
    do {
      const token = tokens[at++];
      if (token === undefined) return false;
      if (GRAPHQL_CLOSERS.has(token)) closers.push(GRAPHQL_CLOSERS.get(token));
      else if (token === ')' || token === '}' || token === ']') {
        if (closers.pop() !== token) return false;
      }
    } while (closers.length > 0);
    return true;
  };

  const shape = unchecked('write it as one `mutation { … }` operation and nothing else.');
  if (tokens[at++] !== 'mutation') return shape;
  name();
  if (tokens[at] === '(' && !skipGroup()) return shape;
  if (tokens[at++] !== '{') return shape;
  let rootFields = 0;
  while (tokens[at] !== '}') {
    const first = name();
    if (first === null) return shape;
    let field = first;
    if (tokens[at] === ':') {
      at++;
      field = name();
      if (field === null) return shape;
    }
    if (!GH_ALLOWED_MUTATIONS.has(field)) return GRAPHQL_MUTATION_REFUSED;
    if (tokens[at] === '(' && !skipGroup()) return shape;
    if (tokens[at] === '{' && !skipGroup()) return shape;
    rootFields++;
  }
  at++;
  if (rootFields === 0 || at !== tokens.length) return shape;

  const supplied = new Set(
    fields.map((field) => field.split('=')[0]).filter((key) => key !== 'query'),
  );
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index] !== '$') continue;
    const variable = tokens[index + 1] ?? '';
    if (!GRAPHQL_NAME.test(variable) || !supplied.has(variable)) {
      return unchecked(`supply every variable with \`-f\` or \`-F\` (\`$${variable}\` is not).`);
    }
    if (variables.has(variable.toLowerCase())) {
      return unchecked(
        `\`$${variable}\` is also a shell variable this command line sets; give the GraphQL variable another name.`,
      );
    }
  }
  return null;
}

// The REST calls that answer a review thread: a POST to `…/replies`, or a new
// review comment that names the one it answers. Both stay refused, but the
// desktop app's review-comment message tells an agent to use the first, so
// the refusal has to say which call is allowed instead. Without that an agent
// reads "may only read" and leaves the thread unanswered.
const REVIEW_REPLY_PATH = /(?:^|\/)pulls\/[^/?]+\/comments\/[^/?]+\/replies(?:[/?]|$)/;
const REVIEW_COMMENTS_PATH = /(?:^|\/)pulls\/[^/?]+\/comments(?:[/?]|$)/;
const REVIEW_THREAD_HINT =
  " Answering and resolving a pull request review thread are allowed through GraphQL instead: `gh api graphql -f query='mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { url } } }' -F thread=PRRT_… -f body='…'`, then the `resolveReviewThread(input: {threadId: $thread})` mutation the same way. The thread id (`PRRT_…`) comes from `pullRequest.reviewThreads` in a GraphQL query; it is not the comment id.";

// A cloud session (Claude Code on the web) reaches GitHub through a proxy that
// answers every GraphQL request with a 403. `gh pr create` and the two review
// thread mutations are GraphQL, so there the same three actions exist only as
// REST calls: two of GitHub's own, and a `ccr` route of the proxy. They are let
// through in a cloud session alone (repository owner's decision). The session's
// own environment says where it runs; a variable typed into the command does
// not reach this process.
const CLOUD_SESSION = process.env.CLAUDE_CODE_REMOTE === 'true';
const CLOUD_POSTS = [
  {
    path: /^\/?repos\/\w[\w.-]*\/\w[\w.-]*\/pulls$/,
    required: ['title', 'head', 'base'],
    optional: ['body', 'draft'],
  },
  {
    path: /^\/?repos\/\w[\w.-]*\/\w[\w.-]*\/pulls\/\d+\/comments\/\d+\/replies$/,
    required: ['body'],
    optional: [],
  },
  {
    path: /^\/?repos\/\w[\w.-]*\/\w[\w.-]*\/pulls\/\d+\/ccr\/comments\/\d+\/resolve$/,
    required: [],
    optional: [],
  },
];

/** Whether the call is one of CLOUD_POSTS, with its fields and no others. */
function allowedCloudPost({ methods, fields, inputs, positionals }) {
  if (!CLOUD_SESSION || inputs.length > 0 || positionals.length !== 1) return false;
  if (methods.some((method) => method !== 'POST')) return false;
  const post = CLOUD_POSTS.find(({ path }) => path.test(positionals[0]));
  if (!post) return false;
  const keys = fields.map((field) => field.split('=')[0]);
  return (
    post.required.every((key) => keys.includes(key)) &&
    keys.every((key) => post.required.includes(key) || post.optional.includes(key))
  );
}

// The path comes first in these commands: the deny rules in
// .claude/settings.json refuse a `gh api` call that opens with `-X`.
const PULLS_PATH = /(?:^|\/)repos\/[^/?]+\/[^/?]+\/pulls(?:\?|$)/;
const THREAD_RESOLVE_PATH = /(?:^|\/)pulls\/[^/?]+\/ccr\/comments\/[^/?]+\/resolve(?:[/?]|$)/;
const CREATE_HINT = ' Open a pull request with `gh pr create` instead.';
const CLOUD_CREATE_HINT =
  " In a cloud session a pull request is opened with exactly these fields: `gh api repos/OWNER/REPO/pulls -f title='…' -f head=BRANCH -f base=main -F draft=true -F body=@FILE`.";
const CLOUD_THREAD_HINT =
  " In a cloud session a review thread is answered with `gh api repos/OWNER/REPO/pulls/NUMBER/comments/COMMENT_ID/replies -f body='…'` and resolved with `gh api repos/OWNER/REPO/pulls/NUMBER/ccr/comments/COMMENT_ID/resolve -X POST`, with the numbers written out and no other field. The threads are listed by `gh api repos/OWNER/REPO/pulls/NUMBER/ccr/review_threads`.";

/** The hint, when the refused REST call has a form that is allowed here. */
function allowedFormHint(positionals, fields) {
  const [path = ''] = positionals;
  if (PULLS_PATH.test(path)) return CLOUD_SESSION ? CLOUD_CREATE_HINT : CREATE_HINT;
  const thread =
    REVIEW_REPLY_PATH.test(path) ||
    THREAD_RESOLVE_PATH.test(path) ||
    (REVIEW_COMMENTS_PATH.test(path) &&
      fields.some((field) => field.split('=')[0] === 'in_reply_to'));
  if (!thread) return '';
  return CLOUD_SESSION ? CLOUD_THREAD_HINT : REVIEW_THREAD_HINT;
}

function dangerousGhApi(args, variables) {
  const parsed = parseGhApi(args);
  const { help, methods, fields, inputs, positionals } = parsed;
  if (help) return null;

  if (positionals[0] === 'graphql') {
    // GraphQL is always a POST, so the method says nothing; the query does.
    if (methods.some((method) => method !== 'POST' && method !== 'GET')) {
      return 'Agents may only read through `gh api`; this GraphQL call sets another HTTP method.';
    }
    const queries = fields
      .filter((field) => field.split('=')[0] === 'query')
      .map((field) => field.slice(field.indexOf('=') + 1));
    const unreadable =
      inputs.length > 0 ||
      queries.some(
        (query) =>
          query.startsWith('@') ||
          query.includes('$(') ||
          query.includes('`') ||
          /^\$[\w:{}]+$/.test(query),
      );
    if (unreadable) {
      return 'This `gh api graphql` query comes from a file, `--input` or a shell expansion, so it cannot be checked as read-only; pass the query text inline.';
    }
    // String literals and comments are data. Loose positionals are kept: they
    // are what an unbalanced quote leaves behind.
    const text = [...queries, ...positionals.slice(1)]
      .join('\n')
      .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
      .replace(/#[^\n]*/g, '');
    if (/\bmutation\b/i.test(text)) {
      return reviewThreadMutationRefusal(queries, positionals, fields, variables);
    }
    return null;
  }

  if (allowedCloudPost(parsed)) return null;
  const hint = allowedFormHint(positionals, fields);
  if (methods.some((method) => method !== 'GET')) {
    return (
      'Agents may only read through `gh api`: requests with a method other than GET are forbidden.' +
      (hint || ' Ask the repository owner to make this change.')
    );
  }
  if ((fields.length > 0 || inputs.length > 0) && methods.length === 0) {
    return (
      'A `gh api` call with `-f`, `-F` or `--input` is sent as a POST, and agents may only read through `gh api`. For a read, give no method and no body flag and put the parameters in the query string: `gh api "repos/OWNER/REPO/pulls?per_page=100"`.' +
      hint
    );
  }
  return null;
}

function dangerousGh(words, variables) {
  const args = words.slice(skipOptions(words, 1, GH_GLOBAL_VALUE_FLAGS));
  if (args[0] === 'api') return dangerousGhApi(args.slice(1), variables);

  // The command path, wherever its flags sit: `gh pr -R o/r merge 1` is `pr merge`.
  const [group, action] = withoutFlagValues(args, GH_GLOBAL_VALUE_FLAGS).filter(
    (arg) => !arg.startsWith('-'),
  );
  const command = `${group} ${action}`;
  const reason = GH_FORBIDDEN_COMMANDS.get(command);
  if (!reason) return null;
  const edit = command === GH_REPO_EDIT;
  const flags = withoutFlagValues(args, edit ? GH_REPO_EDIT_VALUE_FLAGS : GH_VALUE_FLAGS);
  return flags.includes('--help') || (!edit && flags.includes('-h')) ? null : reason;
}

// ── One command line ─────────────────────────────────────────────────────────

/**
 * Split a command's arguments into the text redirected into it and the rest:
 * `texts` holds what a here-string (`<<< "text"`) or a heredoc hands over.
 */
function redirectedInput(args, heredocs) {
  const texts = [];
  const rest = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const marked = arg.match(HEREDOC_MARKED);
    if (marked) texts.push((heredocs[marked[1]] ?? []).join('\n'));
    else if (arg.startsWith('<<<')) texts.push(arg.length > 3 ? arg.slice(3) : (args[++index] ?? ''));
    else rest.push(arg);
  }
  return { texts, rest };
}

/**
 * What `printf` and `echo -e` print for a word: `\n` is a line break there,
 * and `\\` one backslash.
 */
function withPrintedEscapes(word) {
  return word.replace(
    /\\(.)/gs,
    (pair, letter) => SPACING_ESCAPES.get(letter) ?? (letter === '\\' ? letter : pair),
  );
}

// A `printf` conversion: `%s`, `%-10s`, `%.3f`, and `%%` for a percent sign.
const PRINTF_CONVERSION = /%[-+ #0]*(?:\*|\d+)?(?:\.(?:\*|\d+)?)?([%A-Za-z])/g;

/**
 * What `printf` prints: its format, once for every round of arguments, with
 * each conversion replaced by the next argument. `%b` reads the escapes in
 * its argument, and `%q` quotes it, so it stays one word for the shell that
 * reads the text.
 */
function printfOutput(words) {
  const args = words[0] === '--' ? words.slice(1) : words;
  if (args.length === 0) return '';
  const [format, ...values] = args;
  const text = withPrintedEscapes(format);
  let output = '';
  let used = 0;
  let before;
  do {
    before = used;
    output += text.replace(PRINTF_CONVERSION, (conversion, kind) => {
      if (kind === '%') return '%';
      const value = values[used++] ?? '';
      if (kind === 'b') return withPrintedEscapes(value);
      return kind === 'q' ? `'${value.replaceAll("'", String.raw`'\''`)}'` : value;
    });
  } while (used < values.length && used > before);
  return output;
}

/**
 * What a command sends down a pipe, as far as its own words say: the
 * arguments of a POSIX `echo` on one line (its options `-n` and `-e` are not
 * part of them), the formatted output of `printf`, the arguments of
 * `Write-Output` one to a line, a bare string, and the text redirected into
 * the command (`cat <<'EOF' | bash`).
 */
function printedText(tokens, heredocs, powershell) {
  const [name, ...args] = commandWords(tokens);
  if (name === undefined) return [];
  const { texts, rest } = redirectedInput(args, heredocs);
  const printer = executableName(name);
  if (printer === 'printf') texts.push(printfOutput(rest));
  else if (printer === 'write-output' || (printer === 'echo' && powershell)) {
    texts.push(rest.join('\n'));
  } else if (printer === 'echo') {
    let first = 0;
    while (first < rest.length && /^-[neE]+$/.test(rest[first])) first++;
    const escapes = rest.slice(0, first).some((option) => option.includes('e'));
    const text = rest.slice(first).join(' ');
    texts.push(escapes ? withPrintedEscapes(text) : text);
  } else if (args.length === 0) texts.push(name);
  return texts;
}

/**
 * What a nested shell is given to run. `lines` holds the command line after
 * `-c` / `/c` / `-Command`; `bare`, the bare argument Windows PowerShell
 * reads as a command (`powershell "gh …"`; pwsh and the POSIX shells read
 * theirs as a script file). `input` is null unless
 * the shell reads its script from standard input (no command line and no
 * script file, `bash -s`, `pwsh -Command -`); then it lists the here-strings
 * and heredoc bodies redirected into the shell.
 */
function nestedShellInput(words, name, shell, heredocs) {
  const powershell = shell.dialect === 'powershell';
  // What follows `-File script.ps1` are the script's own arguments.
  const settles = (word) =>
    shell.flag.test(word) || (powershell && POWERSHELL_FILE_FLAG.test(word));
  let end = 1;
  while (end < words.length && !settles(words[end])) end++;
  const given = end < words.length && shell.flag.test(words[end]) ? words.slice(end + 1) : null;

  const { texts, rest } = redirectedInput(words.slice(1, end), heredocs);
  const bare = [];
  let operand = false;
  let fromInput = false;
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (REDIRECTION.test(arg) && !/\s/.test(arg)) {
      if (BARE_REDIRECTION.test(arg)) index++;
    } else if ((powershell ? POWERSHELL_VALUE_FLAG : POSIX_SHELL_VALUE_FLAG).test(arg)) index++;
    else if (!(name === 'cmd' ? /^\//.test(arg) : /^[-+]/.test(arg))) {
      if (!operand && name === 'powershell') bare.push(rest.slice(index).join(' '));
      operand = true;
    } else if (!powershell && !operand && /^-[A-Za-z]*s[A-Za-z]*$/.test(arg)) fromInput = true;
  }

  if (given === null) {
    const file = end < words.length;
    return { lines: [], bare, input: !file && (fromInput || !operand) ? texts : null };
  }
  // `-Command -` reads the command from standard input.
  if (powershell && given[0] === '-') {
    return {
      lines: [],
      bare,
      input: [...texts, ...redirectedInput(given.slice(1), heredocs).texts],
    };
  }
  return { lines: [given.join(' ')], bare, input: null };
}

/**
 * `context` is what the command line has established so far: `cwd`, the
 * directory it is in (with `previous` and `stack` for `cd -` and `popd`);
 * `moves`, what the last `git checkout` / `git switch` in each working tree
 * did to its checked-out branch; `variables`, the ones it set to a value that
 * can be read; `loops`, the POSIX loops and `case` blocks that are open (see
 * `followLoops`); `heredocs`, the heredoc bodies taken out of its text; and
 * `handed`, how to take a text a nested shell is handed outside `-c` (a
 * script on standard input, a bare argument): with `counts`, a branch it
 * checks out is checked out for the commands after it; without, the text is
 * only read for what it would do. `seen` records that there was such a text.
 */
function dangerousCommand(command, context, dialect) {
  const powershell = dialect === 'powershell';
  const text = command.replaceAll('\r\n', '\n');
  const entries = tokenize(
    powershell ? stripHereStrings(text) : stripHeredocs(text, context.heredocs),
    dialect,
  );
  // A subshell, a substitution and a nested shell start from what holds here.
  // Their directory changes and variables end with them. A branch they check
  // out does not: the checkout belongs to its working tree, so `moves` is
  // shared.
  const inside = () => ({
    ...context,
    stack: [...context.stack],
    variables: new Map(context.variables),
  });
  // A substitution and a nested shell are another process with loops of their
  // own: a `break` or a `done` in there belongs to no loop of this line.
  const apart = () => ({ ...inside(), loops: [] });
  const outside = [];
  // The command before this one, for what it sends down a pipe.
  let last = null;
  // A PowerShell assignment or loop still waiting for its value in parentheses.
  let awaiting = null;

  for (const part of splitCommands(entries, powershell)) {
    if (part.subshell === 'open') {
      outside.push(inside());
      context.loops.push(SUBSHELL);
      continue;
    }
    if (part.subshell === 'close') {
      const outer = outside.pop();
      if (outer) Object.assign(context, outer);
      // The loops opened in there end with it. A `)` that ends a `case`
      // pattern closes no subshell.
      const loops = context.loops;
      const closes = loops.findLast((entry) => BLOCKS.has(entry)) === SUBSHELL;
      if (closes) loops.splice(loops.lastIndexOf(SUBSHELL));
      continue;
    }
    for (const embedded of part.embedded) {
      const reason = dangerousCommand(embedded, apart(), dialect);
      if (reason) return reason;
    }
    if (awaiting && powershell && part.after.at(-1) === '(') awaiting(part.words);
    awaiting = recordAssignments(part.words, context.variables);
    if (!powershell) followLoops(part.words, context);
    const upstream = part.after.filter((separator) => separator !== '\n').join('') === '|';
    const piped = upstream && last ? printedText(last.words, context.heredocs, powershell) : [];
    last = part;
    const words = commandWords(part.words);
    if (words.length === 0) continue;
    const executable = executableName(words[0]);

    const shell = NESTED_SHELLS.get(executable);
    if (shell) {
      const { lines, bare, input } = nestedShellInput(
        words,
        executable,
        shell,
        context.heredocs,
      );
      // A script on standard input is a command line like the one after `-c`,
      // and so is the bare argument. Whether the shell runs such a text is
      // less sure than for `-c` (another redirection, an option, the program
      // in front of the pipe can change it), so it is `handed`: see there.
      const handed = [...bare, ...(input ?? []), ...(input ? piped : [])];
      if (handed.length > 0) context.handed.seen = true;
      const scripts = [
        ...lines.map((text) => ({ text, nested: apart() })),
        ...handed.map((text) => ({
          text,
          nested: context.handed.counts ? apart() : { ...apart(), moves: new Map(context.moves) },
        })),
      ];
      for (const { text, nested } of scripts) {
        const reason = dangerousCommand(text, nested, shell.dialect);
        if (reason) return reason;
      }
    } else if (executable === 'eval' && !powershell) {
      // `eval` joins its arguments and runs the result here, as a command line.
      // PowerShell has no such command, so nothing runs there.
      const reason = dangerousCommand(words.slice(1).join(' '), context, dialect);
      if (reason) return reason;
    } else if (
      DIRECTORY_CHANGES.has(executable) ||
      DIRECTORY_PUSHES.has(executable) ||
      DIRECTORY_POPS.has(executable)
    ) {
      changeDirectory(context, executable, withoutRedirections(words.slice(1)));
    } else if (executable === 'git') {
      const reason = dangerousGit(words, context);
      if (reason) return reason;
    } else if (executable === 'gh') {
      const reason = dangerousGh(words, context.variables);
      if (reason) return reason;
    }
  }
  return null;
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
}

// A fault in this file must not stand between an agent and its command: say
// what went wrong and allow. The branch rulesets hold either way.
process.on('uncaughtException', (err) => {
  process.stderr.write(`block-destructive-vcs: not checked, ${err?.stack ?? err}\n`);
  process.exit(0);
});

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', () => {
  let command = '';
  let cwd = process.cwd();
  let dialect = 'posix';
  try {
    const payload = JSON.parse(raw);
    command = payload?.tool_input?.command ?? '';
    if (typeof payload?.cwd === 'string' && payload.cwd) cwd = payload.cwd;
    if (/powershell|pwsh/i.test(String(payload?.tool_name ?? ''))) dialect = 'powershell';
  } catch (err) {
    if (err instanceof SyntaxError) process.exit(0);
    throw err;
  }
  if (!command) process.exit(0);

  const check = (counts) => {
    const handed = { counts, seen: false };
    const context = {
      cwd,
      previous: null,
      stack: [],
      moves: new Map(),
      variables: new Map(),
      loops: [],
      heredocs: [],
      handed,
    };
    return { reason: dangerousCommand(String(command), context, dialect), seen: handed.seen };
  };
  // A text handed to a shell may run or not. The command line is refused if
  // it is refused either way, so such a text can forbid a later push (it
  // checks out `production`) and cannot permit one (it checks out a task
  // branch, and then does not run).
  const first = check(true);
  const reason = first.reason ?? (first.seen ? check(false).reason : null);
  if (reason) deny(reason);
});

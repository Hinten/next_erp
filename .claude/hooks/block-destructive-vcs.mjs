#!/usr/bin/env node
// PreToolUse/Bash+PowerShell hook: refuse destructive Git/GitHub operations
// regardless of where their flags appear.
//
// Native Codex rules remain useful for approval UX, but they match command
// prefixes. This hook is the order-independent backstop for force-pushes,
// history rewriting, destructive branch operations, direct mutation of
// `main` and `production`, PR merges, workflow dispatches, secret
// and variable changes, and writes made through `gh api`. The one exception
// is answering and resolving a pull request review thread.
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
// `git push` flags that consume the next token. Their values are dropped
// before anything else is read, so a value such as `-o --dry-run` is never
// mistaken for the flag it spells.
const PUSH_VALUE_FLAGS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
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
  /^git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+(?:(?:--quiet|-q)\s+)?--short\s+(?:(?:--quiet|-q)\s+)?HEAD)$/;
const CURRENT_BRANCH = Symbol('the checked-out branch');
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
const OWNER_ONLY_SETTING =
  'Agents must not change repository secrets or variables; ask the repository owner.';
const OWNER_ONLY_WORKFLOW_SWITCH =
  'Agents must not enable or disable workflows; ask the repository owner.';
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
 * after a space, `=`, `(` or `,`, so a string that merely ends in `@` is not
 * one.
 */
function stripHereStrings(command) {
  const kept = [];
  let closing = null;
  for (let line of command.split('\n')) {
    if (closing !== null) {
      if (!line.startsWith(closing)) continue;
      line = `${kept.pop()}''${line.slice(closing.length)}`;
      closing = null;
    }
    const open = line.match(/(^|[\s=(,])@(['"])[ \t]*$/);
    if (open) {
      kept.push(line.slice(0, open.index + open[1].length));
      closing = `${open[2]}@`;
    } else kept.push(line);
  }
  return kept.join('\n');
}

// `<<`, an optional `-`, and the delimiter: quoted text or a bare word.
const HEREDOC_OPENER = /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()'"]+))/;

/**
 * Drop POSIX heredoc bodies, which are data: a commit message or a file that
 * merely mentions a refused command must not trip the hook.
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
function stripHeredocs(command) {
  let output = '';
  // Open contexts, innermost last: a quote character, `(` for a command
  // substitution or group, `A` for arithmetic.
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
        const { delimiter, tabs } = pending.shift();
        for (let closed = false; !closed && index < command.length - 1; ) {
          const end = command.indexOf('\n', index + 1);
          const line = command.slice(index + 1, end === -1 ? command.length : end);
          index = end === -1 ? command.length - 1 : end;
          closed = (tabs ? line.replace(/^\t+/, '') : line) === delimiter;
        }
      }
      continue;
    }
    output += character;
    if (top === "'") {
      if (character === "'") open.pop();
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
      pending.push({ delimiter, tabs: opener[1] === '-' });
      output += opener[0].slice(1);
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

/** Index of the `)` that closes a `$(` opened just before `from`. */
function closingParenthesis(command, from) {
  let depth = 1;
  let quote = null;
  for (let index = from; index < command.length; index++) {
    const character = command[index];
    if (quote !== null) {
      if (character === '\\' && quote === '"') index++;
      else if (character === quote) quote = null;
    } else if (character === '\\') index++;
    else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth++;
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
 * `$` and a backtick) and substitutes with backticks; PowerShell escapes with
 * a backtick, has `<# … #>` comments, and opens a script block with `{`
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
        add(next);
        index++;
      }
      continue;
    }
    if (!powershell && character === '`' && quote !== "'") {
      index = substitute(index, index + 1, closingBacktick(command, index + 1));
      continue;
    }
    if (character === '$' && next === '(' && quote !== "'") {
      index = substitute(index, index + 2, closingParenthesis(command, index + 2));
      continue;
    }

    if (quote !== null) {
      if (character === quote) quote = null;
      else add(character);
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
 * in; PowerShell parentheses only group an expression.
 */
function splitCommands(entries, powershell) {
  const commands = [];
  let current = { words: [], embedded: [] };
  const flush = () => {
    if (current.words.length > 0 || current.embedded.length > 0) commands.push(current);
    current = { words: [], embedded: [] };
  };

  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (entry === '{' || entry === '}') flush();
      else current.words.push(entry);
    } else if (entry.embedded !== undefined) current.embedded.push(entry.embedded);
    else {
      flush();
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
 * a PowerShell assignment (`$out = git push …`), shell keywords and wrappers
 * such as `time`, `timeout 60`, `env`, `sudo` and `xargs` are stepped over.
 */
function commandWords(tokens) {
  const words = [...tokens];
  let index = 0;
  for (;;) {
    index = skipAssignments(words, index);
    const word = words[index];
    if (word === undefined) break;

    if (/^\$[\w:.{}]+$/.test(word) && /^[+-]?=$/.test(words[index + 1] ?? '')) {
      index += 2;
      continue;
    }
    const assigned = word.match(/^\$[\w:.{}]+[+-]?=(.*)$/);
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

/** Drop redirections (`2>&1`, `> push.log`, `2>$null`): they are not arguments. */
function withoutRedirections(args) {
  const kept = [];
  for (let index = 0; index < args.length; index++) {
    if (!/^(?:\d+|[*&])?(?:>>?|<)/.test(args[index])) kept.push(args[index]);
    else if (/^(?:\d+|[*&])?(?:>>?|<)$/.test(args[index])) index++;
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

/**
 * Remember a variable this command line sets: `B=claude/x`, `export B=…`,
 * `$b = "claude/x"`. Only two kinds of value are kept, because only they can
 * be read from the text: a literal, and the checked-out branch
 * (`B=$(git branch --show-current)`, `$b = git branch --show-current`).
 * Any other value is kept as the text it was written as, which still expands
 * or holds several words and so names no branch. Names are folded to lower
 * case, as PowerShell reads them.
 */
function recordAssignments(words, variables) {
  const remember = (name, value) => {
    const text = value.join(' ');
    const key = name.toLowerCase();
    // PowerShell assigns a command's output with no `$( )` around it.
    const command = substitutedCommand(text) ?? (value.length > 1 ? text : '');
    variables.set(key, CURRENT_BRANCH_COMMAND.test(command) ? CURRENT_BRANCH : text);
  };

  const assignments = ASSIGNMENT_WORDS.has(words[0]) ? words.slice(1) : words;
  if (assignments.length > 0 && skipAssignments(assignments, 0) === assignments.length) {
    for (const word of assignments) {
      remember(word.slice(0, word.indexOf('=')), [word.slice(word.indexOf('=') + 1)]);
    }
    return;
  }
  // PowerShell: `$name = value …` and `$name=value …`
  const glued = words[0]?.match(/^\$(\w+)=(.+)$/);
  if (glued) remember(glued[1], [glued[2], ...words.slice(1)]);
  else if (/^\$\w+$/.test(words[0] ?? '') && words[1] === '=') {
    remember(words[0].slice(1), words.slice(2));
  }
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
      CURRENT_BRANCH_COMMAND.test((dollar ?? backtick).replace(/\s+/g, ' ')) ? current(whole) : whole,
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
  // A checkout recorded for the directory just left says nothing about this one.
  context.move = null;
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
 * What a `git checkout` / `git switch` does to the checked-out branch: null
 * when it moves nothing (a path checkout), otherwise a move to record. Words
 * after `--` are paths; a trailing `--` only says the word before it is a
 * branch. A lone word is only a candidate: it may be a branch, a path, a tag
 * or a commit, and `branchAfter` asks Git which. `before` is the move this
 * line made earlier in the same place, which `git checkout -` undoes.
 */
function checkoutMove(allArgs, key, before) {
  const separator = allArgs.indexOf('--');
  if (separator !== -1 && separator < allArgs.length - 1) return null;
  const args = separator === -1 ? allArgs : allArgs.slice(0, separator);
  for (const [at, arg] of args.entries()) {
    const glued = arg.match(/^--(?:create|force-create|orphan)=(.+)$/);
    if (glued) return { key, before, branch: glued[1], created: true };
    if (CHECKOUT_CREATE_FLAGS.has(arg)) {
      return args[at + 1] ? { key, before, branch: args[at + 1], created: true } : null;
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
    return { key, before, branch: word.slice(word.indexOf('/') + 1) };
  }
  const previous = word === '-' ? 1 : Number(word.match(/^@\{-(\d+)\}$/)?.[1] ?? 0);
  return previous > 0 ? { key, before, previous } : { key, before, candidate: word };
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

function dangerousPush(args, directories, context) {
  const pushArgs = withoutFlagValues(args, PUSH_VALUE_FLAGS);
  if (isHelp(pushArgs) || isDryRun(pushArgs)) return null;
  if (hasForcePush(pushArgs))
    return 'Force-pushing is forbidden; push an ordinary follow-up commit instead.';

  // The branch checked out where this push runs: the one an earlier checkout
  // in this command line moves to, else the one Git reports now.
  const move = context.move?.key === directories.join('\n') ? context.move : null;
  const branchHere = () => branchAfter(move, context.cwd, directories);
  // A branch name written with a variable or a substitution is filled in where
  // the command line itself says what it is. What stays unknown names no
  // protected branch below, so it passes.
  const resolved = pushArgs.map((arg) =>
    expands(arg) ? resolveExpansions(arg, context.variables, branchHere) : arg,
  );
  const target = protectedTarget(resolved, WRITE_PROTECTED_BRANCHES);
  if (target) {
    const literal = protectedTarget(pushArgs, WRITE_PROTECTED_BRANCHES) !== null;
    return literal
      ? pushDenial(target)
      : `${pushDenial(target)} (The branch name in this command resolves to \`${target}\` here.)`;
  }

  // Forms that name no destination still have one. `--all`, `--branches`,
  // `--mirror` (Git accepts unambiguous prefixes of each) and a wildcard
  // refspec push every local branch, protected ones included.
  const positionals = resolved.filter((arg) => !arg.startsWith('-'));
  if (
    pushArgs.some((arg) => /^--(?:al|b|m)/.test(arg)) ||
    positionals.some((arg) => arg.includes('*'))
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
    const key = directories.join('\n');
    const move = checkoutMove(args, key, context.move?.key === key ? context.move : null);
    // Only a branch move is refused: `git checkout main -- path` restores
    // files, and a create flag starts a new branch that merely has the name.
    const target = move && !move.created ? (move.branch ?? move.candidate) : null;
    if (target && PROTECTED_BRANCHES.has(shortBranch(target)))
      return 'Switching this task checkout to `main` or `master` is forbidden.';
    // Remember where this command leaves the checkout, so a push later in the
    // same command line is judged against that branch.
    context.move = move ?? context.move;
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
      if (name === '--help') parsed.help = true;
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

/** The hint, when the refused REST call was an answer to a review thread. */
function reviewThreadHint(positionals, fields) {
  const [path = ''] = positionals;
  const answers =
    REVIEW_REPLY_PATH.test(path) ||
    (REVIEW_COMMENTS_PATH.test(path) &&
      fields.some((field) => field.split('=')[0] === 'in_reply_to'));
  return answers ? REVIEW_THREAD_HINT : '';
}

function dangerousGhApi(args, variables) {
  const { help, methods, fields, inputs, positionals } = parseGhApi(args);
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

  const hint = reviewThreadHint(positionals, fields);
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
  const reason = GH_FORBIDDEN_COMMANDS.get(`${group} ${action}`);
  if (!reason || isHelp(withoutFlagValues(args, GH_VALUE_FLAGS))) return null;
  return reason;
}

// ── One command line ─────────────────────────────────────────────────────────

/** The command line handed to a nested shell (`bash -lc "…"`, `pwsh -Command "…"`), or null. */
function nestedCommandLine(words, shell) {
  for (let index = 1; index < words.length; index++) {
    // What follows `-File script.ps1` are the script's own arguments.
    if (shell.dialect === 'powershell' && /^-f(?:i(?:le?)?)?$/i.test(words[index])) return null;
    if (shell.flag.test(words[index])) return words.slice(index + 1).join(' ');
  }
  return null;
}

/**
 * `context` is what the command line has established so far: `cwd`, the
 * directory it is in (with `previous` and `stack` for `cd -` and `popd`);
 * `move`, what the last `git checkout` / `git switch` did to the checked-out
 * branch; and `variables`, the ones it set to a value that can be read.
 */
function dangerousCommand(command, context, dialect) {
  const powershell = dialect === 'powershell';
  const text = command.replaceAll('\r\n', '\n');
  const entries = tokenize(powershell ? stripHereStrings(text) : stripHeredocs(text), dialect);
  // A subshell, a substitution and a nested shell start from what holds here.
  // Their directory changes and variables end with them. A branch they check
  // out does not: the checkout belongs to the repository, so it holds for the
  // directory they were started in.
  const inside = () => ({
    ...context,
    stack: [...context.stack],
    variables: new Map(context.variables),
  });
  const moveAfter = (inner, outer) =>
    inner.cwd !== null && outer.cwd !== null && resolve(inner.cwd) === resolve(outer.cwd)
      ? inner.move
      : outer.move;
  const outside = [];

  for (const part of splitCommands(entries, powershell)) {
    if (part.subshell === 'open') {
      outside.push(inside());
      continue;
    }
    if (part.subshell === 'close') {
      const outer = outside.pop();
      if (outer) Object.assign(context, outer, { move: moveAfter(context, outer) });
      continue;
    }
    for (const embedded of part.embedded) {
      const inner = inside();
      const reason = dangerousCommand(embedded, inner, dialect);
      if (reason) return reason;
      context.move = moveAfter(inner, context);
    }
    recordAssignments(part.words, context.variables);
    const words = commandWords(part.words);
    if (words.length === 0) continue;
    const executable = executableName(words[0]);

    const shell = NESTED_SHELLS.get(executable);
    if (shell) {
      const line = nestedCommandLine(words, shell);
      const inner = inside();
      const reason = line ? dangerousCommand(line, inner, shell.dialect) : null;
      if (reason) return reason;
      context.move = moveAfter(inner, context);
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

  const context = { cwd, previous: null, stack: [], move: null, variables: new Map() };
  const reason = dangerousCommand(String(command), context, dialect);
  if (reason) deny(reason);
});

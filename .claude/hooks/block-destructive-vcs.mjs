#!/usr/bin/env node
// PreToolUse/Bash+PowerShell hook: refuse destructive Git/GitHub operations
// regardless of where their flags appear.
//
// Native Codex rules remain useful for approval UX, but they match command
// prefixes. This hook is the order-independent backstop for force-pushes,
// history rewriting, destructive branch operations, direct mutation of
// `main` and `production`, PR merges, workflow dispatches and re-runs, secret
// and variable changes, and writes made through `gh api`.
//
// It guards against accidents and against the command shapes an agent types
// by habit. It is not a sandbox: the branch rulesets on GitHub are the control
// that holds for a command this file cannot read.

import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';

// Shells that take a command line as an argument, by how that line is read.
const SHELL_DIALECTS = new Map([
  ['bash', 'posix'],
  ['sh', 'posix'],
  ['zsh', 'posix'],
  ['cmd', 'posix'],
  ['pwsh', 'powershell'],
  ['powershell', 'powershell'],
]);
// Words that stand in front of a command without changing which command runs.
const SKIPPED_WORDS = new Set([
  'command',
  'nohup',
  'time',
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  '!',
]);
const XARGS_VALUE_FLAGS = new Set([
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
]);
const DIRECTORY_COMMANDS = new Set(['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location']);
const DIRECTORY_RETURNS = new Set(['popd', 'pop-location']);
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
  '-j',
  '--job',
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
// `gh <group> <action>` pairs an agent never runs. `gh run rerun` is here
// because a re-run of a deploy run deploys again, and a run id does not say
// which workflow it belongs to.
const GH_FORBIDDEN_COMMANDS = new Map([
  [
    'pr merge',
    'Agents must not merge pull requests; leave the final merge to the repository owner.',
  ],
  ['workflow run', 'Agents must not dispatch workflows; ask the repository owner to run it.'],
  ['workflow enable', OWNER_ONLY_WORKFLOW_SWITCH],
  ['workflow disable', OWNER_ONLY_WORKFLOW_SWITCH],
  [
    'run rerun',
    'Agents must not re-run workflow runs, because re-running a deploy run deploys again; ask the repository owner to re-run it.',
  ],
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
 * Drop text that is data, not commands: a commit message or PR body that
 * merely mentions a refused command must not trip the hook.
 *
 * POSIX shells: heredoc bodies. The delimiter may be any word (`EOF`,
 * `END-OF-BODY`), bare or quoted (`'EOF'`, `\EOF`); `<<<` is a here-string on
 * one line and opens nothing.
 * PowerShell: here-strings, from a line ending in `@'` or `@"` to the line
 * that starts with the matching `'@` or `"@`. Whatever follows the closing
 * mark on that line is a command again and is kept.
 */
function stripLiteralBodies(command, dialect) {
  const powershell = dialect === 'powershell';
  const kept = [];
  let closing = null;
  for (let line of String(command).split(/\r?\n/)) {
    if (closing !== null) {
      if (powershell) {
        if (!line.startsWith(closing)) continue;
        line = `${kept.pop()}''${line.slice(closing.length)}`;
        closing = null;
      } else {
        if (line.trim() === closing) closing = null;
        continue;
      }
    }
    if (powershell) {
      const open = line.match(/@(['"])\s*$/);
      if (open) {
        kept.push(line.slice(0, open.index));
        closing = `${open[1]}@`;
        continue;
      }
      kept.push(line);
      continue;
    }
    kept.push(line);
    const heredoc = line.match(/(?<!<)<<(?!<)-?\s*\\?(['"]?)([A-Za-z_][\w.-]*)\1/);
    if (heredoc) closing = heredoc[2];
  }
  return kept.join('\n');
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
 * as a command line of its own.
 *
 * The two dialects differ where it matters for hiding or inventing a command:
 * POSIX escapes with a backslash (inside double quotes only before `"`, `\`,
 * `$` and a backtick) and substitutes with backticks; PowerShell escapes with
 * a backtick. In both, the escape character before a line break continues the
 * line. A doubled quote inside a PowerShell string (`'it''s'`) reads as two
 * strings side by side, which is the same word.
 */
function tokenize(command, dialect) {
  const powershell = dialect === 'powershell';
  const escape = powershell ? '`' : '\\';
  const entries = [];
  let current = '';
  let started = false;
  let quote = null;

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
      // Before a line break it continues the line (every line break is `\n`
      // by now); as the last character it escapes nothing. Neither leaves a trace.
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

    if (quote !== null) {
      if (character === quote) quote = null;
      else if (quote === '"' && character === '$' && next === '(') {
        index = substitute(index, index + 2, closingParenthesis(command, index + 2));
      } else add(character);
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
      // `2>&1` and `&>file` are redirections; any other single `&` ends a command.
      const previous = command[index - 1];
      if (previous === '>' || previous === '<' || next === '>') add(character);
      else separate(character);
      continue;
    }
    if (';|()'.includes(character)) {
      separate(character);
      continue;
    }
    add(character);
  }

  push();
  return entries;
}

/**
 * Group entries into commands. A lone `{` or `}` groups commands and separates
 * them; PowerShell also accepts a script block glued to its first or last
 * word (`{git push}`), which `${name}` and `@{…}` are not. In a POSIX shell
 * `( … )` is a subshell, reported as `{ subshell }` marks so the caller can
 * give back the directory it started in.
 */
function splitCommands(entries, powershell) {
  const commands = [];
  let current = { words: [], embedded: [] };
  const flush = () => {
    if (current.words.length > 0 || current.embedded.length > 0) commands.push(current);
    current = { words: [], embedded: [] };
  };

  for (const entry of entries) {
    if (typeof entry !== 'string') {
      if (entry.embedded !== undefined) current.embedded.push(entry.embedded);
      else {
        flush();
        if (!powershell && entry.separator === '(') commands.push({ subshell: 'open' });
        if (!powershell && entry.separator === ')') commands.push({ subshell: 'close' });
      }
      continue;
    }
    if (entry === '{' || entry === '}') {
      flush();
      continue;
    }
    let word = entry;
    if (powershell) {
      // `{git` opens a script block and `HEAD}` closes one; a word holding
      // both braces (`{}`, `${name}`, `@{u}`) does neither.
      if (word.startsWith('{') && !word.includes('}')) {
        flush();
        word = word.slice(1);
      }
      if (word.endsWith('}') && !word.includes('{')) word = word.slice(0, -1);
    }
    if (word) current.words.push(word);
  }
  flush();
  return commands;
}

function skipAssignments(tokens, index) {
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index++;
  return index;
}

/**
 * The words of a command from its executable on: environment assignments,
 * a PowerShell assignment (`$out = git push …`), shell keywords and wrappers
 * such as `time`, `env`, `sudo` and `xargs` are stepped over.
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

    const name = word.toLowerCase();
    if (SKIPPED_WORDS.has(name)) {
      index++;
      while (words[index] === '--' || words[index] === '-p') index++;
      continue;
    }
    if (name === 'env') {
      index++;
      while (words[index]?.startsWith('-')) {
        const option = words[index++];
        if (['-C', '--chdir', '-S', '--split-string', '-u', '--unset'].includes(option)) index++;
      }
      continue;
    }
    if (name === 'sudo') {
      index++;
      while (words[index]?.startsWith('-')) {
        const option = words[index++];
        if (['-C', '-g', '-h', '-p', '-R', '-T', '-u'].includes(option)) index++;
      }
      continue;
    }
    if (name === 'xargs') {
      index++;
      while (words[index]?.startsWith('-')) {
        const option = words[index++];
        if (XARGS_VALUE_FLAGS.has(option)) index++;
      }
      continue;
    }
    break;
  }
  return words.slice(index);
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

// ── Where a command runs, and on which branch ────────────────────────────────

/**
 * The directory a `cd`, `pushd` or `Set-Location` leaves the command line in,
 * or null when none is named (`cd`, `cd -`). A target the shell still has to
 * expand (`$WT`, `wt-*`) comes back as a path that does not exist, where Git
 * cannot answer; see `git` below for what follows from that.
 */
function changedDirectory(cwd, args) {
  const named = args.find((arg) => !arg.startsWith('-') && arg.toLowerCase() !== '/d');
  if (named === undefined) return null;
  let target = named.replace(
    /^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$env:HOME)(?=$|[\\/])/i,
    () => homedir(),
  );
  // Git Bash spells a drive as `/c/…`; Node on Windows needs `c:/…`.
  if (process.platform === 'win32') {
    target = target.replace(/^\/([A-Za-z])(?=\/|$)/, (_, drive) => `${drive}:`);
  }
  if (isAbsolute(target)) return resolve(target);
  return cwd === null ? null : resolve(cwd, target);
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
 * branch.
 * A lone word is only a candidate: it may be a branch, a path, a tag or a
 * commit, and `movedBranch` asks Git which.
 */
function checkoutMove(allArgs, key) {
  const separator = allArgs.indexOf('--');
  if (separator !== -1 && separator < allArgs.length - 1) return null;
  const args = separator === -1 ? allArgs : allArgs.slice(0, separator);
  const create = args.findIndex((arg) => CHECKOUT_CREATE_FLAGS.has(arg));
  if (create !== -1) return args[create + 1] ? { key, branch: args[create + 1] } : null;

  const positionals = withoutFlagValues(args, CHECKOUT_VALUE_FLAGS).filter(
    (arg) => arg === '-' || !arg.startsWith('-'),
  );
  // Nothing named, or a tree-ish followed by paths: the branch stays.
  if (positionals.length !== 1) return null;
  const [word] = positionals;
  // `--track origin/production` creates and checks out `production`.
  if (args.some((arg) => arg === '-t' || /^--track(?:=|$)/.test(arg))) {
    return { key, branch: word.slice(word.indexOf('/') + 1) };
  }
  const previous = word === '-' ? 1 : Number(word.match(/^@\{-(\d+)\}$/)?.[1] ?? 0);
  return previous > 0 ? { key, previous } : { key, candidate: word };
}

/**
 * The branch an earlier checkout in this command line moves to, when that was
 * a real branch move in the same place as the push; otherwise null, and the
 * caller asks Git which branch is checked out now.
 */
function movedBranch(context, directories) {
  const move = context.move;
  if (!move || move.key !== directories.join('\n')) return null;
  if (move.branch) return move.branch;
  if (move.previous) {
    return git(context.cwd, directories, ['rev-parse', '--abbrev-ref', `@{-${move.previous}}`]) || null;
  }
  // A local branch, or the one remote-tracking branch Git would create it from.
  const local = git(context.cwd, directories, [
    'show-ref',
    '--verify',
    '--quiet',
    `refs/heads/${move.candidate}`,
  ]);
  if (local !== null) return move.candidate;
  const remote = git(context.cwd, directories, [
    'for-each-ref',
    '--count=1',
    '--format=%(refname)',
    `refs/remotes/*/${move.candidate}`,
  ]);
  return remote ? move.candidate : null;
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

/**
 * The protected branch an argument list names as a destination, or null.
 * Reads the part after the last colon, so every refspec spelling resolves the
 * same way: `production`, `HEAD:production`, `claude/x:refs/heads/production`,
 * `+main`, and the deleting form `:production`.
 */
function protectedTarget(args, branches) {
  for (const arg of args) {
    const destination = arg.split(':').at(-1)?.replace(/^\+/, '');
    const branch = destination?.replace(/^(?:refs\/)?heads\//, '');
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

/** True when a word still holds something the shell fills in at run time. */
function expands(word) {
  return /[$`]|%\w+%/.test(word);
}

function dangerousPush(args, directories, context) {
  const pushArgs = withoutRedirections(withoutFlagValues(args, PUSH_VALUE_FLAGS));
  if (isHelp(pushArgs) || isDryRun(pushArgs)) return null;
  if (hasForcePush(pushArgs))
    return 'Force-pushing is forbidden; push an ordinary follow-up commit instead.';
  const target = protectedTarget(pushArgs, WRITE_PROTECTED_BRANCHES);
  if (target) return pushDenial(target);

  // Forms that name no destination still have one. `--all`, `--branches`,
  // `--mirror` (Git accepts unambiguous prefixes of each) and a wildcard
  // refspec push every local branch, protected ones included.
  const positionals = pushArgs.filter((arg) => !arg.startsWith('-'));
  if (
    pushArgs.some((arg) => /^--(?:al|b|m)/.test(arg)) ||
    positionals.some((arg) => arg.includes('*'))
  ) {
    return 'Pushing every branch at once is forbidden because it can include `main` or `production`; push the task branch by name.';
  }

  const refspecs = positionals.slice(1).map((arg) => arg.replace(/^\+/, ''));
  if (refspecs.some((refspec) => refspec.includes(':') && expands(refspec.split(':').at(-1)))) {
    return 'The destination of this push is a shell expansion, so it cannot be checked; name the destination branch literally.';
  }
  // With no refspec, with `HEAD`, or with a source the shell fills in (the
  // usual one is `$(git branch --show-current)`), the destination is the
  // branch that is checked out: the one an earlier checkout in this command
  // line moves to, else the one Git reports now. When neither can be named the
  // push is allowed: refusing would block ordinary pushes from a directory the
  // hook cannot resolve, and the branch ruleset rejects a direct push anyway.
  const implicit =
    refspecs.length === 0 ||
    refspecs.some(
      (refspec) =>
        refspec === 'HEAD' || refspec === '@' || (!refspec.includes(':') && expands(refspec)),
    );
  if (implicit) {
    const branch = movedBranch(context, directories) ?? currentBranch(context.cwd, directories);
    if (WRITE_PROTECTED_BRANCHES.has(branch)) return pushDenial(branch);
  }
  return null;
}

function dangerousGit(words, context) {
  let index = 1;
  const directories = [];
  while (index < words.length && words[index].startsWith('-')) {
    const option = words[index++];
    if (option === '-C' && words[index]) directories.push(words[index]);
    if (GIT_GLOBAL_VALUE_FLAGS.has(option)) index++;
  }
  const subcommand = words[index++];
  const args = words.slice(index);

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
    args.some((arg) => arg === '-r' || /^--rebase(?:$|=)/.test(arg))
  ) {
    return '`git pull --rebase` is forbidden on shared task branches; pull without rebasing.';
  }
  if (subcommand === 'reset' && args.includes('--hard')) {
    return '`git reset --hard` is forbidden because it can discard workspace changes.';
  }
  if (subcommand === 'branch') {
    const deletesBranch = args.some((arg) => ['-d', '-D', '--delete'].includes(arg));
    const forcesBranch = args.some(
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
    const createsBranch = args.some((arg) =>
      ['-b', '-B', '-c', '-C', '--create', '--force-create'].includes(arg),
    );
    if (!createsBranch && protectedTarget(args, PROTECTED_BRANCHES))
      return 'Switching this task checkout to `main` or `master` is forbidden.';
    // Remember where this command leaves the checkout, so a push later in the
    // same command line is judged against that branch.
    context.move = checkoutMove(args, directories.join('\n')) ?? context.move;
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

function dangerousGhApi(args) {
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
      return 'GraphQL mutations through `gh api graphql` are forbidden; agents may only run read-only queries.';
    }
    return null;
  }

  if (methods.some((method) => method !== 'GET')) {
    return 'Agents may only read through `gh api`: requests with a method other than GET are forbidden. Ask the repository owner to make this change.';
  }
  if ((fields.length > 0 || inputs.length > 0) && methods.length === 0) {
    return 'A `gh api` call with `-f`, `-F` or `--input` is sent as a POST, and agents may only read through `gh api`. For a read, give no method and no body flag and put the parameters in the query string: `gh api "repos/OWNER/REPO/pulls?per_page=100"`.';
  }
  return null;
}

function dangerousGh(words) {
  const args = words.slice(skipOptions(words, 1, GH_GLOBAL_VALUE_FLAGS));
  if (args[0] === 'api') return dangerousGhApi(args.slice(1));

  // The command path, wherever its flags sit: `gh pr -R o/r merge 1` is `pr merge`.
  const [group, action] = withoutFlagValues(args, GH_GLOBAL_VALUE_FLAGS).filter(
    (arg) => !arg.startsWith('-'),
  );
  const reason = GH_FORBIDDEN_COMMANDS.get(`${group} ${action}`);
  if (!reason || isHelp(withoutFlagValues(args, GH_VALUE_FLAGS))) return null;
  return reason;
}

// ── One command line ─────────────────────────────────────────────────────────

function dangerousCommand(command, cwd, dialect) {
  // `cwd` follows `cd` and its relatives through the command line; `move` is
  // what the last `git checkout` / `git switch` did to the checked-out branch.
  const context = { cwd, move: null };
  const entries = tokenize(stripLiteralBodies(command, dialect), dialect);
  const outside = [];

  for (const part of splitCommands(entries, dialect === 'powershell')) {
    if (part.subshell === 'open') {
      outside.push({ cwd: context.cwd, move: context.move });
      continue;
    }
    if (part.subshell === 'close') {
      Object.assign(context, outside.pop());
      continue;
    }
    for (const embedded of part.embedded) {
      const reason = dangerousCommand(embedded, context.cwd, dialect);
      if (reason) return reason;
    }
    const words = commandWords(part.words);
    if (words.length === 0) continue;
    const executable = executableName(words[0]);

    const nested = SHELL_DIALECTS.get(executable);
    if (nested) {
      const flag = words.findIndex(
        (word, index) => index > 0 && /^(?:-[a-z]*c|-command|\/c)$/i.test(word),
      );
      if (flag !== -1 && words[flag + 1]) {
        const reason = dangerousCommand(words.slice(flag + 1).join(' '), context.cwd, nested);
        if (reason) return reason;
      }
      continue;
    }

    if (DIRECTORY_COMMANDS.has(executable)) {
      context.cwd = changedDirectory(context.cwd, words.slice(1));
      context.move = null;
    } else if (DIRECTORY_RETURNS.has(executable)) {
      context.cwd = null;
      context.move = null;
    } else if (executable === 'git') {
      const reason = dangerousGit(words, context);
      if (reason) return reason;
    } else if (executable === 'gh') {
      const reason = dangerousGh(words);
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

  const reason = dangerousCommand(String(command), cwd, dialect);
  if (reason) deny(reason);
});

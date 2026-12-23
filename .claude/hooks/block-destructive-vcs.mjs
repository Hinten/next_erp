#!/usr/bin/env node
// PreToolUse/Bash+PowerShell hook: refuse destructive Git/GitHub operations
// regardless of where their flags appear.
//
// Native Codex rules remain useful for approval UX, but they match command
// prefixes. This hook is the order-independent backstop for force-pushes,
// history rewriting, destructive branch operations, direct mutation of
// `main` and `production`, PR merges, workflow dispatches, and writes made
// through `gh api`.

import { spawnSync } from 'node:child_process';

const SHELLS = new Set([
  'bash',
  'cmd',
  'cmd.exe',
  'sh',
  'zsh',
  'pwsh',
  'powershell',
  'powershell.exe',
]);
const COMMAND_SEPARATORS = new Set(['&&', '||', ';', '|', '\n', '(', ')']);
const SIMPLE_WRAPPERS = new Set(['&', 'command', 'nohup']);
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
const GH_PR_MERGE_VALUE_FLAGS = new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  '-b',
  '--body',
  '-F',
  '--body-file',
  '-t',
  '--subject',
  '-A',
  '--author-email',
  '--match-head-commit',
]);
const GH_WORKFLOW_RUN_VALUE_FLAGS = new Set([
  ...GH_GLOBAL_VALUE_FLAGS,
  '-f',
  '--raw-field',
  '-F',
  '--field',
  '-r',
  '--ref',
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

function stripHeredocs(command) {
  const kept = [];
  let delimiter = null;
  for (const line of String(command).split(/\r?\n/)) {
    if (delimiter !== null) {
      if (line.trim() === delimiter) delimiter = null;
      continue;
    }
    kept.push(line);
    const match = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/);
    if (match) delimiter = match[2];
  }
  return kept.join('\n');
}

function tokenize(command) {
  const tokens = [];
  let current = '';
  let quote = null;

  const pushCurrent = () => {
    if (!current) return;
    tokens.push(current);
    current = '';
  };

  for (let index = 0; index < command.length; index++) {
    const character = command[index];

    if (quote !== null) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }

    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '\r') continue;
    if (character === '\n') {
      pushCurrent();
      tokens.push('\n');
      continue;
    }
    if (/\s/.test(character)) {
      pushCurrent();
      continue;
    }

    const pair = command.slice(index, index + 2);
    if (pair === '&&' || pair === '||') {
      pushCurrent();
      tokens.push(pair);
      index++;
      continue;
    }
    if ([';', '|', '(', ')'].includes(character)) {
      pushCurrent();
      tokens.push(character);
      continue;
    }
    current += character;
  }

  pushCurrent();
  return tokens;
}

function splitCommands(command) {
  const commands = [];
  let current = [];
  for (const token of tokenize(command)) {
    if (COMMAND_SEPARATORS.has(token)) {
      if (current.length > 0) commands.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length > 0) commands.push(current);
  return commands;
}

function skipAssignments(tokens, index) {
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index++;
  return index;
}

function commandIndex(tokens) {
  let index = skipAssignments(tokens, 0);
  while (index < tokens.length) {
    const wrapper = tokens[index]?.toLowerCase();
    if (SIMPLE_WRAPPERS.has(wrapper)) {
      index++;
      while (tokens[index] === '--' || tokens[index] === '-p') index++;
      continue;
    }
    if (wrapper === 'env') {
      index++;
      while (tokens[index]?.startsWith('-')) {
        const option = tokens[index++];
        if (['-C', '--chdir', '-S', '--split-string', '-u', '--unset'].includes(option)) index++;
      }
      index = skipAssignments(tokens, index);
      continue;
    }
    if (wrapper === 'sudo') {
      index++;
      while (tokens[index]?.startsWith('-')) {
        const option = tokens[index++];
        if (['-C', '-g', '-h', '-p', '-R', '-T', '-u'].includes(option)) index++;
      }
      continue;
    }
    break;
  }
  return index;
}

function skipOptions(tokens, index, valueFlags) {
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const option = tokens[index];
    index++;
    if (valueFlags.has(option)) index++;
  }
  return index;
}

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

/**
 * The branch checked out where the command runs, or null when there is none to
 * name (detached HEAD, not a repository, Git unavailable). spawnSync reports
 * those through its result, so nothing here throws.
 */
function currentBranch(cwd, directories) {
  const result = spawnSync(
    'git',
    [
      '-c',
      'safe.directory=*',
      ...directories.flatMap((directory) => ['-C', directory]),
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ],
    { cwd, encoding: 'utf8', timeout: 5000, windowsHide: true },
  );
  if (result.status !== 0) return null;
  return result.stdout.trim() || null;
}

function pushDenial(branch) {
  return branch === 'production'
    ? 'Direct pushes to `production` are forbidden because a push there starts a production deploy; open a pull request with `gh pr create --base production` instead.'
    : 'Direct pushes to `main` or `master` are forbidden; push the task branch instead.';
}

function isDryRun(args) {
  return args.includes('--dry-run') || args.some((arg) => /^-[^-]*n/.test(arg));
}

function dangerousGit(tokens, start, context) {
  let index = start + 1;
  const directories = [];
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const option = tokens[index++];
    if (option === '-C' && tokens[index]) directories.push(tokens[index]);
    if (GIT_GLOBAL_VALUE_FLAGS.has(option)) index++;
  }
  const subcommand = tokens[index++];
  const args = tokens.slice(index);

  if (subcommand === 'push' || subcommand === 'send-pack') {
    const pushArgs = withoutFlagValues(args, PUSH_VALUE_FLAGS);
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
    // With no refspec, or with `HEAD`, the destination is the branch that is
    // checked out: the one an earlier part of this command switches to, else
    // the one checked out now.
    const refspecs = positionals.slice(1).map((arg) => arg.replace(/^\+/, ''));
    if (refspecs.length === 0 || refspecs.some((refspec) => refspec === 'HEAD' || refspec === '@')) {
      const branch = context.branch ?? currentBranch(context.cwd, directories);
      if (WRITE_PROTECTED_BRANCHES.has(branch)) return pushDenial(branch);
    }
    return null;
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
    // same command line is judged against that branch. `--` marks a path
    // checkout, which moves nothing.
    const destination = args.find((arg) => !arg.startsWith('-'));
    if (destination && !args.includes('--')) context.branch = destination;
  }
  return null;
}

/** Read `gh api` arguments in any order, every spelling of each flag included. */
function parseGhApi(args) {
  const parsed = { help: false, methods: [], fields: [], inputs: [], positionals: [] };
  const record = (kind, value) => {
    if (kind === 'method') parsed.methods.push(String(value ?? '').toUpperCase());
    else if (kind === 'field') parsed.fields.push(String(value ?? ''));
    else if (kind === 'input') parsed.inputs.push(String(value ?? ''));
  };

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') {
      parsed.positionals.push(...args.slice(index + 1));
      break;
    }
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
    return 'A `gh api` call with `-f`, `-F` or `--input` is sent as a POST unless `--method GET` is given; agents may only read through `gh api`.';
  }
  return null;
}

function dangerousGh(tokens, start) {
  const index = skipOptions(tokens, start + 1, GH_GLOBAL_VALUE_FLAGS);
  const args = tokens.slice(index);
  if (args[0] === 'api') return dangerousGhApi(args.slice(1));

  // The command path, wherever its flags sit: `gh pr -R o/r merge 1` is `pr merge`.
  const [group, action] = withoutFlagValues(args, GH_GLOBAL_VALUE_FLAGS).filter(
    (arg) => !arg.startsWith('-'),
  );
  if (group === 'pr' && action === 'merge') {
    if (isHelp(withoutFlagValues(args, GH_PR_MERGE_VALUE_FLAGS))) return null;
    return 'Agents must not merge pull requests; leave the final merge to the repository owner.';
  }
  if (group === 'workflow' && action === 'run') {
    if (isHelp(withoutFlagValues(args, GH_WORKFLOW_RUN_VALUE_FLAGS))) return null;
    return 'Agents must not dispatch workflows; ask the repository owner to run it.';
  }
  return null;
}

function dangerousCommand(command, cwd) {
  // `branch` is set by a checkout or switch earlier in the same command line.
  const context = { cwd, branch: null };
  for (const part of splitCommands(stripHeredocs(command))) {
    const tokens = part;
    const start = commandIndex(tokens);
    const executable = tokens[start]?.toLowerCase();
    if (!executable) continue;

    if (SHELLS.has(executable)) {
      const commandFlag = tokens.findIndex(
        (token, index) =>
          index > start && ['-c', '-lc', '-command', '/c'].includes(token.toLowerCase()),
      );
      if (commandFlag !== -1 && tokens[commandFlag + 1]) {
        const nested = dangerousCommand(tokens.slice(commandFlag + 1).join(' '), cwd);
        if (nested) return nested;
      }
      continue;
    }

    if (executable === 'git' || executable === 'git.exe') {
      const reason = dangerousGit(tokens, start, context);
      if (reason) return reason;
    } else if (executable === 'gh' || executable === 'gh.exe') {
      const reason = dangerousGh(tokens, start);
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
  try {
    const payload = JSON.parse(raw);
    command = payload?.tool_input?.command ?? '';
    if (typeof payload?.cwd === 'string' && payload.cwd) cwd = payload.cwd;
  } catch (err) {
    if (err instanceof SyntaxError) process.exit(0);
    throw err;
  }
  if (!command) process.exit(0);

  const reason = dangerousCommand(command, cwd);
  if (reason) deny(reason);
});

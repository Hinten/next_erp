import { execFileSync } from 'node:child_process';
import { deepStrictEqual, match, ok } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./block-destructive-vcs.mjs', import.meta.url));

// The hook asks Git which branch is checked out when a push names none, and
// whether a word given to `git checkout` is a branch, so every case runs
// against a throwaway repository in a known state. Running against this
// checkout would make the suite depend on the branch CI happens to be on.
const CHECKOUTS = [];

/**
 * A repository with one commit, checked out on `branch` after `previous`
 * (so `@{-1}` is `previous`). It has the local branches listed in `locals`
 * and a remote-tracking `origin/production`.
 */
function checkoutOn(branch, { previous, locals }) {
  const directory = mkdtempSync(join(tmpdir(), 'vcs-hook-')).replaceAll('\\', '/');
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        directory,
        '-c',
        'user.name=hook-test',
        '-c',
        'user.email=hook-test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=',
        ...args,
      ],
      { stdio: 'pipe' },
    );
  execFileSync('git', ['init', '--quiet', directory]);
  git('symbolic-ref', 'HEAD', 'refs/heads/seed');
  git('commit', '--quiet', '--allow-empty', '-m', 'seed');
  for (const name of locals) git('branch', name);
  git('update-ref', 'refs/remotes/origin/production', 'HEAD');
  git('checkout', '--quiet', previous);
  git('checkout', '--quiet', branch);
  CHECKOUTS.push(directory);
  return directory;
}

const BRANCHES = ['claude/task', 'claude/other', 'production', 'main'];
const TASK_CHECKOUT = checkoutOn('claude/task', { previous: 'production', locals: BRANCHES });
const PRODUCTION_CHECKOUT = checkoutOn('production', { previous: 'claude/task', locals: BRANCHES });
const MAIN_CHECKOUT = checkoutOn('main', { previous: 'claude/task', locals: BRANCHES });
// `production` exists only as `origin/production` here, so `git checkout
// production` creates it from the remote-tracking branch.
const REMOTE_ONLY_CHECKOUT = checkoutOn('claude/task', {
  previous: 'claude/other',
  locals: ['claude/task', 'claude/other'],
});

after(() => {
  for (const directory of CHECKOUTS) rmSync(directory, { recursive: true, force: true });
});

function run(command, cwd = TASK_CHECKOUT, tool = 'Bash', env = {}) {
  const output = execFileSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ tool_name: tool, cwd, tool_input: { command } }),
    encoding: 'utf8',
    cwd,
    env: { ...process.env, ...env },
  }).trim();
  return output ? JSON.parse(output).hookSpecificOutput.permissionDecisionReason : null;
}

/** The same command line as PowerShell reads it. */
function runPowerShell(command, cwd = TASK_CHECKOUT) {
  return run(command, cwd, 'PowerShell');
}

describe('force-push and main mutation', () => {
  for (const command of [
    'git push --force origin HEAD',
    'git push origin HEAD --force',
    'git push origin claude/task --force-with-lease',
    'git push --force-with-lease=abc origin HEAD',
    'git push -uf origin HEAD',
    'git -C packages push origin HEAD -f',
    'sudo git push origin HEAD --force',
    'git push origin +HEAD:refs/heads/codex/task',
    'git push origin +codex/task',
    'env GIT_TERMINAL_PROMPT=0 git push origin HEAD --force',
    'nohup git push origin HEAD --force',
    '( git push origin HEAD --force )',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /Force-pushing/));
  }

  for (const command of [
    'git push origin main',
    'git push origin HEAD:main',
    'git push origin feature:refs/heads/main',
    'git push origin master',
    'git push origin HEAD:refs/heads/master',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /Direct pushes to `main`/));
  }
});

describe('pushes and deletions aimed at production', () => {
  for (const command of [
    'git push origin production',
    'git push -u origin production',
    'git push origin claude/x:production',
    'git push origin HEAD:production',
    'git push origin HEAD:refs/heads/production',
    'git push origin claude/x:heads/production',
    'git push origin production:production',
    'git push origin :production',
    'git push origin --delete production',
    'git push https://github.com/o/r.git claude/x:production',
    'git push origin claude/x:production -o --dry-run',
    'git push origin claude/x:production --push-option --help',
    'git push origin claude/x:production --push-option -n',
    'git send-pack origin HEAD:production',
    'git -C packages push origin HEAD:production',
    'bash -lc "git push origin claude/x:production"',
    'pwsh -Command "git push origin HEAD:production"',
    'pnpm test && git push origin claude/x:production',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /Direct pushes to `production`/));
  }

  // No destination is named, so it is the branch that is checked out.
  for (const command of [
    'git push',
    'git push origin',
    'git push origin HEAD',
    'git push -u origin HEAD',
    "git -c 'safe.directory=*' push -u origin HEAD",
    'git checkout -- README.md && git push',
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT), /Direct pushes to `production`/));
    it(`allows ${command} on a task checkout`, () => deepStrictEqual(run(command), null));
  }

  it('reads the checkout a -C option points at', () => {
    match(
      run(`git -C "${PRODUCTION_CHECKOUT}" push origin HEAD`),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(run(`git -C "${TASK_CHECKOUT}" push origin HEAD`, PRODUCTION_CHECKOUT), null);
  });

  // The checkout moves inside the command line, before the push runs.
  for (const command of [
    'git checkout production && git merge main && git push',
    'git switch production; git push origin HEAD',
    'git checkout production && git push -u origin HEAD',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /Direct pushes to `production`/));
  }

  for (const command of [
    'git checkout claude/task && git push origin HEAD',
    'git switch -c claude/next && git push -u origin HEAD',
    'git push origin claude/task',
  ]) {
    it(`allows ${command} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT), null));
  }

  for (const command of [
    'git push --all origin',
    'git push origin --all',
    'git push --branches origin',
    'git push origin --mirror',
    "git push origin 'refs/heads/*:refs/heads/*'",
  ]) {
    it(`blocks ${command}`, () => match(run(command), /every branch/));
  }

  for (const command of [
    'git branch -d production',
    'git branch --delete production',
    'git branch -d claude/merged production',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /Deleting `production`/));
  }

  for (const command of [
    'git checkout production',
    'git switch production',
    'git fetch origin production',
    'git merge origin/production',
    'git log origin/production..HEAD',
    'git push origin claude/some-branch',
    'git push -u origin claude/some-branch',
    'git push origin claude/production-fix',
    'git push origin HEAD:claude/production',
    'git push origin HEAD:refs/heads/claude/production',
    'git push -o ci.skip origin HEAD',
    'git push origin --delete claude/production-notes',
    'git branch -d claude/production-notes',
    'git commit -m "bump: never git push origin production"',
    'gh pr create --base production --title "Bump prod" --body "main into production"',
    'gh pr create --base production --head main --fill',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('GitHub API writes', () => {
  const methodCases = [
    'gh api -X POST repos/o/r/issues/1/comments -f body=hi',
    'gh api repos/o/r/issues/1/comments -f body=hi -X POST',
    'gh api -XPOST repos/o/r/issues/1/comments',
    'gh api -X=PATCH repos/o/r/pulls/1',
    'gh api -X delete repos/o/r/git/refs/heads/production',
    'gh api --method PUT repos/o/r/pulls/1/merge',
    'gh api --method=PUT repos/o/r/pulls/1/merge',
    'gh api repos/o/r/git/refs/heads/production --method DELETE',
    'gh api -iX POST repos/o/r/dispatches',
    'gh api -iXPOST repos/o/r/dispatches',
    'gh api --paginate --method PATCH repos/o/r',
    'gh api -X HEAD repos/o/r',
    'gh api -X GET -X POST repos/o/r/issues',
    'gh api -X POST repos/o/r/issues --jq -h',
    'gh api -X POST repos/o/r/issues -H --help',
    'gh --hostname github.com api -X POST repos/o/r/issues',
    'gh.exe api --method POST repos/o/r/issues',
    'GH_TOKEN=x gh api -X POST repos/o/r/issues',
    'bash -lc "gh api -X POST repos/o/r/issues"',
    'pwsh -Command "gh api repos/o/r/issues --method POST"',
    'git status && gh api -X PUT repos/o/r/actions/workflows/1/enable',
  ];
  for (const command of methodCases) {
    it(`blocks ${command}`, () => match(run(command), /method other than GET/));
  }

  for (const command of [
    'gh api repos/o/r/issues/1/comments -f body=hi',
    'gh api repos/o/r/issues/1/comments -fbody=hi',
    'gh api repos/o/r/pulls/1/comments/2/replies -F body=@reply.md',
    'gh api repos/o/r/pulls/1/comments --field body=hi --field in_reply_to=2',
    'gh api repos/o/r/issues/1/comments --raw-field body=hi',
    'gh api repos/o/r/issues/1/comments --raw-field=body=hi',
    'gh api repos/o/r/issues --input issue.json',
    'gh api repos/o/r/issues --input=-',
    'gh api -f ref=production repos/o/r/actions/workflows/deploy.yml/dispatches',
    "gh api https://api.github.com/graphql -f query='mutation { a }'",
  ]) {
    it(`blocks ${command}`, () => match(run(command), /sent as a POST/));
  }

  for (const command of [
    'gh api graphql -f query=\'mutation { resolveReviewThread(input: {threadId: "T_1"}) { thread { id } } }\'',
    "gh api graphql -F query='mutation { a }'",
    "gh api graphql --raw-field query='mutation Resolve($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }' -F id=T_1",
    "gh api graphql --raw-field=query='mutation{a}'",
    "gh api -f query='mutation { a }' graphql",
    "gh api graphql -X POST -f query='mutation { a }'",
    "gh api graphql -f query='query { viewer { login } } mutation M { a }'",
    'gh api graphql -f query="mutation { addComment(input: {subjectId: \\"I_1\\", body: \\"hi\\"}) { clientMutationId } }"',
    "gh api graphql -f query='# read only\nmutation { a }'",
  ]) {
    it(`blocks ${command}`, () => match(run(command), /GraphQL mutations/));
  }

  for (const command of [
    'gh api graphql -F query=@resolve.graphql',
    'gh api graphql --input body.json',
    'gh api graphql -f query="$(cat resolve.graphql)"',
    'gh api graphql -f query="$QUERY"',
    'gh api graphql -f query=$env:QUERY',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /cannot be checked as read-only/));
  }

  it('blocks a GraphQL call that sets another method', () => {
    match(run("gh api graphql -X DELETE -f query='{ viewer { login } }'"), /another HTTP method/);
  });

  for (const command of [
    'gh api repos/o/r/actions/runs/1/jobs',
    'gh api repos/o/r/pulls/1/comments',
    "gh api repos/o/r/pulls/1/comments --paginate --jq '.[] | {id, body}'",
    'gh api "repos/o/r/commits/abc/check-runs?per_page=100" --jq \'.check_runs[].name\'',
    'gh api -H "Accept: application/vnd.github+json" repos/o/r/rulesets/1',
    'gh api repos/o/r/git/ref/heads/production --jq .object.sha',
    "gh api -X GET search/issues -f q='repo:o/r is:open'",
    'gh api --method=get search/issues -f q=x',
    'gh api --method GET repos/o/r/issues -F per_page=5',
    "gh api graphql -f query='{ viewer { login } }'",
    "gh api graphql -f query='query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: 1) { reviewThreads(first: 50) { nodes { id isResolved } } } } }' -F owner=o -F name=r",
    'gh api graphql --paginate -f query=\'{ search(query: "mutation testing", type: ISSUE, first: 5) { issueCount } }\'',
    "gh api graphql -f query='{ __schema { mutationType { name } } }'",
    "gh api graphql -f query='{ repository(owner: \"o\", name: \"r\") { id } }' -f note='mutation'",
    'gh api --help',
    'gh api -X POST --help',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('workflow dispatch and merge, wherever the flags sit', () => {
  for (const command of [
    'gh workflow run deploy-functions-production.yml --ref production',
    'gh workflow run',
    'gh -R o/r workflow run deploy.yml',
    'gh workflow -R o/r run deploy.yml',
    'gh workflow run deploy.yml -f codebases=nfe -f dry_run=true',
    'gh workflow run deploy.yml -f -h',
    'gh workflow run deploy.yml --ref --help',
    'bash -lc "gh workflow run deploy.yml"',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /must not dispatch workflows/));
  }

  for (const command of [
    'gh pr -R o/r merge 1580',
    'gh pr merge 1580 --body --help',
    'gh pr merge 1580 -t -h --squash',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /must not merge/));
  }

  for (const command of [
    'gh workflow run --help',
    'gh workflow list',
    'gh workflow view deploy-functions-production.yml',
    'gh run list --workflow deploy-functions-production.yml',
    'gh run view 1 --log',
    'gh pr view 1580',
    'gh pr checks 1580 --watch',
    'gh pr comment 1580 --body "do not gh workflow run or gh api -X POST"',
    'gh pr create --base production --title x --body "then gh api -X POST repos/o/r/issues"',
    'git commit -m "refuse gh api -X POST and gh workflow run"',
    'echo "gh api graphql -f query=mutation"',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  it('ignores write examples inside a heredoc body', () => {
    deepStrictEqual(
      run(
        "gh pr create --base production --title x --body \"$(cat <<'EOF'\nRun gh api -X POST repos/o/r/issues, then gh workflow run deploy.yml.\ngit push origin HEAD:production\nEOF\n)\"",
      ),
      null,
    );
  });
});

describe('other destructive operations', () => {
  const cases = [
    ['git rebase origin/main', /Rebasing/],
    ['git pull --rebase origin main', /pull --rebase/],
    ['git pull --rebase=merges', /pull --rebase/],
    ['git pull -r origin main', /pull --rebase/],
    ['git reset HEAD --hard', /reset --hard/],
    ['git branch -D claude/old', /Force-deleting/],
    ['git branch --delete --force claude/old', /Force-deleting/],
    ['git branch --force claude/task HEAD~1', /Force-moving/],
    ['git branch -d main', /Deleting `main`/],
    ['git checkout main', /Switching.*`main`/],
    ['git switch main', /Switching.*`main`/],
    ['git checkout master', /Switching.*`main` or `master`/],
    ['gh pr merge 1580', /must not merge/],
    ['gh --repo Hinten/next_erp pr merge 1580', /must not merge/],
    ['pnpm test && git push origin HEAD --force', /Force-pushing/],
    ['bash -lc "git push origin HEAD --force"', /Force-pushing/],
    ['bash -lc "git push origin HEAD --force; true"', /Force-pushing/],
    ['bash -lc "git push origin HEAD --force && true"', /Force-pushing/],
    ["sh -c 'git push origin HEAD --force; true'", /Force-pushing/],
    ['pwsh -Command "git push origin HEAD --force; exit 0"', /Force-pushing/],
    ['bash -lc "git reset --hard origin/main; true"', /reset --hard/],
    ['bash -lc "gh pr merge 1583 --squash; true"', /must not merge/],
    ['cmd.exe /d /s /c git rebase origin/main', /Rebasing/],
    ['& git.exe reset --hard HEAD', /reset --hard/],
    ['gh.exe pr merge 1580', /must not merge/],
  ];

  for (const [command, expected] of cases) {
    it(`blocks ${command}`, () => match(run(command), expected));
  }
});

describe('safe and prose-only commands', () => {
  for (const command of [
    'git push origin HEAD',
    'git branch -d claude/merged',
    'git checkout -b claude/task main',
    'git switch -c claude/task main',
    'git rebase --abort',
    'git rebase --continue',
    'git rebase --quit',
    'git rebase --skip',
    'git rebase --help',
    'gh pr merge --help',
    'git push --dry-run --force origin HEAD',
    'gh pr view 1580',
    'git commit -m "never git push --force"',
    'echo "gh pr merge is forbidden"',
    "gh pr comment 1580 --body 'do not git reset --hard'",
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  it('ignores destructive examples inside a heredoc body', () => {
    deepStrictEqual(run("git commit -F- <<'EOF'\nNever run git push --force.\nEOF"), null);
  });

  it('emits a real PreToolUse denial', () => {
    ok(run('git push origin HEAD --force'));
  });
});

describe('the checkout a push runs in', () => {
  // A directory change earlier in the line decides which checkout a push
  // without a destination uses. The session directory here is on `main`.
  for (const [command, tool] of [
    [`cd "${TASK_CHECKOUT}" && git push -u origin HEAD`, 'Bash'],
    [`cd ${TASK_CHECKOUT}; git push`, 'Bash'],
    [`pushd ${TASK_CHECKOUT} && git push origin HEAD`, 'Bash'],
    [`cd ${TASK_CHECKOUT} && git status && git push -u origin "$(git branch --show-current)"`, 'Bash'],
    [`Set-Location ${TASK_CHECKOUT}; git push -u origin HEAD`, 'PowerShell'],
    [`Set-Location -Path "${TASK_CHECKOUT}"; git push`, 'PowerShell'],
    [`Push-Location ${TASK_CHECKOUT}; git push origin HEAD`, 'PowerShell'],
    [`sl ${TASK_CHECKOUT}; git push origin HEAD`, 'PowerShell'],
  ]) {
    it(`allows ${command} from a main checkout`, () =>
      deepStrictEqual(run(command, MAIN_CHECKOUT, tool), null));
  }

  for (const [command, tool] of [
    [`cd "${PRODUCTION_CHECKOUT}" && git push`, 'Bash'],
    [`cd ${PRODUCTION_CHECKOUT}; git push origin HEAD`, 'Bash'],
    [`pushd ${PRODUCTION_CHECKOUT} && git push -u origin HEAD`, 'Bash'],
    [`Set-Location ${PRODUCTION_CHECKOUT}; git push`, 'PowerShell'],
    [`Push-Location "${PRODUCTION_CHECKOUT}"; git push origin HEAD`, 'PowerShell'],
  ]) {
    it(`blocks ${command} from a task checkout`, () =>
      match(run(command, TASK_CHECKOUT, tool), /Direct pushes to `production`/));
  }

  it('follows a directory named through a flag or after an unknown one', () => {
    match(
      runPowerShell(`Set-Location -Path "${PRODUCTION_CHECKOUT}"; git push`),
      /Direct pushes to `production`/,
    );
    match(run(`cd /d "${PRODUCTION_CHECKOUT}" && git push`), /Direct pushes to `production`/);
    match(
      run(`popd; cd "${PRODUCTION_CHECKOUT}" && git push`),
      /Direct pushes to `production`/,
    );
  });

  it('blocks a push without a destination on a main checkout', () => {
    match(run('git push origin HEAD', MAIN_CHECKOUT), /Direct pushes to `main`/);
    match(run(`cd "${MAIN_CHECKOUT}" && git push`), /Direct pushes to `main`/);
  });

  it('resolves a relative directory against the session directory', () => {
    const parent = dirname(PRODUCTION_CHECKOUT);
    match(
      run(`cd ${basename(PRODUCTION_CHECKOUT)} && git push`, parent),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(run(`cd ${basename(TASK_CHECKOUT)} && git push`, parent), null);
  });

  it('expands the home directory', () => {
    const home = dirname(PRODUCTION_CHECKOUT);
    const env = { HOME: home, USERPROFILE: home };
    const production = basename(PRODUCTION_CHECKOUT);
    for (const target of [`~/${production}`, `"$HOME/${production}"`]) {
      match(
        run(`cd ${target} && git push`, TASK_CHECKOUT, 'Bash', env),
        /Direct pushes to `production`/,
      );
    }
    deepStrictEqual(
      run(`cd ~/${basename(TASK_CHECKOUT)} && git push`, MAIN_CHECKOUT, 'Bash', env),
      null,
    );
  });

  it('reads a Git Bash drive path', { skip: process.platform !== 'win32' }, () => {
    const gitBash = (directory) =>
      directory.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
    match(run(`cd ${gitBash(PRODUCTION_CHECKOUT)} && git push`), /Direct pushes to `production`/);
    deepStrictEqual(run(`cd ${gitBash(TASK_CHECKOUT)} && git push`, MAIN_CHECKOUT), null);
  });

  // When the directory cannot be named from the text, Git cannot be asked and
  // the push is allowed: refusing would block pushes from a worktree held in
  // a variable. The branch ruleset on GitHub rejects a direct push regardless.
  for (const command of [
    'cd "$WORKTREE" && git push -u origin HEAD',
    'cd /no/such/directory && git push',
    'cd - && git push',
    'popd; git push origin HEAD',
  ]) {
    it(`allows ${command}, whose directory it cannot resolve`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT), null));
  }

  it('keeps a directory change inside its subshell', () => {
    deepStrictEqual(run(`( cd "${PRODUCTION_CHECKOUT}" && git status ) && git push`), null);
    match(
      run(`( cd "${PRODUCTION_CHECKOUT}" && git push )`),
      /Direct pushes to `production`/,
    );
    match(
      run(`( cd "${TASK_CHECKOUT}" && git status ); git push origin HEAD`, PRODUCTION_CHECKOUT),
      /Direct pushes to `production`/,
    );
    // PowerShell parentheses group an expression; the location stays changed.
    match(
      runPowerShell(`(Set-Location "${PRODUCTION_CHECKOUT}"); git push`),
      /Direct pushes to `production`/,
    );
  });

  it('applies a checkout to the directory it ran in', () => {
    match(
      run(`cd "${TASK_CHECKOUT}" && git checkout production && git push`, MAIN_CHECKOUT),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(
      run(`git checkout production && cd "${TASK_CHECKOUT}" && git push`, MAIN_CHECKOUT),
      null,
    );
  });
});

describe('what a checkout does to the branch', () => {
  // A tree-ish followed by a path restores files; the branch stays.
  for (const command of [
    'git checkout production path/to/file && git commit -m x && git push origin HEAD',
    'git checkout production -- path/to/file && git push',
    'git checkout origin/production README.md docs && git push -u origin HEAD',
  ]) {
    it(`allows ${command} on a task checkout`, () => deepStrictEqual(run(command), null));
  }

  // None of these leaves `production`, so the push still goes there.
  for (const command of [
    'git checkout . && git push',
    'git checkout HEAD && git push',
    'git checkout README.md && git push origin HEAD',
    'git checkout no-such-branch; git push',
    'git checkout --detach && git push origin HEAD',
    'git checkout HEAD~1 && git push',
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT), /Direct pushes to `production`/));
  }

  for (const command of [
    'git checkout --track origin/production && git merge main && git push',
    'git checkout -t origin/production && git push origin HEAD',
    'git switch --track origin/production && git push',
    'git checkout - && git push',
    'git switch - && git push origin HEAD',
    'git checkout @{-1} && git push',
    'git checkout -B production && git push',
    'git checkout production -- && git push',
    'git -C . checkout production && git -C . push',
  ]) {
    it(`blocks ${command} on a task checkout`, () =>
      match(run(command), /Direct pushes to `production`/));
  }

  it('follows a checkout that creates the branch from its remote-tracking branch', () => {
    match(
      run('git checkout production && git push', REMOTE_ONLY_CHECKOUT),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(run('git checkout README.md && git push', REMOTE_ONLY_CHECKOUT), null);
  });

  for (const command of [
    'git checkout claude/other && git push origin HEAD',
    'git switch claude/other && git push',
    'git checkout - && git push',
    'git checkout -b claude/next && git push -u origin HEAD',
    'git checkout -b claude/next origin/production && git push -u origin HEAD',
  ]) {
    it(`allows ${command} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT), null));
  }

  it('does not carry a checkout over to a push in another directory', () => {
    deepStrictEqual(run(`git -C "${PRODUCTION_CHECKOUT}" checkout claude/other && git push`), null);
    match(
      run(`git checkout claude/other && git -C "${PRODUCTION_CHECKOUT}" push`),
      /Direct pushes to `production`/,
    );
  });
});

describe('a destination the shell fills in', () => {
  for (const [command, tool] of [
    ['git push -u origin "$(git branch --show-current)"', 'Bash'],
    ['git push -u origin $(git branch --show-current)', 'Bash'],
    ['git push origin `git branch --show-current`', 'Bash'],
    ['B=$(git branch --show-current); git push origin "$B"', 'Bash'],
    ['git push origin %BRANCH%', 'Bash'],
    ['git push origin @', 'Bash'],
    ['$b = git branch --show-current; git push origin $b', 'PowerShell'],
    ['git push -u origin "$(git branch --show-current)"', 'PowerShell'],
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT, tool), /Direct pushes to `production`/));
    it(`allows ${command} on a task checkout`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  for (const [command, tool] of [
    ['B=production; git push origin HEAD:$B', 'Bash'],
    ['git push origin "HEAD:${TARGET}"', 'Bash'],
    ['git push origin claude/x:refs/heads/$(cat branch.txt)', 'Bash'],
    ['git push origin HEAD:%TARGET%', 'Bash'],
    ['$b = "production"; git push origin HEAD:$b', 'PowerShell'],
  ]) {
    it(`blocks ${command}`, () => match(run(command, TASK_CHECKOUT, tool), /shell expansion/));
  }

  for (const command of [
    'git push origin "$B":claude/x',
    'git push "$REMOTE" claude/x',
    'git push origin claude/x 2>$null',
  ]) {
    it(`allows ${command} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT, 'PowerShell'), null));
  }
});

describe('text that is data, not a command', () => {
  const body = [
    "It's a fix for the release path.",
    'gh api -X POST repos/o/r/issues is refused',
    'gh workflow run deploy.yml is refused',
    'git push origin HEAD:production is refused',
  ];

  for (const [name, command] of [
    ['a single-quoted here-string', ["git commit -m @'", ...body, "'@"]],
    ['a double-quoted here-string', ['gh pr create --title x --body @"', ...body, '"@']],
    ['a here-string and more flags', ["gh pr create --body @'", ...body, "'@ --base production"]],
    ['two here-strings', ["git commit -m @'", ...body, "'@ -m @'", ...body, "'@"]],
  ]) {
    it(`ignores ${name} in PowerShell`, () =>
      deepStrictEqual(runPowerShell(command.join('\n')), null));
  }

  it('ignores a here-string body that holds no quote', () => {
    const plain = ['gh api -X POST repos/o/r/issues is refused', 'gh workflow run x.yml'];
    deepStrictEqual(runPowerShell(["git commit -m @'", ...plain, "'@"].join('\n')), null);
    deepStrictEqual(runPowerShell(['git commit -m @"', ...plain, '"@'].join('\n')), null);
  });

  for (const [name, command] of [
    ['on the next line', ["git commit -m @'", ...body, "'@", 'git push origin HEAD:production']],
    ['on its closing line', ["git commit -m @'", ...body, "'@; git push origin HEAD:production"]],
  ]) {
    it(`blocks a command after a here-string, ${name}`, () =>
      match(runPowerShell(command.join('\n')), /Direct pushes to `production`/));
  }

  for (const command of [
    ["git commit -F- <<'END-OF-BODY'", ...body, 'END-OF-BODY'].join('\n'),
    ['cat > notes.md <<EOF.1', ...body, 'EOF.1'].join('\n'),
    ['cat > notes.md <<\\EOF', ...body, 'EOF'].join('\n'),
    ['cat > notes.md <<-"EOF"', ...body, '\tEOF'].join('\n'),
    'git commit -m "it\'s a 5\\" fix; gh api -X POST is refused"',
    'git commit -m "a \\"quoted\\" word, then gh workflow run deploy.yml"',
    "git commit -m 'gh api -X POST \\' && echo done",
    'gh pr comment 1 --body "\\`gh api -X POST\\` is refused"',
    'gh api graphql -f query="{ search(query: \\"mutation testing\\", type: ISSUE, first: 5) { issueCount } }"',
    'grep foo <<< hello\ngit status',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  it('reads the line after a here-string as a command', () => {
    match(
      run('grep foo <<< hello\ngh api -X POST repos/o/r/issues'),
      /method other than GET/,
    );
  });

  it('reads the line after a heredoc as a command', () => {
    match(
      run(["git commit -F- <<'END-OF-BODY'", ...body, 'END-OF-BODY', 'gh workflow run x.yml'].join('\n')),
      /must not dispatch workflows/,
    );
  });

  it('keeps a PowerShell backslash literal, so a quote still closes', () => {
    match(
      runPowerShell('echo "C:\\temp\\" ; git push origin HEAD:production ; echo "done"'),
      /Direct pushes to `production`/,
    );
  });

  it('reads a doubled quote as one quote in PowerShell', () => {
    deepStrictEqual(runPowerShell("git commit -m 'it''s done; gh workflow run x.yml'"), null);
    deepStrictEqual(runPowerShell('git commit -m "say ""hi""; gh workflow run x.yml"'), null);
    deepStrictEqual(runPowerShell('git commit -m "a `"quoted`" word; gh workflow run x.yml"'), null);
  });
});

describe('a command spread over lines', () => {
  for (const [command, expected] of [
    ['gh api repos/o/r/pulls/1/merge \\\n  -X PUT \\\n  -f merge_method=squash', /method other than GET/],
    ['gh api repos/o/r/issues/1/comments \\\r\n  -f body=hi', /sent as a POST/],
    ['git push origin \\\n  claude/x:production', /Direct pushes to `production`/],
    ['gh workflow \\\n  run deploy.yml', /must not dispatch workflows/],
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => match(run(command), expected));
  }

  for (const [command, expected] of [
    ['gh api repos/o/r/pulls/1/merge `\n  -X PUT `\n  -f merge_method=squash', /method other than GET/],
    ['git push origin `\r\n  claude/x:production', /Direct pushes to `production`/],
  ]) {
    it(`blocks ${JSON.stringify(command)} in PowerShell`, () =>
      match(runPowerShell(command), expected));
  }

  it('drops an escape character that ends the command', () => {
    match(run('git push origin HEAD:production\\'), /Direct pushes to `production`/);
    match(runPowerShell('git push origin HEAD:production`'), /Direct pushes to `production`/);
  });

  it('allows a read spread over lines', () => {
    deepStrictEqual(run('gh api repos/o/r/pulls/1/comments \\\n  --paginate \\\n  --jq length'), null);
    deepStrictEqual(runPowerShell('gh api repos/o/r/pulls/1/comments `\n  --paginate'), null);
  });
});

describe('a command whose output is captured', () => {
  for (const [command, expected] of [
    ['ID="$(gh api repos/o/r/issues -f title=x --jq .id)"', /sent as a POST/],
    ['ID=$(gh api repos/o/r/issues -f title=x --jq .id)', /sent as a POST/],
    ['echo "$(gh pr merge 1 --squash)"', /must not merge/],
    ['echo "merged: $(gh pr merge 1 --squash --body "done (really)")"', /must not merge/],
    ['RESULT=`gh api -X POST repos/o/r/issues`', /method other than GET/],
    ['echo "`gh workflow run deploy.yml`"', /must not dispatch workflows/],
    ['echo "$(echo "$(git push origin HEAD:production)")"', /Direct pushes to `production`/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), expected));
  }

  for (const [command, expected] of [
    ['$resp = gh api repos/o/r/issues -f title=x | ConvertFrom-Json', /sent as a POST/],
    ['$out = git push origin HEAD:production 2>&1', /Direct pushes to `production`/],
    ['$env:RUN = gh workflow run deploy.yml', /must not dispatch workflows/],
    ['$resp=gh api -X POST repos/o/r/issues', /method other than GET/],
    ['$out += gh pr merge 1', /must not merge/],
    ['Write-Host "$(gh pr merge 1 --squash)"', /must not merge/],
  ]) {
    it(`blocks ${command} in PowerShell`, () => match(runPowerShell(command), expected));
  }

  // The substitution ends where the shell ends it, so the words after it are
  // still inside the message.
  for (const command of [
    'git commit -m "note $(echo ")") gh pr merge 1 is refused"',
    'git commit -m "note $(echo "a\\")b") gh pr merge 1 is refused"',
    "git commit -m \"note $(echo ')') gh pr merge 1 is refused\"",
    'git commit -m "run `date` first; gh pr merge 1 is refused"',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const command of [
    'SHA="$(git rev-parse HEAD)"',
    'echo "$(gh pr view 1 --json url --jq .url)"',
    'COUNT=`gh api repos/o/r/pulls/1/comments --jq length`',
    "git commit -m 'literal $(gh pr merge 1) and `gh workflow run x`'",
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const command of [
    '$b = git branch --show-current',
    '$runs = gh run list --limit 5 --json databaseId | ConvertFrom-Json',
    "git commit -m 'literal $(gh pr merge 1)'",
  ]) {
    it(`allows ${command} in PowerShell`, () => deepStrictEqual(runPowerShell(command), null));
  }
});

describe('keywords, wrappers and paths in front of a command', () => {
  for (const [command, expected] of [
    ['if true; then git push origin HEAD:production; fi', /Direct pushes to `production`/],
    ['if ! git diff --quiet; then git push origin HEAD:production; else true; fi', /Direct pushes/],
    ['if false; then true; else gh workflow run deploy.yml; fi', /must not dispatch workflows/],
    ['for id in 1 2; do gh api -X DELETE repos/o/r/issues/comments/$id; done', /method other than GET/],
    ['while true; do gh workflow run deploy.yml; done', /must not dispatch workflows/],
    ['until gh pr merge 1; do sleep 5; done', /must not merge/],
    ['{ git push origin HEAD:production; }', /Direct pushes to `production`/],
    ['time git push origin HEAD:production', /Direct pushes to `production`/],
    ['time -p gh pr merge 1', /must not merge/],
    ['echo 1 | xargs -I{} gh api -X DELETE repos/o/r/issues/comments/{}', /method other than GET/],
    ['echo 1 | xargs -n 1 gh pr merge', /must not merge/],
    ['git status & git push origin HEAD:production', /Direct pushes to `production`/],
    ['git fetch origin 2>&1 & gh workflow run deploy.yml', /must not dispatch workflows/],
    ['/usr/bin/git push origin HEAD:production', /Direct pushes to `production`/],
    ['/usr/local/bin/gh api -X POST repos/o/r/issues', /method other than GET/],
    ['"/c/Program Files/Git/cmd/git.exe" push origin HEAD:production', /Direct pushes to `production`/],
    ['/bin/bash -c "gh pr merge 1"', /must not merge/],
    ['"C:\\Program Files\\Git\\cmd\\git.exe" push origin HEAD:production', /Direct pushes to `production`/],
    ['bash -ec "gh pr merge 1"', /must not merge/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), expected));
  }

  for (const [command, expected] of [
    ['foreach ($i in 1..3) { gh api -X DELETE repos/o/r/issues/comments/$i }', /method other than GET/],
    ['1..3 | % { gh api -X DELETE repos/o/r/issues/comments/$_ }', /method other than GET/],
    ['1..3 | ForEach-Object {gh workflow run deploy.yml}', /must not dispatch workflows/],
    ['1..3 | ForEach-Object {git push origin HEAD:production}', /Direct pushes to `production`/],
    ['if ($true) { git push origin HEAD:production }', /Direct pushes to `production`/],
    ['& "C:\\Program Files\\GitHub CLI\\gh.exe" api -X POST repos/o/r/issues', /method other than GET/],
    ['& "C:\\Program Files\\Git\\cmd\\git.exe" push origin HEAD:production', /Direct pushes/],
    ['C:\\Tools\\gh.exe pr merge 1', /must not merge/],
  ]) {
    it(`blocks ${command} in PowerShell`, () => match(runPowerShell(command), expected));
  }

  it('reads the arguments after a redirection', () => {
    match(run('gh api repos/o/r/issues 2>&1 -X POST'), /method other than GET/);
    match(run('git push origin <&0 HEAD:production'), /Direct pushes to `production`/);
    match(run('git push origin &>push.log HEAD:production'), /Direct pushes to `production`/);
    match(run('git push origin > push.log HEAD:production'), /Direct pushes to `production`/);
    match(run('git push origin > push.log', PRODUCTION_CHECKOUT), /Direct pushes to `production`/);
  });

  for (const command of [
    'if git diff --quiet; then git push origin HEAD; fi',
    'for f in a b; do git add "$f"; done && git push -u origin HEAD',
    'git push origin HEAD 2>&1 | tail -5',
    'git push -u origin claude/x > push.log 2>&1',
    'git push origin HEAD &> push.log',
    'time git push origin claude/x',
    'git stash list | xargs -n 1 echo',
    'bash scripts/build.sh',
    'pwsh ./scripts/build.ps1 -Verbose',
    '/usr/bin/git push origin claude/x',
    'git log --format=%H HEAD@{1}..HEAD',
    'gh api "repos/o/r/pulls?state=open&per_page=5" --jq length',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const command of [
    'foreach ($f in $files) { git add $f }; git push origin HEAD',
    'git push origin ${branch}:claude/x',
    '$h = @{ a = 1 }; git push origin claude/x',
  ]) {
    it(`allows ${command} in PowerShell`, () => deepStrictEqual(runPowerShell(command), null));
  }
});

describe('workflow re-runs, workflow switches, secrets and variables', () => {
  for (const [command, expected] of [
    ['gh run rerun 123', /must not re-run workflow runs/],
    ['gh run rerun 123 --failed', /must not re-run workflow runs/],
    ['gh run -R o/r rerun 123 --job 4', /must not re-run workflow runs/],
    ['gh run rerun 123 --job --help', /must not re-run workflow runs/],
    ['gh workflow enable deploy.yml', /must not enable or disable workflows/],
    ['gh workflow disable deploy.yml', /must not enable or disable workflows/],
    ['gh secret set FUNCTIONS_ENV_NFE --env functions-production', /secrets or variables/],
    ['gh secret set NAME --body --help', /secrets or variables/],
    ['gh secret delete NAME', /secrets or variables/],
    ['gh secret remove NAME', /secrets or variables/],
    ['gh variable set DEPLOY_FUNCTIONS_AUTO --body true', /secrets or variables/],
    ['gh variable set NAME -e functions-production -b -h', /secrets or variables/],
    ['gh variable delete DEPLOY_FUNCTIONS_AUTO', /secrets or variables/],
    ['gh variable remove NAME', /secrets or variables/],
    ['Get-Content -Raw x | gh secret set NAME --env functions-production', /secrets or variables/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), expected));
  }

  for (const command of [
    'gh run rerun --help',
    'gh run view 123 --log-failed',
    'gh run list --workflow ci.yml --limit 5',
    'gh run watch 123',
    'gh workflow enable --help',
    'gh secret list',
    'gh secret set --help',
    'gh variable list',
    'gh variable get DEPLOY_FUNCTIONS_AUTO',
    'gh pr comment 1 --body "gh run rerun 123 and gh secret set X are refused"',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('flag values that spell a flag', () => {
  // Each of these flags takes a value, so the word after it is never `--help`,
  // `--dry-run` or a method on its own account.
  for (const flag of ['-t', '--template', '-q', '--jq', '-H', '--header', '-p', '--preview', '--cache', '--hostname']) {
    it(`blocks gh api -X POST repos/o/r/issues ${flag} --help`, () =>
      match(run(`gh api -X POST repos/o/r/issues ${flag} --help`), /method other than GET/));
    it(`allows gh api repos/o/r/issues ${flag} -XPOST`, () =>
      deepStrictEqual(run(`gh api repos/o/r/issues ${flag} -XPOST`), null));
  }

  for (const flag of ['-o', '--push-option', '--repo', '--receive-pack', '--exec']) {
    for (const value of ['--dry-run', '-n', '--help']) {
      it(`blocks git push origin HEAD:production ${flag} ${value}`, () =>
        match(run(`git push origin HEAD:production ${flag} ${value}`), /Direct pushes to `production`/));
    }
  }

  it('still honours a real --dry-run and --help', () => {
    deepStrictEqual(run('git push origin HEAD:production --help'), null);
    deepStrictEqual(run('git push -h', PRODUCTION_CHECKOUT), null);
    deepStrictEqual(run('git push --dry-run origin HEAD:production'), null);
    deepStrictEqual(run('git push -n origin HEAD:production -o ci.skip'), null);
    deepStrictEqual(run('git push --help'), null);
  });
});

describe('near misses that must stay allowed', () => {
  for (const command of [
    'git branch -r',
    'git log -r --oneline -5',
    'git reset HEAD~1',
    'git reset --soft HEAD~1',
    'git clean --hard',
    'gh api -h',
    'gh api -h -X POST repos/o/r/issues',
    'git push --tags',
    'git push origin --tags',
    'git push --atomic origin claude/a',
    'git push --follow-tags origin HEAD',
    'git push --no-verify origin claude/a',
    'git push --set-upstream origin claude/a',
    "gh api graphql -f query='{ viewer { login } } # mutation'",
    "gh api graphql -f query='{ viewer { login } }' -f note=mutation",
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const [command, expected] of [
    ["gh api graphql -f query='{ viewer { login } }' 'mutation { a }'", /GraphQL mutations/],
    ['gh api graphql -f query="`cat resolve.graphql`"', /cannot be checked as read-only/],
    ["gh api graphql -f query='`cat resolve.graphql`'", /cannot be checked as read-only/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), expected));
  }

  // The hook accepts an explicit GET with a body flag, which gh sends as query
  // parameters. The deny entries in .claude/settings.json and .grok/config.toml
  // refuse `-X` and `--method` in every position, so in a session this shape is
  // refused before the hook is asked: give no method and use the query string.
  for (const command of [
    "gh api -X GET search/issues -f q='repo:o/r is:open'",
    'gh api --method=get search/issues -f q=x',
    'gh api --method GET repos/o/r/issues -F per_page=5',
  ]) {
    it(`passes the hook, though the permission files refuse it: ${command}`, () =>
      deepStrictEqual(run(command), null));
  }

  it('names the working spelling when it refuses a body flag', () => {
    const reason = run('gh api repos/o/r/pulls -f per_page=100');
    match(reason, /query string/);
    ok(!/--method/.test(reason), 'the refusal must not suggest a flag the permission files refuse');
  });
});

describe('every entry of the lookup tables', () => {
  for (const command of [
    'bash -c "gh pr merge 1"',
    'sh -c "gh pr merge 1"',
    'zsh -c "gh pr merge 1"',
    'cmd /c "gh pr merge 1"',
    'pwsh -Command "gh pr merge 1"',
    'powershell -NoProfile -Command "gh pr merge 1"',
  ]) {
    it(`reads the command line given to a shell: ${command}`, () =>
      match(run(command), /must not merge/));
  }

  for (const word of ['command', 'nohup', 'time', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']) {
    it(`steps over ${word} in front of a command`, () =>
      match(run(`${word} gh pr merge 1`), /must not merge/));
  }

  for (const flag of [
    '-I', '-n', '-P', '-d', '-L', '-s', '-E', '-a',
    '--max-args', '--max-procs', '--max-lines', '--max-chars', '--delimiter', '--arg-file',
  ]) {
    it(`reads the value of xargs ${flag}`, () =>
      match(run(`echo 1 | xargs ${flag} X gh pr merge`), /must not merge/));
  }

  for (const flag of ['-C', '--chdir', '-S', '--split-string', '-u', '--unset']) {
    it(`reads the value of env ${flag}`, () =>
      match(run(`env ${flag} value gh pr merge 1`), /must not merge/));
  }

  for (const flag of ['-C', '-g', '-h', '-p', '-R', '-T', '-u']) {
    it(`reads the value of sudo ${flag}`, () =>
      match(run(`sudo ${flag} value gh pr merge 1`), /must not merge/));
  }

  for (const change of ['cd', 'chdir', 'pushd', 'Set-Location', 'sl', 'Push-Location']) {
    it(`follows ${change} into another checkout`, () =>
      match(
        runPowerShell(`${change} "${PRODUCTION_CHECKOUT}"; git push`),
        /Direct pushes to `production`/,
      ));
  }

  for (const back of ['popd', 'Pop-Location']) {
    it(`does not guess where ${back} returns to`, () =>
      deepStrictEqual(runPowerShell(`${back}; git push origin HEAD`, PRODUCTION_CHECKOUT), null));
  }

  for (const command of [
    'git checkout -b claude/next',
    'git checkout -B claude/next',
    'git checkout --orphan claude/next',
    'git switch -c claude/next',
    'git switch -C claude/next',
    'git switch --create claude/next',
    'git switch --force-create claude/next',
  ]) {
    it(`follows ${command} off a production checkout`, () =>
      deepStrictEqual(run(`${command} && git push -u origin HEAD`, PRODUCTION_CHECKOUT), null));
  }

  it('reads the value of git checkout --conflict', () => {
    match(
      run('git checkout --conflict diff3 production && git push'),
      /Direct pushes to `production`/,
    );
  });

  for (const flag of [
    '-C', '-c', '--config-env', '--exec-path', '--git-dir', '--namespace', '--super-prefix', '--work-tree',
  ]) {
    it(`reads the value of git ${flag}`, () =>
      match(run(`git ${flag} value push origin HEAD:production`), /Direct pushes to `production`/));
  }

  for (const flag of [
    '-R', '--repo', '--hostname', '-b', '--body', '-F', '--body-file', '--field', '-f', '--raw-field',
    '--env-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit', '-r', '--ref',
    '--repos', '-j', '--job', '-e', '--env', '-o', '--org', '-v', '--visibility', '-a', '--app',
  ]) {
    it(`reads --help after gh ${flag} as that flag's value`, () =>
      match(run(`gh secret set NAME ${flag} --help`), /secrets or variables/));
  }
});

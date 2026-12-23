import { execFileSync } from 'node:child_process';
import { deepStrictEqual, match, ok } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./block-destructive-vcs.mjs', import.meta.url));

// The hook asks Git which branch is checked out when a push names none, so
// every case runs against a throwaway repository on a known branch. Running
// against this checkout would make the suite depend on the branch CI happens
// to be on.
const CHECKOUTS = [];

function checkoutOn(branch) {
  const directory = mkdtempSync(join(tmpdir(), 'vcs-hook-'));
  execFileSync('git', ['init', '--quiet', directory]);
  execFileSync('git', ['-C', directory, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`]);
  CHECKOUTS.push(directory);
  return directory;
}

const TASK_CHECKOUT = checkoutOn('claude/task');
const PRODUCTION_CHECKOUT = checkoutOn('production');

after(() => {
  for (const directory of CHECKOUTS) rmSync(directory, { recursive: true, force: true });
});

function run(command, cwd = TASK_CHECKOUT) {
  const output = execFileSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }),
    encoding: 'utf8',
  }).trim();
  return output ? JSON.parse(output).hookSpecificOutput.permissionDecisionReason : null;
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

import { execFileSync, spawnSync } from 'node:child_process';
import { deepStrictEqual, match, ok } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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
 * (so `@{-1}` is `previous`). It has the local branches listed in `locals`,
 * a remote-tracking `origin/production` and an `apps/web` directory.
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
  mkdirSync(join(directory, 'apps/web'), { recursive: true });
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

// The hook allows more in a cloud session, so a case says so itself: the suite
// must give the same answers when it runs inside one.
delete process.env.CLAUDE_CODE_REMOTE;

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

/** The same command line in a cloud session (Claude Code on the web). */
function runInCloud(command, tool = 'Bash') {
  return run(command, TASK_CHECKOUT, tool, { CLAUDE_CODE_REMOTE: 'true' });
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

  // A refused REST answer to a review thread says which call is allowed. The
  // desktop app's review-comment message names the REST form, so without the
  // hint an agent reads "may only read" and leaves the thread unanswered.
  const HINTED_COMMAND = /`(gh api graphql -f query='mutation[^`]*)`/;
  for (const command of [
    'gh api repos/o/r/pulls/1/comments/2/replies -f body=done',
    'gh api repos/o/r/pulls/1/comments/2/replies -F body=@reply.md',
    'gh api -X POST repos/o/r/pulls/1/comments/2/replies -f body=done',
    'gh api --method POST /repos/o/r/pulls/1/comments/2/replies --input reply.json',
    'gh api repos/o/r/pulls/1/comments --field body=hi --field in_reply_to=2',
    'gh api repos/o/r/pulls/1/comments -f body=hi -F in_reply_to=2 -X POST',
  ]) {
    it(`points ${command} at the review thread mutations`, () => {
      const reason = run(command);
      match(reason, /may only read through `gh api`/);
      match(reason, /resolveReviewThread/);
      // The command it suggests is one the hook lets through.
      const [, suggested] = reason.match(HINTED_COMMAND) ?? [];
      ok(suggested, 'the refusal holds a command to copy');
      match(suggested, /addPullRequestReviewThreadReply/);
      deepStrictEqual(run(suggested), null);
      deepStrictEqual(runPowerShell(suggested), null);
    });
  }

  // Near misses: a refused write that answers no review thread gets no hint.
  for (const command of [
    'gh api repos/o/r/issues/1/comments -f body=hi',
    'gh api repos/o/r/pulls/1/comments --field body=hi --field line=3',
    'gh api -X POST repos/o/r/pulls/1/comments -f body=hi',
    'gh api -X DELETE repos/o/r/pulls/comments/2',
    'gh api -X PUT repos/o/r/pulls/1/merge',
    'gh api repos/o/r/pulls/1/reviews -f event=APPROVE',
    'gh api repos/o/r/issues/1/comments/2/replies -f body=hi',
    'gh api repos/o/r/pulls/1/comments/2/reactions -f content=heart',
  ]) {
    it(`gives ${command} no review thread hint`, () => {
      const reason = run(command);
      match(reason, /may only read through `gh api`/);
      ok(!/GraphQL/.test(reason), reason);
    });
  }

  it('keeps sending a refused write that is no thread answer to the owner', () =>
    match(run('gh api -X POST repos/o/r/issues'), /Ask the repository owner/));

  for (const command of [
    "gh api graphql -F query='mutation { a }'",
    "gh api graphql --raw-field=query='mutation{a}'",
    "gh api -f query='mutation { a }' graphql",
    "gh api graphql -X POST -f query='mutation { a }'",
    "gh api graphql -f query='query { viewer { login } } mutation M { a }'",
    'gh api graphql -f query="mutation { addComment(input: {subjectId: \\"I_1\\", body: \\"hi\\"}) { clientMutationId } }"',
    "gh api graphql -f query='# read only\nmutation { a }'",
  ]) {
    it(`blocks ${command}`, () => match(run(command), /GraphQL mutations/));
  }

  // The two review-thread writes are the only GraphQL mutations an agent may run.
  const RESOLVE = 'resolveReviewThread(input: {threadId: "T_1"}) { thread { isResolved } }';
  const REPLY =
    'addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: "T_1", body: "Fixed in abc123"}) { comment { url } }';
  const MERGE = 'mergePullRequest(input: {pullRequestId: "P_1"}) { clientMutationId }';

  for (const command of [
    `gh api graphql -f query='mutation { ${RESOLVE} }'`,
    `gh api graphql -f query='mutation { ${REPLY} }'`,
    `gh api graphql -X POST -f query='mutation Done { a: ${REPLY} b: ${RESOLVE} }'`,
    `gh api -f query='mutation { ${RESOLVE} }' graphql`,
    `gh api graphql -f query='mutation{resolveReviewThread(input:{threadId:"T_1"}){thread{id}}}'`,
    "gh api graphql --raw-field query='mutation Resolve($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }' -F id=T_1",
    "gh api graphql -f query='mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { url } } }' -F thread=T_1 -f body='Fixed in abc123, it costs R$ 10'",
    "gh api graphql -f query='mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { url } } }' -F thread=T_1 -F body=@reply.md",
    // Text inside a string literal is data: a reply may quote anything.
    'gh api graphql -f query=\'mutation { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: "T_1", body: "the mutation { mergePullRequest } of #12 \\" } mergePullRequest {"}) { comment { url } } }\'',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const command of [
    `gh api graphql -f query='mutation { ${MERGE} }'`,
    // The name decides, never the alias, and one refused field refuses the call.
    `gh api graphql -f query='mutation { resolveReviewThread: ${MERGE} }'`,
    `gh api graphql -f query='mutation { ${RESOLVE} ${MERGE} }'`,
    `gh api graphql -f query='mutation { ${MERGE} ${RESOLVE} }'`,
    `gh api graphql -f query='mutation { a: ${RESOLVE} resolveReviewThread: ${MERGE} }'`,
    // Near-miss names.
    'gh api graphql -f query=\'mutation { unresolveReviewThread(input: {threadId: "T_1"}) { thread { id } } }\'',
    'gh api graphql -f query=\'mutation { addPullRequestReviewComment(input: {body: "x"}) { comment { id } } }\'',
    'gh api graphql -f query=\'mutation { addPullRequestReview(input: {pullRequestId: "P_1", event: APPROVE}) { clientMutationId } }\'',
    'gh api graphql -f query=\'mutation { deletePullRequestReviewComment(input: {id: "C_1"}) { clientMutationId } }\'',
    'gh api graphql -f query=\'mutation { resolvereviewthread(input: {threadId: "T_1"}) { thread { id } } }\'',
    'gh api graphql -f query=\'mutation { resolveReviewThread2(input: {threadId: "T_1"}) { thread { id } } }\'',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /are forbidden, except/));
  }

  for (const [command, reason] of [
    // Text GitHub would read differently from this hook is refused unread.
    [
      `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: """a"b"""}) { thread { id } } mergePullRequest(input: {commitHeadline: """c"d"""}) { clientMutationId } }'`,
      /block string/,
    ],
    [`gh api graphql -f query='mutation { ${RESOLVE} # done\n }'`, /holds a comment/],
    [
      'gh api graphql -f query=\'mutation { resolveReviewThread(input: {threadId: "T_1}) { thread { id } } }\'',
      /unclosed string/,
    ],
    // One operation and nothing else.
    [`gh api graphql -f query='mutation A { ${RESOLVE} } mutation B { ${MERGE} }'`, /one `mutation/],
    [`gh api graphql -f query='mutation { ${RESOLVE} } query { viewer { login } }'`, /one `mutation/],
    [
      `gh api graphql -f query='mutation { ...F } fragment F on Mutation { ${MERGE} }'`,
      /one `mutation/,
    ],
    [`gh api graphql -f query='mutation { ... on Mutation { ${MERGE} } }'`, /one `mutation/],
    [`gh api graphql -f query='mutation { ... on Mutation { ${RESOLVE} } }'`, /one `mutation/],
    [
      'gh api graphql -f query=\'mutation { resolveReviewThread(input: {threadId: "T_1"}) @skip(if: false) { thread { id } } }\'',
      /one `mutation/,
    ],
    [`gh api graphql -f query='mutation @live { ${RESOLVE} }'`, /one `mutation/],
    [`gh api graphql -f query='mutation { ${RESOLVE}'`, /one `mutation/],
    [`gh api graphql -f query='mutation { ${RESOLVE} } }'`, /one `mutation/],
    [
      'gh api graphql -f query=\'mutation { resolveReviewThread(input: {threadId: "T_1"}] { thread { id } } }\'',
      /one `mutation/,
    ],
    ["gh api graphql -f query='mutation { }'", /one `mutation/],
    [`gh api graphql -f query='MUTATION { ${RESOLVE} }'`, /one `mutation/],
    [`gh api graphql -f query='{ viewer { login } } mutation { ${RESOLVE} }'`, /one `mutation/],
    // One document, in one field.
    [
      `gh api graphql -f query='mutation { ${RESOLVE} }' -f query='mutation { ${MERGE} }'`,
      /one `-f query=/,
    ],
    [`gh api graphql -f query='mutation { ${RESOLVE} }' 'mutation { ${MERGE} }'`, /one `-f query=/],
    // `$` is where a double-quoted word would let the shell rewrite the text.
    [
      'gh api graphql -f query=\'mutation { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: "T_1", body: "it costs $X"}) { comment { url } } }\'',
      /string literal holds/,
    ],
    [
      "gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }'",
      /supply every variable/,
    ],
    [
      "gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }' -F other=T_1",
      /supply every variable/,
    ],
    [
      "gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: $}) { thread { id } } }' -F id=T_1",
      /supply every variable/,
    ],
    [
      "id=T_1; gh api graphql -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id } } }' -F id=T_1",
      /shell variable/,
    ],
    [
      // PowerShell reads `$Id` and `$id` as one variable, so the names are folded.
      "export id=T_1 && gh api graphql -f query='mutation($Id: ID!) { resolveReviewThread(input: {threadId: $Id}) { thread { id } } }' -F Id=T_1",
      /shell variable/,
    ],
  ]) {
    it(`blocks ${command}`, () => {
      match(run(command), /GraphQL mutations/);
      match(run(command), reason);
    });
  }

  it('reads a review-thread mutation the same way from PowerShell', () => {
    deepStrictEqual(runPowerShell(`gh api graphql -f query='mutation { ${RESOLVE} }'`), null);
    match(
      runPowerShell(`gh api graphql -f query='mutation { ${MERGE} }'`),
      /are forbidden, except/,
    );
  });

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

// A cloud session's GitHub proxy refuses GraphQL, so `gh pr create` and the
// review thread mutations fail there and three REST calls stand in for them.
describe('pull request writes in a cloud session', () => {
  const CREATE = "gh api repos/o/r/pulls -f title='feat: x' -f head=claude/task -f base=main";
  const REPLY = 'gh api repos/o/r/pulls/12/comments/34/replies';
  const RESOLVE = 'gh api repos/o/r/pulls/12/ccr/comments/34/resolve';

  for (const command of [
    CREATE,
    `${CREATE} -F draft=true -F body=@/tmp/pr.md --jq '"\\(.number) \\(.html_url)"'`,
    `${CREATE} -f body='fixes -X DELETE'`,
    `${CREATE} -X POST`,
    'gh api /repos/Some-Org/next_erp.js/pulls -ftitle=x -fhead=y -fbase=production',
    `${REPLY} -f body='Fixed in abc123'`,
    `${REPLY} -F body=@reply.md --method POST`,
    `${RESOLVE} -X POST`,
    `${RESOLVE} --method=POST`,
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(runInCloud(command), null));
    it(`blocks ${command} on the desktop`, () => match(run(command), /may only read through/));
  }

  it('reads the calls the same way from PowerShell', () => {
    deepStrictEqual(runInCloud(CREATE, 'PowerShell'), null);
    match(runPowerShell(CREATE), /may only read through/);
  });

  // Only the session's own environment counts, and only the value `true`.
  for (const command of [
    `CLAUDE_CODE_REMOTE=true ${CREATE}`,
    `export CLAUDE_CODE_REMOTE=true; ${CREATE}`,
    `env CLAUDE_CODE_REMOTE=true ${RESOLVE} -X POST`,
  ]) {
    it(`blocks ${command} on the desktop`, () => match(run(command), /may only read through/));
  }
  for (const value of ['', 'false', '0', '1']) {
    it(`is no cloud session with CLAUDE_CODE_REMOTE=${value || '(empty)'}`, () =>
      match(
        run(CREATE, TASK_CHECKOUT, 'Bash', { CLAUDE_CODE_REMOTE: value }),
        /may only read through/,
      ));
  }

  for (const command of [
    // Other writes on a pull request.
    'gh api repos/o/r/pulls/12/merge -X PUT',
    'gh api repos/o/r/pulls/12/ccr/auto_merge -X PUT',
    'gh api repos/o/r/pulls/12/ccr/ready_for_review -X POST',
    'gh api repos/o/r/pulls/12/ccr/comments/34/unresolve -X POST',
    'gh api repos/o/r/pulls/12/reviews -f event=APPROVE',
    'gh api repos/o/r/pulls/12/comments -f body=hi -F in_reply_to=34',
    'gh api repos/o/r/pulls/12 -X PATCH -f title=x',
    'gh api repos/o/r/pulls/12 -f title=x -f head=y -f base=main',
    // Other writes.
    'gh api repos/o/r/issues/12/comments -f body=hi',
    'gh api repos/o/r/issues -f title=x -f head=y -f base=main',
    'gh api repos/o/r/merges -f base=main -f head=y',
    'gh api repos/o/r/git/refs -f ref=refs/heads/x -f sha=1',
    'gh api repos/o/r/actions/workflows/deploy.yml/dispatches -f ref=production',
    // Another method on an accepted path; the last method given is the one sent.
    `${CREATE} -X PUT`,
    `${REPLY} -X DELETE -f body=x`,
    `${RESOLVE} -X DELETE`,
    `${RESOLVE} -X POST -X DELETE`,
    // Fields: an unknown one, a missing one, one hidden in a file.
    `${CREATE} -f issue=5`,
    `${CREATE} -F maintainer_can_modify=true`,
    'gh api repos/o/r/pulls -f title=x -f head=y',
    'gh api repos/o/r/pulls -f title=x -f base=main',
    'gh api repos/o/r/pulls -f head=y -f base=main',
    'gh api repos/o/r/pulls --input pr.json',
    `${CREATE} --input pr.json`,
    `${REPLY} -X POST`,
    `${REPLY} -f body=x -f commit_id=1`,
    `${RESOLVE} -f body=x`,
    // The path, read whole: no query string, no longer path, no second path,
    // no other host, and numbers that are written out.
    "gh api 'repos/o/r/pulls?x=1' -f title=x -f head=y -f base=main",
    'gh api repos/o/r/pulls/ -f title=x -f head=y -f base=main',
    'gh api x/repos/o/r/pulls -f title=x -f head=y -f base=main',
    'gh api repos/../r/pulls -f title=x -f head=y -f base=main',
    'gh api repos/o/../pulls -f title=x -f head=y -f base=main',
    'gh api https://api.github.com/repos/o/r/pulls -f title=x -f head=y -f base=main',
    `${CREATE} repos/o/r/merges`,
    `${REPLY}/5 -f body=x`,
    `${RESOLVE}/x -X POST`,
    'gh api x/repos/o/r/pulls/12/comments/34/replies -f body=x',
    'gh api x/repos/o/r/pulls/12/ccr/comments/34/resolve -X POST',
    'gh api repos/o/r/pulls/$PR/comments/34/replies -f body=x',
    'gh api repos/o/r/pulls/12/comments/$ID/replies -f body=x',
    'gh api repos/o/r/pulls/$PR/ccr/comments/34/resolve -X POST',
    'gh api repos/o/r/pulls/12/ccr/comments/$ID/resolve -X POST',
    'for id in 34 35; do gh api repos/o/r/pulls/12/ccr/comments/$id/resolve -X POST; done',
  ]) {
    it(`still blocks ${command}`, () => match(runInCloud(command), /may only read through/));
  }

  it('still blocks the other refused commands', () => {
    match(runInCloud('gh pr merge 12'), /must not merge/);
    match(runInCloud('git push origin HEAD:production'), /Direct pushes to `production`/);
    match(runInCloud('git push --force origin HEAD'), /Force-pushing/);
  });

  // Reading CI and the threads needs no exception.
  for (const command of [
    'gh api "repos/o/r/commits/abc123/check-runs?per_page=100"',
    'gh api repos/o/r/pulls/12/ccr/review_threads',
    'gh api repos/o/r/actions/jobs/1/logs',
    'gh run view 1 --log-failed',
  ]) {
    it(`allows ${command}`, () => {
      deepStrictEqual(runInCloud(command), null);
      deepStrictEqual(run(command), null);
    });
  }

  // A hint names a command the hook lets through where the hint is given.
  const filled = (text) =>
    text
      .replaceAll('OWNER/REPO', 'o/r')
      .replaceAll('NUMBER', '12')
      .replaceAll('COMMENT_ID', '34')
      .replaceAll('BRANCH', 'claude/task')
      .replaceAll('FILE', 'pr.md');
  const suggested = (reason) =>
    [...reason.matchAll(/`(gh (?:api repos\/OWNER\/REPO|pr create)[^`]*)`/g)]
      .map(([, command]) => filled(command))
      .filter((command) => !command.includes('per_page'));

  for (const [command, count] of [
    ['gh api repos/o/r/pulls --input pr.json', 1],
    ['gh api repos/o/r/pulls -X POST', 1],
    ['gh api repos/o/r/pulls/12/comments -f body=hi -F in_reply_to=34', 3],
    [`${REPLY} --input reply.json`, 3],
    [`${RESOLVE} -f body=x`, 3],
  ]) {
    it(`names the allowed form when it refuses ${command}`, () => {
      const reason = runInCloud(command);
      // Neither GraphQL nor `gh pr create`, which is GraphQL, works there.
      ok(!/GraphQL|gh pr create/.test(reason), reason);
      const commands = suggested(reason);
      deepStrictEqual(commands.length, count, reason);
      for (const allowed of commands) deepStrictEqual(runInCloud(allowed), null, allowed);
    });
  }

  it('names the desktop forms on the desktop', () => {
    deepStrictEqual(suggested(run(CREATE)), ['gh pr create']);
    match(run(`${RESOLVE} -X POST`), /resolveReviewThread/);
  });

  for (const command of [
    'gh api repos/o/r/pulls/12 -X PATCH -f title=x',
    'gh api repos/o/r/issues/12/comments -f body=hi',
    'gh api repos/o/r/pulls/12/ccr/comments/34/unresolve -X POST',
  ]) {
    it(`gives ${command} no hint`, () => {
      deepStrictEqual(suggested(runInCloud(command)), []);
      deepStrictEqual(suggested(run(command)), []);
    });
  }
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
    'cd && git push',
    'cd -P && git push',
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
  // The command line asks Git for the checked-out branch, so the hook does too.
  for (const [command, tool] of [
    ['git push -u origin "$(git branch --show-current)"', 'Bash'],
    ['git push -u origin $(git branch --show-current)', 'Bash'],
    ['git push origin `git branch --show-current`', 'Bash'],
    ['git push origin "$(git rev-parse --abbrev-ref HEAD)"', 'Bash'],
    ['git push origin "$(git symbolic-ref --short HEAD)"', 'Bash'],
    ['git push origin "HEAD:$(git branch --show-current)"', 'Bash'],
    ['B=$(git branch --show-current); git push origin "$B"', 'Bash'],
    ['B="$(git branch --show-current)" && git push origin "HEAD:refs/heads/${B}"', 'Bash'],
    ['export B=`git branch --show-current`; git push origin $B', 'Bash'],
    ['git push origin @', 'Bash'],
    ['$b = git branch --show-current; git push origin $b', 'PowerShell'],
    ['$B=git branch --show-current; git push origin "HEAD:$b"', 'PowerShell'],
    ['git push -u origin "$(git branch --show-current)"', 'PowerShell'],
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT, tool), /Direct pushes to `production`/));
    it(`allows ${command} on a task checkout`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  // A variable the command line itself sets to a literal is read as that literal.
  for (const [command, tool, branch] of [
    ['B=production; git push origin HEAD:$B', 'Bash', 'production'],
    ['export B=production && git push origin "HEAD:${B}"', 'Bash', 'production'],
    ['A=claude/x B=main; git push origin "$B"', 'Bash', 'main'],
    ['B=refs/heads/production; git push origin "claude/x:$B"', 'Bash', 'production'],
    ['$b = "production"; git push origin HEAD:$b', 'PowerShell', 'production'],
    ['$b="main"; git push origin $B', 'PowerShell', 'main'],
  ]) {
    it(`blocks ${command} and says what the name resolves to`, () => {
      const reason = run(command, TASK_CHECKOUT, tool);
      match(reason, new RegExp(`Direct pushes to \`${branch}\``));
      match(reason, new RegExp(`resolves to \`${branch}\` here`));
    });
  }

  for (const word of ['export', 'local', 'readonly', 'declare', 'typeset']) {
    it(`reads a variable set with ${word}`, () =>
      match(run(`${word} B=production; git push origin "HEAD:$B"`), /resolves to `production`/));
  }

  it('keeps a variable that is only printed', () => {
    match(
      runPowerShell('$b = "production"; $b; git push origin HEAD:$b'),
      /resolves to `production`/,
    );
    match(run('B=production; echo "$B"; git push origin HEAD:$B'), /resolves to `production`/);
  });

  it('says nothing about resolving when the branch is written out', () => {
    const reason = run('B=claude/x; git push origin "$B" HEAD:production');
    match(reason, /Direct pushes to `production`/);
    ok(!/resolves to/.test(reason));
  });

  // What the command line does not say, the hook does not guess: a name built
  // from an unknown variable or command names no protected branch, and the
  // branch rulesets on GitHub decide.
  for (const [command, tool] of [
    ['BR=claude/fix-123; git branch $BR && git push -u origin $BR', 'Bash'],
    ['git push -u origin "claude/$TICKET"', 'Bash'],
    ['git push -u origin "claude/fix-$(date +%s)"', 'Bash'],
    ['for b in claude/a claude/b; do git push origin "$b"; done', 'Bash'],
    ['B=claude/x; git worktree add ../wt -b $B && git push -u origin $B', 'Bash'],
    ['git push origin "$BRANCH"', 'Bash'],
    ['git tag "v$V" && git push origin "v$V"', 'Bash'],
    ['git push origin "refs/tags/v$V"', 'Bash'],
    ['git push origin "HEAD:claude/$TICKET"', 'Bash'],
    ['git push origin "HEAD:refs/heads/claude/fix-$N"', 'Bash'],
    ['git push origin "HEAD:${TARGET}"', 'Bash'],
    ['git push origin claude/x:refs/heads/$(cat branch.txt)', 'Bash'],
    ['git push origin HEAD:%TARGET%', 'Bash'],
    ['git push origin %BRANCH%', 'Bash'],
    ['git push origin "$B":claude/x', 'Bash'],
    ['$br = "claude/fix-123"; git push -u origin $br', 'PowerShell'],
    ['git push -u origin "claude/$name"', 'PowerShell'],
    ['git push origin claude/x 2>$null', 'PowerShell'],
  ]) {
    it(`allows ${command} on a main checkout`, () =>
      deepStrictEqual(run(command, MAIN_CHECKOUT, tool), null));
  }

  // A value that can no longer be read replaces the one that could.
  for (const [command, tool] of [
    ['B=production; B=$(cat branch.txt); git push origin HEAD:$B', 'Bash'],
    ['B=production; B="claude/$TICKET"; git push origin HEAD:$B', 'Bash'],
    ['$b = "production"; $b = Get-Content branch.txt; git push origin HEAD:$b', 'PowerShell'],
    ['$b = "production"; $b = (Get-Content branch.txt); git push origin HEAD:$b', 'PowerShell'],
    // Set for one command only: the shell never gives it to the next one.
    ['B=production git status; git push origin HEAD:$B', 'Bash'],
    // A quoted string is text, not the output of the command it spells.
    ['B="git branch --show-current"; git push origin "$B"', 'Bash'],
    ['$b = "git branch --show-current"; git push origin "$b"', 'PowerShell'],
    // Another Git question is not the checked-out branch.
    ['B=$(git rev-parse HEAD); git push origin "$B"', 'Bash'],
    ['git push origin "$(git branch --show-current)-backup"', 'Bash'],
  ]) {
    it(`allows ${command} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT, tool), null));
  }

  it('still judges a push with no refspec when only the remote is a variable', () => {
    match(run('git push "$REMOTE"', PRODUCTION_CHECKOUT), /Direct pushes to `production`/);
    deepStrictEqual(run('git push "$REMOTE" claude/x', PRODUCTION_CHECKOUT), null);
  });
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

describe('workflow switches, secrets and variables', () => {
  for (const [command, expected] of [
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
    // Re-running a check stays available: it is how a flaky failure is told
    // from a real one. No allow entry covers it, so it asks first.
    'gh run rerun 123',
    'gh run rerun 123 --failed',
    'gh run -R o/r rerun 123 --job 4',
    'gh run rerun --help',
    'gh run view 123 --log-failed',
    'gh run list --workflow ci.yml --limit 5',
    'gh run watch 123',
    'gh workflow enable --help',
    'gh secret list',
    'gh secret set --help',
    'gh variable list',
    'gh variable get DEPLOY_FUNCTIONS_AUTO',
    'gh pr comment 1 --body "gh workflow run x.yml and gh secret set X are refused"',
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
    '--repos', '-e', '--env', '-o', '--org', '-v', '--visibility', '-a', '--app',
  ]) {
    it(`reads --help after gh ${flag} as that flag's value`, () =>
      match(run(`gh secret set NAME ${flag} --help`), /secrets or variables/));
  }
});

describe('comments', () => {
  for (const [command, tool] of [
    ["# `gh pr merge` is the owner's job\ngh pr view 2729", 'Bash'],
    ['git status # see the `git push --force` note', 'Bash'],
    ['git log --oneline -3 # next; gh workflow run deploy.yml is the owner step', 'Bash'],
    ["gh api graphql -f query='{ viewer { login } }' # no mutation here", 'Bash'],
    ['git status #gh pr merge 1', 'Bash'],
    ['# gh pr merge 1', 'Bash'],
    ['git status # then gh pr merge 1', 'PowerShell'],
    ['<# gh pr merge 1 #> git status', 'PowerShell'],
    ['<# first line\ngh pr merge 1\n#>\ngit status', 'PowerShell'],
  ]) {
    it(`allows ${JSON.stringify(command)} (${tool})`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  // A quote inside a comment opens nothing, so the next line is still read.
  for (const [command, tool, reason] of [
    ["# it's ready\ngit push origin HEAD:production", 'Bash', /Direct pushes to `production`/],
    ["# don't\ngit push --force origin HEAD", 'Bash', /Force-pushing/],
    ['echo "it\'s done" # that\'s all\ngit push --force', 'Bash', /Force-pushing/],
    ['git status # say "ok\ngh pr merge 1', 'Bash', /must not merge/],
    ['git status # $(echo\ngh pr merge 1', 'Bash', /must not merge/],
    ["# it's ready\ngit push origin HEAD:production", 'PowerShell', /Direct pushes to `production`/],
    ["<# it's\nready #>\ngh pr merge 1", 'PowerShell', /must not merge/],
    ["git status <# it's ready #>; gh pr merge 1", 'PowerShell', /must not merge/],
  ]) {
    it(`blocks ${JSON.stringify(command)} (${tool})`, () =>
      match(run(command, TASK_CHECKOUT, tool), reason));
  }

  // `#` starts a comment only where a word starts.
  for (const [command, tool] of [
    ['echo fix#12; gh pr merge 1', 'Bash'],
    ['git log --grep=#123 && gh pr merge 1', 'Bash'],
    ['echo $# && gh pr merge 1', 'Bash'],
    ['echo "# not a comment" && gh pr merge 1', 'Bash'],
    ['echo fix#12; gh pr merge 1', 'PowerShell'],
    ['echo a<#b; gh pr merge 1', 'PowerShell'],
  ]) {
    it(`blocks ${command} (${tool})`, () =>
      match(run(command, TASK_CHECKOUT, tool), /must not merge/));
  }
});

describe('heredocs', () => {
  // `<<` opens a heredoc only where the shell reads it as one.
  for (const command of [
    'echo "shift: a << b"\ngit push origin main',
    'git commit -m "docs: show the cat <<EOF form"\ngit push origin main',
    "echo 'cat <<EOF'\ngit push origin main",
    'echo $((1<<n))\ngit push origin main',
    'echo $(( (1 << n) + 1 ))\ngit push origin main',
    'echo $(( ((1)) << n ))\ngit push origin main',
    '(( x = 1 << n ))\ngit push origin main',
    'node -e "console.log(1 << n)"\ngit push origin main',
    '# use cat <<EOF for long text\ngit push origin main',
    'git status # then cat <<EOF\ngit push origin main',
    'cat <<<EOF\ngit push origin main',
    'wc -l <<< "$text"\ngit push origin main',
    'echo \\<<EOF\ngit push origin main',
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () =>
      match(run(command), /Direct pushes to `main`/));
  }

  // A body is data, whatever its delimiter looks like.
  for (const command of [
    "cat > notes.md <<'END OF BODY'\ngit push origin main\nEND OF BODY\ngit status",
    'cat > notes.md <<"END OF BODY"\ngit push origin main\nEND OF BODY\ngit status',
    "cat > notes.md <<'123'\ngh pr merge 1\n123",
    "cat > notes.md <<'---'\ngh pr merge 1\n---",
    "cat > notes.md <<'EOF!'\ngh pr merge 1\nEOF!",
    'cat > notes.md <<EOF!\ngh pr merge 1\nEOF!',
    'cat > notes.md << EOF\ngh pr merge 1\nEOF',
    'cat > notes.md <<\\EOF\ngh pr merge 1\nEOF',
    'cat <<EOF>notes.md\ngh pr merge 1\nEOF',
    'cat <<EOF|tee notes.md\ngh pr merge 1\nEOF',
    "cat > a.md <<'A' && cat > b.md <<'B'\ngh pr merge 1\nA\ngit push origin main\nB\ngit status",
    "cat > notes.md <<'EOF'\n  EOF\ngh pr merge 1\nEOF\ngit status",
    "cat > docs/howto.md <<'EOF'\nUse a heredoc:\n\n    git commit -F - <<'EOF'\n    subject\n    EOF\n\nThe owner then runs:\n\n    git push origin main\nEOF",
    "cat > notes.md <<'EOF'\nEOF \ngh pr merge 1\nEOF\ngit status",
    "cat > notes.md <<'EOF'\n\tEOF\ngh pr merge 1\nEOF\ngit status",
    'cat > notes.md <<-EOF\n\tgh pr merge 1\n\tEOF\ngit status',
    "cat > notes.md <<'EOF'\r\ngh pr merge 1\r\nEOF\r\ngit status",
    "cat > notes.md <<'EOF'\nit's a note\ngh pr merge 1\nEOF\ngit status",
    'git commit -m "$(cat <<\'EOF\'\nnote: gh pr merge 1\nEOF\n)"',
    "echo \"$(cat <<'EOF'\n) gh pr merge 1\nEOF\n)\"",
    "x=`cat <<'EOF'\ngh pr merge 1\nEOF\n`",
    "( cat <<'EOF'\ngh pr merge 1\nEOF\n)",
    "echo 'done' && cat > notes.md <<'EOF'\ngh pr merge 1\nEOF",
    'echo "done" && cat > notes.md <<\'EOF\'\ngh pr merge 1\nEOF',
    'echo "at `date` sharp" && cat > notes.md <<\'EOF\'\ngh pr merge 1\nEOF',
    'echo "`cat <<EOF\ngh pr merge 1\nEOF\n`"',
    'echo $((1 + 2)) && cat > notes.md <<EOF\ngh pr merge 1\nEOF',
    "cat > notes.md <<'EOF'\ngh pr merge 1",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => deepStrictEqual(run(command), null));
  }

  // The body ends at the delimiter line and nowhere else.
  for (const command of [
    "cat > notes.md <<'END OF BODY'\ntext\nEND OF BODY\ngh pr merge 1",
    "cat > notes.md <<'123'\ntext\n123\ngh pr merge 1",
    'cat > notes.md <<EOF!\ntext\nEOF!\ngh pr merge 1',
    'cat > notes.md <<\\EOF\ntext\nEOF\ngh pr merge 1',
    'cat <<EOF>notes.md\ntext\nEOF\ngh pr merge 1',
    "cat > a.md <<'A' && cat > b.md <<'B'\nx\nA\ny\nB\ngh pr merge 1",
    "cat > a.md <<'A' && cat > b.md <<'B'\nx\nA\ngh pr view 1\nB\ngh pr merge 1",
    "cat > notes.md <<'EOF'\n  EOF\nEOF\ngh pr merge 1",
    'cat > notes.md <<-EOF\n\ttext\n\tEOF\ngh pr merge 1',
    "cat > notes.md <<'EOF'\r\ntext\r\nEOF\r\ngh pr merge 1",
    "cat > notes.md <<'EOF'\nit's a note\nEOF\ngh pr merge 1",
    "cat > notes.md <<'EOF' && gh pr merge 1\ntext\nEOF",
    'git commit -m "$(cat <<\'EOF\'\nnote\nEOF\n)" && gh pr merge 1',
    'git commit -m "$(cat <<\'EOF\'\nit\'s a note\nEOF\n)" && gh pr merge 1',
    'git commit -m "$(cat <<\'EOF\'\nsee (1\nEOF\n)" && gh pr merge 1',
    "( cat <<'EOF'\ntext\nEOF\n) && gh pr merge 1",
    "cat <<''\ngh pr merge 1",
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => match(run(command), /must not merge/));
  }

  it('reads a PowerShell string that ends in @ as a string, not a here-string', () => {
    match(runPowerShell('git commit -m "ping me@"\ngh pr merge 1'), /must not merge/);
    match(runPowerShell("echo 'a@'\ngh pr merge 1"), /must not merge/);
    deepStrictEqual(runPowerShell('$body = @"\ngh pr merge 1\n"@\ngit status'), null);
    deepStrictEqual(runPowerShell('gh pr comment 1 --body (@"\ngh pr merge 1\n"@)'), null);
    deepStrictEqual(runPowerShell('$parts = "a",@"\ngh pr merge 1\n"@'), null);
    deepStrictEqual(runPowerShell('$body=@"\ngh pr merge 1\n"@'), null);
  });
});

describe('redirections, paths and returns around a checkout', () => {
  // A redirection is not a second word, so the checkout still names a branch.
  for (const [command, tool] of [
    ['git checkout claude/task 2>&1 && git push -u origin HEAD', 'Bash'],
    ['git checkout claude/task >/dev/null && git push -u origin HEAD', 'Bash'],
    ['git checkout claude/task > /dev/null 2>&1 && git push -u origin HEAD', 'Bash'],
    ['git checkout claude/task | tail -1; git push -u origin HEAD', 'Bash'],
    ['git switch --create=claude/next && git push -u origin HEAD', 'Bash'],
    ['git checkout claude/task 2>&1; git push -u origin HEAD', 'PowerShell'],
    ['git checkout claude/task 2>$null; git push -u origin HEAD', 'PowerShell'],
  ]) {
    it(`allows ${command} from a main checkout`, () =>
      deepStrictEqual(run(command, MAIN_CHECKOUT, tool), null));
  }

  for (const [command, tool] of [
    ['git checkout production 2>&1 && git merge main 2>&1 && git push 2>&1', 'Bash'],
    ['git checkout production >/dev/null && git push', 'Bash'],
    ['git checkout production > /dev/null && git push', 'Bash'],
    ['git checkout -t origin/production 2>&1 && git push', 'Bash'],
    ['git checkout - 2>&1 && git push', 'Bash'],
    ['git switch production 2>$null; git push', 'PowerShell'],
    ['git checkout production *>$null; git push', 'PowerShell'],
  ]) {
    it(`blocks ${command} from a task checkout`, () =>
      match(run(command, TASK_CHECKOUT, tool), /Direct pushes to `production`/));
  }

  // Restoring files from `main` is not a move to `main`.
  for (const [command, tool] of [
    ['git checkout main -- path/to/file', 'Bash'],
    ['git checkout main -- package.json pnpm-lock.yaml', 'Bash'],
    ['git checkout master -- README.md', 'Bash'],
    ['git checkout main path/to/file', 'Bash'],
    ['git checkout -- main', 'Bash'],
    ['git checkout main -- .', 'Bash'],
    ['git checkout -p main -- README.md', 'Bash'],
    ['git checkout origin/main -- package.json', 'Bash'],
    ['git checkout main -- path/to/file', 'PowerShell'],
    ['git checkout main -- path/to/file && git push -u origin HEAD', 'Bash'],
    ['git checkout production -- path/to/file && git push', 'Bash'],
    ['git checkout -b main-backup && git push -u origin HEAD', 'Bash'],
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  for (const command of [
    'git checkout main --',
    'git checkout main 2>&1',
    'git checkout main > /dev/null',
    'git checkout -t origin/main',
    'git switch --track origin/master',
    'git checkout --quiet main',
    'git checkout heads/main',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /Switching this task checkout/));
  }

  it('judges a push after a file checkout against the branch that was there', () => {
    match(
      run('git checkout main -- path/to/file && git push', PRODUCTION_CHECKOUT),
      /Direct pushes to `production`/,
    );
  });

  // `git checkout -` returns to the branch this line left, whatever the
  // reflog held before the line ran. The task checkout was on `production`
  // before; the production checkout was on `claude/task`.
  for (const command of [
    'git checkout claude/other && git checkout - && git push',
    'git checkout claude/other && git merge main && git switch - && git push origin HEAD',
    'git checkout - && git checkout - && git push',
    'git checkout -b claude/next && git checkout - && git push',
  ]) {
    it(`allows ${command} from a task checkout`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT), null));
    it(`blocks ${command} from a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT), /Direct pushes to `production`/));
  }

  // A checkout changes the repository, so it outlives the subshell, the
  // substitution or the nested shell that ran it. A directory change does not.
  for (const command of [
    '(git switch -c production) && git push origin HEAD',
    '(git checkout production) && git push',
    '( git checkout production; git merge main ); git push',
    'bash -c "git checkout production" && git push',
    'echo "$(git checkout production)"; git push',
    'out=`git checkout production`; git push origin HEAD',
    '(cd . && git checkout production) && git push',
    '(cd "$UNKNOWN" && cd - && git checkout production) && git push',
  ]) {
    it(`blocks ${command} from a task checkout`, () =>
      match(run(command, TASK_CHECKOUT), /Direct pushes to `production`/));
  }

  for (const command of [
    '(git checkout claude/other) && git push',
    'bash -c "git checkout claude/other" && git push',
    'echo "$(git checkout claude/other)"; git push',
    '(git checkout claude/other); (git status); git push',
  ]) {
    it(`allows ${command} from a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT), null));
  }

  it('leaves a checkout made in another directory with that directory', () => {
    deepStrictEqual(run('( cd "$UNKNOWN" && git checkout production ) && git push'), null);
    // A directory the hook cannot name is not this one.
    deepStrictEqual(run('( cd && git checkout production ) && git push'), null);
    deepStrictEqual(run('popd; ( git checkout production ); git push'), null);
    deepStrictEqual(run(`( cd "${PRODUCTION_CHECKOUT}" && git checkout production ) && git push`), null);
    deepStrictEqual(
      run(`bash -c "cd '${PRODUCTION_CHECKOUT}' && git checkout production" && git push`),
      null,
    );
    match(
      run(`( cd "${TASK_CHECKOUT}" && git checkout claude/other ); git push`, PRODUCTION_CHECKOUT),
      /Direct pushes to `production`/,
    );
    match(
      run(`echo "$(cd "${TASK_CHECKOUT}" && git checkout claude/other)"; git push`, PRODUCTION_CHECKOUT),
      /Direct pushes to `production`/,
    );
  });

  it('returns from a second checkout to the first', () => {
    match(
      run('git checkout production && git checkout claude/other && git checkout - && git push'),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(
      run(
        'git checkout claude/other && git checkout production && git checkout - && git push',
        PRODUCTION_CHECKOUT,
      ),
      null,
    );
  });
});

describe('going back to an earlier directory', () => {
  const OUTSIDE = dirname(TASK_CHECKOUT);

  // The line leaves the checkout and comes back, so the push runs where it started.
  for (const [command, tool] of [
    [`cd "${OUTSIDE}" && ls && cd - && git push`, 'Bash'],
    [`cd "${OUTSIDE}" && ls && cd - >/dev/null && git push`, 'Bash'],
    [`pushd "${OUTSIDE}" && ls && popd && git push`, 'Bash'],
    [`pushd "${OUTSIDE}" && pushd "${TASK_CHECKOUT}" && popd && popd && git push`, 'Bash'],
    [`pushd "${OUTSIDE}" && cd "${TASK_CHECKOUT}" && popd && git push`, 'Bash'],
    [`cd "${OUTSIDE}" && cd - && cd - && cd - && git push`, 'Bash'],
    [`Push-Location "${OUTSIDE}"; ls; Pop-Location; git push`, 'PowerShell'],
  ]) {
    it(`blocks ${command} from a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT, tool), /Direct pushes to `production`/));
  }

  for (const [command, tool] of [
    [`cd "${PRODUCTION_CHECKOUT}" && git status && cd - && git push`, 'Bash'],
    [`pushd "${PRODUCTION_CHECKOUT}" && git status && popd && git push`, 'Bash'],
    [`pushd "${PRODUCTION_CHECKOUT}" && pushd "${OUTSIDE}" && popd && popd && git push`, 'Bash'],
    [`cd "${PRODUCTION_CHECKOUT}" && cd - && cd - && cd - && git push`, 'Bash'],
    [`( cd "${PRODUCTION_CHECKOUT}" && git status ); cd - ; git push`, 'Bash'],
    [`( pushd "${PRODUCTION_CHECKOUT}" ); popd; git push`, 'Bash'],
    [`Push-Location "${PRODUCTION_CHECKOUT}"; git status; Pop-Location; git push`, 'PowerShell'],
  ]) {
    it(`allows ${command} from a task checkout`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  it('applies a checkout to the directory it ran in, not the one returned to', () => {
    deepStrictEqual(
      run(`cd "${PRODUCTION_CHECKOUT}" && git checkout claude/other && cd - && git push`),
      null,
    );
    match(
      run(
        `cd "${TASK_CHECKOUT}" && git checkout claude/other && cd - && git push`,
        PRODUCTION_CHECKOUT,
      ),
      /Direct pushes to `production`/,
    );
  });

  it('reads the directory given to git -C the way the shell hands it over', () => {
    const drivePath = PRODUCTION_CHECKOUT.replace(
      /^([A-Za-z]):/,
      (_, drive) => `/${drive.toLowerCase()}`,
    );
    match(run(`git -C ${drivePath} push origin HEAD`), /Direct pushes to `production`/);
    match(run(`git -C "${drivePath}" push`), /Direct pushes to `production`/);

    const home = dirname(PRODUCTION_CHECKOUT);
    const env = { HOME: home, USERPROFILE: home };
    match(
      run(`git -C ~/${basename(PRODUCTION_CHECKOUT)} push`, TASK_CHECKOUT, 'Bash', env),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(
      run(`git -C ~/${basename(TASK_CHECKOUT)} push`, PRODUCTION_CHECKOUT, 'Bash', env),
      null,
    );
  });
});

describe('a command line handed to another shell', () => {
  // Only the flag that introduces a command line does; a script's own
  // arguments are data.
  for (const [command, tool] of [
    ['powershell -File build.ps1 -Topic "git push origin main"', 'Bash'],
    ['pwsh -NoProfile -File tools/notes.ps1 -c "gh pr merge 1"', 'Bash'],
    ['pwsh -f tools/notes.ps1 -Command "gh pr merge 1"', 'Bash'],
    ['powershell -ExecutionPolicy Bypass -File build.ps1 -Doc "gh pr merge 1"', 'PowerShell'],
    ['pwsh -Commander "gh pr merge 1"', 'Bash'],
    ['pwsh -xc "gh pr merge 1"', 'Bash'],
    ['bash build.sh --doc "gh pr merge 1"', 'Bash'],
    ['bash build.sh -C "gh pr merge 1"', 'Bash'],
    ['bash build.sh -Topic "gh pr merge 1"', 'Bash'],
    ['cmd /d /s /q build.cmd "gh pr merge 1"', 'Bash'],
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  for (const flag of ['-c', '-C', '-co', '-com', '-comm', '-comma', '-comman', '-command', '-Command']) {
    it(`reads the command line after pwsh ${flag}`, () =>
      match(run(`pwsh -NoProfile ${flag} "gh pr merge 1"`), /must not merge/));
  }

  for (const command of [
    'bash -lc "gh pr merge 1"',
    'bash -euo pipefail -c "gh pr merge 1"',
    'cmd /C "gh pr merge 1"',
    'cmd /k "gh pr merge 1"',
  ]) {
    it(`reads the command line in ${command}`, () => match(run(command), /must not merge/));
  }
});

describe('tags, script blocks and wrappers', () => {
  // With no refspec, `--tags` sends tags and no branch.
  for (const command of ['git push --tags', 'git push origin --tags', 'git push --tags origin']) {
    it(`allows ${command} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT), null));
  }
  for (const command of [
    'git push origin --tags HEAD',
    'git push --follow-tags',
    'git push --tags origin production',
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT), /Direct pushes to `production`/));
  }

  // A PowerShell script block opens wherever its brace stands.
  for (const command of [
    '1..3 | %{ gh pr merge 1 }',
    '1..3 | %{gh pr merge 1}',
    '1..3 | ForEach-Object{ gh pr merge 1 }',
    'if ($ok) { gh pr view 1 }else{ gh pr merge 1 }',
    'try{ gh pr merge 1 }catch{ throw }',
    'try { gh pr view 1 } finally {gh pr merge 1}',
    '& { gh pr merge 1 }',
  ]) {
    it(`blocks ${command}`, () => match(runPowerShell(command), /must not merge/));
  }

  it('keeps the braces of a variable or a reflog entry inside their word', () => {
    match(
      runPowerShell('$b = "production"; git push origin HEAD:${b}'),
      /resolves to `production` here/,
    );
    match(runPowerShell('git checkout @{-1}; git push'), /Direct pushes to `production`/);
    deepStrictEqual(runPowerShell('git stash show stash@{0}; git push', TASK_CHECKOUT), null);
    deepStrictEqual(runPowerShell('git log -1 @{u} --format=%H; gh pr view 1'), null);
    match(runPowerShell('$h = @{ a = 1 }; gh pr merge 1'), /must not merge/);
  });

  for (const command of [
    'timeout 60 gh pr merge 1',
    'timeout 60s gh pr merge 1',
    'timeout -k 5 60 gh pr merge 1',
    'timeout --kill-after 5 60 gh pr merge 1',
    'timeout -s KILL 60 gh pr merge 1',
    'timeout --signal KILL 60 gh pr merge 1',
    'timeout --signal=KILL --preserve-status 60 gh pr merge 1',
    'timeout 60 git push origin HEAD:production',
    'exec gh pr merge 1',
    'exec -a name gh pr merge 1',
    'nice gh pr merge 1',
    'nice -n 10 gh pr merge 1',
    'nice --adjustment 10 gh pr merge 1',
    'stdbuf -oL gh pr merge 1',
    'stdbuf -i 0 gh pr merge 1',
    'stdbuf -o L gh pr merge 1',
    'stdbuf -e 0 gh pr merge 1',
    'winpty gh pr merge 1',
    'builtin command gh pr merge 1',
    'builtin command git push origin HEAD:production',
    'time -p gh pr merge 1',
    'FOO=1 timeout 60 env BAR=2 gh pr merge 1',
  ]) {
    it(`blocks ${command}`, () =>
      match(run(command), /must not merge|Direct pushes to `production`/));
  }

  for (const command of [
    'timeout 60 gh pr view 1',
    'timeout 60 git push origin claude/task',
    'timeout gh pr merge 1',
    'nice -n gh pr merge 1',
    'echo timeout 60 gh pr merge 1',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('flags whose value only looks like a flag', () => {
  for (const command of [
    'git branch --sort -refname',
    'git branch --sort -committerdate --format "%(refname:short)"',
    'git branch -a --sort -f',
    'git branch --format -D',
    'git branch --color -f',
    'git branch --column -D',
    'git pull --rebase=false origin main',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const [command, reason] of [
    ['git branch --sort -refname -D claude/old', /Force-deleting/],
    ['git branch --sort -refname -f claude/task HEAD~1', /Force-moving/],
    ['git branch --sort -refname -d production', /Deleting `production`/],
    ['git pull --rebase=true origin main', /pull --rebase/],
    ['git pull --rebase=merges origin main', /pull --rebase/],
    ['git pull --rebase=falsey origin main', /pull --rebase/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), reason));
  }
});

describe('a directory change inside the same checkout', () => {
  const OUTSIDE = dirname(TASK_CHECKOUT);

  // The checkout belongs to the working tree, so it still holds after a `cd`
  // that stays inside it, or that leaves it and comes back.
  for (const [command, tool] of [
    ['git checkout production && git merge main && cd apps/web && pnpm build && cd ../.. && git push', 'Bash'],
    ['git checkout production && cd . && git push', 'Bash'],
    ['git checkout production && cd apps/web && cd - && git push', 'Bash'],
    ['git checkout production && pushd . && popd && git push', 'Bash'],
    ['git checkout production && cd apps/web && git push origin HEAD', 'Bash'],
    ['(cd apps/web && git checkout production) && git push', 'Bash'],
    ['cd apps/web && git checkout production && cd ../.. && git push', 'Bash'],
    [`git checkout production && cd "${OUTSIDE}" && ls && cd - && git push`, 'Bash'],
    ['git checkout production; cd .; git push', 'PowerShell'],
    ['git switch production; Set-Location apps/web; git push origin HEAD', 'PowerShell'],
  ]) {
    it(`blocks ${command} from a task checkout`, () =>
      match(run(command, TASK_CHECKOUT, tool), /Direct pushes to `production`/));
  }

  for (const [command, tool] of [
    ['git switch -c claude/x && cd apps/web && git status && git push -u origin HEAD', 'Bash'],
    ['git checkout claude/task && cd apps/web && git push', 'Bash'],
    ['git checkout -b claude/x && pushd apps/web && popd && git push -u origin HEAD', 'Bash'],
    ['git switch -c claude/x; cd apps/web; git push -u origin HEAD', 'PowerShell'],
  ]) {
    it(`allows ${command} from a main checkout`, () =>
      deepStrictEqual(run(command, MAIN_CHECKOUT, tool), null));
  }

  it('reads the branch of the checkout a subdirectory belongs to', () => {
    match(run('cd apps/web && git push', PRODUCTION_CHECKOUT), /Direct pushes to `production`/);
    deepStrictEqual(run('cd apps/web && git push'), null);
  });

  it('leaves a checkout with its working tree when the line moves elsewhere', () => {
    deepStrictEqual(run(`git checkout production && cd "${OUTSIDE}" && git push`), null);
    deepStrictEqual(
      run(`git checkout production && cd "${TASK_CHECKOUT}/apps/web" && git push`, MAIN_CHECKOUT),
      null,
    );
    match(
      run(`git checkout claude/other && cd "${PRODUCTION_CHECKOUT}/apps/web" && git push`),
      /Direct pushes to `production`/,
    );
  });

  it('keeps the checkouts of two working trees apart', () => {
    const command = `git -C "${PRODUCTION_CHECKOUT}" checkout claude/other && git checkout production && git -C "${PRODUCTION_CHECKOUT}" push`;
    deepStrictEqual(run(command), null);
    match(run(`${command}; git push`), /Direct pushes to `production`/);
  });

  it('remembers a checkout made where Git cannot answer, for that place only', () => {
    match(
      run('cd "$WORKTREE" && git checkout -B production && git push'),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(
      run(
        'cd "$WORKTREE" && git checkout -b claude/x && git push -u origin HEAD',
        PRODUCTION_CHECKOUT,
      ),
      null,
    );
    deepStrictEqual(run('( cd "$WORKTREE" && git checkout -B production ) && git push'), null);
  });
});

describe('a script handed to a shell on standard input', () => {
  for (const [command, reason] of [
    ["bash <<'EOF'\ngit status\ngit push origin main\nEOF", /Direct pushes to `main`/],
    ['bash <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ['sh -s <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ["bash -s -- one two <<'EOF'\ngh pr merge 1\nEOF", /must not merge/],
    ['bash -es <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ['bash -euo pipefail <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ['bash - <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ['bash <<-EOF\n\tgh pr merge 1\n\tEOF', /must not merge/],
    ["sudo bash <<'EOF'\ngh pr merge 1\nEOF", /must not merge/],
    ['bash 2>&1 <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ['bash > out.log <<EOF\ngh pr merge 1\nEOF', /must not merge/],
    ["bash <<'EOF' | tee out.log\ngh pr merge 1\nEOF", /must not merge/],
    ["bash <<'EOF'\ngit checkout production\ngit merge main\ngit push\nEOF", /Direct pushes to `production`/],
    ["bash <<'OUTER'\nbash <<'INNER'\ngh pr merge 1\nINNER\nOUTER", /must not merge/],
    ['bash <<< "git push origin main"', /Direct pushes to `main`/],
    ['bash <<<"gh pr merge 1"', /must not merge/],
    ["sh -s <<< 'gh pr merge 1'", /must not merge/],
    ['echo "git push origin main" | bash', /Direct pushes to `main`/],
    ['echo "gh pr merge 1" | sh -s', /must not merge/],
    ['echo gh pr merge 1 | bash', /must not merge/],
    ['echo "gh pr merge 1" |\n  bash', /must not merge/],
    ["printf '%s\\n' 'gh pr merge 1' | bash", /must not merge/],
    ["cat <<'EOF' | bash\ngh pr merge 1\nEOF", /must not merge/],
    ['cat <<< "gh pr merge 1" | sh', /must not merge/],
    ['echo "gh pr merge 1" | cmd', /must not merge/],
    ['pwsh -Command - <<< "gh pr merge 1"', /must not merge/],
    ['pwsh <<< "gh pr merge 1" -Command -', /must not merge/],
    ['echo "gh pr merge 1" | pwsh -Command -', /must not merge/],
    ['echo "gh pr merge 1" | powershell -NoProfile', /must not merge/],
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => match(run(command), reason));
  }

  for (const command of [
    'echo "gh pr merge 1" | pwsh -Command -',
    'Write-Output "gh pr merge 1" | powershell -NoProfile -Command -',
    '"gh pr merge 1" | pwsh -c -',
  ]) {
    it(`blocks ${command} in PowerShell`, () => match(runPowerShell(command), /must not merge/));
  }

  // A value-taking option is not a script file, so the shell still reads its input.
  for (const flag of ['-o', '-O', '+o', '-euo', '--rcfile', '--init-file']) {
    it(`reads the value of bash ${flag}`, () =>
      match(run(`bash ${flag} value <<< "gh pr merge 1"`), /must not merge/));
  }

  // The input of a script file, of a command line or of another program is
  // data; so is what a command prints when no shell reads it.
  for (const command of [
    "bash build.sh <<'EOF'\ngh pr merge 1\nEOF",
    "bash -c 'cat > notes.md' <<'EOF'\ngh pr merge 1\nEOF",
    'bash build.sh <<< "gh pr merge 1"',
    'bash build.sh -s <<< "gh pr merge 1"',
    'pwsh -File build.ps1 <<< "gh pr merge 1"',
    'pwsh -Command "Get-Content notes.md" <<< "gh pr merge 1"',
    'grep merge <<< "gh pr merge 1"',
    'echo "gh pr merge 1" | bash build.sh',
    'echo "gh pr merge 1" | tee notes.md',
    'echo "gh pr merge 1" | tee notes.md | bash build.sh',
    'echo "gh pr merge 1" || bash',
    'echo "gh pr merge 1"; bash',
    'echo "gh pr merge 1" && bash < build.sh',
    'cat notes.md | bash',
    "bash <<'EOF'\ngit status\ngh pr view 1\nEOF",
    'echo "git push origin claude/task" | bash',
    'bash <<< "git push origin claude/task"',
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => deepStrictEqual(run(command), null));
  }

  it('judges a script by the same rules as a command line', () => {
    const graphql = (mutation) =>
      `bash <<'EOF'\ngh api graphql -f query='mutation { ${mutation} }'\nEOF`;
    deepStrictEqual(
      run(graphql('resolveReviewThread(input: {threadId: "T_1"}) { thread { id } }')),
      null,
    );
    match(
      run(graphql('addComment(input: {subjectId: "I_1", body: "x"}) { clientMutationId }')),
      /GraphQL mutations/,
    );
  });
});

describe('a line break written as an escape', () => {
  // `printf`, `echo -e` and `$'…'` turn `\n` into a line break, and
  // PowerShell does the same for a backtick and `n`: the text after it is
  // the next command of the script.
  for (const [command, reason] of [
    ["printf 'git push origin main\\n' | bash", /Direct pushes to `main`/],
    ["printf 'git status\\ngh pr merge 1\\n' | bash", /must not merge/],
    ['printf "git status\\ngh pr merge 1\\n" | sh -s', /must not merge/],
    ["printf 'cd apps/web\\ngit push origin main\\n' | bash", /Direct pushes to `main`/],
    ["printf 'git status\\r\\ngh pr merge 1\\r\\n' | bash", /must not merge/],
    ["echo -e 'git status\\ngit push origin main' | bash", /Direct pushes to `main`/],
    ['echo -ne "git status\\ngh pr merge 1\\n" | sh', /must not merge/],
    // `printf` prints a doubled backslash as one, and the shell that reads
    // the text takes that one as the escape of the next letter.
    ["printf 'git push origin mai\\\\n' | bash", /Direct pushes to `main`/],
    ['echo -n gh pr merge 1 | bash', /must not merge/],
    ["bash -c $'git status\\ngit push origin main'", /Direct pushes to `main`/],
    ["bash <<< $'git status\\ngh pr merge 1\\n'", /must not merge/],
    ["eval $'git status\\ngh pr merge 1'", /must not merge/],
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => match(run(command), reason));
  }

  for (const command of [
    'pwsh -Command "git status`ngh pr merge 1"',
    'Write-Output "git status`ngh pr merge 1" | pwsh -Command -',
    'powershell "git status`r`ngh pr merge 1"',
  ]) {
    it(`blocks ${command} in PowerShell`, () => match(runPowerShell(command), /must not merge/));
  }

  // bash's own `echo` prints the backslash, and `\\` is one backslash for
  // `printf`, so the shell that reads the text sees one line. A line break
  // inside a word of the command line itself separates nothing.
  for (const command of [
    "echo 'git status\\ngit push origin main' | bash",
    "echo -n 'git status\\ngit push origin main' | bash",
    "printf 'git status\\\\ngit push origin main' | bash",
    "printf 'git status\\ngit push origin claude/task\\n' | bash",
    "echo -e 'git status\\ngh pr view 1' | bash",
    "printf 'git status\\ngh pr merge 1\\n' | tee notes.md",
    "git commit -m $'subject\\ngh pr merge 1'",
    "bash -c $'git status\\ngit push origin claude/task'",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => deepStrictEqual(run(command), null));
  }

  for (const command of [
    'git commit -m "subject`ngh pr merge 1"',
    'pwsh -Command "git status`ngh pr view 1"',
    "pwsh -Command 'Write-Host `ngh pr merge 1'",
  ]) {
    it(`allows ${command} in PowerShell`, () => deepStrictEqual(runPowerShell(command), null));
  }
});

describe('a text handed to a shell outside -c', () => {
  // A script on standard input and a bare argument may run or not: another
  // redirection, an option or the program in front of the pipe decides. So a
  // branch such a text checks out cannot permit a later push.
  for (const command of [
    `printf 'echo "%s"\\n' 'git checkout -b claude/x' | bash; git push origin HEAD`,
    "printf '%q\\n' 'git checkout -b claude/x' | bash; git push origin HEAD",
    'echo "note:" "git checkout -b claude/x" | bash; git push origin HEAD',
    'echo "git checkout -b claude/x" | bash <<< "git status"; git push origin HEAD',
    'bash <<< "git checkout -b claude/x" <<< "git status"; git push origin HEAD',
    "sed 's/^/echo /' <<'EOF' | bash\ngit checkout -b claude/x\nEOF\ngit push origin HEAD",
    "'git checkout -b claude/x' | bash; git push origin HEAD",
    'bash --version <<< "git checkout -b claude/x"; git push origin HEAD',
    'bash -n <<< "git checkout -b claude/x"; git push origin HEAD',
    'echo "git checkout -b claude/x" | bash; git push -u origin HEAD',
    "cat <<'EOF' | bash\ngit checkout -b claude/x\nEOF\ngit push -u origin HEAD",
    'powershell -Help "git checkout -b claude/x"; git push origin HEAD',
    'powershell "git checkout -b claude/x"; git push -u origin HEAD',
  ]) {
    it(`blocks ${JSON.stringify(command)} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT), /Direct pushes to `production`/));
  }

  // The text is one command line, so a checkout in it holds for the rest of
  // it; and the line after `-c` is read as before.
  for (const command of [
    "bash <<'EOF'\ngit checkout -b claude/x\ngit push -u origin HEAD\nEOF",
    'echo "git checkout -b claude/x && git push -u origin HEAD" | bash',
    'powershell "git checkout -b claude/x; git push -u origin HEAD"',
    'bash -c "git checkout -b claude/x" && git push -u origin HEAD',
  ]) {
    it(`allows ${JSON.stringify(command)} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT), null));
  }

  // It can forbid a later push.
  for (const command of [
    'echo "git checkout production" | bash; git push',
    "bash <<'EOF'\ngit checkout production\nEOF\ngit push",
    'powershell "git checkout production"; git push',
  ]) {
    it(`blocks ${JSON.stringify(command)} from a task checkout`, () =>
      match(run(command, TASK_CHECKOUT), /Direct pushes to `production`/));
  }

  for (const command of [
    'echo "git checkout -b claude/x" | bash; git push -u origin HEAD',
    'echo "git status" | bash; git push -u origin HEAD',
  ]) {
    it(`allows ${JSON.stringify(command)} from a task checkout`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT), null));
  }
});

describe('what a printer really sends to a shell', () => {
  // The formatted output of `printf`, and one line for each argument of
  // `Write-Output`.
  for (const [command, reason] of [
    ["printf 'git push origin %s\\n' main | bash", /Direct pushes to `main`/],
    ["printf '%s\\n' 'git status' 'gh pr merge 1' | bash", /must not merge/],
    ["printf '%b' 'git status\\ngh pr merge 1\\n' | bash", /must not merge/],
    ["printf 'echo 100%%; %s\\n' 'gh pr merge 1' | bash", /must not merge/],
    ["printf -- 'gh pr merge 1\\n' | bash", /must not merge/],
    // A text that does not run is still read for what it would do.
    ["sed -n p <<'EOF' | bash\ngh pr merge 1\nEOF", /must not merge/],
    ['echo "gh pr merge 1" | bash <<< "git status"', /must not merge/],
    ['bash <<< "gh pr merge 1" <<< "git status"', /must not merge/],
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => match(run(command), reason));
  }

  it('reads each argument of Write-Output as a line', () => {
    const command = 'Write-Output "git status" "gh pr merge 1" | pwsh -Command -';
    match(runPowerShell(command), /must not merge/);
  });

  for (const command of [
    `printf 'echo "%s"\\n' 'gh pr merge 1' | bash`,
    "printf '%q\\n' 'gh pr merge 1' | bash",
    'echo "note:" "gh pr merge 1" | bash',
    "printf '%s %s\\n' gh pr merge 1 | bash",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => deepStrictEqual(run(command), null));
  }
});

describe('eval', () => {
  for (const [command, reason] of [
    ['eval "git push origin main"', /Direct pushes to `main`/],
    ['eval git push origin main', /Direct pushes to `main`/],
    ["eval 'gh pr merge 1'", /must not merge/],
    ['eval "git status; gh pr merge 1"', /must not merge/],
    ['command eval gh pr merge 1', /must not merge/],
    // It runs in this shell, so what it sets and checks out holds afterwards.
    ['eval "git checkout production" && git push', /Direct pushes to `production`/],
    ['eval "B=production"; git push origin "HEAD:$B"', /resolves to `production`/],
    [`eval "cd '${PRODUCTION_CHECKOUT}'" && git push`, /Direct pushes to `production`/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), reason));
  }

  for (const command of [
    'eval "$(ssh-agent -s)"',
    'eval "git status"',
    'eval "$(fnm env)" && git push origin claude/task',
    'eval git push origin claude/task',
    'echo eval git push origin main',
    "eval \"git commit -m 'never git push origin main'\"",
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  it('is a POSIX command: in PowerShell it runs nothing, so it checks nothing out', () => {
    const checkout = 'eval "git checkout -b claude/x"';
    match(
      runPowerShell(`${checkout}; git push origin HEAD`, PRODUCTION_CHECKOUT),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(run(`${checkout} && git push -u origin HEAD`, PRODUCTION_CHECKOUT), null);
  });
});

describe('a command given to Windows PowerShell without -Command', () => {
  for (const [command, reason] of [
    ['powershell "gh pr merge 1"', /must not merge/],
    ['powershell gh pr merge 1', /must not merge/],
    ['powershell -NoProfile "git push origin HEAD:production"', /Direct pushes to `production`/],
    ['powershell.exe -NoLogo -NonInteractive "gh pr merge 1"', /must not merge/],
    ['powershell 2>&1 "gh pr merge 1"', /must not merge/],
    ['powershell > out.log "gh pr merge 1"', /must not merge/],
    ['powershell "git status; gh pr merge 1"', /must not merge/],
    ['powershell build.ps1 -Command "gh pr merge 1"', /must not merge/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), reason));
  }

  for (const flag of [
    '-ExecutionPolicy', '-ex', '-ep', '-WindowStyle', '-w', '-OutputFormat', '-o',
    '-InputFormat', '-inp', '-if', '-ConfigurationName', '-config', '-SettingsFile', '-settings',
  ]) {
    it(`reads the value of powershell ${flag}`, () =>
      match(run(`powershell ${flag} gh "gh pr merge 1"`), /must not merge/));
  }

  // A script file's arguments are data, and pwsh reads a bare argument as a
  // script file.
  for (const command of [
    'powershell ./scripts/build.ps1 -Topic "gh pr merge 1"',
    'powershell -NoProfile build.ps1 "gh pr merge 1"',
    'powershell -NoProfile "Get-ChildItem"',
    'powershell -NoProfile "git push origin claude/task"',
    'pwsh ./scripts/build.ps1 "gh pr merge 1"',
    'pwsh -NoProfile tools/notes.ps1 gh pr merge 1',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('a PowerShell string that ends in @', () => {
  // `@"` at the end of a line opens a here-string only outside a string and a
  // comment, so the next line is still a command.
  for (const command of [
    'Write-Host "ping @"\ngh pr merge 1',
    "Write-Host 'ping @'\ngh pr merge 1",
    'Write-Host "first line\nsecond line @"\ngh pr merge 1',
    'Write-Host "say `"hi`" @"\ngh pr merge 1',
    'git status # see @"\ngh pr merge 1',
    '<# note @"\n#>\ngh pr merge 1',
    'git status <# unfinished @"\ngh pr view 1 #>; gh pr merge 1',
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => match(runPowerShell(command), /must not merge/));
  }

  for (const command of [
    'Write-Host "ping @"\ngit status',
    'gh pr create --title "ping @" --body @"\ngh pr merge 1\n"@',
    "git commit -m 'ping @' -m @'\ngh pr merge 1\n'@",
    'gh pr comment 1 --body say`"hi`" @"\ngh pr merge 1\n"@',
    // An escaped quote outside a string opens none, so the here-string after
    // it is still one, whatever quotes its body holds.
    'gh pr comment 1 --body say`"hi @"\nit said "no; gh pr merge 1\n"@',
    'git status # note\ngh pr comment 1 --body @"\ngh pr merge 1\n"@',
    'git log --grep=#12 -1; gh pr comment 1 --body @"\ngh pr merge 1\n"@',
    'gh pr comment 1 --body @"\ngh pr merge 1',
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => deepStrictEqual(runPowerShell(command), null));
  }
});

describe("a $'…' string", () => {
  // A backslash escapes the apostrophe there, so the string ends where the
  // shell ends it.
  for (const [command, reason] of [
    ["git commit -m $'fix: don\\'t crash' && git push origin HEAD:production", /Direct pushes to `production`/],
    ["echo $'it\\'s' && gh pr merge 1", /must not merge/],
    ["echo $'a\\\\' && gh pr merge 1", /must not merge/],
    ['echo "$(printf $\'it\\\'s\') done" && gh pr merge 1', /must not merge/],
    // Inside double quotes `$'` is two plain characters.
    ['echo "it\'s $\'" && gh pr merge 1', /must not merge/],
  ]) {
    it(`blocks ${command}`, () => match(run(command), reason));
  }

  for (const command of [
    "git commit -m $'it\\'s done; gh pr merge 1 is refused'",
    "git commit -m $'line one\\nline two' && git push origin claude/task",
    "git commit -m $'don\\'t' -F- <<'EOF'\ngh pr merge 1\nEOF",
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => deepStrictEqual(run(command), null));
  }

  it('is not read that way in PowerShell', () => {
    match(runPowerShell("echo $'a\\' ; gh pr merge 1 ; echo 'b'"), /must not merge/);
  });
});

describe('a loop over literal names', () => {
  // The variable stands for each name in turn.
  for (const [command, tool, branch] of [
    ['for b in main production; do git push origin "$b"; done', 'Bash', 'main'],
    ['for b in claude/a production; do git push origin "$b"; done', 'Bash', 'production'],
    ['for b in claude/a main; do git push origin "HEAD:$b"; done', 'Bash', 'main'],
    ['for b in production\ndo\n  git push origin "${b}"\ndone', 'Bash', 'production'],
    ['for r in origin fork; do for b in claude/a main; do git push "$r" "$b"; done; done', 'Bash', 'main'],
    ["foreach ($b in 'main') { git push origin $b }", 'PowerShell', 'main'],
    ["foreach ($b in 'claude/a', 'production') { git push origin $b }", 'PowerShell', 'production'],
    ["foreach ($b in 'claude/a','production') { git push origin HEAD:$b }", 'PowerShell', 'production'],
    ["foreach ($b in @('claude/a', 'production')) { git push origin $b }", 'PowerShell', 'production'],
    ['ForEach ([string]$B in "main") { git push origin $b }', 'PowerShell', 'main'],
  ]) {
    it(`blocks ${JSON.stringify(command)} and says what the name resolves to`, () => {
      const reason = run(command, TASK_CHECKOUT, tool);
      match(reason, new RegExp(`Direct pushes to \`${branch}\``));
      match(reason, new RegExp(`resolves to \`${branch}\` here`));
    });
  }

  for (const [command, tool] of [
    ['for b in claude/a claude/b; do git push origin "HEAD:$b"; done', 'Bash'],
    ['for r in origin fork; do git push "$r" claude/x; done', 'Bash'],
    ['for b in $(git branch --list "claude/*"); do git push origin "$b"; done', 'Bash'],
    ['for b in main; do echo "$b"; done; b=claude/x; git push origin "$b"', 'Bash'],
    ['for b in; do git push origin "$b"; done', 'Bash'],
    ["foreach ($b in 'claude/a', 'claude/b') { git push origin $b }", 'PowerShell'],
    ["foreach ($b in @('claude/a', 'claude/b')) { git push origin $b }", 'PowerShell'],
    ["foreach ($b in @()) { git push origin $b }", 'PowerShell'],
    ["foreach ($b in 'main') { git status }; $b = 'claude/x'; git push origin $b", 'PowerShell'],
    ["foreach ($b in @('claude/a')) { git status }; ('main'); git push origin $b", 'PowerShell'],
  ]) {
    it(`allows ${command} on a main checkout`, () =>
      deepStrictEqual(run(command, MAIN_CHECKOUT, tool), null));
  }

  it('judges a push once per name, not all names at once', () => {
    // The loop variable is the remote, so the destination is the checked-out branch.
    match(
      run('for r in origin fork; do git push "$r"; done', PRODUCTION_CHECKOUT),
      /Direct pushes to `production`/,
    );
    deepStrictEqual(run('for r in origin fork; do git push "$r"; done'), null);
  });

  it('still judges a push in a loop that has no names', () => {
    match(run('for b in; do git push origin HEAD:production; done'), /Direct pushes to `production`/);
    match(
      runPowerShell('foreach ($b in @()) { git push origin HEAD:production }'),
      /Direct pushes to `production`/,
    );
  });

  // A loop that runs no turn leaves its variable as it was.
  for (const [command, tool] of [
    ['B=production; for B in; do echo skipped; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in $(ls); do echo "$B"; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in $NAMES; do echo "$B"; done; git push origin "HEAD:$B"', 'Bash'],
    ['B=production; for B in; do :; done; for B in; do :; done; git push origin "$B"', 'Bash'],
    ["$b = 'production'; foreach ($b in @()) { }; git push origin $b", 'PowerShell'],
    ["$b = 'production'; foreach ($b in $names) { }; git push origin $b", 'PowerShell'],
    ["$b = 'production'; foreach ($b in Get-Names) { }; git push origin HEAD:$b", 'PowerShell'],
    ["$b = 'production'; foreach ($b in @(Get-Names)) { }; git push origin $b", 'PowerShell'],
    // The names of an earlier loop stay too, when this one may run no turn.
    ['for B in production; do :; done; for B in; do :; done; git push origin "$B"', 'Bash'],
    ['for B in production; do :; done; for B in $(ls); do :; done; git push origin "$B"', 'Bash'],
    ["foreach ($b in 'production') { }; foreach ($b in 'claude/x') { }; git push origin $b", 'PowerShell'],
    // What an assignment gave the variable stays whatever the loop: it may stand where it never runs.
    ['B=production; for B in claude/x; do echo "$B"; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in claude/a claude/b; do git push origin "$B"; done', 'Bash'],
    ['B=production; for B in main claude/x; do echo "$B"; done && git push origin "HEAD:$B"', 'Bash'],
    ['B=production; while read l; do for B in claude/x; do :; done; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in claude/x; do :; done | cat; git push origin "$B"', 'Bash'],
    ['B=production; for B in claude/x; do :; done; for B in claude/y; do :; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in claude/x $(ls); do :; done; git push origin "$B"', 'Bash'],
  ]) {
    it(`blocks ${command}: the loop may run no turn`, () =>
      match(run(command, TASK_CHECKOUT, tool), /Direct pushes to `production`/));
  }

  it('keeps the checked-out branch a variable held before a loop with no names', () => {
    const command = 'b=$(git branch --show-current); for b in; do :; done; git push origin "$b"';
    match(run(command, PRODUCTION_CHECKOUT), /Direct pushes to `production`/);
    deepStrictEqual(run(command), null);
  });

  for (const [command, tool] of [
    // A literal name gives the loop a turn, so the names of an earlier loop are gone.
    ['for B in production; do :; done; for B in claude/x; do :; done; git push origin "$B"', 'Bash'],
    ['for B in production; do :; done; for B in claude/x; do git push origin "$B"; done', 'Bash'],
    ['for B in production; do :; done; for B in $(ls) claude/x; do :; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in claude/x; do :; done; B=claude/y; git push origin "$B"', 'Bash'],
    ['B=claude/x; for B in claude/y; do echo "$B"; done; git push origin "$B"', 'Bash'],
    ['B=claude/x; for B in; do echo skipped; done; git push origin "$B"', 'Bash'],
    ['B=claude/x; for B in $(ls); do echo "$B"; done; git push origin "$B"', 'Bash'],
    ['B=production; for B in; do :; done; B=claude/x; git push origin "$B"', 'Bash'],
    ["$b = 'claude/x'; foreach ($b in @()) { }; git push origin $b", 'PowerShell'],
    ["$b = 'production'; foreach ($b in @()) { }; $b = 'claude/x'; git push origin $b", 'PowerShell'],
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  // After `done` the variable holds the last name, not every name.
  for (const command of [
    'for b in main claude/task; do echo "$b"; done; git push origin "$b"',
    'for b in main claude/task\ndo\n  echo "$b"\ndone\ngit push origin "$b"',
    'B=claude/x; for B in main claude/y; do echo "$B"; done && git push origin "HEAD:$B"',
    'for b in main claude/a; do for c in x y; do echo "$c"; done; done; git push origin "$b"',
    'for b in main claude/a; do while read l; do echo "$l"; done < f; done; git push origin "$b"',
    'for b in main claude/a; do [ -f x ] || continue; echo "$b"; done; git push origin "$b"',
    'for b in main claude/a; do ( cd sub && echo "$b" ); done; git push origin "$b"',
    'for b in main claude/a; do case $b in main) echo;; esac; done; git push origin "$b"',
    'for b in main claude/a; do echo; done; for b in production claude/b; do echo; done; git push origin "$b"',
    'for b in main production; do b=claude/x; done; git push origin "$b"',
    'eval "for b in main claude/a; do echo; done"; git push origin "$b"',
    // A `break` leaves the loop it stands in, and no loop of another shell.
    'for b in main claude/task; do while read l; do break; done < f; done; git push origin "$b"',
    'for b in main claude/task; do while read l; do break 1; done; done; git push origin "$b"',
    'for b in main claude/task; do for c in 1 2; do continue 2; done; done; git push origin "$b"',
    'for b in main claude/task; do [ -f x ] || continue 1; echo "$b"; done; git push origin "$b"',
    "for b in main claude/task; do bash -c 'while true; do break; done'; done; git push origin \"$b\"",
    'for b in main claude/task; do x=$(for i in 1 2; do break 2; done); done; git push origin "$b"',
    'for b in main claude/task; do echo "break" | bash; done; git push origin "$b"',
    "for b in main claude/task; do bash <<'EOF'\nbreak\nEOF\ndone; git push origin \"$b\"",
    // `( … )` is another process too.
    'for b in main claude/task; do (while true; do break 2; done); done; git push origin "$b"',
    'for b in main claude/task; do ( break ); done; git push origin "$b"',
    'for b in main claude/task; do ( cd sub && for f in a b; do echo; done ); done; git push origin "$b"',
    'for b in main claude/task; do case $b in main) ( break );; esac; done; git push origin "$b"',
    'for b in main claude/task; do for ((i=0; i<2; i++)); do echo; done; done; git push origin "$b"',
    'for b in main claude/task; do while (( n < 2 )); do n=$((n+1)); done; done; git push origin "$b"',
  ]) {
    it(`allows ${JSON.stringify(command)}: the loop ends on a task branch`, () =>
      deepStrictEqual(run(command), null));
  }

  for (const [command, branch] of [
    ['for b in claude/task main; do echo "$b"; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do git push origin "$b"; done; git status', 'main'],
    // The loop may be left before its last name.
    ['for b in main claude/task; do break; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do [ -f x ] && break; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do eval break; done; git push origin "$b"', 'main'],
    ['for a in x y; do for b in main claude/task; do continue 2; done; done; git push origin "$b"', 'main'],
    // A name the shell still expands may come out empty, and then the name before it is the last.
    ['for b in production $(ls); do echo "$b"; done; git push origin "$b"', 'production'],
    ['for b in claude/a production $NAMES $(ls); do echo; done; git push origin "$b"', 'production'],
    // A `done` closes the loop it belongs to, and no other.
    ['for b in main claude/task; do while read l; do echo; done; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do until false; do echo; done; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do for c in x; do echo; done; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do for c; do echo; done; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do select c in x; do echo; done; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do if while read l; do echo; done; then echo; fi; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do case $x in\ndone) echo;;\nesac; git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do case $x in (done) echo;; esac; git push origin "$b"; done', 'main'],
    [
      'for b in main claude/task; do case $x in\ndone) echo;;\ndone | x) echo;;\nesac; git push origin "$b"; done',
      'main',
    ],
    // `break 2` leaves the loop around the one it stands in.
    ['for b in main claude/task; do while read l; do break 2; done; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do while read l; do break $n; done; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do while read l; do break 0; done; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do for c in 1 2; do continue 3; done; done; git push origin "$b"', 'main'],
    ['for a in 1 2; do for c in 1 2; do for b in main claude/task; do continue 2; done; done; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do case $b in main) break;; esac; done; git push origin "$b"', 'main'],
    // A group runs in the same shell, and so does what follows a subshell.
    ['for b in main claude/task; do { break; }; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do ( echo ); break; done; git push origin "$b"', 'main'],
    ['for b in main claude/task; do ( break ); git push origin "$b"; done', 'main'],
    // A loop that ends inside `( … )` is not the loop around it.
    ['for b in main claude/task; do ( for c in 1; do echo; done ); git push origin "$b"; done', 'main'],
    ['for b in main claude/task; do for ((i=0; i<2; i++)); do echo; done; git push origin "$b"; done', 'main'],
    [
      'for b in main claude/task; do ( for c in 1 2; do case $c in 1) echo;; esac; done ); git push origin "$b"; done',
      'main',
    ],
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () =>
      match(run(command), new RegExp(`Direct pushes to \`${branch}\``)));
  }

  it('keeps every name of a PowerShell loop after it, where a word may be a command', () => {
    match(
      runPowerShell("foreach ($b in 'main', 'claude/task') { echo $b }; git push origin $b"),
      /Direct pushes to `main`/,
    );
  });
});

describe('more ways to ask for the checked-out branch', () => {
  for (const [command, tool] of [
    ['b=$(git branch --show-current 2>/dev/null); git push origin "$b"', 'Bash'],
    ['b="$(git branch --show-current 2> /dev/null)"; git push origin "HEAD:$b"', 'Bash'],
    ['git push origin "$(git rev-parse --abbrev-ref @)"', 'Bash'],
    ['git push origin "$(git rev-parse --abbrev-ref HEAD 2>/dev/null)"', 'Bash'],
    ['b=`git rev-parse --abbrev-ref @`; git push origin "$b"', 'Bash'],
    ['$b = (git branch --show-current).Trim(); git push origin $b', 'PowerShell'],
    ['$b = (git rev-parse --abbrev-ref HEAD); git push origin "HEAD:$b"', 'PowerShell'],
    ['$b = git branch --show-current 2>$null; git push origin $b', 'PowerShell'],
    ['[string]$b = git branch --show-current; git push origin $b', 'PowerShell'],
    ['[string]$b=git branch --show-current; git push origin $b', 'PowerShell'],
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT, tool), /Direct pushes to `production`/));
    it(`blocks ${command} on a main checkout`, () =>
      match(run(command, MAIN_CHECKOUT, tool), /Direct pushes to `main`/));
    it(`allows ${command} on a task checkout`, () =>
      deepStrictEqual(run(command, TASK_CHECKOUT, tool), null));
  }

  // Another question, or another value, is not the checked-out branch.
  for (const [command, tool] of [
    ['b=$(git rev-parse --short @ 2>/dev/null); git push origin "$b"', 'Bash'],
    ['git push origin "$(git rev-parse --abbrev-ref @{u})"', 'Bash'],
    ['b=$(git branch --show-current | tr a-z A-Z); git push origin "$b"', 'Bash'],
    ['b=$(git branch --show-current --no-color); git push origin "$b"', 'Bash'],
    ['$b = (git rev-parse HEAD).Trim(); git push origin $b', 'PowerShell'],
    ['$b = (Get-Content branch.txt).Trim(); git push origin $b', 'PowerShell'],
    ['$b = "claude/x"; (git branch --show-current); git push origin $b', 'PowerShell'],
    ['$b = $null; git branch --show-current; git push origin $b', 'PowerShell'],
  ]) {
    it(`allows ${command} on a production checkout`, () =>
      deepStrictEqual(run(command, PRODUCTION_CHECKOUT, tool), null));
  }

  it('reads a typed variable set to a literal', () => {
    match(
      runPowerShell('[string]$b = "production"; git push origin HEAD:$b'),
      /resolves to `production`/,
    );
    match(runPowerShell('$b = ("production"); git push origin $b'), /resolves to `production`/);
    deepStrictEqual(runPowerShell('[string]$b = "claude/x"; git push origin $b', MAIN_CHECKOUT), null);
  });
});

describe('the matching refspec', () => {
  it('blocks git push origin :', () => match(run('git push origin :'), /every branch/));
  for (const command of [
    'git push origin :claude/old',
    'git push origin HEAD:claude/x',
    'git push origin claude/x:claude/x',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('repository settings', () => {
  for (const command of [
    'gh repo edit --visibility public --accept-visibility-change-consequences',
    'gh repo edit Hinten/next_erp --default-branch production',
    'gh repo edit',
    'gh repo edit -h https://example.com',
    'gh repo edit --enable-auto-merge -h',
    'gh -R o/r repo edit --delete-branch-on-merge=false',
    'gh repo -R o/r edit --enable-issues=false',
    'gh repo delete Hinten/next_erp --yes',
    'gh repo delete',
    'bash -lc "gh repo delete o/r --yes"',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /repository settings or delete/));
  }

  for (const flag of [
    '-h', '--homepage', '-d', '--description', '--add-topic', '--remove-topic', '--default-branch',
  ]) {
    it(`reads --help after gh repo edit ${flag} as that flag's value`, () =>
      match(run(`gh repo edit ${flag} --help`), /repository settings or delete/));
  }

  for (const command of [
    'gh repo view',
    'gh repo view Hinten/next_erp --json defaultBranchRef',
    'gh repo list Hinten',
    'gh repo clone o/r',
    'gh repo edit --help',
    'gh repo edit --visibility public --help',
    'gh repo delete --help',
    'gh repo delete -h',
    'gh pr edit 1 --title x',
    'gh pr comment 1 --body "gh repo edit and gh repo delete are refused"',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('a PowerShell assignment in front of a command', () => {
  for (const [command, reason] of [
    ['[string]$r = gh api -X POST repos/o/r/issues', /method other than GET/],
    ['[string]$r=gh api -X POST repos/o/r/issues', /method other than GET/],
    ['[System.Collections.Generic.List[string]]$r = gh pr merge 1', /must not merge/],
    ['$h["out"] = gh pr merge 1', /must not merge/],
    ["$h['out'] = gh pr merge 1", /must not merge/],
    ['$h["out"]=gh pr merge 1', /must not merge/],
    ['$h[0] += gh pr merge 1', /must not merge/],
    ['$h.out = gh workflow run deploy.yml', /must not dispatch workflows/],
  ]) {
    it(`blocks ${command}`, () => match(runPowerShell(command), reason));
  }

  for (const command of [
    '[string]$r = gh pr view 1 --json url',
    '$h["out"] = gh run list --limit 5',
    '[int]$n = 5; gh pr view 1',
    'Write-Host "[string]$r = gh pr merge 1"',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(runPowerShell(command), null));
  }

  it('reads a long run of bracketed words at once', () => {
    const word = '[a]'.repeat(40);
    for (const [command, refused] of [
      [`${word} gh pr view 1`, false],
      [`${word}$r = gh pr merge 1`, true],
    ]) {
      const result = spawnSync(process.execPath, [SCRIPT], {
        input: JSON.stringify({
          tool_name: 'PowerShell',
          cwd: TASK_CHECKOUT,
          tool_input: { command },
        }),
        encoding: 'utf8',
        cwd: TASK_CHECKOUT,
        timeout: 20_000,
      });
      deepStrictEqual([result.status, /must not merge/.test(result.stdout)], [0, refused]);
    }
  });
});

describe('a help flag that is switched off', () => {
  for (const command of [
    'gh api --help=false -X DELETE repos/o/r/git/refs/heads/claude/x',
    'gh api --help=0 --method POST repos/o/r/issues',
    'gh api -X DELETE repos/o/r/git/refs/heads/claude/x --help=False',
  ]) {
    it(`blocks ${command}`, () => match(run(command), /method other than GET/));
  }
  it('blocks a body flag after --help=false', () =>
    match(run('gh api --help=false repos/o/r/issues -f title=x'), /sent as a POST/));

  for (const command of [
    'gh api --help=true -X DELETE repos/o/r',
    'gh api --help=1 -X DELETE repos/o/r',
    'gh api --help=false repos/o/r/pulls/1/comments',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }
});

describe('a push option glued to -o', () => {
  // The rest of the word is the option's value, whatever letters it holds.
  for (const command of [
    'git push -ofoo origin claude/task',
    'git push -oci.skip origin claude/task',
    'git push -onotify origin claude/task',
    'git push -uofoo origin claude/task',
    'git push -uo foo origin claude/task',
    'git push -o notify origin claude/task',
    'git push -no ci.skip origin HEAD:production',
    'git push "" origin claude/task',
  ]) {
    it(`allows ${command}`, () => deepStrictEqual(run(command), null));
  }

  for (const [command, reason] of [
    ['git push -onotify origin HEAD:production', /Direct pushes to `production`/],
    ['git push -uonotify origin HEAD:production', /Direct pushes to `production`/],
    ['git push -uo -n origin HEAD:production', /Direct pushes to `production`/],
    ['git push -o HEAD:claude/x origin HEAD:production', /Direct pushes to `production`/],
    ['git push -ofoo', /Direct pushes to `production`/],
    ['git push -fo ci.skip origin HEAD', /Force-pushing/],
    ['git push -ofoo -f origin HEAD', /Force-pushing/],
  ]) {
    it(`blocks ${command} on a production checkout`, () =>
      match(run(command, PRODUCTION_CHECKOUT), reason));
  }
});

describe('a fault inside the hook', () => {
  it('allows the command instead of failing', () => {
    // Substitutions nested this deep exhaust the stack while they are read.
    const command = `echo ${'"$('.repeat(8000)}`;
    const result = spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify({ tool_name: 'Bash', cwd: TASK_CHECKOUT, tool_input: { command } }),
      encoding: 'utf8',
      cwd: TASK_CHECKOUT,
    });
    deepStrictEqual(result.status, 0);
    deepStrictEqual(result.stdout, '');
    match(result.stderr, /block-destructive-vcs: not checked/);
  });
});

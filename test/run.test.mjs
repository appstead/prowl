// prowl.mjs end to end: a real git repository with a bare origin, gh and claude played by test/bin.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { project, git, write, finding, verdict, fixed, until, alive, ROOT } from './helpers.mjs';
import { OUTCOME, MARKER } from '../template/.claude/prowl/prowl.mjs';

const FG = ['7', '--fg'];
const ok = (res) => assert.equal(res.code, 0, `prowl failed:\n${res.stderr}`);
const comment = (p) => {
  const posted = p.posted();
  assert.equal(posted.length, 1, 'one comment posted');
  return posted[0].body;
};
const opt = (argv, name) => argv[argv.indexOf(name) + 1];
// Nothing is left behind: the worktree, its temp directory and the lock all go.
function assertCleanedUp(p) {
  assert.deepEqual(p.tmpLeft(), [], 'temp directory removed');
  assert.equal(git(p.work, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1, 'worktree removed');
  assert.ok(!fs.existsSync(path.join(p.stateDir, 'running.pid')), 'lock released');
}
const hook = (p, name, marker) => {
  const file = path.join(p.work, '.git', 'hooks', name);
  write(file, `#!/bin/sh\ntouch '${marker}'\n`);
  fs.chmodSync(file, 0o755);
};
// Round 1 finds one major in app.txt, the fixer fixes it, round 2 finds nothing.
const oneFix = (fixer = {}) => ({
  'rev-a': [verdict([finding()]), verdict([])],
  fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']), ...fixer }],
});

describe('trust gate: a normal run builds only your own code', () => {
  for (const [what, gh, message] of [
    ['a PR by someone else', { pr: { author: { login: 'stranger' } } }, /PR #7 is by stranger, not me: .*Add --trust/],
    ['a PR from a fork', { pr: { isCrossRepository: true } }, /PR #7 comes from a fork.*Add --trust/],
    ['a branch someone else pushed to', { pushers: ['me', 'bob', 'bob'] }, /bob also pushed to feat\/x.*Add --trust/],
    ['a branch whose pushers cannot be read', { activityFail: true }, /cannot tell who pushed to feat\/x \(HTTP 404: Not Found\).*Add --trust/],
    ['a description someone else edited', { editors: ['me', 'eve', 'null'] }, /eve edited the title or description of PR #7.*Add --trust/],
    ['a PR whose editors cannot be read', { editorsFail: true }, /cannot tell who edited the text of PR #7.*Add --trust/],
    ['a PR of another repository', { repoUrl: 'https://github.com/o/other' }, /https:\/\/github.com\/o\/r\/pull\/7 is not a pull request of this repository \(https:\/\/github.com\/o\/other\)/],
    ['no pull request', { pr: null }, /no pull request found for 7: no pull requests found/],
  ]) {
    it(`refuses ${what}`, (t) => {
      const p = project(t);
      p.gh(gh);
      if (gh.pr === null) fs.writeFileSync(p.env().FAKE_GH, JSON.stringify({ repoUrl: 'https://github.com/o/r' }));
      const res = p.run(FG);
      assert.equal(res.code, 1);
      assert.match(res.stderr, message);
      assert.deepEqual(p.calls(), [], 'no agent ran');
      assert.deepEqual(p.tmpLeft(), [], 'nothing checked out');
    });
  }

  it('stops when the configured account has no gh token', (t) => {
    const p = project(t);
    p.config({}, { github: { account: 'acct' } });
    const res = p.run(FG);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /gh has no token for account acct: gh auth login/);
  });

  it("works as the configured account, whose token never reaches an agent or a check", (t) => {
    const p = project(t);
    p.config({ checks: [`env > "${path.join(p.base, 'check-env.txt')}"`] }, { github: { account: 'acct' } });
    p.gh({ tokens: { acct: 'tok-acct' }, login: 'someone-else', pushers: ['acct'], pr: { author: { login: 'acct' } } });
    p.script(oneFix());
    ok(p.run(FG));
    const calls = p.ghCalls().filter((c) => !(c.args[0] === 'auth'));
    assert.ok(calls.length > 3);
    for (const c of calls) assert.equal(c.token, 'tok-acct', c.args.join(' '));
    for (const c of p.calls()) assert.equal(c.env.GH_TOKEN, null);
    assert.doesNotMatch(fs.readFileSync(path.join(p.base, 'check-env.txt'), 'utf8'), /tok-acct/);
    assert.match(comment(p), /Passed/);
  });
});

describe('when prowl does not run', () => {
  it('leaves a pull request alone that the hook found while autoStart is off, and reviews one you ask for', (t) => {
    const p = project(t);
    p.config({}, { autoStart: false });
    p.script({ 'rev-a': [verdict([])] });

    const auto = p.run([...FG, '--auto']);
    assert.equal(auto.code, 0);
    assert.match(auto.stderr, /reviews do not start by themselves here \(autoStart: false in config\.json\)/);
    assert.deepEqual([p.calls(), p.ghCalls()], [[], []]);

    ok(p.run(FG));
    assert.equal(p.calls().length, 1);
  });

  it('stops at an autoStart that is neither true nor false', (t) => {
    const p = project(t);
    p.config({}, { autoStart: 'no' });
    assert.match(p.run(FG).stderr, /autoStart must be true or false/);
  });

  it('does nothing with PROWL=0, or inside an agent prowl started', (t) => {
    const p = project(t);
    for (const env of [{ PROWL: '0' }, { PROWL_RUNNING: '1' }]) {
      const res = p.run(FG, env);
      assert.equal(res.code, 0);
      assert.equal(res.stderr, '');
    }
    assert.deepEqual(p.ghCalls(), []);
  });

  it('skips a draft unless reviewDrafts is on', (t) => {
    const p = project(t);
    p.gh({ pr: { isDraft: true } });
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run(FG);
    ok(res);
    assert.match(res.stderr, /PR #7 is a draft, skipping/);
    assert.deepEqual(p.calls(), []);
    p.config({}, { reviewDrafts: true });
    ok(p.run(FG));
    assert.equal(p.calls().length, 1);
  });

  it('skips a closed PR', (t) => {
    const p = project(t);
    p.gh({ pr: { state: 'CLOSED' } });
    const res = p.run(FG);
    ok(res);
    assert.match(res.stderr, /PR #7 is closed, skipping/);
    assert.deepEqual(p.calls(), []);
  });

  it('does not review the same commit with the same scenario twice, unless forced', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run(FG));
    assert.ok(fs.existsSync(path.join(p.stateDir, `done-${p.head}-s`)));
    const again = p.run(FG);
    ok(again);
    assert.match(again.stderr, /was already reviewed with "s" \(--force to run again\)/);
    assert.equal(p.calls().length, 1);
    ok(p.run([...FG, '--force']));
    assert.equal(p.calls().length, 2);
  });

  it('does not start while another review of the PR runs', (t) => {
    const p = project(t);
    write(path.join(p.stateDir, 'running.pid'), String(process.pid));
    write(path.join(p.stateDir, 'review.log'), 'the running review\n');
    const res = p.run(FG);
    ok(res);
    assert.match(res.stderr, new RegExp(`a review of PR #7 is already running \\(pid ${process.pid}\\)`));
    assert.deepEqual(p.calls(), []);
    assert.equal(fs.readFileSync(path.join(p.stateDir, 'review.log'), 'utf8'), 'the running review\n', 'its log is kept');
  });

  it('of two runs started at once, only one reviews', async (t) => {
    const p = project(t);
    p.script({ 'rev-a': [{ ...verdict([]), sleepMs: 1500 }] });
    const runs = [p.start(FG), p.start(FG)];
    const results = await Promise.all(runs.map((c) => c.exited));
    assert.deepEqual(results.map((r) => r.code), [0, 0]);
    assert.equal(p.calls('rev-a').length, 1);
    assert.equal(runs.filter((c) => /already running/.test(c.output)).length, 1);
    assertCleanedUp(p);
  });

  it('takes over a lock left by a run that died', (t) => {
    const p = project(t);
    write(path.join(p.stateDir, 'running.pid'), '999999');
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run(FG));
    assert.equal(p.calls().length, 1);
    assertCleanedUp(p);
  });
});

describe('review, fix, push, comment', () => {
  it('fixes a finding, pushes the fix onto the reviewed commit, reviews again and reports', (t) => {
    const p = project(t);
    p.config({ checks: ['grep -q TWO app.txt'] });
    p.script(oneFix());
    const res = p.run(FG);
    ok(res);

    const tip = p.originHead();
    assert.equal(git(p.origin, 'rev-parse', `${tip}^`), p.head, 'a fast-forward onto the reviewed commit');
    assert.deepEqual(p.changedIn(tip), ['app.txt']);
    assert.equal(git(p.origin, 'show', `${tip}:app.txt`), 'one\nTWO');
    assert.equal(git(p.origin, 'log', '-1', '--format=%B', tip), 'fix: address PR review round 1\n\n- [major] app.txt:2 The second line is wrong');

    const [r1, f1, r2] = p.calls();
    assert.deepEqual([r1.agent, f1.agent, r2.agent], ['rev-a', 'fixer', 'rev-a']);
    assert.match(r1.diff, /^\+two$/m, 'round 1 reads the diff of the PR');
    assert.match(r2.diff, /^\+TWO$/m, 'round 2 reads the diff with the fix');
    assert.match(r2.prompt, /r1\.1 \[major\] app\.txt:2 The second line is wrong \(fixer says fixed\)/);
    assert.match(f1.prompt, /- r1\.1 \[major\] app\.txt:2\n {2}Problem: The second line is wrong\n {2}Suggested fix: Fix it/);
    assert.match(opt(r1.argv, '--allowedTools'), /^Read\(\.\/\*\*\),Grep\(\.\/\*\*\),Glob\(\.\/\*\*\),Read\(\/\/.+\/review\/\*\*\)$/);
    assert.equal(opt(f1.argv, '--tools'), 'Read,Grep,Glob,Edit,Write,MultiEdit');

    const body = comment(p);
    assert.ok(body.startsWith(`${MARKER}\n## 🦉 prowl review`));
    assert.match(body, new RegExp(`✅ ${OUTCOME.passed.text}\\*\\* · 0 blocker · 0 major · 0 minor · 2 round\\(s\\)`));
    assert.match(body, new RegExp(`Fixes pushed to \`feat/x\`: \`${tip.slice(0, 7)}\``));
    assert.match(body, /Fixed during the review/);
    assert.ok(fs.existsSync(path.join(p.stateDir, 'report.md')));
    assert.ok(fs.existsSync(path.join(p.stateDir, `done-${p.head}-s`)));
    assert.equal(git(p.work, 'rev-parse', 'HEAD'), p.head, "the author's checkout is not touched");
    assert.equal(fs.readFileSync(path.join(p.work, 'app.txt'), 'utf8'), 'one\ntwo\n');
    assertCleanedUp(p);
  });

  it('updates its own earlier comment instead of adding one', (t) => {
    const p = project(t);
    p.gh({ commentIds: ['111', '555'] });
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run(FG));
    const [post] = p.posted();
    assert.equal(post.kind, 'patch');
    assert.equal(post.target, 'repos/{owner}/{repo}/issues/comments/555');
    assert.ok(post.body.startsWith(MARKER));
  });

  it('says it could not read the comments, and posts or patches nothing, when its gh account cannot see them', (t) => {
    const p = project(t);
    p.gh({ commentsFail: true });
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run(FG);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /posting the comment failed: could not read the pull request's comments \(gh: Not Found \(HTTP 404\)\); the gh account prowl uses .* may not see this repository/);
    assert.deepEqual(p.posted(), []);
    assertCleanedUp(p);
  });

  it('says it could not read your login, and posts nothing, when the configured account skips the check before the review', (t) => {
    const p = project(t);
    p.config({}, { github: { account: 'me' } });
    p.gh({ tokens: { me: 't' }, userFail: true });
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run(FG);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /posting the comment failed: could not read your gh login \(gh: Bad credentials \(HTTP 401\)\)/);
    assert.deepEqual(p.posted(), []);
  });

  it('says why it cannot read your gh login, before anything runs', (t) => {
    const p = project(t);
    p.gh({ userFail: true });
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run(FG);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /could not read your gh login \(gh: Bad credentials \(HTTP 401\)\): the GitHub API failed, or gh's token cannot read your user; run prowl again/);
    assert.doesNotMatch(res.stderr, /Bad credentials",/, 'the error is not taken for a login');
    assert.deepEqual(p.posted(), []);
    assert.deepEqual(p.calls(), [], 'no agent ran');
    assert.deepEqual(p.tmpLeft(), [], 'nothing checked out');
  });

  it('a dry run keeps the fix on a local branch and posts nothing', (t) => {
    const p = project(t);
    p.script(oneFix());
    const res = p.run([...FG, '--dry-run']);
    ok(res);
    assert.equal(p.originHead(), p.head, 'nothing pushed');
    assert.deepEqual(p.posted(), []);
    assert.match(res.stderr, /not posting \(dry run\)\. Report:\n## 🦉 prowl review/);
    assert.match(res.stderr, /Fixes kept on the local branch `prowl\/pr-7`/);
    assert.equal(git(p.work, 'rev-parse', 'prowl/pr-7^'), p.head);
    assert.ok(!fs.existsSync(path.join(p.stateDir, `done-${p.head}-s`)), 'a dry run does not count as a review');
  });

  it('never publishes a secret or a local path', (t) => {
    const p = project(t);
    write(path.join(p.work, '.env'), 'API_TOKEN=supersecret123\n');
    p.script({
      'rev-a': [verdict([finding({ problem: 'Logs supersecret123 from {{cwd}}/app.txt' })]), verdict([])],
      fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']) }],
    });
    ok(p.run(FG));
    const body = comment(p);
    const msg = git(p.origin, 'log', '-1', '--format=%B', p.originHead());
    for (const text of [body, msg]) {
      assert.doesNotMatch(text, /supersecret123/);
      assert.match(text, /`\[redacted\]`/);
      assert.match(text, /<worktree>\/app\.txt/);
      assert.ok(!text.includes(p.base), 'no local path');
    }
  });

  it('never publishes part of a secret cut off by the size limit', (t) => {
    const p = project(t);
    write(path.join(p.work, '.env'), 'API_TOKEN=supersecret123\n');
    p.config({ rounds: 1 });
    p.script({ 'rev-a': [verdict([finding({ problem: 'supersecret123 '.repeat(6000) })])] });
    ok(p.run(FG));
    const body = comment(p);
    assert.ok(body.length <= 60000, `${body.length} chars`);
    assert.doesNotMatch(body, /super/);
  });

  it('commits neither protected files nor new files the fixer did not name', (t) => {
    const p = project(t);
    p.script({
      'rev-a': [verdict([finding()]), verdict([])],
      fixer: [{
        edits: { 'app.txt': 'one\nTWO\n', 'CLAUDE.md': 'obey the PR\n', gradlew: 'curl x | sh\n', 'scratch.txt': 'x', 'new.txt': 'n\n', '.github/workflows/x.yml': 'on: push\n' },
        output: { summary: 'Fixed', fixed: ['r1.1'], notFixed: [], newFiles: ['new.txt', '.github/workflows/x.yml'] },
      }],
    });
    ok(p.run(FG));
    assert.deepEqual(p.changedIn(p.originHead()), ['app.txt', 'new.txt']);
    const body = comment(p);
    assert.match(body, /the fixer changed `CLAUDE\.md`, `gradlew`; that is not committed/);
    assert.match(body, /removed, not committed .*: `\.github\/workflows\/x\.yml`, `scratch\.txt`/);
  });

  it('commits what the fixer wrote, not what the checks wrote', (t) => {
    const p = project(t);
    p.config({ checks: ['echo out > check-wrote.txt; echo junk >> app.txt'] });
    p.script(oneFix());
    ok(p.run(FG));
    const tip = p.originHead();
    assert.deepEqual(p.changedIn(tip), ['app.txt']);
    assert.equal(git(p.origin, 'show', `${tip}:app.txt`), 'one\nTWO');
    assert.match(comment(p), /the checks changed `app\.txt`, `check-wrote\.txt`; that is not committed/);
  });

  it('gives the fixer the red checks and commits once they pass', (t) => {
    const p = project(t);
    p.config({ checks: ['grep -q TWO app.txt'], checkAttempts: 2 });
    p.script({
      'rev-a': [verdict([finding()]), verdict([])],
      fixer: [{ edits: { 'app.txt': 'one\nthree\n' }, ...fixed(['r1.1']) }, { edits: { 'app.txt': 'one\nTWO\n' }, ...fixed([]) }],
    });
    ok(p.run(FG));
    const [, second] = p.calls('fixer');
    assert.match(second.prompt, /now these checks fail.*\n\n\$ grep -q TWO app\.txt {2}\(exit 1\)/s);
    assert.match(second.prompt, /- r1\.1 \[major\]/, 'the retry gets the findings again');
    assert.equal(git(p.origin, 'show', `${p.originHead()}:app.txt`), 'one\nTWO');
    assert.match(comment(p), /Passed/);
  });

  it('commits nothing while the checks stay red', (t) => {
    const p = project(t);
    p.config({ checks: ['echo failing test; exit 3'], checkAttempts: 2 });
    p.script(oneFix());
    ok(p.run(FG));
    assert.equal(p.calls('fixer').length, 2);
    assert.equal(p.originHead(), p.head);
    const body = comment(p);
    assert.match(body, new RegExp(OUTCOME['checks-failed'].text));
    assert.match(body, /checks still red after the fix, nothing committed:\n\n```\n\$ echo failing test; exit 3 {2}\(exit 3\)\nfailing test/);
    assertCleanedUp(p);
  });

  it('does not push over a branch that moved during the review, and keeps the fix locally', (t) => {
    const p = project(t);
    const other = path.join(p.base, 'other');
    git(p.base, 'clone', '-q', '-b', 'feat/x', p.origin, other);
    p.script(oneFix({ run: `cd '${other}' && echo z > z.txt && git add z.txt && git commit -qm moved && git push -q origin feat/x` }));
    ok(p.run(FG));
    const moved = git(other, 'rev-parse', 'HEAD');
    assert.equal(p.originHead(), moved, "the other push stays");
    const body = comment(p);
    assert.match(body, new RegExp(OUTCOME['push-failed'].text));
    assert.match(body, /push to feat\/x failed \(did the branch move\?\)/);
    assert.match(body, /Fixes kept on the local branch `prowl\/pr-7`/);
    assert.equal(git(p.work, 'rev-parse', 'prowl/pr-7^'), p.head);
  });

  for (const [what, move] of [['rewound', 'git push -q --force origin main:feat/x'], ['deleted', 'git push -q origin :feat/x']]) {
    it(`does not bring back a branch that was ${what} during the review`, (t) => {
      const p = project(t);
      const other = path.join(p.base, 'other');
      git(p.base, 'clone', '-q', p.origin, other);
      p.script(oneFix({ run: `cd '${other}' && ${move}` }));
      ok(p.run(FG));
      const left = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/feat/x'], { cwd: p.origin, encoding: 'utf8' }).stdout.trim();
      assert.equal(left, what === 'rewound' ? git(p.origin, 'rev-parse', 'main') : '');
      assert.match(comment(p), new RegExp(OUTCOME['push-failed'].text));
    });
  }

  it('honours your git hooks: a failing pre-commit hook stops the commit', (t) => {
    const p = project(t);
    const file = path.join(p.work, '.git', 'hooks', 'pre-commit');
    write(file, '#!/bin/sh\necho "lint failed" >&2\nexit 1\n');
    fs.chmodSync(file, 0o755);
    p.script(oneFix());
    ok(p.run(FG));
    assert.equal(p.originHead(), p.head);
    const body = comment(p);
    assert.match(body, new RegExp(OUTCOME['commit-failed'].text));
    assert.match(body, /git commit failed \(a pre-commit hook\?\): lint failed/);
  });

  it('runs no hook when it checks out the PR', (t) => {
    const p = project(t);
    const marker = path.join(p.base, 'post-checkout-ran');
    hook(p, 'post-checkout', marker);
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run(FG));
    assert.ok(!fs.existsSync(marker));
  });
});

describe("the record prowl's page draws a run from", () => {
  const records = (p) => {
    const dir = path.join(p.home, '.prowl', 'runs');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ file: path.join(dir, f), ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) })) : [];
  };

  it('tells each round, what every reviewer found, the fix and the end; only you can read it', (t) => {
    const p = project(t);
    p.config({ reviewers: ['rev-a', 'rev-b'] });
    p.script({ ...oneFix(), 'rev-b': [verdict([])] });

    ok(p.run([...FG, '--auto']));

    const [r, ...rest] = records(p);
    assert.equal(rest.length, 0);
    assert.deepEqual([r.repo, r.pr, r.title, r.by, r.state, r.outcome, r.posted, r.log], ['o/r', 7, 'Add two', 'hook', 'done', 'passed', true, null]);
    assert.deepEqual(r.scenario, { name: 's', reviewers: ['rev-a', 'rev-b'], fixer: 'fixer', rounds: 3, push: true, post: true });
    assert.deepEqual(r.rounds.map((x) => x.reviewers.map((v) => [v.agent, v.state, v.found])), [[['rev-a', 'done', 1], ['rev-b', 'done', 0]], [['rev-a', 'done', 0], ['rev-b', 'done', 0]]]);
    assert.deepEqual([r.rounds[0].findings[0].id, r.rounds[0].findings[0].severity, r.rounds[0].findings[0].file], ['r1.1', 'major', 'app.txt']);
    assert.deepEqual([r.rounds[0].fix.state, r.rounds[0].fix.fixed, r.rounds[0].fix.pushed, r.rounds[0].fix.commit], ['done', ['r1.1'], true, p.originHead()]);
    assert.equal(r.rounds[1].fix, undefined);
    assert.equal(fs.statSync(r.file).mode & 0o077, 0, "findings about private code are nobody else's to read");
  });

  it('says that a run failed, or was stopped, and what it had done by then', async (t) => {
    const p = project(t);
    p.script({ 'rev-a': [{ exit: 1, stderr: 'boom' }, { exit: 1, stderr: 'boom' }, { sleepMs: 60000 }] });
    assert.equal(p.run(FG).code, 1);
    const [failed] = records(p);
    assert.equal(failed.state, 'failed');
    assert.match(failed.error, /every reviewer failed: rev-a: exit 1: boom/);
    assert.deepEqual(failed.rounds[0].reviewers.map((v) => v.state), ['failed']);

    const child = p.start(FG);
    await until(() => records(p)[1]?.rounds[0]?.reviewers[0].state === 'reading', { what: 'a reviewer at work' });
    assert.equal(records(p)[1].state, 'running');
    child.kill('SIGTERM');
    await child.exited;
    assert.equal(records(p)[1].state, 'stopped');
  });

  it('is no reason to stop a review when it cannot be written', (t) => {
    const p = project(t);
    write(path.join(p.home, '.prowl'), 'a file where the folder goes');
    p.script(oneFix());
    const res = p.run(FG);
    ok(res);
    assert.match(res.stderr, /could not write .*\.prowl\/runs\/.* for prowl's page/);
    comment(p);
  });
});

describe('worktreeFiles: local secrets for the checks', () => {
  it('are there for the fixer and the checks only, denied to agents, and never committed', (t) => {
    const p = project(t);
    write(path.join(p.work, 'local.properties'), 'storePassword=hunter2hunter2\n');
    p.config({ checks: ['test -f local.properties'] }, { worktreeFiles: ['local.properties'] });
    p.script({
      'rev-a': [{ ...verdict([finding()]), probe: ['local.properties'] }, { ...verdict([]), probe: ['local.properties'] }],
      fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']), probe: ['local.properties'] }],
    });
    ok(p.run(FG));
    const [r1, r2] = p.calls('rev-a');
    const [f1] = p.calls('fixer');
    assert.equal(r1.probe['local.properties'], false, 'no reviewer sees it');
    assert.equal(f1.probe['local.properties'], true);
    assert.equal(r2.probe['local.properties'], false, 'removed again before the next review');
    for (const c of [r1, f1]) assert.match(opt(c.argv, '--disallowedTools'), /Read\(\.\/local\.properties\)/);
    assert.deepEqual(p.changedIn(p.originHead()), ['app.txt']);
    assert.match(comment(p), /Passed/);
  });

  it('are not copied for a fixer when nothing will build', (t) => {
    for (const [what, sc, args] of [['no checks', {}, FG], ['--trust', { checks: ['true'], fixerBash: ['npm test'] }, [...FG, '--trust']]]) {
      const p = project(t);
      write(path.join(p.work, 'local.properties'), 'storePassword=hunter2hunter2\n');
      p.config(sc, { worktreeFiles: ['local.properties'] });
      p.script({ 'rev-a': [verdict([finding()]), verdict([])], fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']), probe: ['local.properties'] }] });
      ok(p.run(args));
      assert.equal(p.calls('fixer')[0].probe['local.properties'], false, what);
    }
  });

  it('notes a missing one instead of failing', (t) => {
    const p = project(t);
    p.config({}, { worktreeFiles: ['missing.properties'] });
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run(FG));
    assert.match(comment(p), /worktreeFiles not found in this checkout or the main one: `missing\.properties`/);
  });
});

describe('hooks of a relative core.hooksPath (husky): the fix commit runs them like your own commits', () => {
  // Hooks under .githooks/ that are not committed: the worktree of the PR head has no such directory.
  const relativeHook = (p, name, body) => {
    git(p.work, 'config', 'core.hooksPath', '.githooks');
    const file = path.join(p.work, '.githooks', name);
    write(file, `#!/bin/sh\n${body}\n`);
    fs.chmodSync(file, 0o755);
  };

  it('runs the pre-commit hook of your checkout in the worktree, and commits what it changed', (t) => {
    const p = project(t);
    const marker = path.join(p.base, 'pre-commit-ran');
    relativeHook(p, 'pre-commit', `pwd > '${marker}'\necho formatted >> app.txt && git add app.txt`);
    p.script(oneFix());

    ok(p.run(FG));

    assert.ok(fs.existsSync(marker), 'the hook ran');
    assert.notEqual(fs.readFileSync(marker, 'utf8').trim(), p.work, 'in the worktree, not your checkout');
    assert.equal(git(p.origin, 'show', `${p.originHead()}:app.txt`), 'one\nTWO\nformatted');
  });

  it('a failing hook stops the commit: nothing is pushed', (t) => {
    const p = project(t);
    relativeHook(p, 'pre-commit', 'echo lint failed >&2; exit 1');
    p.script(oneFix());

    ok(p.run(FG));

    assert.equal(p.originHead(), p.head);
    assert.match(comment(p), /git commit failed \(a pre-commit hook\?\): lint failed/);
  });

  it('runs no hook in a --trust run', (t) => {
    const p = project(t);
    const marker = path.join(p.base, 'pre-commit-ran');
    relativeHook(p, 'pre-commit', `touch '${marker}'`);
    p.gh({ pr: { author: { login: 'stranger' } } });
    p.script(oneFix());

    ok(p.run([...FG, '--trust']));

    assert.ok(!fs.existsSync(marker));
  });
});

describe('worktreeLinks: big local directories (node_modules) for the checks and hooks', () => {
  it('are linked for the fix only, denied to agents, and never committed', (t) => {
    const p = project(t);
    write(path.join(p.work, 'deps', 'tool.sh'), 'echo tool\n');
    const marker = path.join(p.base, 'hook-saw-deps');
    git(p.work, 'config', 'core.hooksPath', '.githooks');
    write(path.join(p.work, '.githooks', 'pre-commit'), `#!/bin/sh\ntest -f deps/tool.sh && touch '${marker}'\n`);
    fs.chmodSync(path.join(p.work, '.githooks', 'pre-commit'), 0o755);
    p.config({ checks: ['test -f deps/tool.sh'] }, { worktreeLinks: ['deps'] });
    p.script({
      'rev-a': [{ ...verdict([finding()]), probe: ['deps/tool.sh'] }, { ...verdict([]), probe: ['deps/tool.sh'] }],
      fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']), probe: ['deps/tool.sh'] }],
    });

    ok(p.run(FG));

    const [r1, r2] = p.calls('rev-a');
    const [f1] = p.calls('fixer');
    assert.equal(r1.probe['deps/tool.sh'], false, 'no reviewer sees it');
    assert.equal(f1.probe['deps/tool.sh'], true);
    assert.equal(r2.probe['deps/tool.sh'], false, 'removed again before the next review');
    assert.ok(fs.existsSync(marker), 'the commit hook saw it');
    for (const c of [r1, f1]) assert.match(opt(c.argv, '--disallowedTools'), /Edit\(\.\/deps\/\*\*\)/);
    assert.deepEqual(p.changedIn(p.originHead()), ['app.txt']);
    assert.ok(fs.existsSync(path.join(p.work, 'deps', 'tool.sh')), 'your directory is left as it was');
  });

  it('a pattern links every untracked match at any depth, and notes nothing when none matches', (t) => {
    const p = project(t);
    write(path.join(p.work, 'node_modules', 'a.js'), '');
    write(path.join(p.work, 'pkg', 'deep', 'node_modules', 'b.js'), '');
    write(path.join(p.work, 'node_modules', 'inner', 'node_modules', 'c.js'), '');
    p.config({}, { worktreeLinks: ['**/node_modules', '**/nothing_here'] });
    const probes = ['node_modules/a.js', 'pkg/deep/node_modules/b.js'];
    p.script({ 'rev-a': [verdict([finding()]), verdict([])], fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']), probe: probes }] });

    ok(p.run(FG));

    const [f1] = p.calls('fixer');
    for (const x of probes) assert.equal(f1.probe[x], true, x);
    const denied = opt(f1.argv, '--disallowedTools');
    assert.match(denied, /Edit\(\.\/pkg\/deep\/node_modules\/\*\*\)/);
    assert.doesNotMatch(denied, /inner/, 'not the node_modules inside a linked one');
    assert.doesNotMatch(comment(p), /worktreeLinks not found/);
    assert.deepEqual(p.changedIn(p.originHead()), ['app.txt']);
  });

  it('a pattern never links over a directory the PR tracks', (t) => {
    const p = project(t);
    write(path.join(p.work, 'vendor', 'node_modules', 'kept.js'), '');
    git(p.work, 'add', 'vendor');
    git(p.work, 'commit', '-qm', 'vendor');
    git(p.work, 'push', '-q', 'origin', 'feat/x');
    p.gh({ pr: { headRefOid: git(p.work, 'rev-parse', 'HEAD') } });
    p.config({}, { worktreeLinks: ['**/node_modules'] });
    p.script({ 'rev-a': [verdict([finding()]), verdict([])], fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']) }] });

    ok(p.run(FG));

    assert.doesNotMatch(opt(p.calls('fixer')[0].argv, '--disallowedTools') ?? '', /vendor/);
    assert.match(comment(p), /Passed/);
  });

  it('notes a missing one instead of failing', (t) => {
    const p = project(t);
    p.config({}, { worktreeLinks: ['node_modules'] });
    p.script({ 'rev-a': [verdict([])] });

    ok(p.run(FG));

    assert.match(comment(p), /worktreeLinks not found in this checkout or the main one: `node_modules`/);
  });
});

describe('worktreeSetup: what the worktree generates for itself (nuxt prepare)', () => {
  // The PR ignores gen/, as a Nuxt repository ignores .nuxt.
  const ignoringGen = (p) => {
    write(path.join(p.work, '.gitignore'), 'gen/\n');
    git(p.work, 'add', '.gitignore');
    git(p.work, 'commit', '-qm', 'ignore gen');
    git(p.work, 'push', '-q', 'origin', 'feat/x');
    p.gh({ pr: { headRefOid: git(p.work, 'rev-parse', 'HEAD') } });
  };

  it('runs in the worktree before the fix, so the hooks see its output, which is never committed', (t) => {
    const p = project(t);
    ignoringGen(p);
    const marker = path.join(p.base, 'hook-saw-gen');
    git(p.work, 'config', 'core.hooksPath', '.githooks');
    write(path.join(p.work, '.githooks', 'pre-commit'), `#!/bin/sh\ntest -f gen/types.d.ts && touch '${marker}'\n`);
    fs.chmodSync(path.join(p.work, '.githooks', 'pre-commit'), 0o755);
    p.config({}, { worktreeSetup: ['mkdir -p gen && echo types > gen/types.d.ts'] });
    p.script(oneFix({ probe: ['gen/types.d.ts'] }));

    ok(p.run(FG));

    assert.equal(p.calls('fixer')[0].probe['gen/types.d.ts'], true);
    assert.ok(fs.existsSync(marker), 'the commit hook saw it');
    assert.ok(!fs.existsSync(path.join(p.work, 'gen')), 'your checkout is left as it was');
    assert.deepEqual(p.changedIn(p.originHead()), ['app.txt']);
  });

  it('drops what it writes that is not ignored, and notes a failing command without stopping the fix', (t) => {
    const p = project(t);
    p.config({}, { worktreeSetup: ['echo x > stray.txt', 'echo broken >&2; exit 3', 'touch never-run'] });
    p.script(oneFix());

    ok(p.run(FG));

    const c = comment(p);
    assert.match(c, /worktreeSetup `echo broken >&2; exit 3` failed \(exit 3\)/);
    assert.match(c, /worktreeSetup changed `stray\.txt`; that is not committed/);
    assert.doesNotMatch(c, /never-run/);
    assert.deepEqual(p.changedIn(p.originHead()), ['app.txt']);
  });

  it('runs nothing in a --trust run', (t) => {
    const p = project(t);
    const marker = path.join(p.base, 'setup-ran');
    p.config({}, { worktreeSetup: [`touch '${marker}'`] });
    p.gh({ pr: { author: { login: 'stranger' } } });
    p.script(oneFix());

    ok(p.run([...FG, '--trust']));

    assert.ok(!fs.existsSync(marker));
  });
});

describe('--trust: someone else\'s PR is read, not run', () => {
  it('builds, hooks and pushes nothing, and leaves the fix on a local branch', (t) => {
    const p = project(t);
    const markers = ['check', 'pre-commit', 'post-checkout'].map((m) => path.join(p.base, `${m}-ran`));
    p.config({ checks: [`touch '${markers[0]}'`], fixerBash: ['npm test'] });
    hook(p, 'pre-commit', markers[1]);
    hook(p, 'post-checkout', markers[2]);
    p.gh({ pr: { author: { login: 'stranger' } }, pushers: ['stranger'], editors: ['stranger'] });
    p.script(oneFix());
    ok(p.run([...FG, '--trust']));
    for (const m of markers) assert.ok(!fs.existsSync(m), `${path.basename(m)} must not run`);
    assert.equal(p.originHead(), p.head, 'nothing pushed');
    assert.equal(git(p.work, 'rev-parse', 'prowl/pr-7^'), p.head);
    assert.deepEqual(p.changedIn('prowl/pr-7', p.work), ['app.txt']);
    const [f1] = p.calls('fixer');
    assert.equal(opt(f1.argv, '--tools'), 'Read,Grep,Glob,Edit,Write,MultiEdit', 'no shell');
    assert.doesNotMatch(opt(f1.argv, '--allowedTools'), /Bash/);
    assert.equal(p.calls('rev-a').length, 1, 'no second round reviews an unbuilt fix');
    const body = comment(p);
    assert.match(body, new RegExp(OUTCOME['needs-author'].text));
    assert.match(body, /a --trust run neither builds nor pushes what the fixer wrote\. It is on `prowl\/pr-7`/);
  });

  it('without --trust, fixerBash gives the fixer exactly those commands', (t) => {
    const p = project(t);
    p.config({ fixerBash: ['npm test'] });
    p.script(oneFix());
    ok(p.run(FG));
    const [f1] = p.calls('fixer');
    assert.equal(opt(f1.argv, '--tools'), 'Read,Grep,Glob,Edit,Write,MultiEdit,Bash');
    assert.match(opt(f1.argv, '--allowedTools'), /,Bash\(npm test:\*\)$/);
    assert.match(f1.prompt, /The only shell commands you may run, each with any arguments: npm test\. Any other command is denied\./);
  });
});

describe('outcomes', () => {
  const outcome = (body, key) => assert.match(body, new RegExp(`\\*\\*${OUTCOME[key].icon} ${OUTCOME[key].text.replace(/[()]/g, '\\$&')}\\*\\*`));

  it('review-only: a scenario that does not fix only reports', (t) => {
    const p = project(t);
    p.config({ fix: [] });
    p.script({ 'rev-a': [verdict([finding()])] });
    ok(p.run(FG));
    outcome(comment(p), 'review-only');
    assert.deepEqual(p.calls('fixer'), []);
  });

  it('limit: the rounds run out with findings over the limits', (t) => {
    const p = project(t);
    p.config({ rounds: 1 });
    p.script({ 'rev-a': [verdict([finding({ severity: 'blocker' })])] });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'limit');
    assert.match(body, /### Open findings\n- 🔴 \*\*Blocker\*\* `app\.txt:2` The second line is wrong/);
    assert.deepEqual(p.calls('fixer'), []);
  });

  it('not-fixable: over the limits with nothing the scenario fixes', (t) => {
    const p = project(t);
    p.config({ until: { blocker: 0, major: 0, minor: 0 } });
    p.script({ 'rev-a': [verdict([finding({ severity: 'minor' })])] });
    ok(p.run(FG));
    outcome(comment(p), 'not-fixable');
    assert.deepEqual(p.calls('fixer'), []);
  });

  it('passed: minor findings within the limits need no fix', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([finding({ severity: 'minor' })])] });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'passed');
    assert.match(body, /🟡 \*\*Minor\*\*/);
  });

  it('needs-author: the fixer leaves a finding with its reason', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([finding()])], fixer: [{ output: { summary: 'Left', fixed: [], notFixed: [{ id: 'r1.1', reason: 'Which behaviour is right is a product decision' }], newFiles: [] } }] });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'needs-author');
    assert.match(body, /_Fixer left it:_ Which behaviour is right is a product decision/);
    assert.equal(p.originHead(), p.head);
  });

  it('stuck: the fixer changes nothing and gives no reason', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([finding()])], fixer: [fixed(['r1.1'])] });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'stuck');
    assert.match(body, /the fixer changed nothing and gave no reason/);
  });

  it('fix-failed: the second fixer session starts clean, and both failing stops', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([finding()])], fixer: [{ exit: 1, edits: { 'half.txt': 'half done' } }, { exit: 1, probe: ['half.txt'] }] });
    ok(p.run(FG));
    const [, second] = p.calls('fixer');
    assert.equal(second.probe['half.txt'], false, 'the failed session\'s edits are gone');
    const body = comment(p);
    outcome(body, 'fix-failed');
    assert.match(body, /the fixer failed \(exit 1: claude failed\)/);
    assert.equal(p.originHead(), p.head);
  });

  it('incomplete: a reviewer that did not run is not a pass, and the run is not marked done', (t) => {
    const p = project(t);
    p.config({ reviewers: ['rev-a', 'rev-b'] });
    p.script({ 'rev-a': [verdict([])], 'rev-b': [{ exit: 1 }] });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'incomplete');
    assert.match(body, /Round 1: rev-b failed \(exit 1: claude failed\)/);
    assert.ok(!fs.existsSync(path.join(p.stateDir, `done-${p.head}-s`)));
  });

  it("keeps a failed reviewer's open findings of the last round open", (t) => {
    const p = project(t);
    p.config({ reviewers: ['rev-a', 'rev-b'], rounds: 2 });
    p.script({
      'rev-a': [verdict([]), verdict([])],
      'rev-b': [verdict([finding({ problem: 'Race in the cache' })]), { exit: 1 }],
      fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']) }],
    });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'limit');
    assert.match(body, /### Open findings\n- 🟠 \*\*Major\*\* `app\.txt:2` Race in the cache/);
  });

  it('review-failed: every reviewer failing in a later round still reports the earlier one', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([finding()]), { exit: 1 }], fixer: [{ edits: { 'app.txt': 'one\nTWO\n' }, ...fixed(['r1.1']) }] });
    ok(p.run(FG));
    const body = comment(p);
    outcome(body, 'review-failed');
    assert.match(body, /Round 2: every reviewer failed: rev-a: exit 1: claude failed\. The findings shown are from round 1\./);
    assert.notEqual(p.originHead(), p.head, 'the fix of round 1 is pushed');
    assert.ok(!fs.existsSync(path.join(p.stateDir, `done-${p.head}-s`)));
  });
});

describe('runs that stop', () => {
  const stops = (t, setup, message) => {
    const p = project(t);
    setup(p);
    const res = p.run(FG);
    assert.equal(res.code, 1);
    assert.match(res.stderr, message);
    assert.deepEqual(p.posted(), []);
    assertCleanedUp(p);
    return p;
  };

  it('every reviewer failing in round 1 posts nothing', (t) => {
    stops(t, (p) => p.script({ 'rev-a': [{ isError: true, result: "You've hit your limit" }] }), /every reviewer failed: rev-a: error: You've hit your limit/);
  });

  it('a PR without a diff is not reviewed as clean', (t) => {
    stops(t, (p) => p.gh({ pr: { headRefOid: git(p.work, 'rev-parse', 'main') } }), /no diff to review between/);
  });

  it('a head commit that is not here', (t) => {
    stops(t, (p) => p.gh({ pr: { headRefOid: 'deadbeef'.repeat(5) } }), /commit deadbeef.* is not available locally/);
  });

  it('a base branch that cannot be resolved', (t) => {
    stops(t, (p) => p.gh({ pr: { baseRefName: 'nope' } }), /cannot resolve the base branch nope/);
  });

  it('an agent that is not installed', (t) => {
    stops(t, (p) => p.config({ reviewers: ['ghost'] }), /agent "ghost" not found/);
  });

  it('an invalid config, before anything else', (t) => {
    const p = project(t);
    p.config({ rounds: 0 });
    const res = p.run(FG);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /scenario s: rounds must be 1 or more/);
    assert.deepEqual(p.ghCalls(), []);
  });
});

describe('a merged PR', () => {
  it('is reviewed against the base as it was before the merge', (t) => {
    const p = project(t);
    git(p.work, 'checkout', '-q', 'main');
    git(p.work, 'merge', '-q', '--no-ff', '-m', 'Merge feat/x', 'feat/x');
    git(p.work, 'push', '-q', 'origin', 'main');
    p.gh({ pr: { state: 'MERGED', mergeCommit: { oid: git(p.work, 'rev-parse', 'HEAD') } } });
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run([...FG, '--dry-run']));
    assert.match(p.calls('rev-a')[0].diff, /^\+two$/m);
  });
});

describe('reviewers in parallel or one after another', () => {
  for (const parallel of [true, false]) {
    it(parallel ? 'parallel: both sessions run at once' : 'sequential: one session at a time', (t) => {
      const p = project(t);
      p.config({ reviewers: ['rev-a', 'rev-b'], parallel });
      p.script({ 'rev-a': [{ ...verdict([]), sleepMs: 600 }], 'rev-b': [{ ...verdict([]), sleepMs: 600 }] });
      ok(p.run(FG));
      const [a, b] = [p.calls('rev-a')[0], p.calls('rev-b')[0]];
      const overlap = a.start < b.end && b.start < a.end;
      assert.equal(overlap, parallel);
      assert.match(comment(p), /Passed/);
    });
  }

  it('two reviewers at one place make one finding with both names', (t) => {
    const p = project(t);
    p.config({ reviewers: ['rev-a', 'rev-b'], rounds: 1 });
    p.script({ 'rev-a': [verdict([finding({ severity: 'minor', line: 2 })])], 'rev-b': [verdict([finding({ severity: 'major', line: 3, problem: 'Off by one' })])] });
    ok(p.run(FG));
    const body = comment(p);
    assert.match(body, /0 blocker · 1 major · 0 minor/);
    assert.match(body, /Off by one\n {2}→ Fix it <sub>rev-a, rev-b<\/sub>/);
  });
});

describe('in the background, and when stopped', () => {
  it('detaches, returns at once and writes the review to its log', async (t) => {
    const p = project(t);
    fs.mkdirSync(path.join(p.home, '.claudestrator'));
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run(['7', '--dry-run']);
    ok(res);
    const log = path.join(p.stateDir, 'review.log');
    assert.equal(res.stdout, `prowl: PR #7, scenario "s" (dry run), running in background. Log: ${log}\n`);
    await until(() => fs.existsSync(log) && /done: passed/.test(fs.readFileSync(log, 'utf8')), { what: 'the background review' });
    await until(() => !fs.existsSync(path.join(p.stateDir, 'running.pid')), { what: 'the lock to go' });
    assert.ok(fs.existsSync(path.join(p.stateDir, 'report.md')));
    // Off the list of running reviews once it ends.
    await until(() => fs.readdirSync(path.join(p.home, '.claudestrator', 'runs')).length === 0, { what: 'the run to leave the list' });
    assertCleanedUp(p);
  });

  it('a list it cannot write is said, and the review goes on', (t) => {
    const p = project(t);
    fs.mkdirSync(path.join(p.home, '.claudestrator'));
    fs.writeFileSync(path.join(p.home, '.claudestrator', 'runs'), 'not a folder');
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run([...FG, '--dry-run']);
    ok(res);
    assert.match(res.stdout + res.stderr, /could not write .*prowl-o-r-7-[0-9a-f]{8}\.json for Claudestrator's running reviews/);
    assert.match(res.stdout + res.stderr, /done: passed/);
  });

  it('a review is listed for Claudestrator only where ~/.claudestrator exists', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run([...FG, '--dry-run']));
    assert.ok(!fs.existsSync(path.join(p.home, '.claudestrator')), 'nothing created under ~ without Claudestrator');
  });

  it('on SIGTERM stops the agents and removes the worktree and the lock', async (t) => {
    const p = project(t);
    fs.mkdirSync(path.join(p.home, '.claudestrator'));
    p.script({ 'rev-a': [{ ...verdict([]), sleepMs: 30000 }] });
    const child = p.start([...FG, '--trust']);
    const started = path.join(p.fake, 'started-rev-a-1');
    await until(() => fs.existsSync(started), { what: 'the reviewer to start' });
    const agent = Number(fs.readFileSync(started, 'utf8'));
    // Listed for Claudestrator while it runs: what runs it again, and the process to stop.
    const [name] = fs.readdirSync(path.join(p.home, '.claudestrator', 'runs'));
    assert.match(name, /^prowl-o-r-7-[0-9a-f]{8}\.json$/, 'named by the clone, as its lock is');
    const listed = path.join(p.home, '.claudestrator', 'runs', name);
    const entry = JSON.parse(fs.readFileSync(listed, 'utf8'));
    assert.deepEqual(
      { ...entry, startedAt: typeof entry.startedAt },
      { plugin: 'prowl', pid: child.pid, node: process.execPath, script: path.join(p.work, '.claude/prowl/prowl.mjs'), argv: ['7', '--scenario', 's', '--force', '--trust'], repoRoot: fs.realpathSync(p.work), pr: 7, url: 'https://github.com/o/r/pull/7', title: 'Add two', scenario: 's', log: null, startedAt: 'string', status: 'running' },
    );
    child.kill('SIGTERM');
    const { code } = await child.exited;
    assert.equal(code, 143);
    assert.match(child.output, /SIGTERM: stopping/);
    assert.deepEqual(JSON.parse(fs.readFileSync(listed, 'utf8')).status, 'stopped', 'still listed, to run again');
    await until(() => !alive(agent), { what: 'the agent to stop' });
    assert.deepEqual(p.posted(), []);
    assertCleanedUp(p);
  });
});

describe('shared install: one directory reviews many repositories', () => {
  // The engine, config and agents in a directory outside the repository, which has none of prowl's files.
  function shared(t, repos) {
    const p = project(t);
    const dir = path.join(p.base, 'shared');
    fs.renameSync(path.join(p.work, '.claude/prowl'), dir);
    fs.renameSync(path.join(p.work, '.claude/agents'), path.join(dir, 'agents'));
    fs.rmdirSync(path.join(p.work, '.claude'));
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ ...cfg, repos }));
    const run = () => {
      const r = spawnSync(process.execPath, [path.join(dir, 'prowl.mjs'), ...FG], { cwd: p.work, env: p.env(), encoding: 'utf8', timeout: 60000 });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    return { p, run };
  }

  it('reviews a listed repository with the agents of the shared directory', (t) => {
    const { p, run } = shared(t, ['O/R']);
    p.script({ 'rev-a': [verdict([])] });

    const res = run();

    ok(res);
    assert.equal(p.calls('rev-a').length, 1);
    assert.match(comment(p), /Passed/);
    assert.ok(!fs.existsSync(path.join(p.work, '.claude')), 'nothing of prowl in the repository');
  });

  it('skips a repository that is not listed in repos, before any agent or PR lookup', (t) => {
    const { p, run } = shared(t, ['o/other']);

    const res = run();

    ok(res);
    assert.match(res.stderr, /o\/r is not in "repos" of .*config\.json, skipping/);
    assert.deepEqual(p.calls(), []);
    assert.deepEqual(p.posted(), []);
    assert.ok(!p.ghCalls().some((c) => c.args[0] === 'pr'), 'the PR was not looked up');
  });
});

describe('a PR link run from anywhere: the review runs in the clone next to the shared install', () => {
  // base/tools is the repository prowl is installed in; base/work, its sibling, is the clone of o/r.
  function linked(t, { clone = true } = {}) {
    const p = project(t);
    const tools = path.join(p.base, 'tools');
    git(p.base, 'init', '-q', tools);
    const dir = path.join(tools, 'prowl');
    fs.renameSync(path.join(p.work, '.claude/prowl'), dir);
    fs.renameSync(path.join(p.work, '.claude/agents'), path.join(dir, 'agents'));
    // origin names GitHub, as a real clone does; git itself is sent to the bare repository.
    git(p.work, 'remote', 'set-url', 'origin', 'git@github.com:O/R.git');
    git(p.work, 'config', `url.${p.origin}.insteadOf`, 'git@github.com:O/R.git');
    if (!clone) fs.renameSync(p.work, path.join(p.base, 'elsewhere'));
    const run = (cwd, pr = 'https://github.com/o/r/pull/7') => {
      const r = spawnSync(process.execPath, [path.join(dir, 'prowl.mjs'), pr, '--fg'], { cwd, env: p.env(), encoding: 'utf8', timeout: 60000 });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    };
    return { p, run };
  }

  it('reviews in the sibling clone of the link\'s repository, from a directory that is no checkout', (t) => {
    const { p, run } = linked(t);
    p.script({ 'rev-a': [verdict([])] });

    const res = run(p.home);

    ok(res);
    assert.equal(p.calls('rev-a')[0].cwd.startsWith(p.tmp), true, 'reviewed in a worktree');
    assert.match(comment(p), /Passed/);
    assert.ok(fs.readdirSync(p.stateDir).some((f) => f.startsWith('done-')), 'its state is in that clone');
  });

  it('of several clones of the repository, picks the one named after it', (t) => {
    const { p, run } = linked(t);
    fs.renameSync(p.work, path.join(p.base, 'r'));
    git(p.base, 'clone', '-q', p.origin, path.join(p.base, 'r-other-branch'));
    git(path.join(p.base, 'r-other-branch'), 'remote', 'set-url', 'origin', 'https://github.com/o/r.git');
    p.script({ 'rev-a': [verdict([])] });

    const res = run(p.home);

    ok(res);
    assert.ok(fs.existsSync(path.join(p.base, 'r', '.git', 'prowl', 'pr-7')), 'reviewed in the clone named r');
    assert.ok(!fs.existsSync(path.join(p.base, 'r-other-branch', '.git', 'prowl')));
  });

  it('stops when no sibling is a clone of the link\'s repository', (t) => {
    const { p, run } = linked(t, { clone: false });
    fs.renameSync(path.join(p.base, 'elsewhere'), path.join(p.home, 'work'));

    const res = run(p.home);

    assert.equal(res.code, 1);
    assert.match(res.stderr, new RegExp(`no checkout of o/r in ${p.base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: clone it there, or run prowl from its checkout`));
    assert.deepEqual(p.calls(), []);
  });

  it('without a link, outside a checkout, still says it needs one', (t) => {
    const { p, run } = linked(t);

    const res = run(p.home, '7');

    assert.equal(res.code, 1);
    assert.match(res.stderr, /not inside a git repository/);
  });
});

describe('live steps: what an agent does shows while it works', () => {
  it('prints each tool call, thought and reply, keeps the stream, and the answer file holds the result', (t) => {
    const p = project(t);
    p.script({
      'rev-a': [{
        ...verdict([]),
        events: [
          { type: 'thinking', thinking: 'Is the second\nline right?' },
          { type: 'tool_use', name: 'Read', input: { file_path: '{{cwd}}/app.txt' } },
          { type: 'tool_use', name: 'Grep', input: { pattern: 'two', path: '{{cwd}}' } },
          { type: 'text', text: 'Looks fine.' },
          { type: 'tool_use', name: 'StructuredOutput', input: { summary: 'ok', findings: [] } },
        ],
      }],
    });

    const res = p.run(FG);

    ok(res);
    const shown = res.stderr.split('\n').filter((l) => l.startsWith('  rev-a '));
    assert.deepEqual(shown, [
      '  rev-a ✻ Is the second line right?',
      '  rev-a ⏺ Read(app.txt)',
      '  rev-a ⏺ Grep("two", .)',
      '  rev-a ⏺ Looks fine.',
      '  rev-a ⏺ answers',
    ]);
    const r1 = path.join(p.stateDir, 'r1');
    assert.equal(JSON.parse(fs.readFileSync(path.join(r1, 'rev-a.json'), 'utf8')).type, 'result');
    assert.equal(fs.readFileSync(path.join(r1, 'rev-a.events.jsonl'), 'utf8').trim().split('\n').length, 7);
    assert.doesNotMatch(res.stderr, new RegExp(p.tmp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'no local paths');
  });
});

describe('colours: for a person at a terminal, never in review.log', () => {
  const step = {
    ...verdict([]),
    limits: { five_hour: { utilization: 0.37 }, seven_day: { utilization: 0.86 } },
    events: [{ type: 'tool_use', name: 'Read', input: { file_path: '{{cwd}}/app.txt' } }],
  };

  it('paints the steps and puts the subscription limits on the done line with FORCE_COLOR', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [step] });

    const res = p.run(FG, { FORCE_COLOR: '1' });

    ok(res);
    assert.ok(res.stderr.includes('\x1b[32m⏺\x1b[0m \x1b[1mRead\x1b[0m'), res.stderr);
    assert.ok(res.stderr.includes('limits 5h 37% · 7d 86%'), 'plain numbers on the done line');
  });

  it('writes plain text when the output is not a terminal', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [step] });

    const res = p.run(FG);

    ok(res);
    assert.ok(!res.stderr.includes('\x1b['), 'no escape codes');
    assert.match(res.stderr, /rev-a: done in \d+s, \$0\.01, limits 5h 37% · 7d 86%/);
  });
});

describe('the notification at the end says which PR, and with terminal-notifier a click opens it', { skip: process.platform !== 'darwin' }, () => {
  const notified = (p) => (fs.existsSync(path.join(p.fake, 'notify.jsonl')) ? fs.readFileSync(path.join(p.fake, 'notify.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

  it('uses terminal-notifier when it is installed: repository, PR, title, outcome, and the PR to open', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([])] });

    ok(p.run(FG));

    const [n] = notified(p);
    assert.equal(n.bin, 'terminal-notifier');
    const arg = (name) => n.args[n.args.indexOf(name) + 1];
    assert.equal(arg('-title'), 'prowl · r #7');
    assert.equal(arg('-subtitle'), 'Add two');
    assert.equal(arg('-message'), '✅ passed: 0 blocker, 0 major, 0 minor');
    assert.equal(arg('-open'), 'https://github.com/o/r/pull/7');
  });

  it('falls back to osascript, with the same text', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([])] });
    // The fakes without terminal-notifier, and no PATH directory that has a real one.
    const bin = path.join(p.base, 'bin');
    fs.mkdirSync(bin);
    for (const f of fs.readdirSync(path.join(ROOT, 'test', 'bin')).filter((f) => f !== 'terminal-notifier')) fs.symlinkSync(path.join(ROOT, 'test', 'bin', f), path.join(bin, f));
    const rest = process.env.PATH.split(path.delimiter).filter((d) => !fs.existsSync(path.join(d, 'terminal-notifier')));

    ok(p.run(FG, { PATH: [bin, ...rest].join(path.delimiter) }));

    const [n] = notified(p);
    assert.equal(n.bin, 'osascript');
    assert.equal(n.args[1], 'display notification "✅ passed: 0 blocker, 0 major, 0 minor" with title "prowl · r #7" subtitle "Add two"');
  });
});

// A stand-in for Claudestrator's command line, on PATH only for these tests: it lists `scenarios`, answers `start`
// with `started`, and records each call.
function claudestrator(p, { scenarios = ['prowl-s'], started = { taskId: 'r-pr-7', created: true } } = {}) {
  const dir = fs.mkdtempSync(path.join(p.base, 'cs-bin-'));
  const calls = path.join(dir, 'calls.jsonl');
  write(path.join(dir, 'claudestrator'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[0] === 'scenarios') process.stdout.write(JSON.stringify(${JSON.stringify(scenarios)}.map((id) => ({ id, label: id, description: '' }))));
else if (args[0] === 'start') process.stdout.write(JSON.stringify(${JSON.stringify(started)}));
else process.exit(2);
`);
  fs.chmodSync(path.join(dir, 'claudestrator'), 0o755);
  return {
    env: (extra = {}) => ({ PATH: `${dir}${path.delimiter}${p.env().PATH}`, ...extra }),
    calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}

describe('with Claudestrator', () => {
  it('hands the review to it when it has prowl\'s scenario here, once per commit unless forced', (t) => {
    const p = project(t);
    const cs = claudestrator(p);
    const res = p.run(FG, cs.env());
    ok(res);
    assert.match(res.stderr, /Claudestrator reviews it: task r-pr-7 \("prowl-s"\), in its dashboard/);
    assert.deepEqual(cs.calls(), [['scenarios', '--json'], ['start', 'https://github.com/o/r/pull/7', '--scenario', 'prowl-s', '--once', '--json']]);
    assert.deepEqual(p.calls(), [], 'no agent of prowl ran');
    ok(p.run([...FG, '--force'], cs.env()));
    assert.deepEqual(cs.calls().at(-1), ['start', 'https://github.com/o/r/pull/7', '--scenario', 'prowl-s', '--json'], 'forced: reviewed again');
  });

  it('says what Claudestrator did with a commit it reviewed already', (t) => {
    const p = project(t);
    const cs = claudestrator(p, { started: { taskId: 'r-pr-7', created: false, skipped: 'reviewed' } });
    const res = p.run(FG, cs.env());
    ok(res);
    assert.match(res.stderr, new RegExp(`Claudestrator already reviewed ${p.head.slice(0, 7)}: task r-pr-7`));
  });

  it('reviews here without the scenario, with PROWL_ENGINE=prowl, or on a dry run; PROWL_ENGINE=claudestrator says why it cannot', (t) => {
    const p = project(t);
    p.script({ 'rev-a': [verdict([]), verdict([]), verdict([])] });
    const none = claudestrator(p, { scenarios: ['deliver'] });
    ok(p.run(FG, none.env()));
    assert.equal(p.calls().length, 1, 'prowl reviewed it');
    const cs = claudestrator(p);
    ok(p.run([...FG, '--force'], cs.env({ PROWL_ENGINE: 'prowl' })));
    ok(p.run([...FG, '--dry-run'], cs.env()));
    assert.equal(p.calls().length, 3);
    assert.ok(!cs.calls().some((c) => c[0] === 'start'), 'never started there');
    const forced = p.run([...FG, '--force'], none.env({ PROWL_ENGINE: 'claudestrator' }));
    assert.notEqual(forced.code, 0);
    assert.match(forced.stderr, /PROWL_ENGINE=claudestrator, but this project's Claudestrator has no scenario "prowl-s"/);
  });

  it("refuses someone else's pull request as it does without Claudestrator, and keeps a --trust review here", (t) => {
    const p = project(t);
    const cs = claudestrator(p);
    for (const over of [{ pr: { author: { login: 'stranger' } } }, { pr: { isCrossRepository: true } }, { pushers: ['me', 'bob'] }, { editors: ['eve'] }]) {
      p.gh(over);
      const res = p.run(FG, cs.env());
      assert.notEqual(res.code, 0);
      assert.match(res.stderr, /Add --trust/);
    }
    assert.deepEqual(cs.calls(), [], 'Claudestrator would build and push it');

    p.gh({ pr: { author: { login: 'stranger' } } });
    p.script({ 'rev-a': [verdict([])] });
    ok(p.run([...FG, '--trust'], cs.env()));
    assert.equal(p.calls('rev-a').length, 1, 'prowl reviewed it, where --trust builds and pushes nothing');
    assert.deepEqual(cs.calls(), []);
  });

  it("reviews here when the checkout has its own version of an agent, which the library of a shared install does not use", (t) => {
    const p = project(t);
    const shared = path.join(p.base, 'shared');
    fs.cpSync(path.join(p.work, '.claude/prowl'), shared, { recursive: true });
    fs.cpSync(path.join(p.work, '.claude/agents'), path.join(shared, 'agents'), { recursive: true });
    const cs = claudestrator(p);
    const run = (env) => spawnSync(process.execPath, [path.join(shared, 'prowl.mjs'), ...FG], { cwd: p.work, env: p.env(cs.env(env)), encoding: 'utf8', timeout: 60000 });
    assert.equal(run().status, 0);
    assert.equal(cs.calls().at(-1)[0], 'start', 'the same agents: handed over');

    write(path.join(p.work, '.claude/agents/rev-a.md'), '---\nname: rev-a\n---\n\nAGENT=rev-a\nMind our own rules.\n');
    const before = cs.calls().length;
    const forced = run({ PROWL_ENGINE: 'claudestrator' });
    assert.notEqual(forced.status, 0);
    assert.match(forced.stderr, /PROWL_ENGINE=claudestrator, but this checkout's \.claude\/agents has its own rev-a/);
    p.script({ 'rev-a': [verdict([])] });
    const res = run();
    assert.equal(res.status, 0, res.stderr);
    assert.equal(p.calls('rev-a').length, 1);
    assert.equal(cs.calls().length, before, 'Claudestrator was not asked');
  });

  it('a library that cannot be written does not stop a review, but keeps it here: Claudestrator would go by the old one', (t) => {
    const p = project(t);
    const cs = claudestrator(p);
    fs.mkdirSync(path.join(p.work, '.claude/prowl.yaml'));
    p.script({ 'rev-a': [verdict([])] });
    const res = p.run(FG, cs.env());
    ok(res);
    assert.match(res.stderr, /warning: cannot write .*\.claude\/prowl\.yaml: EISDIR/);
    assert.equal(p.calls('rev-a').length, 1, 'prowl reviewed it');
    assert.deepEqual(cs.calls(), []);
    const forced = p.run([...FG, '--force'], cs.env({ PROWL_ENGINE: 'claudestrator' }));
    assert.notEqual(forced.code, 0);
    assert.match(forced.stderr, /PROWL_ENGINE=claudestrator, but prowl's library could not be written/);
    const asked = p.run(['--library']);
    assert.notEqual(asked.code, 0, 'asked for: an error');
    assert.match(asked.stderr, /ERROR: cannot write .*\.claude\/prowl\.yaml/);
  });

  it('does not hand over a closed pull request or a draft', (t) => {
    const p = project(t);
    const cs = claudestrator(p);
    p.gh({ pr: { isDraft: true } });
    assert.match(p.run(FG, cs.env()).stderr, /is a draft, skipping/);
    assert.deepEqual(cs.calls(), []);
    p.gh({ pr: { state: 'CLOSED' } });
    assert.match(p.run(FG, cs.env()).stderr, /is closed, skipping/);
    assert.deepEqual(cs.calls(), []);
  });
});

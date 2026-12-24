// prowl's page: what it is told (records, tasks, settings), and its program run for real, as Claudestrator runs it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import { project, tmpDir, git, write, finding, verdict, until, alive, TEMPLATE } from './helpers.mjs';
import { newsOf, parseRecord, viewRecords, viewTasks } from '../template/.claude/prowl/app/records.mjs';
import { profilesOf, saidBy } from '../template/.claude/prowl/app/machine.mjs';
import { configText } from '../template/.claude/prowl/app/settings.mjs';
import { ALLOW, allowedBy, barOf, columnsOf, linkPath, logLines, resultOf, reviewerChoices } from '../template/.claude/prowl/app/ui/flow.js';
import { themeOf } from '../template/.claude/prowl/app/ui/host.js';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const at = (min) => new Date(NOW - min * 60000).toISOString();
const sc = { name: 's', reviewers: ['prowl-reviewer', 'prowl-security-reviewer'], fixer: 'prowl-fixer', rounds: 3, push: true, post: true };
const raw = (over = {}) => ({ pid: 1, repo: 'o/r', repoRoot: '/w/r', pr: 7, url: 'https://github.com/o/r/pull/7', title: 'Add two', by: 'hook', log: '/w/log', scenario: sc, state: 'running', startedAt: at(11), rounds: [], ...over });
const read = (...founds) => founds.map((found, i) => ({ agent: sc.reviewers[i], ...(found === null ? { state: 'reading', startedAt: at(2) } : { state: 'done', found }) }));
const view = async (records, running = true) => viewRecords(records.map((r, i) => parseRecord(`r${i}`, r)), async () => running);
const words = (cols) => cols.map((c) => [c.title, ...c.nodes.map((n) => `${n.state}: ${n.title}, ${n.text}`)]);

describe('the way of a review', () => {
  const first = { round: 1, reviewers: read(5, 1), findings: [finding({ id: 'r1.1' })], fix: { state: 'done', agent: 'prowl-fixer', fixed: ['a', 'b', 'c', 'd', 'e', 'f'], commit: 'abc', pushed: true } };

  it('shows what each round found, what was fixed, what goes on and what may still come', async () => {
    const [run] = await view([raw({ rounds: [first, { round: 2, reviewers: read(null, 0), findings: [] }] })]);
    assert.deepEqual(words(columnsOf(run, NOW)), [
      ['Round 1', 'done: 5 found, reviewer', 'done: 1 found, security'],
      ['Fix', 'done: 6 fixed, pushed'],
      ['Round 2', 'now: Reading, reviewer, 2 min', 'done: Clean, security'],
      ['If needed', 'maybe: Fix, and round 3'],
      ['Done', 'maybe: 1 comment, on the PR'],
    ]);
    assert.deepEqual(barOf(run), ['ok', 'ok', 'run']);
  });

  it('promises no fix after the last round, nor in a scenario that only reviews', async () => {
    const last = { round: 3, reviewers: read(null, null), findings: [] };
    const [run, only] = await view([raw({ rounds: [first, first, last] }), raw({ scenario: { ...sc, fixer: null }, rounds: [last] })]);
    assert.ok(!columnsOf(run, NOW).some((c) => c.title === 'If needed'));
    assert.ok(!columnsOf(only, NOW).some((c) => c.title === 'If needed'));
  });

  it('shows a run whose program is gone as cut off, not as still reading', async () => {
    const [run] = await view([raw({ rounds: [{ round: 1, reviewers: read(null, 1), findings: [] }] })], false);
    assert.equal(run.state, 'gone');
    assert.deepEqual(words(columnsOf(run, NOW)), [['Round 1', 'bad: Cut off, reviewer', 'done: 1 found, security']]);
    assert.deepEqual(resultOf(run), { tone: 'bad', text: 'Cut off' });
  });

  it('says how it ended: clean, with what is left, or with what stopped it', async () => {
    const end = async (over) => resultOf((await view([raw({ state: 'done', ...over })]))[0]);
    assert.deepEqual(await end({ outcome: 'passed', rounds: [first, { round: 2, reviewers: read(0, 0), findings: [] }] }), { tone: 'ok', text: 'Clean, 6 fixed' });
    assert.deepEqual(await end({ outcome: 'passed', rounds: [{ round: 1, reviewers: read(1, 0), findings: [finding({ severity: 'minor' })] }] }), { tone: 'ok', text: '1 allowed' });
    assert.deepEqual(await end({ outcome: 'needs-author', rounds: [{ round: 1, reviewers: read(2, 0), findings: [finding(), finding({ severity: 'minor' })] }] }), { tone: 'you', text: '1 finding left' });
    assert.deepEqual(await end({ outcome: 'checks-failed', rounds: [first] }), { tone: 'you', text: 'Checks red' });
  });

  it('tells a last fix that failed and what it left as one piece of the bar', async () => {
    const rounds = [first, { round: 2, reviewers: read(1, 0), findings: [finding()], fix: { state: 'failed', agent: 'prowl-fixer', fixed: [], commit: null, pushed: false } }];
    const [run] = await view([raw({ state: 'done', outcome: 'fix-failed', rounds })]);
    assert.deepEqual(barOf(run), ['ok', 'ok', 'ok', 'you']);
  });

  it('draws one trunk between two columns, and a straight line between two single nodes', () => {
    assert.equal(linkPath(1, 1, 44), 'M0 22H12M12 22H24');
    assert.equal(linkPath(2, 1, 96), 'M0 22H12M0 74H12M12 22V74M12 48H24');
  });

  it("reads the engine's log: its own lines by time, an agent's by its name", () => {
    assert.deepEqual(logLines('[prowl 14:02:11] round 2: reviewing\n  prowl-security-reviewer ⏺ Read(a.ts)\n\n'), [{ at: '14:02:11', who: '', text: 'round 2: reviewing' }, { at: '', who: 'security', text: 'Read(a.ts)' }]);
  });
});

describe('what needs you', () => {
  it('is the newest review of a pull request that ended with something for you, until you looked', async () => {
    const left = { state: 'done', outcome: 'limit', rounds: [{ round: 3, reviewers: read(1, 0), findings: [finding()] }] };
    const runs = await view([raw(left), raw({ ...left, startedAt: at(99) }), raw({ ...left, url: 'https://github.com/o/r/pull/8', pr: 8, seen: true })]);
    assert.deepEqual(runs.map((r) => r.needsYou), [true, false, true], 'an older review of the same pull request is history');
    assert.deepEqual(runs.map((r) => r.log), [true, false, true], 'and its log was emptied by the newer one');
    const news = newsOf(runs);
    assert.deepEqual([news.title, news.count, news.tone, news.items], ['1 review needs you', 1, 'you', [{ page: 'runs', id: 'r0', title: 'Add two', text: 'r #7 · 1 finding left', action: 'Look' }]]);
  });

  it('else is what runs; and nothing when nothing does', async () => {
    const news = newsOf(await view([raw({ rounds: [{ round: 1, reviewers: read(null, null) }] })]));
    assert.deepEqual([news.title, news.tone, news.items[0].text, news.items[0].action], ['Reviewing a pull request', 'run', 'r #7 · round 1 of 3', 'Log']);
    assert.equal(newsOf([]), null);
  });

  it('leaves out a file that is not a record', () => {
    for (const v of [null, [], {}, { ...raw(), pid: 'x' }, { ...raw(), url: 5 }]) assert.equal(parseRecord('x', v), null);
  });
});

describe("Claudestrator's tasks that run prowl's scenarios", () => {
  const step = (agent, round, status, findings) => ({ kind: 'agent', agent, round, status, ...(findings !== undefined && { findings }) });
  const task = { taskId: 'PR-7', title: 'Add two', scenario: 'prowl: s', reviews: 'https://github.com/o/r/pull/7', rounds: 3, state: 'waiting', status: 'Push?', createdAt: at(30), updatedAt: at(1), steps: [{ kind: 'intake', status: 'done' }, step('prowl-reviewer', 1, 'done', 2), step('prowl-security-reviewer', 1, 'done', 0), step('prowl-fixer', 2, 'done'), step('prowl-reviewer', 2, 'done', 0), step('prowl-security-reviewer', 2, 'running'), step('prowl-fixer', 3, 'pending')] };

  it('are drawn as its own runs are, each fix with the round it fixes', () => {
    const [run] = viewTasks([task], () => sc);
    assert.deepEqual(words(columnsOf(run, NOW)).slice(0, 3), [['Round 1', 'done: 2 found, reviewer', 'done: Clean, security'], ['Fix', 'done: Fixed, fixer'], ['Round 2', 'done: Clean, reviewer', 'now: Reading, security']]);
    assert.deepEqual([run.repo, run.pr, resultOf(run)], ['o/r', 7, { tone: 'you', text: 'Push?' }]);
    assert.equal(newsOf([run]), null, 'Claudestrator shows its tasks itself');
  });

  it('are not those of other scenarios, nor of an older Claudestrator that does not say what they review', () => {
    assert.deepEqual(viewTasks([{ ...task, scenario: 'Deliver' }, { ...task, reviews: undefined }, null], () => sc), []);
    assert.deepEqual(viewTasks(undefined, () => sc), []);
  });
});

describe('settings as choices', () => {
  it('names what may stay open by what the scenario fixes and stops at, and a mix of its own as none of them', () => {
    for (const a of ALLOW) assert.equal(allowedBy(a), a.id);
    assert.equal(allowedBy({ fix: ['blocker', 'major'], until: { blocker: 0, major: 2 } }), null);
  });

  it('offers the general reviewer alone, with each other and with all, and keeps a choice it does not know', () => {
    const all = ['prowl-reviewer', 'prowl-security-reviewer', 'prowl-tests-reviewer'];
    assert.deepEqual(reviewerChoices(all, all.slice(0, 2)).map((c) => (c.on ? `[${c.label}]` : c.label)), ['General', '[General and security]', 'General and tests', 'General, security and tests']);
    assert.deepEqual(reviewerChoices(all, ['mine']).at(-1), { names: ['mine'], label: 'Mine', on: true });
  });

  it('writes config.json as it is written by hand', () => {
    const text = fs.readFileSync(path.join(TEMPLATE, 'prowl/config.json'), 'utf8');
    assert.equal(`${configText(JSON.parse(text))}\n`, text);
  });
});

describe('what the engine said', () => {
  it('is told without its stamp, and tells a refusal that --trust would lift', () => {
    assert.deepEqual(saidBy({ code: 0, stdout: 'prowl: PR #7, scenario "s", running in background. Log: /w/log\n', stderr: '' }), { ok: true, message: 'prowl: PR #7, scenario "s", running in background.' });
    assert.deepEqual(saidBy({ code: 1, stdout: '', stderr: '[prowl 10:00:00] warning: x\n[prowl 10:00:00] ERROR: PR #7 is by eve, not me: a normal run would build its code here. Add --trust to review it anyway: nothing is built.\n' }), { ok: false, message: 'PR #7 is by eve, not me: a normal run would build its code here.', needsTrust: true });
  });

  it("takes a colour of the host's theme only when it is one", () => {
    const { vars } = themeOf({ type: 'claudestrator:theme', kind: 'dark', tokens: { 'bg-app': '#101010', 'text-primary': 'url(https://x.test/a)' } });
    assert.equal(vars['--pr-bg'], '#101010');
    assert.equal(vars['--pr-text'], undefined);
  });
});

// ---- the program ------------------------------------------------------------------------------------------------
/** The page's program over a project, with a Claudestrator that lists `tasks` and records what it was asked. */
async function app(t, { tasks = null, shared = false } = {}) {
  const p = project(t);
  // origin as a clone of GitHub has it, still served by the scratch repository.
  git(p.work, 'remote', 'set-url', 'origin', 'git@github.com:o/r.git');
  git(p.work, 'config', `url.${p.origin}.insteadOf`, 'git@github.com:o/r.git');
  const home = shared ? path.join(p.base, 'shared') : path.join(p.work, '.claude/prowl');
  if (shared) {
    for (const d of ['prowl', 'agents']) fs.cpSync(path.join(TEMPLATE, d), d === 'prowl' ? home : path.join(home, d), { recursive: true });
    fs.copyFileSync(path.join(TEMPLATE, '../shared/setup.sh'), path.join(home, 'setup.sh'));
  } else fs.cpSync(path.join(TEMPLATE, 'prowl/app'), path.join(home, 'app'), { recursive: true });
  const env = p.env({ CLAUDESTRATOR_WORKSPACE: p.base });
  if (tasks) {
    const cli = path.join(p.base, 'cli', 'claudestrator');
    write(cli, `#!/bin/sh\necho "$@" >> '${p.base}/cli.log'\n[ "$1" = tasks ] && cat '${p.base}/tasks.json' || { [ "$1" = scenarios ] && echo '[]' || echo '{}'; }\n`);
    write(path.join(p.base, 'tasks.json'), JSON.stringify(tasks));
    fs.chmodSync(cli, 0o755);
    env.CLAUDESTRATOR_CLI = cli;
  }
  const child = spawn(process.execPath, [path.join(home, 'app/server.mjs')], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise((resolve) => child.on('close', resolve));
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  await until(() => out.includes('\n') || child.exitCode !== null, { what: `the program to say where it listens (${err})` });
  const { port, token } = JSON.parse(out);
  const url = `http://127.0.0.1:${port}`;
  const call = async (method, where, body, headers = { 'x-prowl-token': token }) => {
    const r = await fetch(url + where, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: r.status, ...(await r.json()) };
  };
  return { p, home, child, closed, port, token, url, call, config: () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')) };
}

describe("the page's program", () => {
  it('serves its page to anyone on this machine, and its calls only with its token and its own name', async (t) => {
    const { url, port, token, call, child, closed } = await app(t);
    const page = await fetch(`${url}/?token=x&embed=1`);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    for (const [, src] of (await page.text()).matchAll(/(?:src|href)="([^"]+)"/g)) assert.equal((await fetch(url + src)).status, 200, src);
    for (const f of ['flow.js', 'host.js', 'icons.js', 'parts.js', 'runs.js', 'settings.js', 'start.js', 'fonts/onest-latin.woff2']) assert.equal((await fetch(`${url}/${f}`)).status, 200, f);

    assert.equal((await call('GET', '/api/runs', undefined, {})).status, 403);
    assert.equal((await call('GET', '/api/runs', undefined, { 'x-prowl-token': `${token}x` })).status, 403);
    assert.equal((await call('GET', '/claudestrator/news', undefined, {})).status, 403);
    assert.equal((await call('GET', '/../config.json')).status, 404);
    assert.equal((await call('GET', '/api/constructor')).status, 404);
    // As a page elsewhere whose name now resolves here would ask.
    const status = await new Promise((resolve) => http.get({ port, host: '127.0.0.1', path: '/api/runs', headers: { host: 'evil.test', 'x-prowl-token': token } }, (r) => resolve(r.statusCode)));
    assert.equal(status, 421);

    child.stdin.end();
    assert.equal(await closed, 0, 'it stops as its editor closes its stdin');
  });

  it('starts a review in the checkout of the link, follows it, stops it, and runs it again', async (t) => {
    const { p, call, token } = await app(t);
    p.script({ 'rev-a': [{ sleepMs: 60000 }, verdict([])] });

    const r = await call('POST', '/api/start', { url: 'https://github.com/o/r/pull/7/files', scenario: 's' });
    assert.equal(r.status, 200, r.message);
    assert.match(r.said, /^prowl: PR #7, scenario "s", running in background\.$/);
    let run;
    await until(async () => ([run] = (await call('GET', '/api/runs')).runs) && run?.rounds[0]?.reviewers[0].state === 'reading', { what: 'the review to run' });
    assert.deepEqual([run.state, run.by, run.log, run.pid, run.repoRoot], ['running', 'you', true, undefined, undefined]);
    assert.match((await call('GET', `/api/log?id=${run.id}`)).text, /round 1: rev-a reviewing/);
    const news = await call('GET', '/claudestrator/news', undefined, { 'x-claudestrator-token': token });
    assert.deepEqual([news.tone, news.items[0].id], ['run', run.id]);
    assert.equal((await call('POST', '/api/forget', { id: run.id })).message, 'This review is running: stop it first');

    assert.equal((await call('POST', '/api/stop', { id: run.id })).status, 200);
    await until(async () => (await call('GET', '/api/runs')).runs[0].state === 'stopped', { what: 'it to stop' });
    assert.equal((await call('POST', '/api/stop', { id: run.id })).message, 'This review is not running');

    assert.equal((await call('POST', '/api/again', { id: run.id })).status, 200);
    await until(async () => (await call('GET', '/api/runs')).runs[0].state === 'done', { what: 'the second run to end' });
    const { runs } = await call('GET', '/api/runs');
    assert.deepEqual(runs.map((x) => [x.state, x.needsYou]), [['done', false], ['stopped', false]]);
    assert.equal((await call('POST', '/api/forget', { id: run.id })).status, 200);
    assert.equal((await call('GET', '/api/runs')).runs.length, 1);
  });

  it("refuses what is not its to run, and says when a pull request is someone else's", async (t) => {
    const { p, call } = await app(t);
    p.gh({ pr: { author: { login: 'eve' } } });
    const start = (url, more = {}) => call('POST', '/api/start', { url, scenario: 's', ...more });
    assert.match((await start('file:///etc/passwd')).message, /not a link to a pull request/);
    assert.match((await start('https://github.com/o/other/pull/1')).message, /No checkout of o\/other in this workspace/);
    assert.match((await start('https://github.com/o/r/pull/7', { scenario: '--trust' })).message, /no scenario --trust/);
    const theirs = await start('https://github.com/o/r/pull/7');
    assert.deepEqual([theirs.status, theirs.needsTrust], [409, true]);
    assert.deepEqual(p.calls(), [], 'nothing of it was reviewed');
    for (const id of ['../../x', 'nope', '', null]) assert.equal((await call('POST', '/api/stop', { id })).status, 409);
  });

  it('never signals a process that is not a review, whatever a record says', async (t) => {
    const { p, call } = await app(t);
    const other = spawn('sleep', ['60']);
    t.after(() => other.kill('SIGKILL'));
    write(path.join(p.home, '.prowl/runs/x1.json'), JSON.stringify({ ...raw(), pid: other.pid }));
    assert.equal((await call('GET', '/api/runs')).runs[0].state, 'gone');
    assert.equal((await call('POST', '/api/stop', { id: 'x1' })).status, 409);
    assert.ok(alive(other.pid));
  });

  it("lists your open pull requests of the workspace's repositories, and says why it cannot", async (t) => {
    const { p, call } = await app(t);
    const pr = (nameWithOwner, number) => ({ number, title: `T${number}`, url: `https://github.com/${nameWithOwner}/pull/${number}`, repository: { nameWithOwner }, isDraft: false, updatedAt: at(1) });
    p.gh({ search: [pr('o/r', 7), pr('o/elsewhere', 3)] });
    assert.deepEqual((await call('GET', '/api/pulls')).pulls.map((x) => x.number), [7]);
    p.gh({ searchFail: true });
    assert.match((await call('GET', '/api/pulls')).message, /rate limit exceeded/);
  });

  it("shows Claudestrator's tasks beside its own runs, and stops one by Claudestrator", async (t) => {
    const { p, call } = await app(t, { tasks: [{ taskId: 'PR-7', title: 'Add two', scenario: 'prowl: s', reviews: 'https://github.com/o/r/pull/7', rounds: 2, state: 'running', status: 'Running', createdAt: at(3), updatedAt: at(1), steps: [] }] });
    const { runs } = await call('GET', '/api/runs');
    assert.deepEqual(runs.map((r) => [r.kind, r.taskId, r.state]), [['task', 'PR-7', 'running']]);
    assert.equal((await call('POST', '/api/stop', { taskId: 'PR-7' })).status, 200);
    assert.match(fs.readFileSync(path.join(p.base, 'cli.log'), 'utf8'), /^stop PR-7 --workspace .* --json$/m);
    assert.equal((await call('POST', '/api/stop', { taskId: '--help' })).status, 409);
  });

  it('changes only what it knows of config.json, keeps the rest, and writes nothing prowl would stop at', async (t) => {
    const { p, home, call, config } = await app(t);
    p.config({ reviewers: [{ agent: 'rev-a', model: 'opus' }] }, { attribution: false, mine: { kept: true } });
    const change = (body) => call('POST', '/api/settings', body);

    const r = await change({ own: { autoStart: false, worktreeSetup: ['npm ci'] }, scenario: { name: 's', rounds: 2, reviewers: ['rev-a', 'rev-b'], until: { blocker: 0 }, fix: ['blocker'] }, account: 'me' });
    assert.equal(r.status, 200, r.message);
    assert.deepEqual([r.settings.autoStart, r.settings.startsItself, r.settings.scenarios[0].reviewers], [false, false, ['rev-a', 'rev-b']]);
    const c = config();
    assert.deepEqual([c.autoStart, c.mine, c.attribution, c.github.account, c.scenarios.s.rounds], [false, { kept: true }, false, 'me', 2]);
    assert.deepEqual(c.scenarios.s.reviewers, [{ agent: 'rev-a', model: 'opus' }, 'rev-b'], 'a reviewer that stays keeps its own model');
    assert.match(fs.readFileSync(path.join(home, '../prowl.yaml'), 'utf8'), /"?rounds"?: 2/, 'and Claudestrator reads the same');

    const before = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    for (const bad of [{ own: { hooks: [] } }, { own: { autoStart: 'yes' } }, { own: { __proto__x: 1 } }, { scenario: { name: 's', rounds: 0 } }, { scenario: { name: 'nope', rounds: 1 } }, { scenario: { name: 's', reviewers: [] } }, { scenario: { name: 's', instructions: '/etc/hosts' } }, { own: { repos: ['not a repo'] } }, { own: { defaultScenario: 'nope' } }, { account: '-x y' }, { agent: { name: 'stranger', model: 'opus' } }]) {
      assert.equal((await change(bad)).status, 409, JSON.stringify(bad));
    }
    assert.equal(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), before);

    assert.equal((await change({ instructions: { scenario: 's', text: 'Look at money.' } })).settings.scenarios[0].instructions.text, 'Look at money.');
  });

  it('puts the hook of a shared install into every Claude Code profile that is used, beside the hooks there', async (t) => {
    const { p, home, call } = await app(t, { shared: true });
    const work = path.join(p.home, '.claude-work');
    fs.mkdirSync(path.join(work, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(p.home, '.claude-mem'));
    const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'mine.sh' }] };
    write(path.join(work, 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [mine] } }));
    assert.equal((await call('GET', '/api/settings')).settings.startsItself, false, 'installed, but nothing starts it yet');

    const r = await call('POST', '/api/hook', {});
    assert.equal(r.status, 200, r.message);
    assert.equal(r.settings.startsItself, true);
    const hooks = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).hooks.PostToolUse;
    assert.deepEqual(hooks(work).map((h) => h.hooks[0].command), ['mine.sh', `"${home}/pr-create-hook.sh"`]);
    assert.deepEqual(hooks(p.claudeConfig).map((h) => h.hooks[0].command), [`"${home}/pr-create-hook.sh"`]);
    assert.ok(!fs.existsSync(path.join(p.home, '.claude-mem/settings.json')), 'a folder that is no profile is left alone');
    assert.ok(!p.ghCalls().some((c) => c.args[0] === 'alias'), 'no gh alias nobody asked for');
  });

  it('finds the default profile when none was used yet', async (t) => {
    const home = tmpDir(t);
    assert.deepEqual(await profilesOf({ env: {}, home }), [path.join(home, '.claude')]);
  });
});

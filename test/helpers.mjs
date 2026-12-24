// Scratch repositories and stand-ins for gh and claude: prowl runs for real, but nothing reaches GitHub or a
// Claude subscription. Every test gets its own temp directory, removed after it.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATE = path.join(ROOT, 'template', '.claude');
export const BIN = path.join(ROOT, 'test', 'bin');

// The user's git config (signing, hooks, identity) must not change what the tests see.
const gitHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prowl-test-git-')));
fs.writeFileSync(path.join(gitHome, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n');
process.on('exit', () => fs.rmSync(gitHome, { recursive: true, force: true }));
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(gitHome, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', CLAUDE_BIN: path.join(BIN, 'claude') });
for (const k of ['PROWL', 'PROWL_RUNNING', 'PROWL_LOG_OWNER', 'GH_TOKEN', 'GITHUB_TOKEN']) delete process.env[k];

export function tmpDir(t) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prowl-test-')));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

export function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

export const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// A git repository with one commit on main: the shape unit tests of Review methods need.
export function scratchRepo(t, files = { 'app.txt': 'one\n' }) {
  const dir = tmpDir(t);
  git(dir, 'init', '-q');
  for (const [f, text] of Object.entries(files)) write(path.join(dir, f), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

export const scenario = (over = {}) => ({
  reviewers: ['rev-a'], parallel: true, fixer: 'fixer', fix: ['blocker', 'major'], rounds: 3,
  until: { blocker: 0, major: 0 }, checks: [], checkAttempts: 1, fixerBash: [], push: true, post: true, ...over,
});

export const finding = (over = {}) => ({ severity: 'major', file: 'app.txt', line: 2, problem: 'The second line is wrong', fix: 'Fix it', ...over });
export const verdict = (findings = [], summary = 'Reviewed') => ({ output: { summary, findings } });
export const fixed = (ids, over = {}) => ({ output: { summary: 'Fixed', fixed: ids, notFixed: [], newFiles: [] }, ...over });

// origin (bare) <- work (the author's checkout, prowl installed) with PR #7: feat/x into main.
export function project(t) {
  const base = tmpDir(t);
  const origin = path.join(base, 'origin.git');
  const work = path.join(base, 'work');
  const dirs = { fake: path.join(base, 'fake'), home: path.join(base, 'home'), claudeConfig: path.join(base, 'claude-config'), tmp: path.join(base, 'tmp') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d);
  git(base, 'init', '-q', '--bare', origin);
  git(base, 'clone', '-q', origin, work);
  write(path.join(work, 'app.txt'), 'one\n');
  write(path.join(work, 'CLAUDE.md'), '# rules\n');
  write(path.join(work, 'gradlew'), '#!/bin/sh\n');
  write(path.join(work, '.gitignore'), 'local.properties\n.env\nbuild/\n');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'init');
  git(work, 'push', '-q', 'origin', 'HEAD:main');
  git(work, 'checkout', '-qb', 'feat/x');
  write(path.join(work, 'app.txt'), 'one\ntwo\n');
  git(work, 'commit', '-qam', 'feat: add two');
  git(work, 'push', '-q', '-u', 'origin', 'feat/x');
  const head = git(work, 'rev-parse', 'HEAD');

  for (const f of ['prowl.mjs', 'scenario.md']) write(path.join(work, '.claude/prowl', f), fs.readFileSync(path.join(TEMPLATE, 'prowl', f), 'utf8'));
  for (const a of ['rev-a', 'rev-b', 'fixer']) write(path.join(work, '.claude/agents', `${a}.md`), `---\nname: ${a}\nmodel: haiku\n---\n\nAGENT=${a}\n`);

  const p = {
    base, origin, work, head, ...dirs,
    stateDir: path.join(work, '.git', 'prowl', 'pr-7'),
    config(sc = {}, cfg = {}) {
      write(path.join(work, '.claude/prowl/config.json'), JSON.stringify({
        language: 'English', defaultScenario: 's', github: { account: '' }, ...cfg, scenarios: { s: scenario(sc) },
      }, null, 2));
    },
    script(s) {
      write(path.join(dirs.fake, 'script.json'), JSON.stringify(s));
    },
    gh(over = {}) {
      const { pr, ...rest } = over;
      write(path.join(dirs.fake, 'gh.json'), JSON.stringify({
        repoUrl: 'https://github.com/o/r', login: 'me',
        pr: { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add two', body: 'Adds a line', headRefOid: head, headRefName: 'feat/x', baseRefName: 'main', isDraft: false, state: 'OPEN', isCrossRepository: false, mergeCommit: null, author: { login: 'me' }, ...pr },
        ...rest,
      }));
    },
    env(extra = {}) {
      return {
        ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_GH: path.join(dirs.fake, 'gh.json'), FAKE_CLAUDE: dirs.fake,
        HOME: dirs.home, CLAUDE_CONFIG_DIR: dirs.claudeConfig, TMPDIR: dirs.tmp, ...extra,
      };
    },
    // prowl in the foreground, as the hook's detached child runs it.
    run(args = [], env = {}) {
      const r = spawnSync(process.execPath, [path.join(work, '.claude/prowl/prowl.mjs'), ...args], { cwd: work, env: p.env(env), encoding: 'utf8', timeout: 60000 });
      return { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    start(args = [], env = {}) {
      const child = spawn(process.execPath, [path.join(work, '.claude/prowl/prowl.mjs'), ...args], { cwd: work, env: p.env(env), stdio: ['ignore', 'pipe', 'pipe'] });
      child.stderr.setEncoding('utf8');
      child.output = '';
      child.stderr.on('data', (d) => (child.output += d));
      child.exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
      return child;
    },
    calls: (agent) => readJsonl(path.join(dirs.fake, 'calls.jsonl')).filter((c) => !agent || c.agent === agent),
    ghCalls: () => readJsonl(path.join(dirs.fake, 'gh-calls.jsonl')),
    posted: () => readJsonl(path.join(dirs.fake, 'posted.jsonl')),
    originHead: (branch = 'feat/x') => git(origin, 'rev-parse', branch),
    // Files a commit changed, relative to its parent.
    changedIn: (sha, repo = origin) => git(repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', sha).split('\n').filter(Boolean).sort(),
    tmpLeft: () => fs.readdirSync(dirs.tmp),
  };
  p.config();
  p.gh();
  p.script({});
  return p;
}

export async function until(cond, { timeoutMs = 20000, what = 'condition' } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await cond()) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

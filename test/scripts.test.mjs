// The two shell scripts: the PostToolUse hook that starts prowl, and install.sh.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { tmpDir, git, write, scratchRepo, ROOT, TEMPLATE, BIN } from './helpers.mjs';

const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const filesIn = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();

describe('pr-create-hook.sh', () => {
  // The hook next to a stand-in prowl.mjs that says how it was started.
  function setup(t, stubExit = 0) {
    const dir = tmpDir(t);
    const hookFile = path.join(dir, '.claude/prowl/pr-create-hook.sh');
    write(hookFile, fs.readFileSync(path.join(TEMPLATE, 'prowl/pr-create-hook.sh'), 'utf8'));
    fs.chmodSync(hookFile, 0o755);
    write(path.join(dir, '.claude/prowl/prowl.mjs'), `process.stdout.write('prowl ' + process.argv.slice(2).join(' ') + ' in ' + process.cwd()); process.exit(${stubExit});\n`);
    const cwd = path.join(dir, 'project');
    fs.mkdirSync(cwd);
    const hook = (input) => {
      const r = spawnSync(hookFile, [], { input: typeof input === 'string' ? input : JSON.stringify({ cwd, ...input }), encoding: 'utf8' });
      return { code: r.status, out: r.stdout, message: r.stdout ? JSON.parse(r.stdout).systemMessage : null };
    };
    return { hook, cwd };
  }
  const created = (response) => ({ tool_input: { command: 'gh pr create --fill --base main' }, tool_response: response });

  it('starts prowl for the PR that gh pr create printed, in the session directory', (t) => {
    const { hook, cwd } = setup(t);
    const r = hook(created({ stdout: 'Creating pull request\nhttps://github.com/o/r/pull/12\n' }));
    assert.equal(r.code, 0);
    assert.equal(r.message, `prowl https://github.com/o/r/pull/12 --auto in ${cwd}`, 'as a start nobody asked for: autoStart may be off');
  });

  it('reads the URL from any shape of the tool response, and takes the last one', (t) => {
    const { hook } = setup(t);
    assert.match(hook(created('https://github.com/o/r/pull/3')).message, /pull\/3 --auto in/);
    assert.match(hook(created({ output: 'see https://github.com/o/r/pull/1 and https://github.com/o/r/pull/4' })).message, /pull\/4 --auto in/);
    assert.match(hook({ tool_input: { command: 'gh   pr  create' }, tool_response: { stdout: 'https://github.com/o/r/pull/5' } }).message, /pull\/5 --auto in/);
  });

  it('stays silent for other commands, for a failed create and for input it cannot read', (t) => {
    const { hook } = setup(t);
    for (const input of [{ tool_input: { command: 'gh pr list' }, tool_response: { stdout: 'https://github.com/o/r/pull/1' } }, created({ stdout: 'a pull request already exists' }), 'not json']) {
      assert.deepEqual(hook(input), { code: 0, out: '', message: null });
    }
  });

  it('never fails the session: a prowl that did not start is reported, with exit 0', (t) => {
    const { hook } = setup(t, 1);
    const r = hook(created({ stdout: 'https://github.com/o/r/pull/12' }));
    assert.equal(r.code, 0);
    assert.match(r.message, /^prowl did not start: prowl https:\/\/github.com\/o\/r\/pull\/12/);
  });
});

describe('install.sh', () => {
  function setup(t) {
    const repo = scratchRepo(t);
    const fake = tmpDir(t);
    const state = path.join(fake, 'gh.json');
    fs.writeFileSync(state, '{}');
    const install = (...args) => {
      const r = spawnSync(path.join(ROOT, 'install.sh'), args, { encoding: 'utf8', env: { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_GH: state } });
      return { code: r.status, out: r.stdout + r.stderr, err: r.stderr };
    };
    const settings = () => JSON.parse(fs.readFileSync(path.join(repo, '.claude/settings.json'), 'utf8'));
    const ghCalls = () => readJsonl(path.join(fake, 'gh-calls.jsonl')).map((c) => c.args);
    return { repo, state, install, settings, ghCalls };
  }
  const HOOK = '"$CLAUDE_PROJECT_DIR"/.claude/prowl/pr-create-hook.sh';
  const prowlHooks = (s) => (s.hooks?.PostToolUse ?? []).flatMap((g) => g.hooks).filter((h) => h.command === HOOK);
  const same = (repo, rel, templateRel = rel) => fs.readFileSync(path.join(repo, '.claude', rel), 'utf8') === fs.readFileSync(path.join(TEMPLATE, templateRel), 'utf8');

  it('installs the engine, hook, config, command and agents into a repository', (t) => {
    const { repo, install, settings, ghCalls } = setup(t);
    const r = install(repo, '--no-gh-alias');
    assert.equal(r.code, 0, r.out);
    for (const f of ['prowl/prowl.mjs', 'prowl/pr-create-hook.sh', 'prowl/config.json', 'prowl/scenario.md', 'commands/prowl.md', ...fs.readdirSync(path.join(TEMPLATE, 'agents')).map((a) => `agents/${a}`)]) {
      assert.ok(same(repo, f), f);
    }
    for (const f of ['prowl/prowl.mjs', 'prowl/pr-create-hook.sh']) assert.ok(fs.statSync(path.join(repo, '.claude', f)).mode & 0o100, `${f} is executable`);
    const s = settings();
    assert.deepEqual(s.hooks.PostToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: HOOK, timeout: 90 }] }]);
    assert.deepEqual(ghCalls(), [], 'no gh aliases with --no-gh-alias');
    assert.match(fs.readFileSync(path.join(repo, '.claude/prowl.yaml'), 'utf8'), /\n {4}file: "\.\/agents\/prowl-reviewer\.md"\n/, 'prowl as a Claudestrator plugin, beside its agents');
    assert.match(r.out, /add "\.\.\/\.claude\/prowl\.yaml" under "libraries:"/);
  });

  it('installs at the top of the repository when given a subdirectory', (t) => {
    const { repo, install } = setup(t);
    fs.mkdirSync(path.join(repo, 'src/deep'), { recursive: true });
    assert.equal(install(path.join(repo, 'src/deep'), '--no-gh-alias').code, 0);
    assert.ok(fs.existsSync(path.join(repo, '.claude/prowl/prowl.mjs')));
  });

  it('on update replaces the engine but keeps your config and agents, and adds the hook once', (t) => {
    const { repo, install, settings } = setup(t);
    install(repo, '--no-gh-alias');
    write(path.join(repo, '.claude/prowl/config.json'), '{"mine": true}\n');
    write(path.join(repo, '.claude/agents/prowl-reviewer.md'), 'my reviewer\n');
    write(path.join(repo, '.claude/prowl/prowl.mjs'), 'old engine\n');
    const r = install(repo, '--no-gh-alias');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /kept {3}\.claude\/prowl\/config\.json \(yours\)/);
    assert.equal(fs.readFileSync(path.join(repo, '.claude/prowl/config.json'), 'utf8'), '{"mine": true}\n');
    assert.equal(fs.readFileSync(path.join(repo, '.claude/agents/prowl-reviewer.md'), 'utf8'), 'my reviewer\n');
    assert.ok(same(repo, 'prowl/prowl.mjs'));
    assert.equal(prowlHooks(settings()).length, 1);
  });

  it('says why it could not write the Claudestrator library and what to do, and installs the rest', (t) => {
    const { repo, install, settings } = setup(t);
    install(repo, '--no-gh-alias');
    write(path.join(repo, '.claude/prowl/config.json'), '{"mine": true}\n');
    const r = install(repo, '--no-gh-alias');
    assert.equal(r.code, 0, r.out);
    assert.match(r.err, /prowl cannot run: could not write the Claudestrator library \.claude\/prowl\.yaml: .*no scenario/);
    assert.match(r.err, /fix \.claude\/prowl\/config\.json, then run: node \.claude\/prowl\/prowl\.mjs --library/);
    assert.equal(prowlHooks(settings()).length, 1);
  });

  it("shows what of your config the Claudestrator library leaves out", (t) => {
    const { repo, install } = setup(t);
    write(path.join(repo, '.claude/prowl/config.json'), JSON.stringify({ scenarios: { s: { reviewers: [{ agent: 'prowl-reviewer', model: 'haiku' }] } } }));
    const r = install(repo, '--no-gh-alias');
    assert.equal(r.code, 0, r.out);
    assert.match(r.err, /warning: scenario s: the options it gives prowl-reviewer do not apply under Claudestrator/);
  });

  it('overwrites your config and agents only when forced', (t) => {
    const { repo, install } = setup(t);
    install(repo, '--no-gh-alias');
    write(path.join(repo, '.claude/prowl/config.json'), '{"mine": true}\n');
    write(path.join(repo, '.claude/agents/prowl-reviewer.md'), 'my reviewer\n');
    assert.equal(install(repo, '--no-gh-alias', '--force-config', '--force-agents').code, 0);
    assert.ok(same(repo, 'prowl/config.json'));
    assert.ok(same(repo, 'agents/prowl-reviewer.md'));
  });

  it("keeps the repository's own settings and hooks, and drops the hook of the old pr-review", (t) => {
    const { repo, install, settings } = setup(t);
    const old = '"$CLAUDE_PROJECT_DIR"/.claude/pr-review/hook.sh';
    write(path.join(repo, '.claude/settings.json'), JSON.stringify({
      permissions: { allow: ['Bash(npm test:*)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'lint.sh' }] }],
        PostToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: old }] },
          { matcher: 'Bash', hooks: [{ type: 'command', command: old }, { type: 'command', command: 'audit.sh' }] },
        ],
      },
    }));
    write(path.join(repo, '.claude/pr-review/hook.sh'), 'old\n');
    write(path.join(repo, '.claude/commands/pr-review.md'), 'old\n');
    const r = install(repo, '--no-gh-alias');
    assert.equal(r.code, 0, r.out);
    const s = settings();
    assert.deepEqual(s.permissions, { allow: ['Bash(npm test:*)'] });
    assert.deepEqual(s.hooks.PreToolUse, [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'lint.sh' }] }]);
    assert.deepEqual(s.hooks.PostToolUse, [
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'audit.sh' }] },
      { matcher: 'Bash', hooks: [{ type: 'command', command: HOOK, timeout: 90 }] },
    ]);
    assert.ok(!fs.existsSync(path.join(repo, '.claude/pr-review')));
    assert.ok(!fs.existsSync(path.join(repo, '.claude/commands/pr-review.md')));
  });

  it('gives the hook of an earlier install the time a hand-over to Claudestrator takes, and leaves a timeout of yours', (t) => {
    const { repo, install, settings } = setup(t);
    for (const [was, now] of [[30, 90], [300, 300]]) {
      write(path.join(repo, '.claude/settings.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: HOOK, timeout: was }, { type: 'command', command: 'audit.sh', timeout: 30 }] }] } }));
      assert.equal(install(repo, '--no-gh-alias').code, 0);
      assert.deepEqual(settings().hooks.PostToolUse, [{ matcher: 'Bash', hooks: [{ type: 'command', command: HOOK, timeout: now }, { type: 'command', command: 'audit.sh', timeout: 30 }] }]);
    }
  });

  it('sets the gh aliases, and removes the old prr alias', (t) => {
    const { repo, state, install, ghCalls } = setup(t);
    fs.writeFileSync(state, JSON.stringify({ aliasList: "prr: !node .claude/pr-review/review.mjs\n" }));
    assert.equal(install(repo).code, 0);
    const calls = ghCalls();
    const set = calls.filter((c) => c[0] === 'alias' && c[1] === 'set');
    assert.deepEqual(set.map((c) => c[4]), ['prc', 'prowl']);
    assert.match(set[0][5], /gh pr create "\$@" && node .*prowl\.mjs"$/);
    assert.match(set[1][5], /prowl\.mjs" "\$@" --force$/);
    assert.ok(calls.some((c) => c.join(' ') === 'alias delete prr'));
  });

  it('refuses a directory that is not a git repository, and prints usage without one', (t) => {
    const { install } = setup(t);
    const r = install(tmpDir(t), '--no-gh-alias');
    assert.equal(r.code, 1);
    assert.match(r.out, /not a git repo/);
    const usage = install();
    assert.equal(usage.code, 1);
    assert.match(usage.out, /Usage: install\.sh \/path\/to\/repo/);
  });

  it('installs an engine that runs: --help in the installed copy', (t) => {
    const { repo, install } = setup(t);
    install(repo, '--no-gh-alias');
    const r = spawnSync(process.execPath, [path.join(repo, '.claude/prowl/prowl.mjs'), '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^prowl: local Claude Code PR review/);
    assert.match(r.stdout, /--trust/);
    assert.match(r.stdout, /PROWL_ENGINE=prowl\|claudestrator decides\.\n$/, 'to the end of the usage, and no code');
    assert.equal(git(repo, 'status', '--porcelain', '--', 'app.txt'), '');
  });
});

describe('install.sh --shared and setup.sh', () => {
  function setup(t) {
    const fake = tmpDir(t);
    const state = path.join(fake, 'gh.json');
    fs.writeFileSync(state, '{}');
    const home = tmpDir(t);
    const env = { ...process.env, PATH: `${BIN}${path.delimiter}${process.env.PATH}`, FAKE_GH: state, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude') };
    const exec = (file, args) => {
      const r = spawnSync(file, args, { encoding: 'utf8', env });
      return { code: r.status, out: r.stdout + r.stderr, err: r.stderr };
    };
    const dir = path.join(tmpDir(t), 'prowl');
    const settings = () => JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8'));
    const ghCalls = () => readJsonl(path.join(fake, 'gh-calls.jsonl')).map((c) => c.args);
    return { dir, home, exec, settings, ghCalls, install: (...a) => exec(path.join(ROOT, 'install.sh'), a), setupSh: (...a) => exec(path.join(dir, 'setup.sh'), a) };
  }

  it('puts the engine, hook, setup, config and agents in one directory that needs no git repository', (t) => {
    const { dir, install, ghCalls } = setup(t);

    const r = install('--shared', dir);

    assert.equal(r.code, 0, r.out);
    const agents = fs.readdirSync(path.join(TEMPLATE, 'agents'));
    for (const [f, src] of [['prowl.mjs', 'prowl/prowl.mjs'], ['pr-create-hook.sh', 'prowl/pr-create-hook.sh'], ['config.json', 'prowl/config.json'], ['scenario.md', 'prowl/scenario.md'], ...agents.map((a) => [`agents/${a}`, `agents/${a}`])]) {
      assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), fs.readFileSync(path.join(TEMPLATE, src), 'utf8'), f);
    }
    for (const f of ['prowl.mjs', 'pr-create-hook.sh', 'setup.sh']) assert.ok(fs.statSync(path.join(dir, f)).mode & 0o100, `${f} is executable`);
    assert.ok(!fs.existsSync(path.join(dir, '.claude')));
    assert.deepEqual(filesIn(path.join(dir, 'app')), filesIn(path.join(TEMPLATE, 'prowl/app')), 'its page');
    assert.match(fs.readFileSync(path.join(dir, 'library.yaml'), 'utf8'), /\n {4}script: "app\/server\.mjs"\n/);
    assert.match(fs.readFileSync(path.join(dir, 'library.yaml'), 'utf8'), /\n {4}file: "\.\/agents\/prowl-reviewer\.md"\n/, 'its library beside its agents');
    assert.deepEqual(ghCalls(), [], 'no gh aliases: setup.sh sets them per machine');
  });

  it('on update replaces the engine but keeps your config and agents', (t) => {
    const { dir, install } = setup(t);
    install('--shared', dir);
    write(path.join(dir, 'config.json'), '{"mine": true}\n');
    write(path.join(dir, 'agents/prowl-reviewer.md'), 'my reviewer\n');
    write(path.join(dir, 'prowl.mjs'), 'old engine\n');

    const r = install('--shared', dir);

    assert.equal(r.code, 0, r.out);
    assert.equal(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'), '{"mine": true}\n');
    assert.equal(fs.readFileSync(path.join(dir, 'agents/prowl-reviewer.md'), 'utf8'), 'my reviewer\n');
    assert.equal(fs.readFileSync(path.join(dir, 'prowl.mjs'), 'utf8'), fs.readFileSync(path.join(TEMPLATE, 'prowl/prowl.mjs'), 'utf8'));
  });

  it('says why it could not write the Claudestrator library and what to do', (t) => {
    const { dir, install } = setup(t);
    install('--shared', dir);
    write(path.join(dir, 'config.json'), '{"mine": true}\n');

    const r = install('--shared', dir);

    assert.equal(r.code, 0, r.out);
    assert.match(r.err, /prowl cannot run: could not write the Claudestrator library library\.yaml: .*no scenario/);
    assert.ok(r.err.includes(`fix ${dir}/config.json, then run: node ${dir}/prowl.mjs --library`), r.err);
  });

  it('setup.sh adds one user hook, keeps your other settings and replaces a prowl hook of an old place', (t) => {
    const { dir, home, install, setupSh, settings } = setup(t);
    install('--shared', dir);
    write(path.join(home, '.claude/settings.json'), JSON.stringify({
      model: 'opus',
      hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'audit.sh' }, { type: 'command', command: '"/old/place/pr-create-hook.sh"' }] }] },
    }));

    assert.equal(setupSh('--no-gh-alias').code, 0);
    assert.equal(setupSh('--no-gh-alias').code, 0);

    const s = settings();
    assert.equal(s.model, 'opus');
    assert.deepEqual(s.hooks.PostToolUse, [
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'audit.sh' }] },
      { matcher: 'Bash', hooks: [{ type: 'command', command: `"${dir}/pr-create-hook.sh"`, timeout: 90 }] },
    ]);
  });

  const hasNotifier = spawnSync('sh', ['-c', 'command -v terminal-notifier'], { encoding: 'utf8' }).status === 0;
  it('setup.sh suggests terminal-notifier on macOS when it is missing', { skip: process.platform !== 'darwin' || hasNotifier }, (t) => {
    const { dir, install, setupSh } = setup(t);
    install('--shared', dir);

    const r = setupSh('--no-gh-alias');

    assert.equal(r.code, 0);
    assert.match(r.out, /Tip: brew install terminal-notifier/);
  });

  it('setup.sh writes /prowl and the gh aliases for the engine of its directory', (t) => {
    const { dir, home, install, setupSh, ghCalls } = setup(t);
    install('--shared', dir);

    assert.equal(setupSh().code, 0);

    const command = fs.readFileSync(path.join(home, '.claude/commands/prowl.md'), 'utf8');
    assert.match(command, new RegExp(`^node "${dir.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/prowl\\.mjs" \\$ARGUMENTS --force$`, 'm'));
    const set = ghCalls().filter((c) => c[0] === 'alias' && c[1] === 'set');
    assert.deepEqual(set.map((c) => c[4]), ['prc', 'prowl']);
    assert.equal(set[0][5], `gh pr create "$@" && node "${dir}/prowl.mjs"`);
    assert.equal(set[1][5], `node "${dir}/prowl.mjs" "$@" --force`);
  });
});

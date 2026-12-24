import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { tmpDir, write, TEMPLATE } from './helpers.mjs';
import { parseArgs, loadConfig, libraryFileOf, libraryOf, toYaml, writeLibrary, isProtected, counts, withinUntil, near, dedupe, SCENARIO_DEFAULTS, OUTCOME } from '../template/.claude/prowl/prowl.mjs';

describe('parseArgs', () => {
  it('reads the PR, every flag and both --scenario forms', () => {
    assert.deepEqual(parseArgs(['12', '--dry-run', '--force', '--trust', '--fg', '--auto', '--scenario', 'quick']), { pr: '12', scenario: 'quick', dry: true, force: true, fg: true, trust: true, library: false, auto: true });
    assert.equal(parseArgs(['--scenario=deep']).scenario, 'deep');
    assert.equal(parseArgs(['--foreground']).fg, true);
  });

  it('takes a PR URL as the PR', () => {
    assert.equal(parseArgs(['https://github.com/o/r/pull/3']).pr, 'https://github.com/o/r/pull/3');
  });

  it('defaults to nothing set: the PR of the current branch, a detached, normal run', () => {
    assert.deepEqual(parseArgs([]), { pr: '', scenario: '', dry: false, force: false, fg: false, trust: false, library: false, auto: false });
  });

  it('refuses an unknown option rather than ignoring it', () => {
    assert.throws(() => parseArgs(['--dryrun']), /unknown option --dryrun/);
  });
});

describe('loadConfig', () => {
  const withConfig = (t, cfg, files = {}) => {
    const dir = tmpDir(t);
    fs.writeFileSync(path.join(dir, 'config.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    return dir;
  };

  it('fills a scenario from the defaults and reads its instructions', (t) => {
    const dir = withConfig(t, { scenarios: { a: { rounds: 2 } } }, { 'scenario.md': '  Be strict.\n' });
    const { sc } = loadConfig('', dir);
    assert.equal(sc.name, 'a');
    assert.equal(sc.rounds, 2);
    assert.deepEqual(sc.reviewers, SCENARIO_DEFAULTS.reviewers);
    assert.deepEqual(sc.until, { blocker: 0, major: 0 });
    assert.equal(sc.parallel, true);
    assert.equal(sc.instructionsText, 'Be strict.');
  });

  it('picks defaultScenario, and a named scenario over it', (t) => {
    const dir = withConfig(t, { defaultScenario: 'b', scenarios: { a: {}, b: {} } });
    assert.equal(loadConfig('', dir).sc.name, 'b');
    assert.equal(loadConfig('a', dir).sc.name, 'a');
  });

  it('runs without instructions when the scenario file is missing', (t) => {
    const dir = withConfig(t, { scenarios: { a: { instructions: 'none.md' } } });
    assert.equal(loadConfig('', dir).sc.instructionsText, '');
  });

  it('takes repos as a list of owner/name, and refuses anything else', (t) => {
    assert.deepEqual(loadConfig('', withConfig(t, { repos: ['o/r', 'Org/Other'], scenarios: { a: {} } })).cfg.repos, ['o/r', 'Org/Other']);
    for (const repos of ['o/r', ['o'], ['o/r/x'], ['o r/x'], [7]]) {
      assert.throws(() => loadConfig('', withConfig(t, { repos, scenarios: { a: {} } })), /config\.json: repos must be a list of "owner\/name"/, JSON.stringify(repos));
    }
  });

  it('refuses a worktreeSetup that is not a list of commands', (t) => {
    for (const worktreeSetup of ['nuxt prepare', [''], [1]]) {
      assert.throws(() => loadConfig('', withConfig(t, { worktreeSetup, scenarios: { a: {} } })), /config\.json: worktreeSetup must be a list of commands/, JSON.stringify(worktreeSetup));
    }
  });

  it('names the scenarios it has when the asked one is missing', (t) => {
    const dir = withConfig(t, { scenarios: { a: {}, b: {} } });
    assert.throws(() => loadConfig('c', dir), /no scenario "c" in config.json \(have: a, b\)/);
  });

  it('stops on a config that is not JSON', (t) => {
    const dir = withConfig(t, '{ "scenarios": ');
    assert.throws(() => loadConfig('', dir), /cannot read .*config.json/);
  });

  for (const [what, sc, msg] of [
    ['no reviewer', { reviewers: [] }, /give at least one reviewer/],
    ['reviewers that are not a list', { reviewers: 'prowl-reviewer' }, /give at least one reviewer/],
    ['zero rounds', { rounds: 0 }, /rounds must be 1 or more/],
    ['fractional rounds', { rounds: 1.5 }, /rounds must be 1 or more/],
    ['parallel as a string', { parallel: 'yes' }, /parallel must be true or false/],
    ['an unknown severity to fix', { fix: ['critical'] }, /unknown severity "critical"/],
    ['an unknown severity in until', { until: { blocker: 0, nit: 0 } }, /unknown severity "nit"/],
  ]) {
    it(`refuses ${what} instead of running with a default`, (t) => {
      const dir = withConfig(t, { scenarios: { a: sc } });
      assert.throws(() => loadConfig('a', dir), msg);
    });
  }

  it('accepts the shipped template config', () => {
    for (const name of Object.keys(JSON.parse(fs.readFileSync(path.join(TEMPLATE, 'prowl', 'config.json'), 'utf8')).scenarios)) {
      assert.doesNotThrow(() => loadConfig(name, path.join(TEMPLATE, 'prowl')));
    }
  });

  it('gives every agent the template names an agent file', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(TEMPLATE, 'prowl', 'config.json'), 'utf8'));
    const named = new Set([...Object.keys(cfg.agents), ...Object.values(cfg.scenarios).flatMap((s) => [...(s.reviewers ?? []), s.fixer].filter(Boolean))]);
    for (const a of named) assert.ok(fs.existsSync(path.join(TEMPLATE, 'agents', `${a}.md`)), `${a}.md is missing`);
  });
});

describe('isProtected', () => {
  it('protects what the next Claude session loads or the checks run', () => {
    for (const p of ['.claude/settings.json', '.claude', '.mcp.json', '.husky/pre-commit', '.githooks/pre-push', '.github/workflows/ci.yml',
      '.vscode/tasks.json', 'gradlew', 'gradlew.bat', 'gradle/wrapper/gradle-wrapper.jar', 'mvnw', 'mvnw.cmd', '.mvn/wrapper/x.jar', 'CLAUDE.md', 'app/CLAUDE.md']) {
      assert.equal(isProtected(p), true, p);
    }
  });

  it('leaves look-alike paths to the fixer', () => {
    for (const p of ['src/app.js', '.claudex/x', '.github/CODEOWNERS', 'gradle/libs.versions.toml', 'docs/CLAUDE.md.bak', 'my.vscode/x', 'gradlewrapper', 'mvnw.sh', '.mcp.json.bak']) {
      assert.equal(isProtected(p), false, p);
    }
  });
});

describe('findings arithmetic', () => {
  it('counts findings by severity', () => {
    assert.deepEqual(counts([{ severity: 'major' }, { severity: 'minor' }, { severity: 'minor' }]), { blocker: 0, major: 1, minor: 2 });
  });

  it('is within until up to and including each limit', () => {
    assert.equal(withinUntil({ blocker: 0, major: 1, minor: 9 }, { blocker: 0, major: 1 }), true);
    assert.equal(withinUntil({ blocker: 0, major: 2, minor: 0 }, { blocker: 0, major: 1 }), false);
  });

  it('ignores a severity that until leaves out or sets to null', () => {
    assert.equal(withinUntil({ blocker: 3, major: 0, minor: 0 }, { blocker: null, major: 0 }), true);
    assert.equal(withinUntil({ blocker: 3, major: 3, minor: 3 }, {}), true);
  });

  it('takes findings up to three lines apart in one file as the same place', () => {
    assert.equal(near({ file: 'a.js', line: 10 }, { file: 'a.js', line: 13 }), true);
    assert.equal(near({ file: 'a.js', line: 10 }, { file: 'a.js', line: 14 }), false);
    assert.equal(near({ file: 'a.js', line: 10 }, { file: 'b.js', line: 10 }), false);
    assert.equal(near({ file: 'a.js' }, { file: 'a.js' }), false);
  });
});

describe('dedupe', () => {
  const f = (agent, severity, line, problem = `${agent} ${severity}`) => ({ agents: [agent], severity, file: 'a.js', line, problem });

  it('merges two reviewers at one place into the more severe finding with both names', () => {
    const out = dedupe([f('a', 'minor', 10, 'style'), f('b', 'blocker', 11, 'crash')]);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].agents, ['a', 'b']);
    assert.equal(out[0].severity, 'blocker');
    assert.equal(out[0].problem, 'crash');
  });

  it('keeps the first text when the second finding is less severe', () => {
    const out = dedupe([f('a', 'major', 10, 'real bug'), f('b', 'minor', 10, 'nit')]);
    assert.equal(out[0].problem, 'real bug');
    assert.equal(out[0].severity, 'major');
  });

  it("keeps one reviewer's own findings apart, however close", () => {
    assert.equal(dedupe([f('a', 'major', 10), f('a', 'major', 11)]).length, 2);
  });

  it('keeps findings in different places apart', () => {
    assert.equal(dedupe([f('a', 'major', 10), f('b', 'major', 30)]).length, 2);
  });
});

describe('outcomes', () => {
  it('describes every outcome the run can end with', () => {
    const source = fs.readFileSync(path.join(TEMPLATE, 'prowl', 'prowl.mjs'), 'utf8');
    const set = [...source.matchAll(/(?:outcome = |stop: )'([a-z-]+)'/g)].map((m) => m[1]);
    assert.ok(set.length > 5);
    for (const o of set) assert.ok(OUTCOME[o], `no OUTCOME entry for ${o}`);
    for (const o of Object.values(OUTCOME)) assert.ok(o.icon && o.text && o.short);
  });
});

describe('prowl as a Claudestrator plugin', () => {
  /** prowl as install.sh lays it out: in a repository (.claude/prowl, .claude/agents) or shared (all in one folder). */
  function layout(t, shared) {
    const root = tmpDir(t);
    const here = shared ? root : path.join(root, '.claude', 'prowl');
    const agents = shared ? path.join(root, 'agents') : path.join(root, '.claude', 'agents');
    fs.mkdirSync(here, { recursive: true });
    fs.mkdirSync(agents, { recursive: true });
    for (const f of fs.readdirSync(path.join(TEMPLATE, 'agents'))) fs.copyFileSync(path.join(TEMPLATE, 'agents', f), path.join(agents, f));
    fs.copyFileSync(path.join(TEMPLATE, 'prowl', 'scenario.md'), path.join(here, 'scenario.md'));
    return { root, here };
  }
  const cfg = () => JSON.parse(fs.readFileSync(path.join(TEMPLATE, 'prowl', 'config.json'), 'utf8'));

  it("is the library of its agents' folder: .claude/prowl.yaml in a repository, library.yaml in a shared install", (t) => {
    const repo = layout(t, false);
    assert.equal(libraryFileOf(repo.here), path.join(repo.root, '.claude', 'prowl.yaml'));
    const shared = layout(t, true);
    assert.equal(libraryFileOf(shared.here), path.join(shared.root, 'library.yaml'));
    assert.equal(libraryOf(cfg(), shared.here).agents['prowl-reviewer'].file, './agents/prowl-reviewer.md');
  });

  it('brings its page only where its program is, and starts nothing by itself once autoStart is off', (t) => {
    const { root, here } = layout(t, false);
    write(path.join(here, 'app/server.mjs'), '');
    const lib = libraryOf({ ...cfg(), autoStart: false }, here).plugin;
    assert.deepEqual(lib.backend, { script: 'prowl/app/server.mjs' }, `below the library's folder ${root}/.claude`);
    assert.deepEqual([lib.menu.title, lib.pages.map((p) => p.id), lib.requires.includes('plugin-pages')], ['Reviews', ['runs', 'settings'], true]);
    assert.equal(lib.triggers, undefined);
  });

  it('turns each scenario into one of Claudestrator: its fixer and reviewers in a Loop, its push and post as the PR settings', (t) => {
    const { here } = layout(t, false);
    const lib = libraryOf(cfg(), here);
    const { settings: _settings, ...manifest } = lib.plugin;
    assert.deepEqual(manifest, { name: 'prowl', description: 'Local PR review: reviewers, a fixer that pushes to the PR, one comment', requires: ['subagent-file', 'loop-until', 'pr-fix', 'pr-push', 'pr-summary', 'pr-once', 'plugin', 'plugin-settings'], triggers: [{ on: 'pr-created', scenario: 'prowl-review-fix', drafts: false }] });
    assert.deepEqual(lib.agents, {
      'prowl-fixer': { file: './agents/prowl-fixer.md', output: 'code', model: 'sonnet', effort: 'medium' },
      'prowl-reviewer': { file: './agents/prowl-reviewer.md', output: 'verdict', model: 'opus', effort: 'high' },
      'prowl-security-reviewer': { file: './agents/prowl-security-reviewer.md', output: 'verdict', model: 'sonnet', effort: 'medium' },
    }, 'only the agents its scenarios run');
    const step = (agent) => ({ agent, instructions: { file: './prowl/scenario.md' } });
    assert.deepEqual(lib.scenarios['prowl-review-fix'], {
      label: 'prowl: review-fix',
      description: 'Two reviewers at once; blocker and major are fixed, pushed and reviewed again',
      pr: { push: 'auto', post: 'summary', postWhen: 'auto' },
      agents: [{ loop: { rounds: 3, until: { blocker: 0, major: 0 }, fix: ['blocker', 'major'], steps: [step('prowl-fixer'), { parallel: [step('prowl-reviewer'), step('prowl-security-reviewer')] }] } }],
    });
    assert.deepEqual(lib.scenarios['prowl-review-only'], { label: 'prowl: review-only', description: 'One reviewer, one round, a comment; nothing is changed', pr: { post: 'summary', postWhen: 'auto' }, agents: [step('prowl-reviewer')] });
  });

  it("offers its scenarios' rounds, limits, push and post and its agents' models as settings, each with its place in the library", (t) => {
    const { here } = layout(t, false);
    const lib = libraryOf(cfg(), here);
    const at = (p) => p.split('.').reduce((v, k) => v?.[k], lib);
    assert.deepEqual(lib.plugin.settings.filter((s) => s.path.startsWith('scenarios.')).map((s) => [s.label, at(s.path)]), [
      ['review-fix: rounds', 3],
      ['review-fix: fixes', ['blocker', 'major']],
      ['review-fix: blocker findings allowed', 0],
      ['review-fix: major findings allowed', 0],
      ['review-fix: minor findings allowed', undefined],
      ['review-fix: push', 'auto'],
      ['review-fix: comment', 'summary'],
      ['review-fix: post', 'auto'],
      ['review-only: comment', 'summary'],
      ['review-only: post', 'auto'],
    ], 'a scenario that fixes nothing has no rounds, limits or push');
    assert.deepEqual(lib.plugin.settings.filter((s) => s.path.startsWith('agents.')).map((s) => at(s.path)), ['sonnet', 'medium', 'opus', 'high', 'sonnet', 'medium']);
    for (const s of lib.plugin.settings.filter((x) => x.type === 'choice')) assert.ok(s.options.includes(at(s.path)), s.path);
  });

  it('keeps fixes local without push, posts nothing without post, and leaves out what until does not count', (t) => {
    const { here } = layout(t, false);
    const lib = libraryOf({ scenarios: { quiet: { reviewers: ['prowl-reviewer', 'prowl-tests-reviewer'], parallel: false, until: { blocker: 0, major: null }, push: false, post: false, instructions: 'none.md' } } }, here);
    assert.deepEqual(lib.scenarios['prowl-quiet'], { label: 'prowl: quiet', pr: { push: 'local', post: 'none' }, agents: [{ loop: { rounds: 3, until: { blocker: 0 }, fix: ['blocker', 'major'], steps: ['prowl-fixer', 'prowl-reviewer', 'prowl-tests-reviewer'] } }] });
    assert.equal(lib.plugin.triggers, undefined, 'no default scenario: nothing starts it');
  });

  it('takes a reviewer given as an object by its name, and says which options of a scenario Claudestrator does not use', (t) => {
    const { here } = layout(t, false);
    const warnings = [];
    const sc = { instructions: 'none.md', reviewers: [{ agent: 'prowl-reviewer', model: 'haiku' }, { agent: 'prowl-tests-reviewer' }], fixerOptions: { effort: 'low' } };
    const lib = libraryOf({ agents: { 'prowl-reviewer': { model: 'opus' } }, scenarios: { s: sc } }, here, warnings);
    assert.deepEqual(lib.scenarios['prowl-s'].agents[0].loop.steps, ['prowl-fixer', { parallel: ['prowl-reviewer', 'prowl-tests-reviewer'] }]);
    assert.deepEqual(lib.agents['prowl-reviewer'], { file: './agents/prowl-reviewer.md', output: 'verdict', model: 'opus' });
    assert.deepEqual(warnings, ['scenario s: the options it gives prowl-reviewer, prowl-fixer do not apply under Claudestrator (set them in "agents" of config.json)']);
  });

  it('writes it as YAML only when config.json says something new', (t) => {
    const { root, here } = layout(t, false);
    assert.equal(writeLibrary(cfg(), here), true);
    const text = fs.readFileSync(path.join(root, '.claude', 'prowl.yaml'), 'utf8');
    assert.match(text, /^# prowl as a Claudestrator plugin, written by prowl\.mjs from config\.json: change config\.json, not this file\.\nplugin:\n {2}name: "prowl"\n/);
    assert.match(text, /\n {6}- loop:\n {10}rounds: 3\n/);
    assert.equal(writeLibrary(cfg(), here), false);
    assert.equal(toYaml({ a: [{ b: 1, c: ['x'] }, 'y'], d: {}, e: undefined }), 'a:\n  - b: 1\n    c: ["x"]\n  - "y"\nd: {}');
  });
});

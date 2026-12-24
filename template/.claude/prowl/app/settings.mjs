// prowl's settings as the page shows and changes them: config.json (its own keys and one scenario's), the run
// instructions, and the hook that starts a review when a pull request is opened.
import fs from 'node:fs';
import path from 'node:path';
import { libraryFileOf, scenarioOf, SEVERITIES, writeLibrary } from '../prowl.mjs';
import { exec, profilesOf, PROWL, Refused } from './machine.mjs';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CONFIG = path.join(PROWL, 'config.json');

const text = (v) => typeof v === 'string' && v.length <= 200;
const lines = (v) => Array.isArray(v) && v.length <= 100 && v.every((x) => typeof x === 'string' && x.trim() && x.length <= 1000);
const flag = (v) => typeof v === 'boolean';
const between = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;

/** What the page may change, and what each value may be: nothing else of a request reaches config.json. */
const OWN = {
  autoStart: flag, reviewDrafts: flag, attribution: flag, language: (v) => text(v) && v.trim() !== '', defaultScenario: text, agentTimeoutMin: between(1, 240),
  worktreeFiles: lines, worktreeLinks: lines, worktreeSetup: lines, secretFiles: lines, repos: lines,
};
const OF_SCENARIO = {
  reviewers: (v) => lines(v) && v.length > 0, parallel: flag, rounds: between(1, 10), push: flag, post: flag, checks: lines, checkAttempts: between(1, 5), fixerBash: lines,
  until: (v) => v !== null && typeof v === 'object' && Object.entries(v).every(([k, n]) => SEVERITIES.includes(k) && between(0, 999)(n)),
  fix: (v) => Array.isArray(v) && v.every((s) => SEVERITIES.includes(s)),
};
const OF_AGENT = { model: (v) => typeof v === 'string' && /^[\w.[\]-]{1,80}$/.test(v), effort: (v) => EFFORTS.includes(v) };

function checked(change, spec, what) {
  for (const [k, v] of Object.entries(change)) if (!Object.hasOwn(spec, k) || !spec[k](v)) throw new Refused(`${what}: ${k} cannot be ${JSON.stringify(v)?.slice(0, 80)}`);
  return change;
}

/** JSON as config.json is written by hand: what fits a line stays on one. */
export function configText(v, indent = '') {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  const flat = JSON.stringify(v, null, 1).replace(/\n\s*/g, ' ').replace(/\[ /g, '[').replace(/ \]/g, ']');
  const deep = Object.values(v).some((x) => x !== null && typeof x === 'object');
  const holds = Array.isArray(v) || !deep;
  if (holds && indent && indent.length + flat.length <= 110 && (Array.isArray(v) || Object.keys(v).length <= 3)) return flat;
  const inner = `${indent}  `;
  const [open, close] = Array.isArray(v) ? ['[', ']'] : ['{', '}'];
  const parts = Array.isArray(v) ? v.map((x) => configText(x, inner)) : Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${configText(x, inner)}`);
  return parts.length ? `${open}\n${parts.map((p) => inner + p).join(',\n')}\n${indent}${close}` : open + close;
}

async function replaceFile(file, content) {
  await fs.promises.writeFile(`${file}.tmp`, content);
  await fs.promises.rename(`${file}.tmp`, file);
}

const readConfig = async () => JSON.parse(await fs.promises.readFile(CONFIG, 'utf8'));
const agentOf = (r) => (typeof r === 'string' ? r : r.agent);

/** The agents of the folders prowl takes them from that review: every one that is not a scenario's fixer. */
async function agentsOf(cfg) {
  const dir = path.join(path.dirname(libraryFileOf(PROWL)), 'agents');
  const files = await fs.promises.readdir(dir).catch(() => []);
  const fixers = new Set(['prowl-fixer', ...Object.values(cfg.scenarios ?? {}).map((s) => s.fixer)]);
  const named = Object.values(cfg.scenarios ?? {}).flatMap((s) => (s.reviewers ?? []).map(agentOf));
  const reviewers = [...new Set([...files.filter((f) => /^prowl-.*\.md$/.test(f)).map((f) => f.slice(0, -3)), ...named])].filter((n) => !fixers.has(n)).sort();
  return { reviewers, fixers: [...new Set(Object.values(cfg.scenarios ?? {}).map((s) => s.fixer ?? 'prowl-fixer'))] };
}

// ---- the hook ---------------------------------------------------------------------------------------------------
const shared = () => fs.promises.access(path.join(PROWL, 'agents')).then(() => true, () => false);

async function hasHook(file, script) {
  try {
    const s = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    return (s.hooks?.PostToolUse ?? []).some((m) => (m.hooks ?? []).some((h) => typeof h.command === 'string' && h.command.includes(script)));
  } catch {
    return false;
  }
}

/** Where the hook goes, and where it is: your Claude Code profiles for a shared install, else the repository's settings. */
export async function hookOf(env) {
  if (!(await shared())) {
    const file = path.join(PROWL, '..', 'settings.json');
    return { shared: false, files: [{ file, on: await hasHook(file, '/.claude/prowl/pr-create-hook.sh') }] };
  }
  const profiles = await profilesOf({ env });
  const files = await Promise.all(profiles.map(async (dir) => ({ dir, file: path.join(dir, 'settings.json'), on: await hasHook(path.join(dir, 'settings.json'), `"${PROWL}/pr-create-hook.sh"`) })));
  return { shared: true, files };
}

/** Puts the hook where it is missing: the shared install's own setup.sh, once for each profile. */
export async function addHook(env) {
  const hook = await hookOf(env);
  if (!hook.shared) throw new Refused('The hook of this repository is written by prowl\'s install.sh: run it again');
  for (const { dir } of hook.files.filter((f) => !f.on)) {
    const r = await exec('bash', [path.join(PROWL, 'setup.sh'), '--no-gh-alias'], { env: { ...env, CLAUDE_CONFIG_DIR: dir } });
    if (r.code !== 0) throw new Refused(`The hook was not added to ${dir}: ${r.stderr.trim().split('\n').pop()}`);
  }
}

// ---- reading and changing ---------------------------------------------------------------------------------------
export async function readSettings(env) {
  const cfg = await readConfig();
  const names = Object.keys(cfg.scenarios ?? {});
  const scenarios = await Promise.all(names.map(async (name) => {
    const { instructionsText, ...sc } = scenarioOf(cfg, name, PROWL);
    return { ...sc, reviewers: sc.reviewers.map(agentOf), instructions: { file: sc.instructions, text: instructionsText } };
  }));
  const agents = await agentsOf(cfg);
  const hook = await hookOf(env);
  return {
    file: CONFIG, hook, autoStart: cfg.autoStart !== false, startsItself: cfg.autoStart !== false && hook.files.some((f) => f.on),
    reviewDrafts: cfg.reviewDrafts === true, attribution: cfg.attribution !== false, language: cfg.language || 'English', defaultScenario: cfg.defaultScenario || names[0], agentTimeoutMin: cfg.agentTimeoutMin ?? 30, account: cfg.github?.account ?? '',
    worktreeFiles: cfg.worktreeFiles ?? [], worktreeLinks: cfg.worktreeLinks ?? [], worktreeSetup: cfg.worktreeSetup ?? [], secretFiles: cfg.secretFiles ?? ['.env', '.env.local', 'keystore.properties'], repos: cfg.repos ?? null,
    scenarios, ...agents, agents: Object.fromEntries([...agents.reviewers, ...agents.fixers].map((n) => [n, { model: cfg.agents?.[n]?.model ?? '', effort: cfg.agents?.[n]?.effort ?? '' }])), efforts: EFFORTS,
  };
}

let queue = Promise.resolve();
/** One change at a time: each reads config.json as the one before it left it. */
export function changeSettings(change) {
  const next = queue.then(() => apply(change));
  queue = next.catch(() => undefined);
  return next;
}

async function apply({ own = {}, account, scenario, agent, instructions }) {
  const cfg = await readConfig();
  Object.assign(cfg, checked(own, OWN, 'config.json'));
  if (own.repos && !own.repos.length) delete cfg.repos;
  if (account !== undefined) {
    if (typeof account !== 'string' || !/^[\w-]{0,60}$/.test(account)) throw new Refused('That is not a GitHub login');
    cfg.github = { ...cfg.github, account };
  }
  if (scenario) {
    const { name, ...values } = scenario;
    if (!Object.hasOwn(cfg.scenarios ?? {}, name)) throw new Refused(`config.json has no scenario ${name}`);
    checked(values, OF_SCENARIO, name);
    const sc = cfg.scenarios[name];
    // A reviewer kept in the list keeps the model and effort the scenario gives it.
    if (values.reviewers) values.reviewers = values.reviewers.map((n) => (sc.reviewers ?? []).find((r) => agentOf(r) === n) ?? n);
    Object.assign(sc, values);
  }
  if (agent) {
    const { name, ...values } = agent;
    const { reviewers, fixers } = await agentsOf(cfg);
    if (![...reviewers, ...fixers].includes(name)) throw new Refused(`No agent ${name}`);
    cfg.agents = { ...cfg.agents, [name]: { ...cfg.agents?.[name], ...checked(values, OF_AGENT, name) } };
  }
  // What prowl itself would stop at is refused here, before anything is written.
  for (const name of Object.keys(cfg.scenarios ?? {})) scenarioOf(cfg, name, PROWL);
  if (!Object.hasOwn(cfg.scenarios ?? {}, cfg.defaultScenario ?? '') && own.defaultScenario !== undefined) throw new Refused(`config.json has no scenario ${own.defaultScenario}`);
  if (instructions) {
    if (typeof instructions.text !== 'string' || instructions.text.length > 200000) throw new Refused('The instructions are too long');
    const file = path.resolve(PROWL, scenarioOf(cfg, instructions.scenario, PROWL).instructions);
    if (path.relative(PROWL, file).startsWith('..')) throw new Refused(`The instructions are in ${file}, outside prowl's folder: change them there`);
    await replaceFile(file, `${instructions.text.trimEnd()}\n`);
  }
  await replaceFile(CONFIG, `${configText(cfg)}\n`);
  writeLibrary(cfg, PROWL);
}

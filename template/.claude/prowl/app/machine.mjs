// What prowl's page asks of this machine: its processes, gh, Claudestrator's command line, and the checkouts of the
// workspace. Every program runs with an argument array and a timeout, never through a shell.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoOf, which } from '../prowl.mjs';

export const PROWL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = path.join(PROWL, 'prowl.mjs');

/** A request that cannot be done, with why, as the page shows it. `more` goes to the page beside the message. */
export class Refused extends Error {
  constructor(message, more = {}) {
    super(message);
    this.more = more;
  }
}

export const exec = (cmd, args, { cwd, env, timeoutMs = 30000 } = {}) => new Promise((resolve) => {
  execFile(cmd, args, { cwd, env, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, (e, stdout, stderr) => {
    resolve({ code: e ? (Number.isInteger(e.code) ? e.code : 1) : 0, stdout, stderr: stderr || (e ? e.message : '') });
  });
});

const lastLine = (t) => t.trim().split('\n').pop() ?? '';

/** What `prowl.mjs` said, without its stamp, and whether it refused someone else's pull request. */
export function saidBy({ code, stdout, stderr }) {
  const lines = `${stderr}\n${stdout}`.split('\n').map((l) => l.replace(/^\[prowl [\d:]+\] /, '').trim()).filter((l) => l && !l.startsWith('warning:'));
  const error = lines.find((l) => l.startsWith('ERROR: '));
  if (code === 0 && !error) return { ok: true, message: (lines.pop() ?? '').replace(/ Log: .*$/, '') };
  const message = (error ?? lines.pop() ?? `prowl ended with ${code}`).replace(/^ERROR: /, '');
  return { ok: false, message: message.replace(/ Add --trust to .*$/, ''), needsTrust: / Add --trust to /.test(message) };
}

/** Something read at most once in `ms`, by one reader at a time; `forget()` has it read again. */
export function kept(ms, read) {
  let value;
  let at = -Infinity;
  let going = null;
  const get = async () => {
    if (Date.now() - at < ms) return value;
    going ??= read().then((v) => ((value = v), (at = Date.now()), v)).finally(() => (going = null));
    return going;
  };
  return Object.assign(get, { forget: () => (at = -Infinity) });
}

/** The checkouts in a folder: itself, and the git repositories up to two folders below it, by "owner/name". */
export async function checkoutsIn(root) {
  const found = new Map();
  const visit = async (dir, depth) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.name === '.git')) {
      const r = await exec('git', ['config', '--get', 'remote.origin.url'], { cwd: dir, timeoutMs: 5000 });
      const repo = r.code === 0 ? repoOf(r.stdout) : '';
      // Of two clones of a repository, the one named after it.
      if (repo && (!found.has(repo) || path.basename(dir).toLowerCase() === repo.split('/')[1])) found.set(repo, dir);
      if (depth > 0) return;
    }
    if (depth < 2) await Promise.all(entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').map((e) => visit(path.join(dir, e.name), depth + 1)));
  };
  await visit(root, 0);
  return found;
}

export function machineOf({ workspace, env }) {
  // The engine finds Claudestrator on PATH: the one that runs this page comes first there.
  const cliDir = env.CLAUDESTRATOR_CLI ? path.dirname(env.CLAUDESTRATOR_CLI) : '';
  const withCli = { ...env, PATH: [cliDir, env.PATH].filter(Boolean).join(path.delimiter) };
  // The editor's own Node may be the editor itself (Electron): a review outlives it, so it gets a real one.
  const node = which('node') ?? process.execPath;

  const commandOf = async (pid) => (await exec('ps', ['-o', 'command=', '-p', String(pid)], { timeoutMs: 5000 })).stdout.trim();
  // A pid alone may have gone to another process since: only one that runs prowl.mjs is a review.
  const alive = async ({ pid }) => /[\s/]prowl\.mjs(\s|$)/.test(await commandOf(pid));

  const gh = async (args, { account = '' } = {}) => {
    if (!which('gh')) throw new Refused('GitHub CLI (gh) is not installed');
    let token = {};
    if (account) {
      const t = await exec('gh', ['auth', 'token', '-u', account], { env });
      if (t.code !== 0) throw new Refused(`gh has no token for the account ${account}: gh auth login`);
      token = { GH_TOKEN: t.stdout.trim() };
    }
    return exec('gh', args, { env: { ...env, ...token }, cwd: workspace });
  };

  /** Claudestrator's answer in JSON; null when there is none to ask, or it could not say. */
  const claudestrator = async (args) => {
    if (!env.CLAUDESTRATOR_CLI) return null;
    const r = await exec(env.CLAUDESTRATOR_CLI, [...args, '--workspace', workspace, '--json'], { env, cwd: workspace });
    if (r.code !== 0) return { error: lastLine(r.stderr) || `claudestrator ended with ${r.code}` };
    try {
      return { value: JSON.parse(r.stdout) };
    } catch {
      return { error: 'claudestrator did not answer in JSON' };
    }
  };

  return {
    alive,
    gh,
    claudestrator,
    kill: (pid) => process.kill(pid, 'SIGTERM'),
    engine: async (args, { cwd }) => saidBy(await exec(node, [ENGINE, ...args], { cwd, env: withCli, timeoutMs: 120000 })),
    checkouts: kept(60000, () => checkoutsIn(workspace)),
    ready: kept(60000, async () => {
      const hasGh = which('gh') !== undefined;
      return { gh: hasGh, signedIn: hasGh && (await exec('gh', ['auth', 'status'], { env })).code === 0, claude: Boolean(env.CLAUDE_BIN || which('claude')), jq: which('jq') !== undefined };
    }),
  };
}

/** The Claude Code profiles of this machine: where sessions run, so where a hook of yours goes. */
export async function profilesOf({ env, home = os.homedir() }) {
  const names = await fs.promises.readdir(home).catch(() => []);
  const dirs = names.filter((n) => n === '.claude' || n.startsWith('.claude-')).map((n) => path.join(home, n));
  const used = await Promise.all(dirs.map((d) => fs.promises.stat(path.join(d, 'projects')).then((s) => s.isDirectory(), () => false)));
  const own = env.CLAUDE_CONFIG_DIR ? [env.CLAUDE_CONFIG_DIR] : [];
  const found = [...new Set([...own, ...dirs.filter((_, i) => used[i])])];
  return found.length ? found : [path.join(home, '.claude')];
}

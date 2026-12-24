// The calls of prowl's page: the reviews and what can be done to one, the pull requests to review, the settings.
import fs from 'node:fs';
import path from 'node:path';
import { recordsDir } from '../prowl.mjs';
import { kept, machineOf, Refused } from './machine.mjs';
import { logTail, markSeen, newsOf, readRecord, readRecords, viewRecords, viewTasks } from './records.mjs';
import { addHook, changeSettings, readSettings } from './settings.mjs';

const LINK = /^https:\/\/([^/\s]+)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/;

export function appOf({ workspace, env, machine = machineOf({ workspace, env }), dir = recordsDir() }) {
  const tasks = kept(5000, () => machine.claudestrator(['tasks']));
  const settings = () => readSettings(env);

  async function runs() {
    const [records, list, set] = await Promise.all([readRecords(dir), tasks(), settings()]);
    const named = (name) => set.scenarios.find((s) => s.name === name);
    return [...(await viewRecords(records, machine.alive)), ...viewTasks(list?.value, named)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  const recordOf = async (id) => {
    const r = typeof id === 'string' ? await readRecord(dir, id) : null;
    if (!r) throw new Refused('This review is no longer listed');
    return r;
  };

  /** Starts the engine on a pull request, as you would from its checkout, and says what it answered. */
  async function start({ url, scenario, trust, dry, cwd }) {
    const link = typeof url === 'string' ? url.trim().match(LINK) : null;
    if (!link) throw new Refused('That is not a link to a pull request on GitHub');
    const { scenarios } = await settings();
    if (!scenarios.some((s) => s.name === scenario)) throw new Refused(`config.json has no scenario ${scenario}`);
    const at = cwd ?? (await machine.checkouts()).get(link[2].toLowerCase());
    if (!at) throw new Refused(`No checkout of ${link[2]} in this workspace: clone it into ${workspace}`);
    const said = await machine.engine([link[0], '--scenario', scenario, '--force', ...(trust === true ? ['--trust'] : []), ...(dry === true ? ['--dry-run'] : [])], { cwd: at });
    if (!said.ok) throw new Refused(said.message, { needsTrust: said.needsTrust });
    tasks.forget();
    return { said: said.message };
  }

  const news = async () => newsOf(await viewRecords(await readRecords(dir), machine.alive));

  const routes = {
    'GET /api/runs': async ({ query }) => {
      if (query.get('fresh')) machine.ready.forget();
      return { runs: await runs(), ready: await machine.ready() };
    },
    'GET /api/log': async ({ query }) => {
      const r = await recordOf(query.get('id'));
      return { text: r.log ? await logTail(r.log) : '' };
    },
    'GET /api/pulls': async () => {
      const [{ account, repos }, here] = await Promise.all([settings(), machine.checkouts()]);
      const r = await machine.gh(['search', 'prs', '--author=@me', '--state=open', '--limit', '100', '--json', 'number,title,url,repository,isDraft,updatedAt'], { account });
      if (r.code !== 0) throw new Refused(`GitHub did not list your pull requests: ${r.stderr.trim().split('\n').pop()}`);
      const mine = (name) => here.has(name) && (!repos || repos.some((x) => x.toLowerCase() === name));
      const pulls = JSON.parse(r.stdout).filter((p) => mine(p.repository.nameWithOwner.toLowerCase()));
      return { pulls: pulls.map((p) => ({ url: p.url, number: p.number, title: p.title, repo: p.repository.nameWithOwner, draft: p.isDraft, updatedAt: p.updatedAt })), checkouts: here.size };
    },
    'POST /api/start': ({ body }) => start({ url: body.url, scenario: body.scenario, trust: body.trust, dry: body.dry }),
    'POST /api/again': async ({ body }) => {
      const r = await recordOf(body.id);
      return start({ url: r.url, scenario: r.scenario.name, trust: r.trust, dry: r.dry, cwd: r.repoRoot });
    },
    'POST /api/stop': async ({ body }) => {
      if (typeof body.taskId === 'string' && /^(?!-)[\w.-]{1,200}$/.test(body.taskId)) {
        const r = await machine.claudestrator(['stop', body.taskId]);
        if (!r || r.error) throw new Refused(r?.error ?? 'Claudestrator does not answer');
        tasks.forget();
        return {};
      }
      const r = await recordOf(body.id);
      if (r.state !== 'running' || !(await machine.alive(r))) throw new Refused('This review is not running');
      machine.kill(r.pid);
      return {};
    },
    'POST /api/forget': async ({ body }) => {
      const r = await recordOf(body.id);
      if (r.state === 'running' && (await machine.alive(r))) throw new Refused('This review is running: stop it first');
      await fs.promises.rm(path.join(dir, `${r.id}.json`), { force: true });
      return {};
    },
    'POST /api/seen': async ({ body }) => {
      const r = await recordOf(body.id);
      // One that runs writes its record itself.
      if (r.state !== 'running' || !(await machine.alive(r))) await markSeen(dir, r.id);
      return {};
    },
    'GET /api/settings': async () => ({ settings: await settings() }),
    'POST /api/settings': async ({ body }) => {
      await changeSettings(body);
      return { settings: await settings() };
    },
    'POST /api/hook': async () => {
      if (!(await machine.ready()).jq) throw new Refused('The hook needs jq: brew install jq');
      await addHook(env);
      await changeSettings({ own: { autoStart: true } });
      return { settings: await settings() };
    },
  };
  return { routes, news };
}

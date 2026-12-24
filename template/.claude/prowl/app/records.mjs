// The reviews prowl's page lists: those prowl ran by itself, from the records they leave in ~/.prowl/runs, and those
// Claudestrator ran with prowl's scenarios, from its list of tasks. Both come out in one shape.
import fs from 'node:fs';
import path from 'node:path';
import { counts, OUTCOME, repoOf, SEVERITIES } from '../prowl.mjs';

const LOG_TAIL = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,250}$/;
/** What a review that ended so needs of its author; the others are done with. */
const NEEDS_YOU = Object.keys(OUTCOME).filter((o) => !['passed', 'review-only'].includes(o));

const str = (v, or = '') => (typeof v === 'string' ? v : or);
const num = (v, or = 0) => (Number.isFinite(v) ? v : or);
const list = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : {});

const finding = (v) => {
  const f = obj(v);
  return { id: str(f.id), severity: SEVERITIES.includes(f.severity) ? f.severity : 'minor', file: str(f.file), line: num(f.line, null), problem: str(f.problem), fix: str(f.fix), agents: list(f.agents).map((a) => str(a)) };
};

function round(v) {
  const r = obj(v);
  const fix = r.fix === undefined ? null : obj(r.fix);
  return {
    round: num(r.round, 1),
    reviewers: list(r.reviewers).map((x) => ({ agent: str(obj(x).agent), state: str(obj(x).state, 'waiting'), found: num(obj(x).found, null), startedAt: str(obj(x).startedAt, null), error: str(obj(x).error) })),
    findings: list(r.findings).map(finding),
    fix: fix && {
      state: str(fix.state, 'done'), agent: str(fix.agent), wanted: num(fix.wanted, null), fixed: Array.isArray(fix.fixed) ? fix.fixed.map((x) => str(x)) : null,
      notFixed: list(fix.notFixed).map((n) => ({ id: str(obj(n).id), reason: str(obj(n).reason) })), commit: str(fix.commit), pushed: fix.pushed === true, startedAt: str(fix.startedAt, null),
    },
  };
}

/** A record as its file has it; null for one that is not a record. */
export function parseRecord(id, raw) {
  const r = obj(raw);
  const sc = obj(r.scenario);
  if (!str(r.url) || !str(r.repo) || !Number.isInteger(r.pr) || !Number.isInteger(r.pid) || !str(r.startedAt)) return null;
  return {
    id, pid: r.pid, repo: r.repo, repoRoot: str(r.repoRoot), pr: r.pr, url: r.url, title: str(r.title) || `#${r.pr}`, by: r.by === 'hook' ? 'hook' : 'you', dry: r.dry === true, trust: r.trust === true, log: str(r.log, null),
    scenario: { name: str(sc.name), reviewers: list(sc.reviewers).map((x) => str(x)), fixer: str(sc.fixer, null), rounds: num(sc.rounds, 1), push: sc.push === true, post: sc.post === true },
    state: str(r.state), startedAt: r.startedAt, endedAt: str(r.endedAt, null), outcome: str(r.outcome, null), notes: list(r.notes).map((n) => str(n)), posted: r.posted === true, error: str(r.error), seen: r.seen === true,
    rounds: list(r.rounds).map(round),
  };
}

export async function readRecords(dir) {
  const names = await fs.promises.readdir(dir).catch(() => []);
  const all = await Promise.all(names.filter((n) => n.endsWith('.json') && ID.test(n)).map((n) => readRecord(dir, n.slice(0, -5))));
  return all.filter(Boolean).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function readRecord(dir, id) {
  if (!ID.test(id)) return null;
  try {
    return parseRecord(id, JSON.parse(await fs.promises.readFile(path.join(dir, `${id}.json`), 'utf8')));
  } catch {
    return null;
  }
}

/** Marks a record you have looked at: what it needs of you is no longer news. */
export async function markSeen(dir, id) {
  const file = path.join(dir, `${id}.json`);
  const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  await fs.promises.writeFile(`${file}.tmp`, JSON.stringify({ ...raw, seen: true }), { mode: 0o600 });
  await fs.promises.rename(`${file}.tmp`, file);
}

/**
 * The runs as the page shows them. `alive(record)`: its process still runs. Of the runs of one pull request only the
 * newest may need you, and only it has a log: a new run empties the one before it.
 */
export async function viewRecords(records, alive) {
  const newest = new Map();
  for (const r of records) if (!newest.has(r.url)) newest.set(r.url, r.id);
  return Promise.all(records.map(async ({ pid, repoRoot, log, ...r }) => {
    const state = r.state !== 'running' ? r.state : (await alive({ pid })) ? 'running' : 'gone';
    const isNewest = newest.get(r.url) === r.id;
    const needsYou = isNewest && (state === 'failed' || state === 'gone' || (state === 'done' && NEEDS_YOU.includes(r.outcome)));
    const left = counts(r.rounds.at(-1)?.findings ?? []);
    const fixed = r.rounds.reduce((n, x) => n + (x.fix?.commit ? (x.fix.fixed?.length ?? 0) : 0), 0);
    return { ...r, kind: 'own', state, needsYou, left, fixed, ending: r.outcome ? (OUTCOME[r.outcome]?.short ?? r.outcome) : '', log: isNewest && log !== null };
  }));
}

/** The end of a run's log: what it did last. */
export async function logTail(file) {
  let handle;
  try {
    handle = await fs.promises.open(file, 'r');
  } catch {
    return '';
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(LOG_TAIL, size);
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, size - length);
    const text = buf.toString('utf8');
    // The first line of a part of a file is a part of a line.
    return length < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await handle.close();
  }
}

const STEP = { done: 'done', running: 'reading', failed: 'failed', skipped: 'done' };

/**
 * Claudestrator's tasks that review a pull request with a scenario of prowl's, in the shape of a run. A fix step
 * carries the round it opens there; here it belongs to the round whose findings it fixes.
 */
export function viewTasks(tasks, scenarioNamed) {
  return list(tasks).flatMap((v) => {
    const t = obj(v);
    const name = str(t.scenario).match(/^prowl(?:: |-)(.+)$/)?.[1];
    const link = str(t.reviews).match(/^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/(\d+)/);
    if (!name || !link || !str(t.taskId)) return [];
    const sc = scenarioNamed(name) ?? { reviewers: [], fixer: 'prowl-fixer', push: true, post: true };
    const rounds = [];
    const at = (n) => (rounds[n - 1] ??= { round: n, reviewers: [], findings: [], fix: null });
    for (const s of list(t.steps).map(obj)) {
      if (s.kind !== 'agent' || !Number.isInteger(s.round) || s.round < 1 || !STEP[s.status]) continue;
      if (s.agent === sc.fixer) at(Math.max(1, s.round - 1)).fix = { state: s.status === 'running' ? 'fixing' : s.status === 'failed' ? 'failed' : 'done', agent: s.agent, wanted: null, fixed: null, notFixed: [], commit: '', pushed: false, startedAt: str(s.startedAt, null) };
      else at(s.round).reviewers.push({ agent: str(s.agent), state: STEP[s.status], found: num(s.findings, null), startedAt: str(s.startedAt, null), error: '' });
    }
    const state = ['running', 'waiting', 'done', 'failed', 'stopped'].includes(t.state) ? t.state : 'running';
    return [{
      id: `task:${t.taskId}`, kind: 'task', taskId: t.taskId, repo: repoOf(t.reviews.replace(/\/pull\/.*$/, '')), pr: Number(link[1]), url: t.reviews, title: str(t.title), by: 'claudestrator', dry: false, trust: false,
      scenario: { name, reviewers: sc.reviewers, fixer: sc.fixer, rounds: num(t.rounds, 1), push: sc.push, post: sc.post },
      state, status: str(t.status), needsYou: state === 'waiting' || state === 'failed', startedAt: str(t.createdAt) || str(t.updatedAt), endedAt: ['running', 'waiting'].includes(state) ? null : str(t.updatedAt),
      outcome: null, ending: str(t.status), notes: [], posted: state === 'done', error: '', seen: false, log: false,
      rounds: rounds.filter(Boolean), left: null, fixed: 0, open: rounds.filter(Boolean).at(-1)?.reviewers.reduce((n, r) => n + (r.found ?? 0), 0) ?? 0,
    }];
  });
}

const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const short = (r) => `${r.repo.split('/')[1]} #${r.pr}`;

/** What prowl has for you, for Claudestrator's rail and its Home. Its own tasks show there already. */
export function newsOf(runs) {
  const own = runs.filter((r) => r.kind === 'own');
  const you = own.filter((r) => r.needsYou && !r.seen);
  const going = own.filter((r) => r.state === 'running');
  if (!you.length && !going.length) return null;
  const leftOf = (r) => (r.left.blocker + r.left.major > 0 ? some(r.left.blocker + r.left.major, 'finding') + ' left' : r.ending || (r.state === 'gone' ? 'cut off' : 'failed'));
  const items = [
    ...you.map((r) => ({ page: 'runs', id: r.id, title: r.title, text: `${short(r)} · ${leftOf(r)}`, action: 'Look' })),
    ...going.map((r) => ({ page: 'runs', id: r.id, title: r.title, text: `${short(r)} · round ${Math.max(1, r.rounds.length)} of ${r.scenario.rounds}`, action: 'Log' })),
  ];
  return {
    title: you.length ? `${some(you.length, 'review')} ${you.length === 1 ? 'needs' : 'need'} you` : going.length === 1 ? 'Reviewing a pull request' : `Reviewing ${going.length} pull requests`,
    count: you.length || going.length, tone: you.length ? 'you' : 'run', items: items.slice(0, 5),
  };
}

// What a review looks like: its way as columns (each round's reviewers, the fix between them, what may still come),
// its short bar in a list, and its result in a word or two. Data in, data out: runs.js draws it.

/** An agent's name as the page says it: `prowl-security-reviewer` is `security`, `prowl-reviewer` is `reviewer`. */
export const nameOf = (agent) => agent.replace(/^prowl-/, '').replace(/^(.+)-reviewer$/, '$1');
export const signOf = (agent) => (/security/.test(agent) ? 'shield' : /test/.test(agent) ? 'tests' : /fix/.test(agent) ? 'wrench' : 'review');

const some = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export function lasted(from, to) {
  const min = Math.floor(Math.max(0, to - Date.parse(from)) / 60000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function reviewerNode({ agent, state, found, startedAt, error }, now) {
  const node = { agent, text: nameOf(agent) };
  switch (state) {
    case 'done':
      return { ...node, state: 'done', title: found === null ? 'Read' : found === 0 ? 'Clean' : `${found} found` };
    case 'reading':
      return { ...node, state: 'now', title: 'Reading', text: startedAt ? `${node.text}, ${lasted(startedAt, now)}` : node.text };
    case 'failed':
      return { ...node, state: 'bad', title: 'Failed', hint: error };
    default:
      return { ...node, state: 'maybe', title: 'To read' };
  }
}

function fixNode(fix, now) {
  const node = { agent: fix.agent || 'prowl-fixer' };
  if (fix.state === 'fixing') return { ...node, state: 'now', title: 'Fixing', text: [fix.wanted === null ? '' : some(fix.wanted, 'finding'), fix.startedAt ? lasted(fix.startedAt, now) : ''].filter(Boolean).join(', ') };
  if (fix.state === 'failed') return { ...node, state: 'bad', title: 'Not fixed', text: 'nothing committed' };
  if (fix.fixed === null) return { ...node, state: 'done', title: 'Fixed', text: nameOf(node.agent) };
  return { ...node, state: 'done', title: `${fix.fixed.length} fixed`, text: fix.pushed ? 'pushed' : 'kept here' };
}

/** The columns of a run's way, done and to come: `{ title, nodes: [{ agent | icon, state, title, text, hint }] }`. */
export function columnsOf(run, now = Date.now()) {
  const { scenario, rounds } = run;
  const going = run.state === 'running' || run.state === 'waiting';
  const cols = [];
  // An ended run has nothing under way, whatever its record last said.
  const ended = (node) => (!going && node.state === 'now' ? { ...node, state: 'bad', title: 'Cut off', text: nameOf(node.agent) } : node);
  for (const r of rounds) {
    if (r.reviewers.length) cols.push({ title: `Round ${r.round}`, nodes: r.reviewers.map((x) => ended(reviewerNode(x, now))) });
    if (r.fix) cols.push({ title: 'Fix', nodes: [ended(fixNode(r.fix, now))] });
  }
  if (going) {
    const last = rounds.at(-1);
    const toCome = (n) => ({ title: `Round ${n}`, nodes: scenario.reviewers.map((agent) => ({ agent, state: 'maybe', title: 'To read', text: nameOf(agent) })) });
    if (!last) cols.push(toCome(1));
    else if (last.fix) cols.push(toCome(last.round + 1));
    else if (run.state === 'running' && scenario.fixer && last.round < scenario.rounds) cols.push({ title: 'If needed', nodes: [{ agent: scenario.fixer, state: 'maybe', title: 'Fix', text: `and round ${last.round + 1}` }] });
  }
  const posts = scenario.post && !run.dry;
  if (going || run.state === 'done') cols.push({ title: 'Done', nodes: [{ icon: posts ? 'message' : 'file', state: going ? 'maybe' : run.posted || !posts ? 'done' : 'bad', title: posts ? '1 comment' : 'Report', text: posts ? 'on the PR' : 'kept here' }] });
  return cols;
}

const NODE = 44;
const GAP = 8;
const LINK = 24;
export const heightOf = (n) => n * NODE + (n - 1) * GAP;

/** The lines between two columns: from each node of the left to each of the right, by way of one trunk. */
export function linkPath(left, right, height) {
  const ys = (n) => Array.from({ length: n }, (_, i) => (height - heightOf(n)) / 2 + i * (NODE + GAP) + NODE / 2);
  const [from, to] = [ys(left), ys(right)];
  const mid = LINK / 2;
  const all = [...from, ...to];
  const trunk = Math.min(...all) === Math.max(...all) ? '' : `M${mid} ${Math.min(...all)}V${Math.max(...all)}`;
  return [...from.map((y) => `M0 ${y}H${mid}`), trunk, ...to.map((y) => `M${mid} ${y}H${LINK}`)].join('');
}

/** A run's bar in the list: a piece for each round, fix and its end, the last one telling what is left. */
export function barOf(run) {
  const bar = run.rounds.flatMap((r) => ['ok', ...(r.fix ? [r.fix.state === 'failed' ? 'bad' : 'ok'] : [])]);
  if (run.state === 'done' && !run.needsYou) return [...bar, 'ok'];
  if (run.state === 'running') return [...bar.slice(0, -1), 'run'];
  if (run.state === 'stopped') return [...bar, 'off'];
  // A fix that failed and what it left for you are one piece, not two.
  const before = bar.at(-1) === 'bad' ? bar.slice(0, -1) : bar;
  return [...before, run.state === 'waiting' || run.state === 'done' ? 'you' : 'bad'];
}

/** How a run ended, or where it is: `{ tone, text }`. */
export function resultOf(run) {
  const { left, fixed } = run;
  switch (run.state) {
    case 'running':
      return { tone: 'run', text: `Round ${Math.max(1, run.rounds.length)} of ${run.scenario.rounds}` };
    case 'waiting':
      return { tone: 'you', text: run.status || 'Waits for you' };
    case 'stopped':
      return { tone: '', text: 'Stopped' };
    case 'gone':
      return { tone: 'bad', text: 'Cut off' };
    case 'failed':
      return { tone: 'bad', text: 'Failed' };
    default:
  }
  if (run.kind === 'task') return { tone: 'ok', text: run.open ? `${run.open} found` : 'Clean' };
  const total = left.blocker + left.major + left.minor;
  const done = fixed ? `, ${fixed} fixed` : '';
  if (run.outcome === 'review-only') return { tone: total ? 'warn' : 'ok', text: total ? `${total} found` : 'Clean' };
  if (run.outcome === 'passed') return { tone: 'ok', text: `${total ? `${total} allowed` : 'Clean'}${done}` };
  const serious = left.blocker + left.major || total;
  const last = ['limit', 'not-fixable', 'needs-author', 'stuck'].includes(run.outcome) && serious;
  return { tone: 'you', text: last ? `${some(serious, 'finding')} left` : run.ending.replace(/^./, (c) => c.toUpperCase()) };
}

/** A line of the engine's log as the page shows it: when, who and what. */
export function logLines(text) {
  return text.split('\n').map((l) => l.trimEnd()).filter(Boolean).map((l) => {
    const said = l.match(/^\[prowl (\d\d:\d\d:\d\d)\] (.*)$/);
    if (said) return { at: said[1], who: '', text: said[2] };
    const step = l.match(/^ {2}(\S+) ([⏺✻] ?.*)$/);
    return step ? { at: '', who: nameOf(step[1]), text: step[2].replace(/^⏺ ?/, '') } : { at: '', who: '', text: l.trim() };
  });
}

// ---- settings ---------------------------------------------------------------------------------------------------
/** What may stay open, as one choice: what a review stops at, and so what it fixes. */
export const ALLOW = [
  { id: 'none', label: 'Nothing', until: { blocker: 0, major: 0, minor: 0 }, fix: ['blocker', 'major', 'minor'] },
  { id: 'minor', label: 'Minor findings', until: { blocker: 0, major: 0 }, fix: ['blocker', 'major'] },
  { id: 'major', label: 'Major and minor findings', until: { blocker: 0 }, fix: ['blocker'] },
  { id: 'all', label: 'Everything: it only reviews', until: { blocker: 0, major: 0 }, fix: [] },
];

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const limits = (u) => JSON.stringify(['blocker', 'major', 'minor'].map((s) => u[s] ?? null));

/** Which of the choices a scenario is; null for limits of its own, set in config.json. */
export function allowedBy({ until, fix }) {
  if (!fix.length) return 'all';
  return ALLOW.find((a) => sameSet(a.fix, fix) && limits(a.until) === limits(until))?.id ?? null;
}

const listed = (names) => {
  const said = names.map((n) => (n === 'prowl-reviewer' ? 'general' : nameOf(n)));
  const text = said.length > 1 ? `${said.slice(0, -1).join(', ')} and ${said.at(-1)}` : (said[0] ?? '');
  return text.replace(/^./, (c) => c.toUpperCase());
};

/** The reviewers to choose from: the general one alone, with each of the others, with all of them; and the scenario's own. */
export function reviewerChoices(all, now) {
  const first = all.includes('prowl-reviewer') ? 'prowl-reviewer' : all[0];
  const others = all.filter((n) => n !== first);
  const sets = [[first], ...others.map((o) => [first, o]), ...(others.length > 1 ? [[first, ...others]] : [])].filter((s) => s[0] !== undefined);
  if (!sets.some((s) => sameSet(s, now))) sets.push(now);
  return sets.map((names) => ({ names, label: listed(names), on: sameSet(names, now) }));
}

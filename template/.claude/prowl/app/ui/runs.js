// The reviews: what runs now, with its way and the end of its log, then those before it, each opening on what it found.
import { barOf, columnsOf, heightOf, linkPath, logLines, nameOf, resultOf, signOf } from './flow.js';
import { icon } from './icons.js';
import { ago, button, el, menu, pill, plural, prose } from './parts.js';

const NS = 'http://www.w3.org/2000/svg';
const LOG_LINES = 3;
const MARK = { run: 'working', you: 'hand', ok: 'done', warn: 'done', bad: 'failed', '': 'paused' };
const repoOf = (run) => run.repo.split('/')[1] ?? run.repo;

function link(left, right, height) {
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ width: 24, height, viewBox: `0 0 24 ${height}`, 'aria-hidden': 'true', class: 'link' })) svg.setAttribute(k, String(v));
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', linkPath(left, right, height));
  svg.append(path);
  return svg;
}

const node = (n) => el('div', { class: `node ${n.state}`, title: n.hint || null },
  el('span', { class: `face ${n.agent ? signOf(n.agent) : ''}` }, icon(n.icon ?? signOf(n.agent), 15)),
  el('span', { class: 'grow' }, el('b', {}, n.title), el('small', {}, n.text)),
  n.state === 'done' ? icon('check', 15) : null);

/** The way of a run, left to right. */
export function flow(run) {
  const cols = columnsOf(run);
  const height = Math.max(...cols.map((c) => heightOf(c.nodes.length)));
  return el('div', { class: 'flow', role: 'img', 'aria-label': cols.map((c) => `${c.title}: ${c.nodes.map((n) => `${n.title} ${n.text}`).join(', ')}`).join('; ') },
    cols.flatMap((c, i) => [
      i > 0 ? el('div', { class: 'lane' }, el('small', {}, ' '), link(cols[i - 1].nodes.length, c.nodes.length, height)) : null,
      el('div', { class: 'col' }, el('small', {}, c.title), el('div', { class: 'nodes', style: `height:${height}px` }, c.nodes.map(node))),
    ]));
}

const logBox = (text, all) => {
  const lines = logLines(text);
  const shown = all ? lines : lines.slice(-LOG_LINES);
  return el('div', { class: all ? 'log all' : 'log', 'data-scroll': all ? 'end' : null }, shown.length ? shown.map((l) => el('div', {}, l.at || l.who ? el('i', {}, l.at || l.who) : null, l.text)) : el('div', {}, 'Nothing said yet'));
};

function startedBy(run) {
  const when = ago(run.startedAt);
  if (run.kind === 'task') return `by Claudestrator, ${when}`;
  return run.by === 'hook' ? `started by itself when the pull request was opened, ${when}` : `started by you, ${when}`;
}

const kindOf = (run) => [run.dry ? 'a dry run' : '', run.trust ? 'nothing built or pushed' : ''].filter(Boolean);

function findingRow(f, left) {
  return el('li', {}, pill({ blocker: 'bad', major: 'warn', minor: '' }[f.severity], f.severity),
    el('div', { class: 'grow' }, f.file ? el('code', { class: 'at' }, f.line ? `${f.file}:${f.line}` : f.file) : null, el('p', {}, prose(f.problem)),
      f.fix ? el('p', { class: 'muted' }, prose(f.fix)) : null, left ? el('p', { class: 'warn' }, 'The fixer left it: ', prose(left)) : null,
      f.agents.length ? el('small', {}, f.agents.map(nameOf).join(', ')) : null));
}

/** What a run found, what of it was fixed, and what it noted. */
function details(run) {
  const last = run.rounds.at(-1);
  const reasons = new Map(run.rounds.flatMap((r) => (r.fix?.notFixed ?? []).map((n) => [n.id, n.reason])));
  const fixed = run.rounds.flatMap((r) => r.findings.filter((f) => r.fix?.commit && r.fix.fixed?.includes(f.id)));
  const open = last?.findings ?? [];
  const group = (title, list) => (list.length ? [el('h3', {}, title), el('ul', { class: 'found' }, list.map((f) => findingRow(f, reasons.get(f.id))))] : []);
  return [
    run.error ? el('p', { class: 'error' }, run.error) : null,
    run.state === 'gone' ? el('p', { class: 'error' }, 'Its program ended before the review did: the computer slept, or something stopped it.') : null,
    ...group('Open', open),
    fixed.length ? el('details', { 'data-open': 'fixed' }, el('summary', {}, `Fixed during the review (${fixed.length})`), el('ul', { class: 'found' }, fixed.map((f) => findingRow(f)))) : null,
    run.notes.length ? el('details', { 'data-open': 'notes' }, el('summary', {}, `Notes (${run.notes.length})`), el('ul', { class: 'notes' }, run.notes.map((n) => el('li', {}, n)))) : null,
    !open.length && !fixed.length && !run.error && run.state === 'done' ? el('p', { class: 'muted' }, 'Nothing was found.') : null,
  ];
}

function more(run, on) {
  return menu({
    title: 'More of this review', class: 'quiet small icon', items: [
      { label: 'Open the pull request', onclick: () => on.openUrl(run.url) },
      ...(run.kind === 'own' && run.state !== 'running' ? [{ label: 'Review it again', note: `With ${run.scenario.name}`, onclick: () => on.again(run) }, null, { label: 'Remove from this list', note: 'The comment on the pull request stays', onclick: () => on.forget(run) }] : []),
    ],
  });
}

const act = (run, on) => {
  if (run.kind === 'task') return [button(run.state === 'waiting' ? 'Answer' : 'Open the task', () => on.openTask(run.taskId), { look: run.state === 'waiting' ? 'you' : 'ghost' }), run.state === 'running' ? button('Stop', () => on.stop(run), { sign: 'stop' }) : null];
  return [run.state === 'running' ? button('Stop', () => on.stop(run), { sign: 'stop' }) : null];
};

/** A review under way: its way, and the end of its log. */
function card(run, { on, log, logOpen }) {
  const { tone } = resultOf(run);
  return el('section', { class: 'card run', 'data-run': run.id },
    el('header', {}, el('span', { class: `mark ${tone}` }, icon(MARK[tone], 18)),
      el('div', { class: 'grow' }, el('h2', {}, run.title), el('small', {}, [`${repoOf(run)} #${run.pr}`, startedBy(run), ...kindOf(run)].join(' · '))),
      ...act(run, on), more(run, on)),
    flow(run),
    run.log ? logBox(log, logOpen) : null,
    run.log ? el('div', { class: 'under' }, button(logOpen ? 'Show less' : 'Show the whole log', () => on.log(!logOpen), { look: 'quiet' })) : null);
}

const bar = (run) => el('span', { class: 'bar', 'aria-hidden': 'true' }, barOf(run).map((s) => el('i', { class: s })));

function row(run, { on, open }) {
  const { tone, text } = resultOf(run);
  const rounds = run.rounds.length;
  return el('li', { class: open ? 'row-item open' : 'row-item', 'data-run': run.id },
    el('button', { type: 'button', class: 'line', 'aria-expanded': String(open), onclick: () => on.open(run) },
      el('span', { class: `mark ${tone}` }, icon(MARK[tone], 18)),
      el('span', { class: 'grow' }, el('b', {}, run.title), el('small', {}, [`${repoOf(run)} #${run.pr}`, rounds ? plural(rounds, 'round') : '', ago(run.endedAt ?? run.startedAt), ...kindOf(run)].filter(Boolean).join(' · '))),
      bar(run), pill(tone, text)),
    open ? el('div', { class: 'inside' },
      run.rounds.length ? flow(run) : null, ...details(run),
      el('div', { class: 'row' }, run.kind === 'task' ? button('Open the task', () => on.openTask(run.taskId)) : button('Review again', () => on.again(run), { sign: 'refresh' }), button('Open the pull request', () => on.openUrl(run.url), { look: 'quiet', sign: 'ext' }), run.kind === 'own' ? button('Remove', () => on.forget(run), { look: 'quiet', title: 'Remove from this list: the comment on the pull request stays' }) : null)) : null);
}

/** The list: `{ runs, open, log, logOpen, startsItself, on }`. */
export function runsView({ runs, open, log, logOpen, on }) {
  const now = runs.filter((r) => r.state === 'running' || r.state === 'waiting');
  const before = runs.filter((r) => !now.includes(r));
  if (!runs.length) {
    return [el('div', { class: 'nothing' }, icon('review', 28), el('h2', {}, 'No reviews yet'),
      el('p', { class: 'muted' }, 'Reviewers read a pull request on this computer, a fixer fixes what they find and pushes it, and one comment on the pull request says how it went.'),
      button('Review a pull request', on.start, { look: 'primary', sign: 'plus', big: true }))];
  }
  return [
    ...now.map((r) => card(r, { on, log: log.get(r.id) ?? '', logOpen: logOpen === r.id })),
    before.length ? el('h2', { class: 'over' }, now.length ? 'Earlier' : 'Reviews') : null,
    before.length ? el('ul', { class: 'rows' }, before.map((r) => row(r, { on, open: open === r.id }))) : null,
  ];
}

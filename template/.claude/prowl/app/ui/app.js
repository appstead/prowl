// prowl's page: it asks prowl's program what runs and draws it, with the header Claudestrator shows over it.
import { caller, claudestrator, followTheme, hostHeader, takeToken } from './host.js';
import { icon } from './icons.js';
import { button, el, iconButton, modal, paint, toast } from './parts.js';
import { runsView } from './runs.js';
import { panelView, settingsView } from './settings.js';
import { startDialog } from './start.js';

const RUNNING_MS = 2500;
const IDLE_MS = 8000;
const PANEL_KEY = 'prowl-panel';
const TITLES = { runs: 'Runs', settings: 'Settings' };

/** The page's own header, where no Claudestrator draws one over it. */
function ownHeader({ page, tabs, go }) {
  const controls = el('div', { class: 'row' });
  return {
    node: el('header', { class: 'topbar' }, tabs ? el('h1', {}, 'Reviews') : null, tabs ? el('nav', { class: 'seg' }, Object.entries(TITLES).map(([id, t]) => el('button', { type: 'button', class: id === page ? 'on' : '', onclick: () => go(id) }, t))) : null, el('span', { class: 'grow' }), controls),
    drawsSetup: false,
    bar: (items, on) => paint(controls, items.map((i) => (i.label ? button(i.label, () => on(i.id), { look: i.primary ? 'primary' : 'ghost', sign: i.icon, big: true }) : iconButton(i.icon, i.title, () => on(i.id))))),
    setup: () => undefined,
    news: () => undefined,
    openPage: go,
  };
}

/** What is missing before a review can run at all. */
function setupOf(ready) {
  if (ready.gh && ready.signedIn && ready.claude) return null;
  return {
    title: 'Reviews needs one more step', text: 'prowl reads pull requests with GitHub CLI and reviews them with Claude Code, both signed in as you.',
    steps: [
      { title: 'GitHub CLI', text: ready.gh ? 'Installed' : 'Install it: brew install gh', state: ready.gh ? 'done' : 'now' },
      { title: 'Signed in to GitHub', text: ready.signedIn ? 'It opens and reads your pull requests' : 'In a terminal: gh auth login', state: ready.signedIn ? 'done' : ready.gh ? 'now' : 'later' },
      { title: 'Claude Code', text: ready.claude ? 'Installed' : 'Install it from claude.com/claude-code', state: ready.claude ? 'done' : 'now' },
    ],
    actions: [{ id: 'again', label: 'Look again', icon: 'refresh' }],
  };
}

const setupView = (setup, on) => el('div', { class: 'setup' }, el('h1', {}, setup.title), el('p', { class: 'muted' }, setup.text),
  el('ul', {}, setup.steps.map((s) => el('li', { class: s.state }, icon(s.state === 'done' ? 'done' : 'waits', 18), el('div', {}, el('b', {}, s.title), el('small', {}, s.text))))),
  setup.actions.map((a) => button(a.label, () => on(a.id), { sign: a.icon })));

export function startApp({ root, call, page, item, header, host, openUrl, store = localStorage }) {
  const main = el('main', { class: `page-${page}` });
  const list = el('div', { class: 'runs' });
  const side = el('aside', { class: 'side', 'aria-label': 'How it reviews' });
  if (page === 'runs') main.append(list, side);
  root.replaceChildren(...[header.node, main].filter(Boolean));

  let runs = null;
  let ready = null;
  let settings = null;
  let open = item;
  let picked = '';
  let logOpen = '';
  let timer = 0;
  const log = new Map();

  const ask = async (path, body) => {
    const r = await call('POST', path, body);
    if (!r.ok) toast(r.message, { bad: true });
    return r;
  };

  const on = {
    openUrl,
    openTask: (id) => host.openTask(id),
    start: () => settings && startDialog({ call, settings, started: (said) => (toast(said), void look()) }),
    log: (all) => ((logOpen = all ? (runs.find((r) => r.log && r.state === 'running')?.id ?? '') : ''), draw()),
    open: (run) => {
      open = open === run.id ? '' : run.id;
      draw();
      if (open && run.kind === 'own' && run.needsYou && !run.seen) void ask('/api/seen', { id: run.id }).then(() => ((run.seen = true), header.news()));
    },
    stop: (run) => {
      const { close } = modal('Stop this review?', el('p', {}, 'Its agents stop, and what they found so far is not posted. Fixes already pushed stay.'),
        el('div', { class: 'row end' }, button('Keep it', () => close()), button('Stop the review', async () => (close(), await ask('/api/stop', run.kind === 'task' ? { taskId: run.taskId } : { id: run.id }), look()), { look: 'primary' })));
    },
    again: async (run) => {
      toast('Starting…');
      const r = await ask('/api/again', { id: run.id });
      if (r.ok) toast(r.said);
      void look();
    },
    forget: async (run) => (await ask('/api/forget', { id: run.id }), look()),
    // Answered, refused or not asked at all: what is drawn is what config.json holds.
    change: async (change) => take(Object.keys(change).length ? await ask('/api/settings', change) : { ok: false }),
    addHook: async () => {
      const r = await ask('/api/hook', {});
      if (r.ok) toast('A pull request opened by Claude is now reviewed by itself');
      take(r);
    },
    all: () => header.openPage('settings'),
  };
  const take = (r) => {
    if (r.ok) settings = r.settings;
    draw({ again: true });
  };

  const panelOpen = () => store.getItem(PANEL_KEY) !== 'closed';
  function bar() {
    if (page !== 'runs') return header.bar([], () => undefined);
    return header.bar([
      { id: 'start', kind: 'button', label: 'Review a pull request', title: 'Review a pull request', icon: 'plus', primary: true },
      { id: 'panel', kind: 'button', label: '', title: panelOpen() ? 'Hide how it reviews' : 'Show how it reviews', icon: 'sliders' },
    ], (id) => (id === 'start' ? on.start() : (store.setItem(PANEL_KEY, panelOpen() ? 'closed' : 'open'), draw())));
  }

  /** `again`: a field shows a value that was refused, which the same words would leave there. */
  function draw({ again = false } = {}) {
    if (!settings || !runs) return;
    bar();
    if (again) for (const box of [side, main].filter((b) => b !== main || page === 'settings')) box.replaceChildren();
    const setup = setupOf(ready);
    const used = () => void look({ fresh: true });
    if (header.drawsSetup) header.setup(setup, used);
    main.classList.toggle('alone', !panelOpen() || Boolean(setup) || page !== 'runs');
    if (setup && page === 'runs' && !runs.length) return paint(list, header.drawsSetup ? [] : [setupView(setup, used)]), side.replaceChildren();
    if (page === 'settings') return paint(main, settingsView(settings, { ...on, picked, pick: (name) => ((picked = name), draw()) }));
    const opened = new Set([...list.querySelectorAll('details[open]')].map((d) => d.dataset.open));
    paint(list, runsView({ runs, open, log, logOpen, on }));
    for (const d of list.querySelectorAll('details')) d.open = opened.has(d.dataset.open);
    for (const l of list.querySelectorAll('[data-scroll="end"]')) l.scrollTop = l.scrollHeight;
    // A way longer than the page opens at what goes on now, unless you moved it.
    for (const f of list.querySelectorAll('.flow')) if (!f.scrollLeft) f.scrollLeft = (f.querySelector('.now')?.closest('.col').offsetLeft ?? 0) - f.offsetLeft - 40;
    return paint(side, panelOpen() ? panelView(settings, on) : []);
  }

  async function look({ fresh = false } = {}) {
    clearTimeout(timer);
    const [r, s] = await Promise.all([call('GET', `/api/runs${fresh ? '?fresh=1' : ''}`), settings ? { ok: true, settings } : call('GET', '/api/settings')]);
    if (!r.ok || !s.ok) {
      if (!runs) paint(page === 'runs' ? list : main, [el('p', { class: 'error' }, (r.ok ? s : r).message)]);
    } else {
      const before = JSON.stringify(runs?.map((x) => [x.id, x.state]));
      ({ runs, ready } = r);
      settings = s.settings;
      await Promise.all(runs.filter((x) => x.log && x.state === 'running').map(async (x) => log.set(x.id, (await call('GET', `/api/log?id=${encodeURIComponent(x.id)}`)).text ?? '')));
      if (before !== undefined && before !== JSON.stringify(runs.map((x) => [x.id, x.state]))) header.news();
      draw();
    }
    timer = setTimeout(() => void look(), runs?.some((x) => x.state === 'running') ? RUNNING_MS : IDLE_MS);
  }

  const first = look().then(() => {
    if (item) list.querySelector(`[data-run="${CSS.escape(item)}"]`)?.scrollIntoView({ block: 'nearest' });
    const run = runs?.find((r) => r.id === item);
    if (run?.needsYou && !run.seen && run.kind === 'own') void ask('/api/seen', { id: item }).then(() => header.news());
  });
  return { first, stop: () => clearTimeout(timer) };
}

const at = takeToken();
const host = claudestrator();
const openUrl = (url) => (at.embedded ? host.openUrl(url) : window.open(url, '_blank', 'noopener,noreferrer'));
if (at.embedded) {
  document.documentElement.classList.add('embed');
  followTheme();
  host.passShortcuts();
}
const header = at.bar ? hostHeader() : ownHeader({ page: at.page, tabs: !at.embedded, go: (to) => location.assign(`?page=${to}`) });
const { first } = startApp({ root: document.getElementById('app'), call: caller(at.token), page: at.page, item: at.item, header, host, openUrl });
// Told once the first list is drawn: Claudestrator sends its theme then, and stops showing its own loading.
void first.finally(() => (at.embedded ? host.ready() : undefined));

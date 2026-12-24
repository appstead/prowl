// How prowl reviews: beside the runs what is changed most often, of the scenario that starts by itself; on its own page
// all of config.json, the run instructions and each agent's model.
import { ALLOW, allowedBy, nameOf, reviewerChoices } from './flow.js';
import { button, choice, el, modal, plural, select, textField, toggle } from './parts.js';

const ownOf = (set) => set.scenarios.find((s) => s.name === set.defaultScenario) ?? set.scenarios[0];
const linesOf = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);
const tilde = (file) => file.replace(/^\/(Users|home)\/[^/]+(?=\/)/, '~');

/** Starting by itself: the hook is asked about before it is written into your Claude Code settings. */
function startsItself(set, { change, addHook }) {
  const missing = set.hook.files.filter((f) => !f.on);
  const wired = missing.length < set.hook.files.length;
  const turn = (on) => {
    if (!on || wired) return change({ own: { autoStart: on } });
    if (!set.hook.shared) return change({ own: { autoStart: on } });
    const { close, closed } = modal('Start reviews when a pull request is opened?',
      el('p', {}, 'A hook goes into your Claude Code settings: when Claude opens a pull request with ', el('code', {}, 'gh pr create'), ', prowl reviews it. Your other hooks stay, and the ', el('code', {}, '/prowl'), ' command comes with it.'),
      el('ul', { class: 'files' }, missing.map((f) => el('li', {}, el('code', {}, tilde(f.file))))),
      el('div', { class: 'row end' }, button('Not now', () => close()), button('Add the hook', () => (close(), addHook()), { look: 'primary' })));
    // The switch shows what is, not what was asked for.
    return void closed.then(() => change({}));
  };
  const note = !set.hook.shared && !wired ? 'This repository has no prowl hook: run its install.sh again' : 'By Claude, or with gh prc in a terminal';
  return [
    toggle('When a pull request is opened', set.startsItself, turn, { note }),
    toggle('Drafts too', set.reviewDrafts, (on) => change({ own: { reviewDrafts: on } })),
  ];
}

function howItReviews(set, sc, { change }) {
  const allow = allowedBy(sc);
  const set1 = (values) => change({ scenario: { name: sc.name, ...values } });
  const reviewers = reviewerChoices(set.reviewers, sc.reviewers);
  return [
    choice('Reviewers', reviewers.map((r, i) => ({ value: String(i), label: r.label, on: r.on })), (i) => set1({ reviewers: reviewers[Number(i)].names })),
    choice('Rounds', Array.from({ length: Math.max(5, sc.rounds) }, (_, i) => ({ value: String(i + 1), label: String(i + 1), on: sc.rounds === i + 1 })), (n) => set1({ rounds: Number(n) })),
    choice('May stay open', [...ALLOW.map((a) => ({ value: a.id, label: a.label, on: a.id === allow })), ...(allow ? [] : [{ value: '', label: 'As config.json says', on: true }])], (id) => (id ? set1({ until: ALLOW.find((a) => a.id === id).until, fix: ALLOW.find((a) => a.id === id).fix }) : undefined),
      { note: !sc.fix.length ? 'Nothing is changed in the code.' : sc.push ? 'Anything above is fixed and pushed to the pull request.' : 'Anything above is fixed on a branch kept on this computer.' }),
    toggle('Comment when done', sc.post, (on) => set1({ post: on })),
  ];
}

/** The panel beside the runs. */
export function panelView(set, on) {
  const sc = ownOf(set);
  return [
    el('h2', {}, 'Starts by itself'), ...startsItself(set, on), el('hr'),
    el('h2', {}, 'How it reviews'), set.scenarios.length > 1 ? el('p', { class: 'muted small' }, `The scenario ${sc.name}`) : null, ...howItReviews(set, sc, on),
    button('All settings', on.all, { look: 'quiet' }),
  ];
}

const section = (title, note, ...rows) => el('section', { class: 'card part' }, el('h2', {}, title), note ? el('p', { class: 'muted small' }, note) : null, ...rows);
const two = (...fields) => el('div', { class: 'two' }, ...fields);

function agentRow(name, set, { change }) {
  const { model, effort } = set.agents[name];
  const models = [...new Set(['opus', 'sonnet', 'haiku', ...(model ? [model] : [])])];
  const to = (values) => change({ agent: { name, ...values } });
  const pick = (label, values, now, use) => select({ 'aria-label': `${label} of ${nameOf(name)}`, onchange: (e) => use(e.target.value) }, [now ? null : el('option', { value: '', selected: true }, 'its own'), ...values.map((v) => el('option', { value: v, selected: v === now }, v))]);
  return el('li', {}, el('span', { class: 'grow' }, el('b', {}, nameOf(name)), el('small', {}, name)), pick('Model', models, model, (v) => v && to({ model: v })), pick('Effort', set.efforts, effort, (v) => v && to({ effort: v })));
}

/** The page of all settings. `picked`: the scenario it shows. */
export function settingsView(set, { picked, pick, ...on }) {
  const { change } = on;
  const sc = set.scenarios.find((s) => s.name === picked) ?? ownOf(set);
  const own = (key) => (value) => change({ own: { [key]: value } });
  const ofScenario = (key, parse = (v) => v) => (value) => change({ scenario: { name: sc.name, [key]: parse(value) } });
  const list = (label, key, note) => textField(label, set[key].join('\n'), (v) => own(key)(linesOf(v)), { area: 2, note });
  return [
    section('Starts by itself', null, ...startsItself(set, on),
      set.scenarios.length > 1 ? choice('With the scenario', set.scenarios.map((s) => ({ value: s.name, label: s.name, on: s.name === set.defaultScenario })), own('defaultScenario')) : null),
    section('How it reviews', null,
      set.scenarios.length > 1 ? el('div', { class: 'seg', role: 'tablist' }, set.scenarios.map((s) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(s === sc), class: s === sc ? 'on' : '', onclick: () => pick(s.name) }, s.name))) : null,
      sc.description ? el('p', { class: 'muted small' }, sc.description) : null,
      two(...howItReviews(set, sc, on).slice(0, 2)), ...howItReviews(set, sc, on).slice(2),
      toggle('Push the fixes', sc.push, ofScenario('push'), { note: 'Off: they stay on the local branch prowl/pr-<number>' }),
      sc.reviewers.length > 1 ? toggle('Reviewers at the same time', sc.parallel, ofScenario('parallel'), { note: 'Off: one after another, half the load on your limits at a time' }) : null),
    section('Checks after a fix', 'Commands prowl runs in the repository after each fix, one on a line. While one is red nothing is committed.',
      textField('Checks', sc.checks.join('\n'), ofScenario('checks', linesOf), { area: 3, placeholder: 'npm test' }),
      two(choice('Tries to make them green', [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n), on: sc.checkAttempts === n })), ofScenario('checkAttempts', Number)),
        textField('Commands the fixer may run', sc.fixerBash.join('\n'), ofScenario('fixerBash', linesOf), { area: 2, placeholder: 'npx prettier' }))),
    section('Instructions', `Every reviewer and the fixer get this text in every round. It is ${sc.instructions.file}.`,
      textField('What to look at here, and what to leave', sc.instructions.text, (v) => change({ instructions: { scenario: sc.name, text: v } }), { area: 9 })),
    section('Agents', null, el('ul', { class: 'agents' }, [...set.reviewers, ...set.fixers].map((n) => agentRow(n, set, on)))),
    section('The comment and the account', null,
      two(textField('Language of findings', set.language, own('language')), textField('GitHub account', set.account, (v) => change({ account: v.trim() }), { placeholder: 'the active one of gh' })),
      toggle('Say that Claude Code reviewed', set.attribution, own('attribution'), { note: 'With what the review would have cost by the API' })),
    section('Files a fix needs', 'A review works in a copy of the repository, without the files git does not track. One path or command on a line.',
      two(list('Files to copy in', 'worktreeFiles', 'Never read by an agent, never committed'), list('Folders to link in', 'worktreeLinks', 'node_modules, for one')),
      two(list('Commands to prepare it', 'worktreeSetup', 'Run before each fix'), list('Files with secrets', 'secretFiles', 'Their values are cut from the comment'))),
    section('Limits', null,
      two(textField('Minutes an agent may work', String(set.agentTimeoutMin), (v) => own('agentTimeoutMin')(Number(v)), { inputmode: 'numeric' }),
        set.hook.shared ? textField('Only these repositories', (set.repos ?? []).join('\n'), (v) => own('repos')(linesOf(v)), { area: 2, placeholder: 'owner/name', note: set.repos ? plural(set.repos.length, 'repository', 'repositories') : 'Empty: every one' }) : null)),
    el('p', { class: 'muted small foot' }, 'Kept in ', el('code', {}, tilde(set.file)), '. For the reviews Claudestrator runs, what you changed of prowl under Setup → Plugins wins over it.', set.hook.shared ? null : ' Commit it, and your team reviews the same way.'),
  ];
}

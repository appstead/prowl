// Starting a review: one of your open pull requests, or any by its link, with a scenario.
import { ago, button, choice, el, modal, pill } from './parts.js';

export function startDialog({ call, settings, started }) {
  let picked = '';
  const said = el('div', { class: 'said', role: 'alert' });
  const mine = el('ul', { class: 'pulls' }, el('li', { class: 'muted' }, 'Looking for your open pull requests…'));
  const input = el('input', { type: 'url', placeholder: 'https://github.com/owner/repository/pull/12', 'aria-label': 'Link to a pull request', autocomplete: 'off', oninput: () => mark(input.value.trim()) });
  let scenario = settings.defaultScenario;
  const go = button('Start the review', () => start(false), { look: 'primary', big: true });
  const { box, close } = modal('Review a pull request', mine, el('label', { class: 'fieldset' }, 'Or by its link', input),
    settings.scenarios.length > 1 ? choice('Scenario', settings.scenarios.map((s) => ({ value: s.name, label: s.name, on: s.name === scenario })), (v) => (scenario = v)) : null,
    said, el('div', { class: 'row end' }, go));
  box.addEventListener('keydown', (e) => (e.key === 'Enter' && e.target === input ? start(false) : undefined));

  function mark(url) {
    picked = url;
    for (const b of mine.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.url === url));
    go.disabled = !url;
    said.replaceChildren();
  }
  mark('');

  async function start(trust) {
    if (!picked || go.disabled) return;
    go.disabled = true;
    go.lastChild.textContent = 'Starting…';
    said.replaceChildren();
    const r = await call('POST', '/api/start', { url: picked, scenario, trust });
    go.disabled = false;
    go.lastChild.textContent = 'Start the review';
    if (r.ok) return close(), started(r.said);
    said.replaceChildren(el('p', { class: 'error' }, r.message));
    // Someone else wrote a part of it: it can still be read, with nothing of it run here.
    if (r.needsTrust) said.append(el('p', { class: 'muted' }, 'It can still be reviewed with none of its code run: nothing is built or pushed, and fixes stay on a local branch.'), button('Review without running its code', () => start(true)));
    return undefined;
  }

  void call('GET', '/api/pulls').then((r) => {
    if (!r.ok) return mine.replaceChildren(el('li', { class: 'warn' }, r.message));
    if (!r.pulls.length) return mine.replaceChildren(el('li', { class: 'muted' }, r.checkouts ? 'You have no open pull request in the repositories of this workspace.' : 'No repository of this workspace is on GitHub.'));
    return mine.replaceChildren(...r.pulls.map((p) => el('li', {}, el('button', { type: 'button', 'data-url': p.url, 'aria-pressed': 'false', onclick: () => ((input.value = ''), mark(p.url)) },
      el('span', { class: 'grow' }, el('b', {}, p.title), el('small', {}, `${p.repo.split('/')[1]} #${p.number} · ${ago(p.updatedAt)}`)), p.draft ? pill('', 'Draft') : null))));
  });
}

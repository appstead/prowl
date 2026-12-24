// Pieces the page is made of: elements, buttons, a "…" menu, a dialog, fields, and a redraw that touches only what changed.
import { icon } from './icons.js';

/** An element with attributes (`on…` are listeners; false, null and undefined are left out) and children. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

export function ago(iso, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const days = Math.round(s / 86400);
  if (days < 7) return days === 1 ? 'yesterday' : `${days} days ago`;
  return new Date(iso).toLocaleDateString();
}

/** A button: `look` is primary, ghost (second), quiet (text alone), line (an outline), you (what waits for the user) or bad. */
export const button = (label, onclick, { look = 'ghost', sign, big = false, class: more, ...attrs } = {}) => el('button', { type: 'button', class: [look === 'primary' ? null : look, big ? null : 'small', more].filter(Boolean).join(' '), onclick, ...attrs }, sign ? icon(sign, 15) : null, label);

export const iconButton = (sign, title, onclick, { look = 'quiet', ...attrs } = {}) => el('button', { type: 'button', class: `${look} small icon`, title, 'aria-label': title, onclick, ...attrs }, icon(sign, 16));

let closeOpen = () => undefined;

/**
 * A button that opens a list over the page: `{ label, note, onclick, on, danger, disabled }` each, or null for a line.
 * It hangs on the body, so the page under it may be drawn again while it is open.
 */
export function menu({ sign = 'dots', title, items, ...attrs }) {
  const open = iconButton(sign, title, () => {
    const was = open.getAttribute('aria-expanded') === 'true';
    closeOpen();
    if (!was) show();
  }, { 'aria-haspopup': 'menu', ...attrs });
  function show() {
    const list = el('div', { class: 'menu', role: 'menu' }, items.map((it) => (it === null ? el('hr') : el('button', { type: 'button', role: it.on === undefined ? 'menuitem' : 'menuitemradio', class: it.danger ? 'danger' : '', 'aria-checked': it.on === undefined ? null : String(it.on), disabled: it.disabled === true, onclick: () => (closeOpen(), it.onclick()) }, el('b', {}, it.label), it.note ? el('span', {}, it.note) : null, it.on ? icon('check', 14) : null))));
    const outside = (e) => (list.contains(e.target) || open.contains(e.target) ? undefined : closeOpen());
    const keys = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeOpen();
      open.focus();
    };
    document.body.append(list);
    const at = open.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    list.style.left = `${Math.max(8, Math.min(at.right - box.width, window.innerWidth - box.width - 8))}px`;
    list.style.top = `${at.bottom + box.height + 8 > window.innerHeight && at.top > box.height ? at.top - box.height - 4 : at.bottom + 4}px`;
    open.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', keys, true);
    closeOpen = () => {
      list.remove();
      open.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keys, true);
      closeOpen = () => undefined;
    };
    list.querySelector('button:not(:disabled)')?.focus();
  }
  return open;
}

export const pill = (tone, text, sign) => el('span', { class: `pill ${tone}` }, sign ? icon(sign, 13) : null, text);

/** `n` of a thing: "1 session", "3 sessions". */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Puts nodes in `root` unless they say what is there already: focus, a scroll and what is being pressed stay as they
 * are. The field being typed in (`data-keep`) keeps its focus and caret when they do change.
 */
export function paint(root, nodes) {
  const next = el('div', {}, nodes.filter(Boolean));
  if (next.innerHTML === root.innerHTML) return;
  const active = document.activeElement;
  const keep = root.contains(active) ? active.dataset.keep : undefined;
  const caret = keep && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
  root.replaceChildren(...next.childNodes);
  if (!keep) return;
  const again = root.querySelector(`[data-keep="${CSS.escape(keep)}"]`);
  again?.focus();
  if (caret && again?.setSelectionRange) again.setSelectionRange(caret[0], caret[1]);
}

/** A dialog over the page: Escape, its Close and a click beside it close it; `closed` resolves then. */
export function modal(title, ...content) {
  const box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, el('header', {}, el('h2', {}, title), iconButton('x', 'Close', () => close())), ...content);
  const back = el('div', { class: 'backdrop', onpointerdown: (e) => (e.target === back ? close() : undefined) }, box);
  const keys = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  };
  const was = document.activeElement;
  let gone;
  const closed = new Promise((resolve) => (gone = resolve));
  function close() {
    back.remove();
    document.removeEventListener('keydown', keys);
    was?.focus?.();
    gone();
  }
  document.addEventListener('keydown', keys);
  document.body.append(back);
  box.querySelector('input, select, button.primary')?.focus();
  return { box, close, closed };
}

/** A switch with what it does beside it. */
export const toggle = (label, on, onchange, { note, disabled } = {}) => {
  const input = el('input', { type: 'checkbox', class: 'switch', checked: on, disabled, onchange: () => onchange(input.checked) });
  return el('label', { class: 'toggle' }, el('span', {}, label, note ? el('small', {}, note) : null), input);
};

/** A list to choose from, with an arrow of the page's own. */
export const select = (attrs, options) => el('span', { class: 'select' }, el('select', attrs, options), icon('down', 15));

/** A field with its name over it and a word under it. `options`: `{ value, label, on }` each. */
export const choice = (label, options, onchange, { note } = {}) => {
  const input = select({ onchange: (e) => onchange(e.target.value) }, options.map((o) => el('option', { value: o.value, selected: o.on }, o.label)));
  return el('label', { class: 'fieldset' }, label, input, note ? el('small', {}, note) : null);
};

export const textField = (label, value, onchange, { note, area = 0, ...attrs } = {}) => {
  const input = area ? el('textarea', { rows: area, spellcheck: 'false', onchange: () => onchange(input.value), ...attrs }, value) : el('input', { type: 'text', value, onchange: () => onchange(input.value), ...attrs });
  return el('label', { class: 'fieldset' }, label, input, note ? el('small', {}, note) : null);
};

/** A text of an agent: its `code` as code, the rest as it is, never as HTML. */
export const prose = (text) => text.split(/(`[^`]+`)/).filter(Boolean).map((t) => (t.length > 2 && t.startsWith('`') && t.endsWith('`') ? el('code', {}, t.slice(1, -1)) : t));

/** What went wrong or was done, for a few seconds at the foot of the page. */
export function toast(text, { bad = false } = {}) {
  document.querySelector('.toast')?.remove();
  const node = el('div', { class: bad ? 'toast bad' : 'toast', role: 'status' }, text);
  document.body.append(node);
  setTimeout(() => node.remove(), bad ? 9000 : 5000);
}

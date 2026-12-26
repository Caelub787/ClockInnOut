/* Safe HTML: anything put into html`...` is escaped unless it came from html`...` itself */
class Safe extends String {}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const put = (v) => {
  if (v == null || v === false || v === true) return '';
  if (Array.isArray(v)) return v.map(put).join('');
  return v instanceof Safe ? String(v) : String(v).replace(/[&<>"']/g, (c) => ESC[c]);
};
export const html = (parts, ...vals) => new Safe(parts.reduce((s, p, i) => s + p + (i < vals.length ? put(vals[i]) : ''), ''));

export const $ = (sel, root = document) => root.querySelector(sel);

/* Server calls */
export class ApiError extends Error {}
export async function api(method, path, body) {
  const slow = setTimeout(() => {
    const splash = $('#splash');
    if (splash) splash.textContent = 'Firing up the grill. This can take up to a minute.';
    else toast('Firing up the grill. This can take up to a minute.', 60_000);
  }, 4000);
  let res, data;
  try {
    res = await fetch('/api' + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout?.(75_000),
    });
    data = await res.json();
  } catch {
    const err = new ApiError(navigator.onLine === false
      ? 'You are offline. Try again when you have signal.'
      : 'Could not reach the server. Try again in a minute.');
    err.offline = true;
    throw err;
  } finally {
    clearTimeout(slow);
    if ($('#toast').textContent.startsWith('Firing')) toast('');
  }
  if (!res.ok) {
    const err = new ApiError(data.error || 'Something went wrong.');
    err.status = res.status;
    throw err;
  }
  return data;
}

let toastTimer;
export function toast(message, ms = 4000) {
  clearTimeout(toastTimer);
  const el = $('#toast');
  // A popup covers the rest of the page, so the message has to sit inside it
  const dialogs = document.querySelectorAll('dialog[open]');
  (dialogs[dialogs.length - 1] ?? document.body).append(el);
  el.textContent = message;
  el.classList.toggle('show', !!message);
  if (message) toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/* Buttons use data-act="name", forms use data-form="name" */
export const actions = {};
export const forms = {};
async function run(fn, button) {
  if (button?.disabled) return;
  if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
  try {
    await fn();
  } catch (err) {
    if (!(err instanceof ApiError)) console.error(err);
    toast(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.', 6000);
  } finally {
    if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
  }
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el) run(() => actions[el.dataset.act](el.dataset, el), el);
});
document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-change]');
  if (el) run(() => actions[el.dataset.change](el.value, el));
});
document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  run(() => forms[form.dataset.form](Object.fromEntries(new FormData(form)), form), $('button[type=submit]', form) ?? $('button:not([type])', form));
});

/* Popup sheets */
export function sheet(title, body) {
  const d = document.createElement('dialog');
  d.setAttribute('aria-label', title);
  d.innerHTML = html`<header><h2>${title}</h2><button type="button" class="x" data-act="closeSheet" aria-label="Close">&times;</button></header>${body}`;
  d.addEventListener('mousedown', (e) => { if (e.target === d) d.close(); });
  // Stays a moment after closing so it can slide away
  d.addEventListener('close', () => { document.body.append($('#toast')); setTimeout(() => d.remove(), 300); });
  document.body.append(d);
  d.showModal();
  return d;
}
export const closeSheets = () => document.querySelectorAll('dialog[open]').forEach((d) => d.close());
actions.closeSheet = (_, el) => el.closest('dialog').close();

export function ask(title, message, yes, danger = false) {
  return new Promise((resolve) => {
    let answer = false;
    const d = sheet(title, html`<p>${message}</p><div class="row end">
      <button type="button" class="plain" data-no>Cancel</button>
      <button type="button" class="${danger ? 'danger' : ''}" data-yes>${yes}</button></div>`);
    $('[data-no]', d).onclick = () => d.close();
    $('[data-yes]', d).onclick = () => { answer = true; d.close(); };
    d.addEventListener('close', () => resolve(answer));
  });
}

/* Dates and money. Clock times always show in the time zone of the business. */
let zone;
export const setZone = (z) => { zone = z; };
const f = (d, opts) => new Intl.DateTimeFormat('en-US', opts).format(d);
const noon = (day) => new Date(day + 'T12:00:00Z');
export const clock = (t) => f(new Date(t), { timeZone: zone, hour: 'numeric', minute: '2-digit' });
export const stamp = (t) => f(new Date(t), { timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const dayName = (day) => f(noon(day), { timeZone: 'UTC', weekday: 'long', month: 'short', day: 'numeric' });
export const dayShort = (day) => f(noon(day), { timeZone: 'UTC', month: 'short', day: 'numeric' });
export const range = (a, b) => `${dayShort(a)} to ${dayShort(b)}`;
export const time12 = (t) => f(new Date(`2000-01-01T${t}:00Z`), { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
export const addDays = (day, n) => new Date(+noon(day) + n * 86_400_000).toISOString().slice(0, 10);
export const weekOf = (day) => addDays(day, -noon(day).getUTCDay());
export function toInput(t) {
  if (!t) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
export const dur = (min) => (min >= 60 ? `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`);
export const minsSince = (t) => Math.max(0, Math.floor((Date.now() - new Date(t)) / 60_000));
export const money = (c) => (c / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
export function toCents(v) {
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (String(v).trim() === '' || !Number.isFinite(n) || n < 0) throw new ApiError('Type a dollar amount, like 15 or 15.50.');
  return Math.round(n * 100);
}

/* Motion */
const still = matchMedia('(prefers-reduced-motion: reduce)');

// The clock from the logo. Pass hands to show a real time, or nothing to let it spin.
export function face(hands) {
  const turn = (deg) => hands && html`transform="rotate(${deg} 100 100)"`;
  return html`<svg class="face ${hands ? 'real' : ''}" viewBox="0 0 200 200" aria-hidden="true"><circle class="rim" cx="100" cy="100" r="92"/>
    <path class="ticks" d="M100 18v14M100 168v14M18 100h14M168 100h14"/>
    <g ${turn(hands?.h * 30 + hands?.m / 2)}><g class="hour"><path d="M100 104V58"/></g></g>
    <g ${turn(hands?.m * 6)}><g class="minute"><path d="M100 104V36"/></g></g>
    <g ${turn(hands?.s * 6)}><g class="sweep"><path d="M100 118V48M86 54 100 26 114 54Z"/></g></g>
    <circle class="pin" cx="100" cy="100" r="7"/></svg>`;
}
export function timeNow() {
  const [h, m] = toInput(new Date()).slice(11).split(':').map(Number);
  return { h: h % 12, m, s: new Date().getSeconds() };
}

// The big arrow that flies by when someone clocks in or out
export function burst(word) {
  if (still.matches) return;
  const el = document.createElement('div');
  el.className = 'burst';
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = html`<svg viewBox="0 0 600 240"><path d="M0 30 110 150H410V85L590 185 410 285V220H75L0 130Z" transform="translate(0 -35)"/></svg><b>${word}</b>`;
  document.body.append(el);
  setTimeout(() => el.remove(), 1200);
}

// Totals roll up to their number when a page opens
export function countUp(root) {
  if (still.matches) return;
  for (const el of root.querySelectorAll('[data-money], [data-mins]')) {
    const show = 'money' in el.dataset ? money : dur;
    const end = +(el.dataset.money ?? el.dataset.mins);
    if (!end) continue;
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / 600));
      el.textContent = show(Math.round(end * (1 - (1 - t) ** 3)));
      if (t < 1 && el.isConnected) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

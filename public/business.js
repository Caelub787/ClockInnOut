import {
  $, actions, addDays, api, ask, burst, clock, closeSheets, dayName, dayShort, dur, face, forms, html, minsSince,
  money, range, setZone, sheet, stamp, time12, timeNow, toast, toCents, toInput, weekOf,
} from './lib.js';
import { go, render, sync } from './app.js';
import { dismiss, get, pending, problems, savePunch, state, withPending } from './offline.js';

let b;            // the business on screen
let me;
const pick = {};  // which week, person or pay period is being looked at
let entries = []; // shifts on screen, so a tap can open one
let shifts = [];
let report;
const openPeople = new Set(); // whose shifts are folded out
let justPaid = null; // gets the stamp animation once

const base = () => `/b/${b.id}`;
const call = (method, path, body) => (method === 'GET' ? get(base() + path) : api(method, base() + path, body));
const done = async (message) => { closeSheets(); await render(); if (message) toast(message); };
const jobById = (id) => b.jobs.find((j) => j.id === +id);
const dot = (color) => html`<i class="dot c${color}"></i>`;
const JOB_PAY = { hourly: 'Hourly', per_day: 'Set amount per day', once: 'One time for the whole job' };
const TYPE = { ...JOB_PAY, shift: 'Set amount' };
const rateText = (type, c) => money(c) + { hourly: ' an hour', per_day: ' a day', once: ' one time' }[type];
const options = (list, chosen) => list.map(([v, label]) => html`<option value="${v}" ${String(v) === String(chosen) && html`selected`}>${label}</option>`);

// Left to right order of the pages, so moving between them slides the right way
const TABS = ['clock', 'schedule', 'pay', 'manage'];
const SAME = { changes: 'manage', hours: 'pay' }; // hours used to be its own page
const tabOf = (path) => SAME[path.split('/')[3]] ?? path.split('/')[3] ?? 'clock';
export function rank(path) {
  if (!path.startsWith('/b/')) return path === '/account' ? 0.5 : path === '/' ? 0 : -1;
  return 1 + TABS.indexOf(tabOf(path)) + (path.endsWith('/changes') ? 0.5 : 0);
}
export function markTab(nav, path) {
  if (!path.startsWith(`/b/${nav.dataset.biz}`)) return;
  const at = Math.max(0, TABS.indexOf(tabOf(path)));
  nav.querySelectorAll('a').forEach((a, i) => (i === at ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $('.mark', nav).className = `mark n${at}`;
}

const ICONS = [
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7v5l3.5 2',
  'M4 6h16v14H4ZM4 11h16M8 3v5M16 3v5', 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6M9 12h6',
  'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
];

export async function businessView(id, tab, user) {
  me = user;
  if (b?.id !== id) openPeople.clear();
  if (b?.id !== id) for (const k of Object.keys(pick)) delete pick[k];
  b = withPending(await get(`/b/${id}`));
  setZone(b.timezone);
  const labels = ['Clock', 'Schedule', 'Hours & Pay', b.is_owner ? 'Manage' : 'More'];
  const views = { clock: clockView, schedule: scheduleView, pay: payView, hours: payView, manage: manageView, changes: changesView };
  if (!views[tab] || (tab === 'changes' && !b.is_owner)) tab = 'clock';
  const body = await views[tab]();
  const at = TABS.indexOf(SAME[tab] ?? tab);
  return html`<header class="top"><a href="/" class="back">Home</a><h1>${b.name}</h1></header>
    <main>${signal()}${body}</main>
    <nav class="tabs" data-biz="${b.id}"><div>${TABS.map((key, i) => html`<a href="${base()}/${key}" ${i === at && html`aria-current="page"`}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[i]}"/></svg>${labels[i]}</a>`)}<i class="mark n${at}"></i></div></nav>`;
}

/* ---------- No signal ---------- */
const DID = { in: 'Clock in to', switch: 'Switch to', out: 'Clock out' };
const punchText = (p) => `${DID[p.action]}${p.job_id ? ` ${jobById(p.job_id)?.name ?? 'a job'}` : ''}, ${stamp(p.at)}`;
function signal() {
  const waiting = state.failed ? pending(b.id) : [];
  return html`${waiting.length ? html`<section class="note"><strong>No connection. Saved on this phone.</strong>
      <ul>${waiting.map((p) => html`<li>${punchText(p)}</li>`)}</ul>
      <p>These send on their own when you have signal and the app is open.</p></section>`
    : state.stale && html`<p class="note">No connection. This is what was saved last time. You can still clock in and out.</p>`}
    ${problems(b.id).map((p) => html`<section class="note bad"><strong>This did not go through</strong><p>${punchText(p)}</p><p>${p.reason}</p>
      <p>If the time is missing, add it on the Hours & Pay page.</p>
      <button class="plain" data-act="dismissProblem" data-key="${p.key}">Got it</button></section>`)}`;
}
actions.dismissProblem = ({ key }) => { dismiss(key); return render(undefined, true); };

/* ---------- Clock ---------- */
function clockView() {
  const jobs = b.jobs.filter((j) => !j.archived);
  const { open } = b;
  const on = open && jobById(open.job_id);
  const mins = open && minsSince(open.clock_in);
  const others = jobs.filter((j) => j.id !== open?.job_id);
  return html`
    ${b.outstanding?.length > 0 && html`<a class="notice" href="${base()}/pay" data-act="openPeriod" data-day="${b.outstanding[0].start}">
      <strong>Pay is ready for ${range(b.outstanding[0].start, b.outstanding[0].end)}</strong>
      <span>${b.outstanding[0].owed_cents >= 0 ? `You owe ${money(b.outstanding[0].owed_cents)}.` : 'Someone was paid too much.'} Tap to see who gets what.</span></a>`}
    ${open ? html`<section class="punch on">${face(timeNow())}
        <p class="now">${dot(on.color)}${on.name}</p>
        <strong class="big" id="timer" data-since="${open.clock_in}">${dur(mins)}</strong>
        <p>Clocked in at ${clock(open.clock_in)}</p>
        <button class="out" data-act="punch" data-do="out">Clock out</button>
        ${open.pending && state.failed ? html`<p>You can fix the time once this sends.</p>`
          : html`<button class="ghost" data-act="editEntry" data-id="open" ${open.pending && html`disabled`}>Fix the time or add a note</button>`}
      </section>
      ${mins > 720 && html`<p class="note">You have been clocked in for ${dur(mins)}. If you forgot to clock out, tap "Fix the time" and put in when you stopped.</p>`}`
    : html`<section class="punch">${face(timeNow())}<strong class="big">Clocked out</strong>
        <p>${jobs.length ? 'Tap a job to clock in' : b.is_owner ? 'Add a job first, then you can clock in' : 'There are no jobs yet. The owner needs to add one.'}</p>
        ${!jobs.length && b.is_owner && html`<button data-act="editJob">Add a job</button>`}</section>`}
    ${others.length > 0 && html`<section class="menu"><h2>${open ? 'Switch to another job' : 'Jobs'}</h2>
      <ul>${others.map((j) => html`<li><button class="item" data-act="punch" data-do="${open ? 'switch' : 'in'}" data-id="${j.id}">
        ${dot(j.color)}<span class="grow"><strong>${j.name}</strong><small><b>${rateText(j.pay_type, j.rate_cents)}</b>${j.notes && `. ${j.notes}`}</small></span>
        <span class="do">${open ? 'Switch' : 'Clock in'}</span></button></li>`)}</ul></section>`}
    ${b.working.length > 0 && html`<h2>Working right now</h2><ul class="list">${b.working.map((w) => html`<li><button class="item" data-act="editEntry" data-id="${w.id}" data-from="working">
        ${dot(w.color)}<span class="grow"><strong>${w.name}</strong><small>${w.job_name} since ${clock(w.clock_in)}</small></span>
        <span class="num">${dur(minsSince(w.clock_in))}</span><span class="do">Edit</span></button></li>`)}</ul>`}`;
}
setInterval(() => {
  const t = $('#timer');
  if (t) t.textContent = dur(minsSince(t.dataset.since));
}, 5000);

actions.punch = async (d) => {
  // Saved on the phone first, so it counts from this second even if the signal is bad
  savePunch({ biz: b.id, action: d.do, ...(d.id && { job_id: +d.id }) });
  navigator.vibrate?.(40);
  burst({ in: 'In!', switch: 'Switch!', out: 'Out!' }[d.do]);
  const message = d.do === 'in' ? `Clocked in to ${jobById(d.id).name}.`
    : d.do === 'switch' ? `Switched to ${jobById(d.id).name}.`
      : 'Clocked out.';
  await render(undefined, true);
  toast(message);
  sync();
};

/* ---------- Shifts ---------- */
const stepper = (kind, label, prev, next) => html`<div class="stepper">
  <button class="plain" data-act="step" data-kind="${kind}" data-dir="-1" data-to="${prev}" aria-label="Go back">&larr;</button><strong>${label}</strong>
  <button class="plain" data-act="step" data-kind="${kind}" data-dir="1" data-to="${next}" aria-label="Go forward">&rarr;</button></div>`;
actions.step = ({ kind, to, dir }) => { pick[kind] = to; return render(+(dir ?? 0)); };

const shiftRow = (e, showName) => html`<li><button class="item" data-act="editEntry" data-id="${e.id}">
  ${dot(e.color)}<span class="grow"><strong>${showName && `${e.user_name}, `}${e.job_name}</strong>
    <small>${clock(e.clock_in)} to ${e.clock_out ? clock(e.clock_out) : 'now'}${e.note && `. ${e.note}`}</small>
    ${(e.edited || e.paid_at || e.pay_type === 'shift') && html`<span>${e.pay_type === 'shift' && html`<span class="tag">Set pay</span>`} ${e.edited && html`<span class="tag">Edited</span>`} ${e.paid_at && html`<span class="tag on">${e.paid_cents < e.pay_cents ? `Paid ${money(e.paid_cents)} of ${money(e.pay_cents)}` : 'Paid'}</span>`}</span>`}</span>
  <span class="num">${e.clock_out ? dur(e.minutes) : html`<span class="tag on">Working</span>`}
    ${e.clock_out && html`<small>${e.pay_cents === 0 && e.rate_cents > 0 && e.pay_type !== 'hourly' ? 'Already counted' : money(e.pay_cents)}</small>`}</span>
  <span class="do">${e.paid_at && !b.is_owner ? 'View' : 'Edit'}</span></button></li>`;

const activeJobs = (extra) => b.jobs.filter((j) => !j.archived || j.id === extra).map((j) => [j.id, j.name]);
const people = (extra) => b.members.filter((m) => m.active || m.id === extra).map((m) => [m.id, m.name]);

actions.addEntry = ({ who }) => {
  if (!activeJobs().length) return toast('There are no jobs yet.');
  // Start in the pay period being looked at
  const day = report?.ended ? report.period.start : b.today;
  sheet('Add a missed shift', html`<form data-form="addEntry">
    ${b.is_owner && html`<label>Person<select name="user_id">${options(people(+who), who || me.id)}</select></label>`}
    <label>Job<select name="job_id">${options(activeJobs())}</select></label>
    <label>Clock in<input type="datetime-local" name="clock_in" value="${day}T09:00" required></label>
    <label>Clock out<input type="datetime-local" name="clock_out" value="${day}T10:00" required></label>
    ${b.is_owner && html`<label>Pay<select name="pay" data-change="addPay">${options([['', 'Normal pay for this job'], ['shift', TYPE.shift]])}</select></label>
      <label data-set hidden>Total pay ($)<input name="rate" inputmode="decimal" autocomplete="off" placeholder="50.00"></label>`}
    <label>Note<input name="note" maxlength="500" placeholder="Optional"></label>
    <div class="row actions"><button>Add shift</button></div></form>`);
};
forms.addEntry = async (d) => {
  await call('POST', '/entries', {
    ...(d.user_id && { user_id: +d.user_id }), job_id: +d.job_id, clock_in: d.clock_in, clock_out: d.clock_out, note: d.note,
    ...(d.pay && { pay_type: d.pay, rate_cents: toCents(d.rate) }),
  });
  await done('Shift added.');
};

const RATE_LABEL = { hourly: 'Per hour ($)', per_day: 'Per day ($)', once: 'One time ($)', shift: 'Total pay ($)' };
// Swapping to a set amount starts from what the shift earns now, so an hourly rate never turns into the total by mistake
actions.shiftPay = (type, el) => {
  const { was, rate, earned } = el.dataset;
  const amount = type === was ? rate : type === 'shift' ? earned : '';
  const input = $('[name=rate]', el.form);
  input.value = amount ? (amount / 100).toFixed(2) : '';
  $('[data-rate-label]', el.form).textContent = RATE_LABEL[type];
  if (!amount) input.focus();
};
actions.addPay = (type, el) => {
  const box = $('[data-set]', el.form);
  const input = $('input', box);
  box.hidden = !type;
  input.required = !!type;
  if (type) input.focus();
};

const VERB = {
  in: 'clocked in', out: 'clocked out', discarded: 'tapped a job for under a minute', added: 'added a shift',
  edited: 'edited a shift', deleted: 'deleted a shift', paid: 'recorded a payment', unpaid: 'undid a payment', rates: 'updated pay on past shifts',
};
const FIELD = { job: 'Job', clock_in: 'Clock in', clock_out: 'Clock out', pay_type: 'Pay type', rate_cents: 'Pay', note: 'Note' };
const show = (key, v) => (v == null || v === '' ? 'empty' : key.startsWith('clock') ? stamp(v) : key === 'rate_cents' ? money(v) : key === 'pay_type' ? TYPE[v] : v);
function changeRow(c, withJob) {
  const d = c.details;
  const other = c.user_id && c.user_id !== c.actor_id && ` for ${c.user_name}`;
  return html`<li class="change"><p><strong>${c.actor_name}</strong> ${VERB[c.action] ?? c.action}${other}${withJob && d.job && html`, ${d.job}`}${['paid', 'unpaid'].includes(c.action) && html`, ${d.amount != null && `${money(d.amount)} for `}${d.start ? range(d.start, d.end) : d.day ? dayName(d.day) : 'everything owed'}${d.left && ` (${money(d.left)} left)`}`}${c.action === 'rates' && html` (${d.count})`}</p>
    ${d.after && html`<ul>${Object.keys(d.after).map((k) => html`<li>${FIELD[k]}: <s>${show(k, d.before[k])}</s> changed to <b>${show(k, d.after[k])}</b></li>`)}</ul>`}
    ${d.clock_in && html`<ul><li>${stamp(d.clock_in)} to ${d.clock_out ? stamp(d.clock_out) : 'still open'}</li>${d.paid && html`<li>${money(d.paid)} was already paid</li>`}${d.pay_type && html`<li>${TYPE[d.pay_type]}: ${money(d.rate_cents)}</li>`}</ul>`}
    <small>${d.at ? `${stamp(d.at)}. No signal, so it was sent ${stamp(c.created_at)}` : stamp(c.created_at)}</small></li>`;
}

actions.editEntry = async ({ id, from }) => {
  const live = from === 'working' && b.working.find((x) => x.id === +id);
  const e = id === 'open' ? { ...b.open, user_id: me.id } : live ? { ...live, user_name: live.name } : entries.find((x) => x.id === +id);
  const locked = e.paid_at && !b.is_owner;
  const history = await call('GET', `/entries/${e.id}/changes`);
  sheet(locked ? 'Shift' : 'Edit shift', html`${e.user_name && b.is_owner && html`<p class="muted">${e.user_name}</p>`}
    ${e.paid_at && html`<p class="note">${locked ? 'This shift has a payment on it. Ask the owner if something needs to change.'
      : 'This shift has a payment on it. If you change it, the difference will show up in what you owe.'}</p>`}
    <form data-form="editEntry" data-id="${e.id}"><fieldset ${locked && html`disabled`}>
      <label>Job<select name="job_id">${options(activeJobs(e.job_id), e.job_id)}</select></label>
      <label>Clock in<input type="datetime-local" name="clock_in" value="${toInput(e.clock_in)}" required></label>
      <label>Clock out<input type="datetime-local" name="clock_out" value="${toInput(e.clock_out)}" ${e.clock_out && html`required`}>
        ${!e.clock_out && html`<small>Leave empty to stay clocked in</small>`}</label>
      <label>Note<input name="note" value="${e.note}" maxlength="500" placeholder="Optional"></label>
      ${b.is_owner && e.pay_type && html`<div class="pair"><label>Pay<select name="pay_type" data-change="shiftPay" data-was="${e.pay_type}" data-rate="${e.rate_cents}" data-earned="${e.pay_cents || ''}">
          ${options([...new Set([e.pay_type, 'hourly', 'shift'])].map((t) => [t, TYPE[t]]), e.pay_type)}</select></label>
        <label><span data-rate-label>${RATE_LABEL[e.pay_type]}</span><input name="rate" inputmode="decimal" value="${(e.rate_cents / 100).toFixed(2)}" required></label></div>`}
      ${!e.clock_out && e.user_id !== me.id && html`<button type="button" class="plain" data-act="clockOutNow" data-id="${e.id}">Clock ${e.user_name} out now</button>`}
      ${!locked && html`<div class="row actions"><button>Save</button>
        <button type="button" class="plain red" data-act="deleteEntry" data-id="${e.id}" data-paid="${e.paid_at ? e.paid_cents : ''}" data-who="${e.user_id === me.id ? '' : e.user_name}">Delete</button></div>`}
    </fieldset></form>
    ${b.is_owner && e.clock_out && e.user_id !== me.id && shiftPayment(e)}
    <h3>History</h3><ul class="changes">${history.map((c) => changeRow(c))}</ul>`);
};
forms.editEntry = async (d, form) => {
  // Only send what was really changed, so the history stays honest
  const body = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    const start = el.tagName === 'SELECT' ? [...el.options].find((o) => o.defaultSelected)?.value : el.defaultValue;
    if (el.value === start) continue;
    if (el.name === 'rate') body.rate_cents = toCents(el.value);
    else if (el.name === 'job_id') body.job_id = +el.value;
    else if (el.name === 'clock_out' && !el.value) continue;
    else body[el.name] = el.value;
  }
  if (Object.keys(body).length) await call('PATCH', `/entries/${form.dataset.id}`, body);
  await done(Object.keys(body).length ? 'Saved.' : '');
};
const shiftPayment = (e) => {
  const left = e.pay_cents - e.paid_cents;
  return (left > 0 || e.paid_cents > 0) && html`<section class="payment"><h3>Payment</h3>
    ${e.paid_cents > 0 ? paidSoFar(e.paid_cents, left) : html`<p>${money(left)} owed for this shift</p>`}
    <div class="row">${left > 0 && html`<button type="button" class="plain" data-act="payShift" data-id="${e.id}">Pay ${money(left)}</button>`}
      ${e.paid_cents > 0 && html`<button type="button" class="link" data-act="undoShift" data-id="${e.id}">Undo payment</button>`}</div></section>`;
};
actions.clockOutNow = async ({ id }) => {
  await call('PATCH', `/entries/${id}`, { clock_out: toInput(new Date()) });
  await done('Clocked out.');
};
actions.deleteEntry = async ({ id, paid, who }) => {
  if (!await ask(who ? `Delete this shift for ${who}?` : 'Delete this shift?',
    `${paid ? `You already paid ${money(+paid)} for this shift. Deleting it takes that payment off too. ` : ''}The hours will be taken off. ${b.is_owner ? 'It stays in the history.' : 'The owner can still see that it was deleted.'}`,
    'Delete', true)) return;
  await call('DELETE', `/entries/${id}`);
  await done('Shift deleted.');
};

/* ---------- Schedule ---------- */
async function scheduleView() {
  const week = pick.sched ?? weekOf(b.today);
  ({ shifts } = await call('GET', `/schedule?week=${week}`));
  return html`${stepper('sched', range(week, addDays(week, 6)), addDays(week, -7), addDays(week, 7))}
    <div class="week">${Array.from({ length: 7 }, (_, i) => addDays(week, i)).map((day) => {
      const list = shifts.filter((s) => s.day === day);
      return html`<section class="${day === b.today ? 'today' : ''}"><div class="dayhead"><h2>${dayName(day)}${day === b.today && html` <span class="tag on">Today</span>`}</h2>
          ${b.is_owner ? html`<button class="link" data-act="editShift" data-day="${day}" aria-label="Add to ${dayName(day)}">Add</button>` : !list.length && html`<span class="muted">Nobody</span>`}</div>
        ${list.length > 0 && html`<ul class="list">${list.map((s) => {
          const inside = html`${dot(s.color)}<span class="grow"><strong>${s.user_name}</strong>
            <small>${s.job_name}, ${time12(s.start_time)} to ${time12(s.end_time)}${s.note && `. ${s.note}`}</small></span>`;
          return html`<li>${b.is_owner ? html`<button class="item" data-act="editShift" data-id="${s.id}">${inside}</button>` : html`<div class="item ${s.user_id === me.id ? 'mine' : ''}">${inside}</div>`}</li>`;
        })}</ul>`}</section>`;
    })}</div>
    ${b.is_owner && html`<button class="plain" data-act="copyWeek" data-week="${week}">Copy last week into this week</button>`}`;
}
actions.editShift = ({ id, day }) => {
  if (!activeJobs().length) return toast('Add a job on the Manage page first.');
  const s = shifts.find((x) => x.id === +id) ?? { day, start_time: '09:00', end_time: '12:00', note: '' };
  sheet(s.id ? 'Edit scheduled shift' : 'Add to the schedule', html`<form data-form="shift" data-id="${s.id ?? ''}">
    <label>Person<select name="user_id">${options(people(s.user_id), s.user_id ?? me.id)}</select></label>
    <label>Job<select name="job_id">${options(activeJobs(s.job_id), s.job_id)}</select></label>
    <label>Day<input type="date" name="day" value="${s.day}" required></label>
    <div class="pair"><label>Start<input type="time" name="start_time" value="${s.start_time}" required></label>
      <label>End<input type="time" name="end_time" value="${s.end_time}" required></label></div>
    <label>Note<input name="note" value="${s.note}" maxlength="200" placeholder="Optional"></label>
    <div class="row actions"><button>Save</button>${s.id && html`<button type="button" class="plain red" data-act="deleteShift" data-id="${s.id}">Delete</button>`}</div></form>`);
};
forms.shift = async (d, form) => {
  const { id } = form.dataset;
  await call(id ? 'PATCH' : 'POST', '/shifts' + (id ? `/${id}` : ''), { ...d, user_id: +d.user_id, job_id: +d.job_id });
  await done('Schedule saved.');
};
actions.deleteShift = async ({ id }) => { await call('DELETE', `/shifts/${id}`); await done('Taken off the schedule.'); };
actions.copyWeek = async ({ week }) => {
  const { copied } = await call('POST', '/schedule/copy', { week });
  await done(copied ? `Copied ${copied} ${copied === 1 ? 'shift' : 'shifts'}.` : 'There was nothing new to copy from last week.');
};

/* ---------- Pay ---------- */
actions.openPeriod = ({ day }) => { pick.pay = day; };

const jobLines = (jobs) => html`<table><tbody>${jobs.map((j) => html`<tr><td>${dot(j.color)}${j.name}</td><td>${dur(j.minutes)}</td><td>${money(j.pay_cents)}</td></tr>`)}</tbody></table>`;

async function payView() {
  report = await call('GET', '/pay' + (pick.pay ? `?date=${pick.pay}` : ''));
  const { period, people, jobs, own, totals: t, ended } = report;
  entries = report.entries;
  const others = (b.outstanding ?? []).filter((p) => p.start !== period.start);
  const top = html`${stepper('pay', range(period.start, period.end), report.prev, report.next)}
    <p class="muted center">${ended ? 'This pay period is over' : `This pay period ends ${dayShort(period.end)}`}</p>`;
  if (!b.is_owner) return html`${top}
    <dl class="stats"><div><dt>Hours</dt><dd data-mins="${t.minutes}">${dur(t.minutes)}</dd></div><div><dt>Earned</dt><dd data-money="${t.pay_cents}">${money(t.pay_cents)}</dd></div><div><dt>Still owed to you</dt><dd data-money="${t.owed_cents}">${money(t.owed_cents)}</dd></div></dl>
    ${report.balances?.[0] && report.balances[0].owed_cents !== t.owed_cents && html`<p class="note">Counting every pay period, you are owed ${money(report.balances[0].owed_cents)}.</p>`}
    ${people[0] ? html`<h2>By job</h2><section class="receipt">${jobLines(people[0].jobs)}</section>
` : html`<p class="empty">No finished shifts in this pay period yet.</p>`}
    ${entries.length > 0 && html`<h2>Shifts</h2>${byDay(entries)}`}
    <button class="plain" data-act="addEntry">Add a missed shift</button>`;

  return html`${top}
    ${others.length > 0 && html`<details class="older"><summary>You owe ${money((report.balances ?? []).reduce((n, p) => n + p.owed_cents, 0))} counting every pay period</summary>
      <ul class="list">${(report.balances ?? []).map((p) => html`<li class="item"><span class="grow"><strong>${p.name}</strong><small>${p.owed_cents < 0 ? 'Paid too much' : 'Owed'} ${money(Math.abs(p.owed_cents))}</small></span>
        ${p.owed_cents > 0 && html`<button class="plain" data-act="payBalance" data-id="${p.user_id}">Pay</button>`}</li>`)}</ul>
      <h3>Other pay periods</h3><ul class="list">${others.map((p) => html`<li><button class="item" data-act="step" data-kind="pay" data-to="${p.start}">
      <span class="grow">${range(p.start, p.end)}</span><span class="num">${money(p.owed_cents)}</span></button></li>`)}</ul></details>`}
    <dl class="stats"><div><dt>${ended ? 'You owe' : 'You owe so far'}</dt><dd data-money="${t.owed_cents}">${money(t.owed_cents)}</dd></div>
      <div><dt>Total pay</dt><dd data-money="${t.pay_cents}">${money(t.pay_cents)}</dd></div><div><dt>Hours</dt><dd data-mins="${t.minutes}">${dur(t.minutes)}</dd></div></dl>
    ${entries.some((e) => !e.clock_out) && html`<h2>Still clocked in</h2><p class="muted">Not counted until they clock out.</p>
      <ul class="list">${entries.filter((e) => !e.clock_out).map((e) => shiftRow(e, true))}</ul>`}
    ${people.length ? html`<h2>Who gets paid</h2>
      ${people.map((p) => html`<section class="receipt"><div class="cardtop"><strong class="grow">${p.name}</strong><strong class="num">${money(p.pay_cents)}</strong></div>
        ${jobLines(p.jobs)}
        ${personShifts(p.user_id)}
        ${p.owed_cents > 0 && html`${p.paid_cents > 0 && paidSoFar(p.paid_cents, p.owed_cents)}
          <button data-act="payPerson" data-id="${p.user_id}">Pay ${money(p.owed_cents)}</button>`}
        ${p.owed_cents < 0 && html`<p class="note">Hours changed after you paid. ${p.name} got ${money(-p.owed_cents)} too much.</p>
          <button class="plain" data-act="markPaid" data-id="${p.user_id}">Mark as settled</button>`}
        ${p.owed_cents === 0 && p.pay_cents > 0 && html`<p class="stamp ${justPaid === p.user_id ? 'fresh' : ''}">Paid</p>`}
        ${p.paid_cents > 0 && html`<button class="link" data-act="undoPaid" data-id="${p.user_id}">Undo payments</button>`}</section>`)}
      ${people.length > 1 && html`<h2>Total for each job</h2><section class="receipt">${jobLines(jobs)}</section>`}`
    : html`<p class="empty">Nobody has worked in this pay period yet.</p>`}
    ${own && html`<h2>Your own work</h2><section class="receipt">${jobLines(own.jobs)}${personShifts(own.user_id)}<p class="muted">Not counted in what you owe.</p></section>`}
    <button class="plain" data-act="addEntry">Add a missed shift</button>
    ${entries.length > 0 && html`<a class="button plain" download href="/api${base()}/pay.csv?date=${period.start}">Download spreadsheet</a>`}`;
}
const byDay = (list) => html`<ul class="list">${list.map((e, i) => html`${e.day !== list[i - 1]?.day && html`<li class="daylabel">${dayName(e.day)}</li>`}${shiftRow(e)}`)}</ul>`;
// One person's shifts right on their receipt, so the owner can fix them while checking pay
function personShifts(uid) {
  const list = entries.filter((e) => e.user_id === uid && e.clock_out);
  const open = openPeople.has(uid);
  return html`<button class="plain fold" data-act="foldShifts" data-id="${uid}" aria-expanded="${String(open)}">
      <span>${open ? 'Hide shifts' : `Edit shifts (${list.length})`}</span></button>
    <div class="folded" ${!open && html`hidden`}>${byDay(list)}
      <button class="link" data-act="addEntry" data-who="${uid}">Add a missed shift</button></div>`;
}
actions.foldShifts = ({ id }, el) => {
  const open = !openPeople.has(+id);
  if (open) openPeople.add(+id); else openPeople.delete(+id);
  el.setAttribute('aria-expanded', open);
  $('span', el).textContent = open ? 'Hide shifts' : `Edit shifts (${el.nextElementSibling.querySelectorAll('.item').length})`;
  el.nextElementSibling.hidden = !open;
};

const paidSoFar = (paid, left) => html`<div class="sofar"><progress value="${paid}" max="${paid + Math.max(0, left)}"></progress>
  <p>Paid ${money(paid)} so far${left > 0 && `, ${money(left)} left`}</p></div>`;

// Asks how much, then saves it. `what` says which shifts the money goes toward.
function paySheet(title, note, owed, what) {
  const d = sheet(title, html`<form data-form="payment">
    <p>${money(owed)} owed. ${note}</p>
    <label>Amount paid ($)<input name="amount" inputmode="decimal" autocomplete="off" value="${(owed / 100).toFixed(2)}" required></label>
    <p class="muted" aria-live="polite" data-left>Paid them less? Change the amount and the rest stays owed.</p>
    <div class="row actions"><button>Save payment</button></div></form>`);
  payment = { ...what, paid: true, owed_cents: owed };
  $('[name=amount]', d).addEventListener('input', (e) => {
    let left;
    try { left = owed - toCents(e.target.value); } catch { left = null; }
    $('[data-left]', d).textContent = left === null ? 'Type a dollar amount.' : left < 0 ? 'That is more than you owe.' : left ? `${money(left)} will still be owed.` : 'That pays all of it.';
  });
}
let payment;
forms.payment = async (d) => {
  const amount = toCents(d.amount);
  await call('POST', '/pay/mark', { ...payment, amount_cents: amount });
  if (amount === payment.owed_cents) justPaid = payment.user_id;
  await done(amount < payment.owed_cents ? `Saved. ${money(payment.owed_cents - amount)} still owed.` : 'Paid in full.');
  justPaid = null;
};
actions.payPerson = ({ id }) => {
  const p = person(id);
  paySheet(`Pay ${p.name}`, 'It goes to the oldest shifts in this pay period first.', p.owed_cents, { user_id: p.user_id, ...report.period });
};
actions.payBalance = ({ id }) => {
  const p = report.balances.find((x) => x.user_id === +id);
  paySheet(`Pay ${p.name}`, 'This counts every pay period. It goes to the oldest shifts first.', p.owed_cents, { user_id: p.user_id });
};
actions.payShift = ({ id }) => {
  const e = entries.find((x) => x.id === +id);
  paySheet(`Pay ${e.user_name}`, `This is only for ${e.job_name} on ${dayName(e.day)}.`, e.pay_cents - e.paid_cents, { user_id: e.user_id, entry_id: e.id });
};
actions.undoShift = async ({ id }) => {
  const e = entries.find((x) => x.id === +id);
  if (!await ask('Undo payment?', `This takes off the ${money(e.paid_cents)} paid for this shift.`, 'Undo payment')) return;
  await call('POST', '/pay/mark', { user_id: e.user_id, entry_id: e.id, paid: false });
  await done('Payment undone.');
};

const mark = (p, paid) => call('POST', '/pay/mark', {
  user_id: p.user_id, start: report.period.start, end: report.period.end, paid, owed_cents: p.owed_cents,
});
const person = (id) => report.people.find((p) => p.user_id === +id);
actions.markPaid = async ({ id }) => {
  await mark(person(id), true);
  await done('Settled.');
};
actions.undoPaid = async ({ id }) => {
  const p = person(id);
  if (!await ask('Undo payments?', `This takes off all ${money(p.paid_cents)} paid to ${p.name} in this pay period.`, 'Undo payments')) return;
  await mark(p, false);
  await done('Payment undone.');
};

/* ---------- Manage ---------- */
const inviteLink = () => `${location.origin}/join/${b.invite_code}`;

function manageView() {
  if (!b.is_owner) return html`<h2>People</h2>${peopleList()}
    <h2>Leave</h2><p class="muted">Your past hours stay saved for the owner.</p>
    <button class="plain red" data-act="removeMember" data-id="${me.id}">Leave ${b.name}</button>`;
  const steps = b.jobs.length === 0;
  return html`
    ${steps && html`<p class="note">Your business is set up. Add the jobs people can work, then send the invite.</p>`}
    <h2>Jobs</h2>
    ${b.jobs.length > 0 && html`<ul class="list">${b.jobs.map((j) => html`<li><button class="item ${j.archived ? 'faded' : ''}" data-act="editJob" data-id="${j.id}">${dot(j.color)}
      <span class="grow"><strong>${j.name}</strong><small>${rateText(j.pay_type, j.rate_cents)}${Object.keys(j.rates).length > 0 && '. Some people have their own rate'}</small></span>
      ${j.archived ? html`<span class="tag">Hidden</span>` : html`<span class="do">Edit</span>`}</button></li>`)}</ul>`}
    <button data-act="editJob">Add a job</button>
    <h2>Invite people</h2>
    <section class="card"><p>Send this link. They make an account and they are in.</p>
      <p class="code">${b.invite_code}</p>
      <div class="row"><button data-act="shareInvite">Send invite link</button><button class="plain" data-act="newInvite">Make a new code</button></div></section>
    <h2>People</h2>${peopleList()}
    <h2>History</h2>
    <a class="button plain" href="${base()}/changes">See every clock in, clock out and edit</a>
    <details><summary>Settings</summary>
    <form class="card" data-form="settings">
      <label>Business name<input name="name" value="${b.name}" maxlength="60" required></label>
      ${periodFields(b)}
      <label>Time zone<select name="timezone">${options([...new Set([b.timezone, ...Intl.supportedValuesOf('timeZone')])].map((z) => [z, z.replaceAll('_', ' ')]), b.timezone)}</select></label>
      <button>Save settings</button></form>
    <button class="plain red" data-act="deleteBusiness">Delete this business</button></details>`;
}
const peopleList = () => html`<ul class="list">${b.members.map((m) => html`<li class="item ${m.active ? '' : 'faded'}">
  <span class="grow"><strong>${m.name}</strong>${m.email && html`<small>${m.email}</small>`}</span>
  ${m.id === b.owner_id ? html`<span class="tag">Owner</span>` : !m.active ? html`<span class="tag">Left</span>`
    : b.is_owner && html`<button class="link red" data-act="removeMember" data-id="${m.id}">Remove</button>`}</li>`)}</ul>`;

actions.shareInvite = async () => {
  const url = inviteLink();
  if (navigator.share) {
    try { await navigator.share({ title: b.name, text: `Join ${b.name} on Clock In N Out`, url }); } catch { /* they closed the share menu */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Invite link copied.');
  } catch {
    sheet('Invite link', html`<p class="code small">${url}</p>`);
  }
};
actions.newInvite = async () => {
  if (!await ask('Make a new code?', 'The old invite link will stop working. People already in stay in.', 'Make new code')) return;
  await call('POST', '/invite', {});
  await done('New code made.');
};
actions.removeMember = async ({ id }) => {
  const self = +id === me.id;
  const m = b.members.find((x) => x.id === +id);
  if (!await ask(self ? `Leave ${b.name}?` : `Remove ${m.name}?`,
    self ? 'You will need a new invite to get back in.' : 'They can not clock in anymore. Their past hours stay, and the invite code will change.',
    self ? 'Leave' : 'Remove', true)) return;
  await call('DELETE', `/members/${id}`);
  if (self) return go('/');
  await done(`${m.name} was removed.`);
};

actions.editJob = ({ id }) => {
  const j = jobById(id) ?? { name: '', pay_type: 'hourly', color: b.jobs.length % 8, notes: '', rates: {} };
  const staff = b.members.filter((m) => m.active);
  sheet(j.id ? 'Edit job' : 'Add a job', html`<form data-form="job" data-id="${j.id ?? ''}">
    <label>Job name<input name="name" value="${j.name}" maxlength="60" placeholder="Mowing for the Smiths" required></label>
    <label>How it pays<select name="pay_type">${options(Object.entries(JOB_PAY), j.pay_type)}</select>
      <small>Per day pays once for each day someone works it. One time pays each person once, no matter how many days it takes.</small></label>
    <label>Amount ($)<input name="rate" inputmode="decimal" value="${j.id ? (j.rate_cents / 100).toFixed(2) : ''}" placeholder="15.00" required></label>
    <fieldset class="colors"><legend>Color</legend>${Array.from({ length: 8 }, (_, i) => html`<label class="c${i}"><input type="radio" name="color" value="${i}" aria-label="Color ${i + 1}" ${i === j.color && html`checked`}></label>`)}</fieldset>
    <label>Notes<input name="notes" value="${j.notes}" maxlength="500" placeholder="Address, gate code, what to bring"><small>Everyone in the business can see this</small></label>
    <details ${Object.keys(j.rates).length > 0 && html`open`}><summary>Pay someone a different amount</summary>
      ${staff.map((m) => html`<label>${m.name} ($)<input name="rate_${m.id}" inputmode="decimal" placeholder="Same as above" value="${j.rates[m.id] == null ? '' : (j.rates[m.id] / 100).toFixed(2)}"></label>`)}</details>
    ${j.id && html`<label class="check"><input type="checkbox" name="apply_unpaid">Also use this pay for shifts I have not paid yet</label>
      <label class="check"><input type="checkbox" name="archived" ${j.archived && html`checked`}>Hide this job so nobody can clock in to it</label>`}
    <div class="row actions"><button>${j.id ? 'Save job' : 'Add job'}</button></div></form>`);
};
forms.job = async (d, form) => {
  const { id } = form.dataset;
  // Keep rates for people who left, since they are not on the form
  const rates = { ...(jobById(id)?.rates ?? {}) };
  for (const [k, v] of Object.entries(d)) if (k.startsWith('rate_')) rates[k.slice(5)] = v.trim() ? toCents(v) : null;
  await call(id ? 'PATCH' : 'POST', '/jobs' + (id ? `/${id}` : ''), {
    name: d.name, pay_type: d.pay_type, rate_cents: toCents(d.rate), color: +d.color, notes: d.notes, rates,
    archived: !!d.archived, apply_unpaid: !!d.apply_unpaid,
  });
  await done(id ? 'Job saved.' : 'Job added.');
};

/* Pay period picker, used when creating a business and in settings */
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function periodFields(v) {
  const is = (k) => v.pay_period === k;
  return html`<label>Pay period<select name="pay_period" data-change="periodType">${options([
      ['weekly', 'Every week'], ['biweekly', 'Every 2 weeks'], ['semimonthly', 'Twice a month (1st and 16th)'], ['monthly', 'Once a month']], v.pay_period)}</select></label>
    <label data-for="weekly" ${!is('weekly') && html`hidden`}>Starts on<select name="week_day">${options(DAYS.map((d, i) => [i, d]), is('weekly') ? v.period_day : 0)}</select></label>
    <label data-for="monthly" ${!is('monthly') && html`hidden`}>Starts on day<select name="month_day">${options(Array.from({ length: 28 }, (_, i) => [i + 1, i + 1]), is('monthly') ? v.period_day : 1)}</select>
      <small>The pay for last month is ready on this day of each month</small></label>
    <label data-for="biweekly" ${!is('biweekly') && html`hidden`}>First day of any pay period<input type="date" name="period_anchor" value="${is('biweekly') ? v.period_anchor : new Date().toLocaleDateString('en-CA')}"></label>`;
}
actions.periodType = (value, el) => el.form.querySelectorAll('[data-for]').forEach((x) => { x.hidden = x.dataset.for !== value; });
export const readPeriod = (d) => ({
  pay_period: d.pay_period, period_day: +(d.pay_period === 'weekly' ? d.week_day : d.month_day), period_anchor: d.period_anchor,
});
forms.settings = async (d) => {
  await call('PATCH', '', { name: d.name, timezone: d.timezone, ...readPeriod(d) });
  delete pick.pay;
  await done('Settings saved.');
};
actions.deleteBusiness = () => sheet('Delete this business?', html`<form data-form="deleteBusiness">
  <p>This erases every job, shift and payment for everyone. It can not be undone.</p>
  <label>Type ${b.name} to delete it<input name="name" autocomplete="off" required></label>
  <button class="danger">Delete forever</button></form>`);
forms.deleteBusiness = async (d) => { await call('DELETE', '', { name: d.name.trim() }); closeSheets(); await go('/'); toast('Business deleted.'); };

/* ---------- History ---------- */
const changesUrl = (before) => `/changes?edits=${pick.edits ? 1 : 0}${before ? `&before=${before}` : ''}`;
async function changesView() {
  const list = await call('GET', changesUrl());
  return html`<h2>History</h2>
    <label class="check"><input type="checkbox" data-change="onlyEdits" ${pick.edits && html`checked`}>Hide normal clock ins and clock outs</label>
    ${list.length ? html`<ul class="changes card" id="changes">${list.map((c) => changeRow(c, true))}</ul>` : html`<p class="empty">Nothing here yet.</p>`}
    ${list.length === 50 && html`<button class="plain" data-act="moreChanges" data-before="${list.at(-1).id}">Show older</button>`}`;
}
actions.onlyEdits = (_, el) => { pick.edits = el.checked; return render(); };
actions.moreChanges = async ({ before }, el) => {
  const list = await call('GET', changesUrl(before));
  $('#changes').insertAdjacentHTML('beforeend', list.map((c) => changeRow(c, true)).join(''));
  if (list.length < 50) el.remove();
  else el.dataset.before = list.at(-1).id;
};

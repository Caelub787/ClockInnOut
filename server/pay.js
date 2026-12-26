import { rows, row } from './db.js';
import { addDays, periodFor } from './periods.js';

export const today = async (db, biz) =>
  (await row(db, 'select (now() at time zone $1)::date as d', [biz.timezone])).d;

/*
 * Every shift with what it earned. This is the only place pay is worked out.
 *   hourly:  time x rate
 *   per_day: the first shift of that day for the job carries the pay
 *   shift:   a set amount the owner typed in for that one shift
 *   once:    the first shift ever for the job carries the pay
 * A shift that was already paid out keeps carrying the pay even if an earlier one is added later.
 */
export function payEntries(db, biz, { from = null, to = null, userId = null, entryId = null } = {}) {
  return rows(db, `
    with e as (
      select *, (clock_in at time zone $2)::date as day from entries
      where business_id = $1 and deleted_at is null and ($3::int is null or user_id = $3)
    ), ranked as (
      select *, row_number() over (
        partition by user_id, job_id, pay_type, (clock_out is null), case when pay_type = 'per_day' then day end
        order by (coalesce(paid_cents, 0) > 0) desc, clock_in, id) as rn
      from e
    )
    select r.id, r.user_id, u.name as user_name, r.job_id, j.name as job_name, j.color,
      r.day, r.clock_in, r.clock_out, r.pay_type, r.rate_cents, r.note, r.edited, r.paid_at,
      coalesce(r.paid_cents, 0) as paid_cents,
      coalesce(extract(epoch from r.clock_out - r.clock_in) / 60, 0)::int as minutes,
      case when r.clock_out is null then 0
           when r.pay_type = 'hourly'
             then round(extract(epoch from r.clock_out - r.clock_in) * r.rate_cents / 3600)
           when r.pay_type = 'shift' then r.rate_cents
           when r.rn = 1 then r.rate_cents
           else 0 end::int as pay_cents
    from ranked r join users u on u.id = r.user_id join jobs j on j.id = r.job_id
    where ($4::date is null or r.day >= $4) and ($5::date is null or r.day <= $5)
      and ($6::int is null or r.id = $6)
    order by r.clock_in desc, r.id desc`,
  [biz.id, biz.timezone, userId, from, to, entryId]);
}

/*
 * Spreads a payment over shifts, oldest first, and returns the new paid amount for each one that changes.
 * If hours were cut on a shift after it was paid, the extra moves over to the other shifts.
 */
export function splitPayment(entries, amount) {
  const owed = entries.reduce((n, e) => n + e.pay_cents - e.paid_cents, 0);
  if (amount === owed) return entries.map((e) => ({ id: e.id, paid_cents: e.pay_cents }));
  const changes = [];
  let left = amount;
  for (const e of entries) {
    if (e.paid_cents <= e.pay_cents) continue;
    left += e.paid_cents - e.pay_cents;
    changes.push({ id: e.id, paid_cents: e.pay_cents });
  }
  for (const e of [...entries].sort((a, b) => a.clock_in - b.clock_in || a.id - b.id)) {
    const part = Math.min(left, e.pay_cents - e.paid_cents);
    if (part <= 0) continue;
    left -= part;
    changes.push({ id: e.id, paid_cents: e.paid_cents + part });
  }
  return changes;
}

// What each person is owed right now, counting every pay period
async function balances(db, biz, userId) {
  const found = new Map();
  for (const e of await payEntries(db, biz, { userId })) {
    if (e.user_id === biz.owner_id) continue;
    if (!found.has(e.user_id)) found.set(e.user_id, { user_id: e.user_id, name: e.user_name, owed_cents: 0 });
    found.get(e.user_id).owed_cents += e.pay_cents - e.paid_cents;
  }
  return [...found.values()].filter((p) => p.owed_cents !== 0).sort((a, b) => a.name.localeCompare(b.name));
}

function addUp(entries) {
  const people = new Map();
  const jobs = new Map();
  for (const e of entries) {
    if (!e.clock_out) continue;
    if (!people.has(e.user_id))
      people.set(e.user_id, { user_id: e.user_id, name: e.user_name, minutes: 0, pay_cents: 0, paid_cents: 0, jobs: new Map() });
    const p = people.get(e.user_id);
    p.paid_cents += e.paid_cents;
    if (!jobs.has(e.job_id))
      jobs.set(e.job_id, { job_id: e.job_id, name: e.job_name, color: e.color, minutes: 0, pay_cents: 0 });
    if (!p.jobs.has(e.job_id))
      p.jobs.set(e.job_id, { job_id: e.job_id, name: e.job_name, color: e.color, minutes: 0, pay_cents: 0 });
    for (const t of [p, jobs.get(e.job_id), p.jobs.get(e.job_id)]) {
      t.minutes += e.minutes;
      t.pay_cents += e.pay_cents;
    }
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return {
    people: [...people.values()].map((p) => ({
      ...p, owed_cents: p.pay_cents - p.paid_cents, jobs: [...p.jobs.values()].sort(byName),
    })).sort(byName),
    jobs: [...jobs.values()].sort(byName),
  };
}

// The owner does not owe themselves, so their own hours are kept apart from the totals
export async function payReport(db, biz, day, userId = null) {
  const now = await today(db, biz);
  const period = periodFor(biz, day || now);
  const entries = await payEntries(db, biz, { from: period.start, to: period.end, userId });
  const own = userId ? [] : entries.filter((e) => e.user_id === biz.owner_id);
  const { people, jobs } = addUp(userId ? entries : entries.filter((e) => e.user_id !== biz.owner_id));
  const sum = (key) => people.reduce((n, p) => n + p[key], 0);
  return {
    period, today: now,
    ended: period.end < now,
    prev: periodFor(biz, addDays(period.start, -1)).start,
    next: periodFor(biz, addDays(period.end, 1)).start,
    people, jobs,
    balances: await balances(db, biz, userId),
    own: addUp(own).people[0] ?? null,
    totals: { minutes: sum('minutes'), pay_cents: sum('pay_cents'), paid_cents: sum('paid_cents'), owed_cents: sum('owed_cents') },
    still_in: entries.filter((e) => !e.clock_out).map((e) => e.user_name),
    entries,
  };
}

// Finished pay periods that still have money owed, newest first
export async function outstanding(db, biz) {
  const current = periodFor(biz, await today(db, biz));
  const found = new Map();
  for (const e of await payEntries(db, biz, { to: addDays(current.start, -1) })) {
    if (e.user_id === biz.owner_id || e.pay_cents === e.paid_cents) continue;
    const period = periodFor(biz, e.day);
    if (!found.has(period.start)) found.set(period.start, { ...period, owed: new Map() });
    const { owed } = found.get(period.start);
    owed.set(e.user_id, (owed.get(e.user_id) ?? 0) + e.pay_cents - e.paid_cents);
  }
  return [...found.values()]
    .filter((p) => [...p.owed.values()].some((v) => v !== 0))
    .map(({ start, end, owed }) => ({ start, end, owed_cents: [...owed.values()].reduce((a, b) => a + b, 0) }));
}

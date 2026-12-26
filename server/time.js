import { Router } from 'express';
import { pool, row, rows, tx } from './db.js';
import { HttpError, bad, cents, clockTime, date, id, oneOf, text, wallTime } from './check.js';
import { PAY_TYPES, logChange, ownerOnly } from './business.js';
import { payEntries, payReport, splitPayment } from './pay.js';
import { addDays, weekday } from './periods.js';

// One shift can have its own set pay, on top of the ways a job can pay
const SHIFT_PAY = [...PAY_TYPES, 'shift'];

export const time = Router({ mergeParams: true });

// Locks one person's time in this business so two taps at once can't make a mess
async function lockMember(db, bizId, userId, mustBeActive = true) {
  const m = await row(db, 'select active from members where business_id = $1 and user_id = $2 for update', [bizId, userId]);
  if (!m || (mustBeActive && !m.active)) throw new HttpError(404, 'That person is not in this business.');
}
async function jobFor(db, bizId, jobId, userId, allowArchived = false) {
  const job = await row(db, `select j.id, j.name, j.pay_type, j.archived, coalesce(r.rate_cents, j.rate_cents) as rate_cents
    from jobs j left join job_rates r on r.job_id = j.id and r.user_id = $3
    where j.id = $1 and j.business_id = $2`, [id(jobId, 'job'), bizId, userId]);
  if (!job || (job.archived && !allowArchived)) throw new HttpError(404, 'That job was not found. Pick another one.');
  return job;
}

const LATE = 2 * 60_000;
/*
 * When a punch really happened. Phones save punches with no signal and send them later.
 * If the phone's clock is off, go by how long ago it was instead of what the phone says.
 */
function punchTime({ at, sent_at }) {
  const now = Date.now();
  if (at === undefined) return { at: new Date(now), late: false };
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(sent_at) || at > sent_at + LATE) throw bad('That time is not valid.');
  const time = Math.min(now, Math.abs(now - sent_at) < LATE ? at : now - (sent_at - at));
  if (now - time > 14 * 86_400_000) throw bad('That is more than 2 weeks old.');
  return { at: new Date(time), late: now - time > LATE };
}

time.post('/punch', async (req, res) => {
  const action = oneOf(req.body.action, ['in', 'switch', 'out'], 'action');
  const note = req.body.note === undefined ? undefined : text(req.body.note, 'Note', 500, false);
  const key = req.body.key === undefined ? null : text(req.body.key, 'Key', 64);
  const { at, late } = punchTime(req.body);
  const when = late ? { at } : {};
  const { biz, user } = req;
  res.json(await tx(async (db) => {
    await lockMember(db, biz.id, user.id);
    if (key) {
      const { rowCount } = await db.query('insert into punches (user_id, key) values ($1, $2) on conflict do nothing', [user.id, key]);
      if (!rowCount) return { ok: true, discarded: false };
    }
    const open = await row(db, `select e.*, j.name as job_name, e.clock_in > $3 as after from entries e join jobs j on j.id = e.job_id
      where e.business_id = $1 and e.user_id = $2 and clock_out is null and deleted_at is null`, [biz.id, user.id, at]);
    if (open?.after) throw new HttpError(409, `You were already clocked in to ${open.job_name} after that.`);
    if (action === 'out' && !open) throw new HttpError(409, 'You were not clocked in.');
    // A phone with no signal can be behind, so a keyed punch just means "I am on this job now"
    if (!key && action === 'in' && open) throw new HttpError(409, 'You are already clocked in.');
    if (!key && action === 'switch' && !open) throw new HttpError(409, 'You are not clocked in.');
    const job = action === 'out' ? null : await jobFor(db, biz.id, req.body.job_id, user.id, late);
    if (open && job?.id === open.job_id) {
      if (key) return { ok: true, discarded: false };
      throw new HttpError(409, 'You are already on that job.');
    }

    let discarded = false;
    if (open) {
      const done = await row(db, `update entries set clock_out = greatest(clock_in, date_trunc('minute', $3::timestamptz)),
        note = coalesce($2, note) where id = $1 returning clock_in, clock_out`, [open.id, note ?? null, at]);
      // A tap on the wrong job that gets fixed right away should not leave an empty shift behind
      discarded = +done.clock_in === +done.clock_out && (action === 'switch' || open.pay_type === 'hourly');
      if (discarded) await db.query('update entries set deleted_at = now() where id = $1', [open.id]);
      await logChange(db, req, { entryId: open.id, userId: user.id, action: discarded ? 'discarded' : 'out', details: { job: open.job_name, ...when } });
    }
    if (job) {
      const start = new Date(Math.floor(+at / 60_000) * 60_000);
      await checkTimes(db, biz, user.id, null, start, null);
      const e = await row(db, `insert into entries (business_id, user_id, job_id, clock_in, pay_type, rate_cents)
        values ($1, $2, $3, $4, $5, $6) returning id`,
      [biz.id, user.id, job.id, start, job.pay_type, job.rate_cents]);
      await logChange(db, req, { entryId: e.id, userId: user.id, action: 'in', details: { job: job.name, ...when } });
    }
    return { ok: true, discarded };
  }));
});

const toInstant = async (db, biz, wall) =>
  (await row(db, 'select ($1::timestamp at time zone $2) as t', [wallTime(wall), biz.timezone])).t;

async function checkTimes(db, biz, userId, entryId, start, end) {
  if (end && end <= start) throw bad('Clock out has to be after clock in.');
  if (Math.max(+start, +(end ?? 0)) > Date.now()) throw bad('That time has not happened yet.');
  if (end && end - start > 7 * 86_400_000) throw bad('A shift can be at most 7 days long. Check the dates.');
  const clash = await row(db, `select j.name from entries e join jobs j on j.id = e.job_id
    where e.business_id = $1 and e.user_id = $2 and e.deleted_at is null and e.id <> $3
      and e.clock_in < coalesce($5::timestamptz, 'infinity') and coalesce(e.clock_out, 'infinity') > $4::timestamptz limit 1`,
  [biz.id, userId, entryId ?? 0, start, end]);
  if (clash) throw new HttpError(409, `Those times overlap another shift (${clash.name}).`);
}

time.get('/entries', async (req, res) => {
  const userId = req.isOwner ? (req.query.user ? id(req.query.user, 'person') : null) : req.user.id;
  res.json(await payEntries(pool, req.biz, { from: date(req.query.from), to: date(req.query.to), userId }));
});

// Add a shift someone forgot to clock in for
time.post('/entries', async (req, res) => {
  const { biz, body } = req;
  const userId = body.user_id === undefined ? req.user.id : id(body.user_id, 'person');
  if (!req.isOwner && userId !== req.user.id) throw new HttpError(403, 'You can only add your own time.');
  const note = text(body.note, 'Note', 500, false);
  const custom = body.pay_type === undefined && body.rate_cents === undefined ? null
    : { pay_type: oneOf(body.pay_type, SHIFT_PAY, 'pay type'), rate_cents: cents(body.rate_cents) };
  if (custom && !req.isOwner) throw new HttpError(403, 'Only the owner can change pay.');
  res.json(await tx(async (db) => {
    await lockMember(db, biz.id, userId, !req.isOwner);
    const job = await jobFor(db, biz.id, body.job_id, userId);
    const pay = custom ?? job;
    const start = await toInstant(db, biz, body.clock_in);
    const end = await toInstant(db, biz, body.clock_out);
    await checkTimes(db, biz, userId, null, start, end);
    const e = await row(db, `insert into entries (business_id, user_id, job_id, clock_in, clock_out, pay_type, rate_cents, note, custom_pay, edited)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, true) returning id`,
    [biz.id, userId, job.id, start, end, pay.pay_type, pay.rate_cents, note, !!custom]);
    await logChange(db, req, { entryId: e.id, userId, action: 'added', details: { job: job.name, clock_in: start, clock_out: end, ...custom } });
    return e;
  }));
});

async function lockEntry(db, req) {
  const found = await row(db, 'select user_id from entries where id = $1 and business_id = $2',
    [id(req.params.eid, 'shift'), req.biz.id]);
  if (!found || (!req.isOwner && found.user_id !== req.user.id)) throw new HttpError(404, 'That shift was not found.');
  await lockMember(db, req.biz.id, found.user_id, false);
  const e = await row(db, `select e.*, j.name as job_name from entries e join jobs j on j.id = e.job_id
    where e.id = $1 and e.deleted_at is null for update of e`, [req.params.eid]);
  if (!e) throw new HttpError(404, 'That shift was deleted.');
  if (e.paid_at && !req.isOwner) throw new HttpError(403, 'This shift has a payment on it. Ask the owner to change it.');
  return e;
}

// Only the fields that were sent get changed
time.patch('/entries/:eid', async (req, res) => {
  const { biz, body } = req;
  if (!req.isOwner && (body.pay_type !== undefined || body.rate_cents !== undefined))
    throw new HttpError(403, 'Only the owner can change pay.');
  await tx(async (db) => {
    const old = await lockEntry(db, req);
    const e = { ...old };
    if (body.clock_in !== undefined) e.clock_in = await toInstant(db, biz, body.clock_in);
    if (body.clock_out !== undefined) e.clock_out = await toInstant(db, biz, body.clock_out);
    if (body.note !== undefined) e.note = text(body.note, 'Note', 500, false);
    if (body.job_id !== undefined && id(body.job_id, 'job') !== old.job_id) {
      const job = await jobFor(db, biz.id, body.job_id, old.user_id);
      Object.assign(e, { job_id: job.id, job_name: job.name });
      // Pay the owner set for this one shift stays with it
      if (old.pay_type !== 'shift') Object.assign(e, { pay_type: job.pay_type, rate_cents: job.rate_cents, custom_pay: false });
    }
    if (body.pay_type !== undefined) e.pay_type = oneOf(body.pay_type, SHIFT_PAY, 'pay type');
    if (body.rate_cents !== undefined) e.rate_cents = cents(body.rate_cents);
    if (body.pay_type !== undefined || body.rate_cents !== undefined) e.custom_pay = true;

    const before = {}, after = {};
    for (const [key, label] of [['job_name', 'job'], ['clock_in', 'clock_in'], ['clock_out', 'clock_out'],
      ['pay_type', 'pay_type'], ['rate_cents', 'rate_cents'], ['note', 'note']]) {
      const [a, b] = [old[key], e[key]].map((v) => (v instanceof Date ? v.toISOString() : v));
      if (a !== b) { before[label] = a; after[label] = b; }
    }
    if (!Object.keys(after).length) return;
    if ('clock_in' in after || 'clock_out' in after) await checkTimes(db, biz, old.user_id, old.id, e.clock_in, e.clock_out);
    // A note on its own does not count as an edit to the hours
    const edited = old.edited || Object.keys(after).some((k) => k !== 'note');
    await db.query(`update entries set clock_in = $1, clock_out = $2, job_id = $3, pay_type = $4, rate_cents = $5,
      note = $6, custom_pay = $7, edited = $8 where id = $9`,
    [e.clock_in, e.clock_out, e.job_id, e.pay_type, e.rate_cents, e.note, e.custom_pay, edited, old.id]);
    await logChange(db, req, { entryId: old.id, userId: old.user_id, action: 'edited', details: { job: e.job_name, before, after } });
  });
  res.json({ ok: true });
});

time.delete('/entries/:eid', async (req, res) => {
  await tx(async (db) => {
    const e = await lockEntry(db, req);
    await db.query('update entries set deleted_at = now() where id = $1', [e.id]);
    await logChange(db, req, {
      entryId: e.id, userId: e.user_id, action: 'deleted',
      details: { job: e.job_name, clock_in: e.clock_in, clock_out: e.clock_out, ...(e.paid_cents && { paid: e.paid_cents }) },
    });
  });
  res.json({ ok: true });
});

const CHANGES = `select c.id, c.action, c.details, c.created_at, c.entry_id, c.user_id, c.actor_id,
  a.name as actor_name, u.name as user_name
  from changes c join users a on a.id = c.actor_id left join users u on u.id = c.user_id`;

time.get('/entries/:eid/changes', async (req, res) => {
  res.json(await rows(pool, `${CHANGES} where c.entry_id = $1 and c.business_id = $2 and ($3 or c.user_id = $4) order by c.id`,
    [id(req.params.eid, 'shift'), req.biz.id, req.isOwner, req.user.id]));
});
time.get('/changes', ownerOnly, async (req, res) => {
  const before = req.query.before ? id(req.query.before) : 2147483647;
  res.json(await rows(pool, `${CHANGES} where c.business_id = $1 and c.id < $2
    and (not $3 or c.action not in ('in', 'out')) order by c.id desc limit 50`,
  [req.biz.id, before, req.query.edits === '1']));
});

/* Weekly schedule. Weeks start on Sunday. */
const weekStart = (d) => addDays(date(d), -weekday(date(d)));

time.get('/schedule', async (req, res) => {
  const week = weekStart(req.query.week);
  res.json({
    week,
    shifts: await rows(pool, `select s.*, u.name as user_name, j.name as job_name, j.color
      from shifts s join users u on u.id = s.user_id join jobs j on j.id = s.job_id
      where s.business_id = $1 and s.day between $2 and $3 order by s.day, s.start_time, u.name`,
    [req.biz.id, week, addDays(week, 6)]),
  });
});

async function shiftFields(req) {
  const b = req.body;
  const userId = id(b.user_id, 'person');
  await lockMember(pool, req.biz.id, userId);
  const job = await jobFor(pool, req.biz.id, b.job_id, userId, true);
  const [start, end] = [clockTime(b.start_time), clockTime(b.end_time)];
  if (start === end) throw bad('Start and end can not be the same time.');
  return [userId, job.id, date(b.day), start, end, text(b.note, 'Note', 200, false)];
}
time.post('/shifts', ownerOnly, async (req, res) => {
  res.json(await row(pool, `insert into shifts (user_id, job_id, day, start_time, end_time, note, business_id)
    values ($1, $2, $3, $4, $5, $6, $7) returning id`, [...await shiftFields(req), req.biz.id]));
});
time.patch('/shifts/:sid', ownerOnly, async (req, res) => {
  const { rowCount } = await pool.query(`update shifts set user_id = $1, job_id = $2, day = $3, start_time = $4, end_time = $5, note = $6
    where id = $7 and business_id = $8`, [...await shiftFields(req), id(req.params.sid, 'shift'), req.biz.id]);
  if (!rowCount) throw new HttpError(404, 'That shift was not found.');
  res.json({ ok: true });
});
time.delete('/shifts/:sid', ownerOnly, async (req, res) => {
  await pool.query('delete from shifts where id = $1 and business_id = $2', [id(req.params.sid, 'shift'), req.biz.id]);
  res.json({ ok: true });
});
// Copies last week into this one and skips anything already there
time.post('/schedule/copy', ownerOnly, async (req, res) => {
  const week = weekStart(req.body.week);
  const { rowCount } = await pool.query(`
    insert into shifts (business_id, user_id, job_id, day, start_time, end_time, note)
    select s.business_id, s.user_id, s.job_id, s.day + 7, s.start_time, s.end_time, s.note
    from shifts s join members m on m.business_id = s.business_id and m.user_id = s.user_id and m.active
      join jobs j on j.id = s.job_id and not j.archived
    where s.business_id = $1 and s.day between $2 and $3 and not exists (
      select 1 from shifts x where x.business_id = s.business_id and x.user_id = s.user_id and x.job_id = s.job_id
        and x.day = s.day + 7 and x.start_time = s.start_time)`,
  [req.biz.id, addDays(week, -7), addDays(week, -1)]);
  res.json({ copied: rowCount });
});

/* Pay */
time.get('/pay', async (req, res) => {
  const day = req.query.date ? date(req.query.date) : null;
  res.json(await payReport(pool, req.biz, day, req.isOwner ? null : req.user.id));
});

/*
 * Records or undoes a payment. It can cover one shift (entry_id), a pay period (start and end),
 * or everything the person is owed (neither). Leave out amount_cents to pay all of it.
 */
time.post('/pay/mark', ownerOnly, async (req, res) => {
  const { biz, body } = req;
  const userId = id(body.user_id, 'person');
  const scope = body.entry_id !== undefined ? { entryId: id(body.entry_id, 'shift') }
    : body.start !== undefined ? { from: date(body.start), to: date(body.end) } : {};
  await tx(async (db) => {
    await lockMember(db, biz.id, userId, false);
    const list = (await payEntries(db, biz, { ...scope, userId })).filter((e) => e.clock_out);
    if (scope.entryId && !list.length) throw new HttpError(404, 'That shift was not found.');
    const where = scope.entryId ? { job: list[0].job_name, day: list[0].day } : scope.from ? { start: scope.from, end: scope.to } : {};
    const log = (action, amount, extra) =>
      logChange(db, req, { entryId: scope.entryId, userId, action, details: { ...where, amount, ...extra } });
    if (body.paid === true) {
      const owed = list.reduce((n, e) => n + e.pay_cents - e.paid_cents, 0);
      if (owed !== body.owed_cents) throw new HttpError(409, 'The hours just changed. Check the new total and try again.');
      const amount = body.amount_cents === undefined ? owed : cents(body.amount_cents);
      if (amount !== owed && amount > owed) throw bad('That is more than you owe.');
      if (amount !== owed && amount < 1) throw bad('Type an amount above zero.');
      for (const e of splitPayment(list, amount))
        await db.query('update entries set paid_cents = $1, paid_at = coalesce(paid_at, now()) where id = $2', [e.paid_cents, e.id]);
      await log('paid', amount, amount < owed && { left: owed - amount });
    } else {
      await db.query('update entries set paid_cents = null, paid_at = null where id = any($1)', [list.map((e) => e.id)]);
      await log('unpaid', list.reduce((n, e) => n + e.paid_cents, 0));
    }
  });
  res.json({ ok: true });
});

const TYPE = { hourly: 'Hourly', per_day: 'Per day', once: 'One time', shift: 'Set amount' };
time.get('/pay.csv', ownerOnly, async (req, res) => {
  const { period, entries } = await payReport(pool, req.biz, req.query.date ? date(req.query.date) : null);
  const clock = new Intl.DateTimeFormat('en-US', { timeZone: req.biz.timezone, hour: 'numeric', minute: '2-digit', month: 'numeric', day: 'numeric' });
  const at = (d) => (d ? clock.format(d).replace(/\s/g, ' ') : 'Still clocked in');
  // The leading quote stops a spreadsheet from running a name or note as a formula
  const cell = (v) => (typeof v === 'number' ? v : `"${String(v).replace(/^(?=[=+\-@\t\r])/, "'").replaceAll('"', '""')}"`);
  const money = (c) => +(c / 100).toFixed(2);
  const lines = [['Person', 'Job', 'Day', 'Clock in', 'Clock out', 'Hours', 'Pay type', 'Rate', 'Pay', 'Paid so far', 'Note'],
    ...entries.map((e) => [e.user_name, e.job_name, e.day, at(e.clock_in), at(e.clock_out), +(e.minutes / 60).toFixed(2),
      TYPE[e.pay_type], money(e.rate_cents), money(e.pay_cents), money(e.paid_cents), e.note])];
  res.type('text/csv').attachment(`pay ${period.start} to ${period.end}.csv`)
    .send('\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n'));
});

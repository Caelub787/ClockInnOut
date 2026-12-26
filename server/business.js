import { Router } from 'express';
import { randomInt } from 'node:crypto';
import { pool, row, rows, tx } from './db.js';
import { HttpError, bad, cents, date, id, int, oneOf, text } from './check.js';
import { limit } from './auth.js';
import { outstanding, today } from './pay.js';
import { periodFor } from './periods.js';

export const PAY_TYPES = ['hourly', 'per_day', 'once'];
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

export const logChange = (db, req, { entryId = null, userId = null, action, details = {} }) =>
  db.query(
    'insert into changes (business_id, entry_id, user_id, actor_id, action, details) values ($1, $2, $3, $4, $5, $6)',
    [req.biz.id, entryId, userId, req.user.id, action, details]);

export async function requireMember(req, res, next) {
  req.biz = await row(pool,
    `select b.* from businesses b join members m on m.business_id = b.id
     where b.id = $1 and m.user_id = $2 and m.active`, [id(req.params.bid, 'business'), req.user.id]);
  if (!req.biz) throw new HttpError(404, 'That business was not found, or you are not in it anymore.');
  req.isOwner = req.biz.owner_id === req.user.id;
  next();
}
export function ownerOnly(req, res, next) {
  if (!req.isOwner) throw new HttpError(403, 'Only the owner can do that.');
  next();
}

async function settings(body) {
  const pay_period = oneOf(body.pay_period, ['weekly', 'biweekly', 'semimonthly', 'monthly'], 'pay period');
  const timezone = text(body.timezone, 'Time zone', 60);
  if (!await row(pool, 'select 1 from pg_timezone_names where name = $1', [timezone])) throw bad('Pick a valid time zone.');
  return {
    name: text(body.name, 'Business name', 60),
    timezone,
    pay_period,
    period_day: pay_period === 'weekly' ? int(body.period_day, 0, 6, 'The start day')
      : pay_period === 'monthly' ? int(body.period_day, 1, 28, 'The start day') : 1,
    period_anchor: pay_period === 'biweekly' ? date(body.period_anchor) : '2026-01-04',
  };
}

export const businesses = Router();

businesses.get('/businesses', async (req, res) => {
  res.json(await rows(pool, `
    select b.id, b.name, b.owner_id = $1 as is_owner, o.name as owner_name,
      (select count(*)::int from members x where x.business_id = b.id and x.active) as people,
      (select j.name from entries e join jobs j on j.id = e.job_id
        where e.business_id = b.id and e.user_id = $1 and e.clock_out is null and e.deleted_at is null) as working_on
    from businesses b join members m on m.business_id = b.id join users o on o.id = b.owner_id
    where m.user_id = $1 and m.active order by b.created_at`, [req.user.id]));
});

businesses.post('/businesses', async (req, res) => {
  limit('biz:' + req.user.id, 20, 60);
  const s = await settings(req.body);
  res.json(await tx(async (db) => {
    const biz = await row(db, `
      insert into businesses (name, owner_id, timezone, pay_period, period_day, period_anchor, invite_code)
      values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [s.name, req.user.id, s.timezone, s.pay_period, s.period_day, s.period_anchor, newCode()]);
    await db.query('insert into members (business_id, user_id) values ($1, $2)', [biz.id, req.user.id]);
    return biz;
  }));
});

const byCode = async (req, code) => {
  limit('join:' + req.user.id, 30);
  const clean = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const biz = await row(pool, `select b.id, b.name, o.name as owner_name from businesses b
    join users o on o.id = b.owner_id where invite_code = $1`, [clean]);
  if (!biz) throw new HttpError(404, 'That invite code does not work. Ask for a new one.');
  return biz;
};
businesses.get('/join/:code', async (req, res) => res.json(await byCode(req, req.params.code)));
businesses.post('/join', async (req, res) => {
  const biz = await byCode(req, req.body.code);
  await pool.query(`insert into members (business_id, user_id) values ($1, $2)
    on conflict (business_id, user_id) do update set active = true`, [biz.id, req.user.id]);
  res.json({ id: biz.id });
});

export const business = Router({ mergeParams: true });

business.get('/', async (req, res) => {
  const { biz, isOwner } = req;
  const now = await today(pool, biz);
  const [jobs, members, open, working] = await Promise.all([
    rows(pool, `select j.id, j.name, j.pay_type, j.color, j.notes, j.archived,
        ${isOwner ? 'j.rate_cents' : 'coalesce(r.rate_cents, j.rate_cents) as rate_cents'}
      from jobs j left join job_rates r on r.job_id = j.id and r.user_id = $2
      where j.business_id = $1 order by j.archived, lower(j.name)`, [biz.id, req.user.id]),
    rows(pool, `select u.id, u.name, m.active ${isOwner ? ', u.email' : ''}
      from members m join users u on u.id = m.user_id
      where m.business_id = $1 and (m.active or $2) order by m.active desc, lower(u.name)`, [biz.id, isOwner]),
    row(pool, `select id, job_id, clock_in, note from entries
      where business_id = $1 and user_id = $2 and clock_out is null and deleted_at is null`, [biz.id, req.user.id]),
    isOwner ? rows(pool, `select e.id, e.user_id, u.name, j.name as job_name, j.color, e.clock_in,
        e.job_id, e.pay_type, e.rate_cents, e.note
      from entries e join users u on u.id = e.user_id join jobs j on j.id = e.job_id
      where e.business_id = $1 and e.clock_out is null and e.deleted_at is null and e.user_id <> $2
      order by e.clock_in`, [biz.id, req.user.id]) : [],
  ]);
  if (isOwner) {
    const rates = await rows(pool, `select r.* from job_rates r join jobs j on j.id = r.job_id where j.business_id = $1`, [biz.id]);
    for (const j of jobs) j.rates = Object.fromEntries(rates.filter((r) => r.job_id === j.id).map((r) => [r.user_id, r.rate_cents]));
  }
  res.json({
    id: biz.id, name: biz.name, timezone: biz.timezone, owner_id: biz.owner_id, is_owner: isOwner,
    today: now, period: periodFor(biz, now),
    jobs, members, open: open ?? null, working,
    ...(isOwner && {
      invite_code: biz.invite_code, pay_period: biz.pay_period, period_day: biz.period_day,
      period_anchor: biz.period_anchor, outstanding: await outstanding(pool, biz),
    }),
  });
});

business.patch('/', ownerOnly, async (req, res) => {
  const s = await settings(req.body);
  await pool.query(`update businesses set name = $1, timezone = $2, pay_period = $3, period_day = $4, period_anchor = $5
    where id = $6`, [s.name, s.timezone, s.pay_period, s.period_day, s.period_anchor, req.biz.id]);
  res.json({ ok: true });
});

business.delete('/', ownerOnly, async (req, res) => {
  if (req.body?.name !== req.biz.name) throw bad('Type the business name exactly to delete it.');
  await pool.query('delete from businesses where id = $1', [req.biz.id]);
  res.json({ ok: true });
});

business.post('/invite', ownerOnly, async (req, res) =>
  res.json(await row(pool, 'update businesses set invite_code = $1 where id = $2 returning invite_code', [newCode(), req.biz.id])));

// Owner removes someone, or someone leaves on their own. Their past hours stay.
business.delete('/members/:uid', async (req, res) => {
  const uid = id(req.params.uid, 'person');
  if (!req.isOwner && uid !== req.user.id) throw new HttpError(403, 'Only the owner can do that.');
  if (uid === req.biz.owner_id) throw bad('The owner has to stay in the business.');
  await tx(async (db) => {
    await db.query('update members set active = false where business_id = $1 and user_id = $2', [req.biz.id, uid]);
    const open = await row(db, `update entries set clock_out = greatest(clock_in, date_trunc('minute', now()))
      where business_id = $1 and user_id = $2 and clock_out is null and deleted_at is null returning id`, [req.biz.id, uid]);
    if (open) await logChange(db, req, { entryId: open.id, userId: uid, action: 'out' });
    await db.query('delete from shifts where business_id = $1 and user_id = $2 and day >= (now() at time zone $3)::date',
      [req.biz.id, uid, req.biz.timezone]);
    // The old code would let them straight back in
    if (req.isOwner) await db.query('update businesses set invite_code = $1 where id = $2', [newCode(), req.biz.id]);
  });
  res.json({ ok: true });
});

function jobFields(b) {
  return [
    text(b.name, 'Job name', 60), oneOf(b.pay_type, PAY_TYPES, 'pay type'), cents(b.rate_cents),
    int(b.color, 0, 7, 'The color'), text(b.notes, 'Notes', 500, false),
  ];
}
async function saveRates(db, bizId, jobId, rates = {}) {
  if (typeof rates !== 'object' || rates === null) throw bad('Those pay rates are not valid.');
  await db.query('delete from job_rates where job_id = $1', [jobId]);
  for (const [uid, rate] of Object.entries(rates)) {
    if (rate == null) continue;
    await db.query(`insert into job_rates select $1, user_id, $2 from members where business_id = $3 and user_id = $4`,
      [jobId, cents(rate), bizId, id(uid, 'person')]);
  }
}

business.post('/jobs', ownerOnly, async (req, res) => {
  const fields = jobFields(req.body);
  res.json(await tx(async (db) => {
    const job = await row(db, `insert into jobs (name, pay_type, rate_cents, color, notes, business_id)
      values ($1, $2, $3, $4, $5, $6) returning id`, [...fields, req.biz.id]);
    await saveRates(db, req.biz.id, job.id, req.body.rates);
    return job;
  }));
});

business.patch('/jobs/:jid', ownerOnly, async (req, res) => {
  const fields = jobFields(req.body);
  const updated = await tx(async (db) => {
    const job = await row(db, `update jobs set name = $1, pay_type = $2, rate_cents = $3, color = $4, notes = $5, archived = $6
      where id = $7 and business_id = $8 returning id, name`,
    [...fields, req.body.archived === true, id(req.params.jid, 'job'), req.biz.id]);
    if (!job) throw new HttpError(404, 'That job was not found.');
    await saveRates(db, req.biz.id, job.id, req.body.rates);
    if (!req.body.apply_unpaid) return 0;
    // Leaves alone paid shifts and any shift where the owner typed in its own pay
    const { rowCount } = await db.query(`update entries e set pay_type = j.pay_type,
        rate_cents = coalesce((select rate_cents from job_rates r where r.job_id = j.id and r.user_id = e.user_id), j.rate_cents)
      from jobs j where j.id = e.job_id and j.id = $1 and e.paid_at is null and e.deleted_at is null and not e.custom_pay`, [job.id]);
    if (rowCount) await logChange(db, req, { action: 'rates', details: { job: job.name, count: rowCount } });
    return rowCount;
  });
  res.json({ updated });
});

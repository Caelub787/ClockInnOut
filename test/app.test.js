import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

if (!process.env.TEST_DATABASE_URL) throw new Error('Set TEST_DATABASE_URL to an empty test database. It gets wiped.');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.RESET_KEY = 'reset me please';
const { createApp } = await import('../server/app.js');
const { migrate, pool } = await import('../server/db.js');
const { periodFor } = await import('../server/periods.js');

let server, url, dad, sam, bid, hourly, daily, once;

async function client(name) {
  let cookie = '';
  const c = async (method, path, body, want = 200) => {
    const res = await fetch(url + path, {
      method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json();
    assert.equal(res.status, want, `${method} ${path}: ${JSON.stringify(data)}`);
    return data;
  };
  if (name) c.id = (await c('POST', '/auth/register', { name, email: `${name}@x.co`, password: 'password1' })).user.id;
  return c;
}
const job = (name, pay_type, rate_cents, extra = {}) => ({ name, pay_type, rate_cents, color: 0, notes: '', ...extra });

before(async () => {
  await pool.query('drop schema public cascade; create schema public');
  await migrate();
  await migrate();
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  url = `http://localhost:${server.address().port}/api`;
  dad = await client('Dad');
  sam = await client('Sam');
  bid = (await dad('POST', '/businesses', { name: 'Work', timezone: 'America/Chicago', pay_period: 'monthly', period_day: 1 })).id;
  const { invite_code } = await dad('GET', `/b/${bid}`);
  await sam('GET', `/b/${bid}`, undefined, 404);
  await sam('POST', '/join', { code: invite_code.toLowerCase() });
  hourly = (await dad('POST', `/b/${bid}/jobs`, job('Smith', 'hourly', 1500, { rates: { [sam.id]: 2000 } }))).id;
  daily = (await dad('POST', `/b/${bid}/jobs`, job('Mow', 'per_day', 4000))).id;
  once = (await dad('POST', `/b/${bid}/jobs`, job('Fence', 'once', 30000))).id;
});
after(async () => { server.close(); await pool.end(); });

const add = (c, job_id, clock_in, clock_out, want, extra) => c('POST', `/b/${bid}/entries`, { job_id, clock_in, clock_out, ...extra }, want);
const pay = (c, date) => c('GET', `/b/${bid}/pay?date=${date}`);

test('pay periods', () => {
  const p = (biz, d) => Object.values(periodFor(biz, d)).join(' ');
  assert.equal(p({ pay_period: 'monthly', period_day: 1 }, '2024-02-10'), '2024-02-01 2024-02-29');
  assert.equal(p({ pay_period: 'monthly', period_day: 15 }, '2026-01-14'), '2025-12-15 2026-01-14');
  assert.equal(p({ pay_period: 'weekly', period_day: 1 }, '2026-03-01'), '2026-02-23 2026-03-01');
  assert.equal(p({ pay_period: 'biweekly', period_anchor: '2026-01-04' }, '2026-01-03'), '2025-12-21 2026-01-03');
  assert.equal(p({ pay_period: 'semimonthly' }, '2026-02-16'), '2026-02-16 2026-02-28');
});

test('clock in, switch and out', async () => {
  const punch = (body, want) => sam('POST', `/b/${bid}/punch`, body, want);
  await punch({ action: 'out' }, 409);
  const both = await Promise.allSettled([punch({ action: 'in', job_id: hourly }), punch({ action: 'in', job_id: daily })]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1, 'only one of two taps wins');
  await pool.query(`update entries set clock_in = now() - interval '2 hours' where clock_out is null`);
  assert.equal((await dad('GET', `/b/${bid}`)).working.length, 1);
  await punch({ action: 'switch', job_id: once });
  assert.equal((await punch({ action: 'switch', job_id: hourly })).discarded, true);
  assert.equal((await punch({ action: 'out' })).discarded, true);
  assert.equal((await sam('GET', `/b/${bid}`)).open, null);
  await pool.query('delete from entries');
});

test('pay is worked out for each kind of job', async () => {
  await add(sam, hourly, '2026-03-02T09:00', '2026-03-02T10:30');  // 1.5h at his own $20 rate
  await add(sam, daily, '2026-03-03T09:00', '2026-03-03T10:00');
  await add(sam, daily, '2026-03-03T13:00', '2026-03-03T14:00');   // same day, no extra pay
  await add(sam, daily, '2026-03-04T09:00', '2026-03-04T10:00');
  await add(sam, once, '2026-03-31T22:00', '2026-04-01T01:00');    // late night stays in March
  await add(sam, once, '2026-04-02T09:00', '2026-04-02T10:00');    // one time job was already counted
  await add(dad, hourly, '2026-03-05T09:00', '2026-03-05T10:00');
  const r = await pay(dad, '2026-03-15');
  assert.equal(r.totals.pay_cents, 3000 + 4000 + 4000 + 30000);
  assert.equal(r.own.pay_cents, 1500);
  assert.deepEqual(r.jobs.map((j) => [j.name, j.pay_cents]), [['Fence', 30000], ['Mow', 8000], ['Smith', 3000]]);
  assert.equal((await pay(dad, '2026-04-02')).totals.pay_cents, 0);
});

test('workers only see their own pay', async () => {
  const mine = await pay(sam, '2026-03-15');
  assert.ok(mine.entries.every((e) => e.user_id === sam.id));
  const biz = await sam('GET', `/b/${bid}`);
  const j = biz.jobs.find((x) => x.id === hourly);
  assert.equal(j.rate_cents, 2000);
  assert.equal(j.rates, undefined);
  assert.equal(biz.invite_code, undefined);
  assert.ok(biz.members.every((m) => !m.email));
  const list = await sam('GET', `/b/${bid}/entries?from=2026-03-01&to=2026-03-31&user=${dad.id}`);
  assert.ok(list.every((e) => e.user_id === sam.id));
});

test('workers can not touch owner things', async () => {
  const mar = await dad('GET', `/b/${bid}/entries?from=2026-03-01&to=2026-03-31`);
  const [his, dads] = [mar.find((e) => e.user_id === sam.id), mar.find((e) => e.user_id === dad.id)];
  await sam('PATCH', `/b/${bid}/entries/${his.id}`, { rate_cents: 99999 }, 403);
  await sam('PATCH', `/b/${bid}/entries/${dads.id}`, { note: 'x' }, 404);
  await sam('GET', `/b/${bid}/entries/${dads.id}/changes`).then((l) => assert.equal(l.length, 0));
  await add(sam, hourly, '2026-03-20T09:00', '2026-03-20T10:00', 403, { user_id: dad.id });
  for (const [m, p, b] of [['PATCH', ''], ['DELETE', ''], ['POST', '/jobs'], ['PATCH', `/jobs/${hourly}`], ['GET', '/changes'],
    ['POST', '/shifts'], ['POST', '/pay/mark'], ['GET', '/pay.csv'], ['POST', '/invite'], ['DELETE', `/members/${dad.id}`]])
    await sam(m, `/b/${bid}${p}`, m === 'GET' ? undefined : b ?? {}, 403);
  // Another business can not reach these shifts either
  const eve = await client('Eve');
  const other = (await eve('POST', '/businesses', { name: 'Eve', timezone: 'UTC', pay_period: 'weekly', period_day: 0 })).id;
  await eve('PATCH', `/b/${other}/entries/${his.id}`, { note: 'x' }, 404);
  await eve('PATCH', `/b/${other}/jobs/${hourly}`, job('x', 'hourly', 1), 404);
  await eve('POST', `/b/${other}/punch`, { action: 'in', job_id: hourly }, 404);
});

test('bad times are refused', async () => {
  await add(sam, hourly, '2026-03-02T10:00', '2026-03-02T11:00', 409);
  await add(sam, hourly, '2026-03-02T10:30', '2026-03-02T11:00');
  await add(sam, hourly, '2026-03-10T10:00', '2026-03-10T09:00', 400);
  await add(sam, hourly, '2026-02-30T10:00', '2026-03-10T09:00', 400);
  await add(sam, hourly, '2099-03-10T10:00', '2099-03-10T11:00', 400);
});

test('edits are logged and paid shifts lock', async () => {
  const [e] = await sam('GET', `/b/${bid}/entries?from=2026-03-02&to=2026-03-02`);
  await sam('PATCH', `/b/${bid}/entries/${e.id}`, { clock_out: '2026-03-02T11:30' });
  const [log] = await dad('GET', `/b/${bid}/changes`);
  assert.equal(log.action, 'edited');
  assert.equal(log.actor_name, 'Sam');
  assert.equal(log.details.before.clock_out, '2026-03-02T17:00:00.000Z');
  assert.equal(log.details.after.clock_out, '2026-03-02T17:30:00.000Z');

  const { totals } = await pay(dad, '2026-03-15');
  assert.equal(totals.owed_cents, 43000);
  const mark = { user_id: sam.id, start: '2026-03-01', end: '2026-03-31', paid: true };
  await dad('POST', `/b/${bid}/pay/mark`, { ...mark, owed_cents: 1 }, 409);
  assert.equal((await dad('GET', `/b/${bid}`)).outstanding[0].owed_cents, 43000);
  await dad('POST', `/b/${bid}/pay/mark`, { ...mark, owed_cents: 43000 });
  assert.deepEqual((await dad('GET', `/b/${bid}`)).outstanding, []);
  await sam('PATCH', `/b/${bid}/entries/${e.id}`, { note: 'x' }, 403);
  await sam('DELETE', `/b/${bid}/entries/${e.id}`, undefined, 403);

  // Owner fixes a paid shift: only the difference is owed
  await dad('PATCH', `/b/${bid}/entries/${e.id}`, { rate_cents: 3000 });
  assert.equal((await pay(dad, '2026-03-15')).totals.owed_cents, 1000);
  // An earlier visit on a one time job that was already paid does not get paid twice
  await add(sam, once, '2026-02-10T09:00', '2026-02-10T10:00');
  assert.equal((await pay(dad, '2026-02-15')).totals.pay_cents, 0);
});

test('owner can fix and delete anyone\'s shifts', async () => {
  const { id } = await add(sam, hourly, '2026-08-03T09:00', '2026-08-03T10:00');
  await dad('PATCH', `/b/${bid}/entries/${id}`, { clock_out: '2026-08-03T12:00', job_id: daily });
  assert.equal((await pay(dad, '2026-08-03')).totals.pay_cents, 4000);
  await dad('POST', `/b/${bid}/pay/mark`, { user_id: sam.id, start: '2026-08-01', end: '2026-08-31', paid: true, owed_cents: 4000 });
  await sam('DELETE', `/b/${bid}/entries/${id}`, undefined, 403);
  await dad('DELETE', `/b/${bid}/entries/${id}`);
  assert.equal((await pay(dad, '2026-08-03')).entries.length, 0);
  const [log] = await dad('GET', `/b/${bid}/changes`);
  assert.deepEqual([log.action, log.actor_name, log.user_name, log.details.paid], ['deleted', 'Dad', 'Sam', 4000]);

  // Someone who forgot to clock out
  await sam('POST', `/b/${bid}/punch`, { action: 'in', job_id: hourly });
  await pool.query(`update entries set clock_in = clock_in - interval '3 hours' where clock_out is null`);
  const [w] = (await dad('GET', `/b/${bid}`)).working;
  assert.equal(w.job_id, hourly);
  const wall = new Date(Date.now() - 3_600_000).toLocaleString('sv-SE', { timeZone: 'America/Chicago' }).slice(0, 16).replace(' ', 'T');
  await dad('PATCH', `/b/${bid}/entries/${w.id}`, { clock_out: wall });
  assert.equal((await sam('GET', `/b/${bid}`)).open, null);
  await dad('DELETE', `/b/${bid}/entries/${w.id}`);
});

test('paying part of what is owed', async () => {
  const ids = [];
  for (const d of ['09-01', '09-02', '10-05']) ids.push((await add(sam, hourly, `2026-${d}T09:00`, `2026-${d}T11:00`)).id); // $40 each
  const mark = (body, want) => dad('POST', `/b/${bid}/pay/mark`, { user_id: sam.id, paid: true, ...body }, want);
  const sep = { start: '2026-09-01', end: '2026-09-30' };
  const paid = async () => {
    const list = await dad('GET', `/b/${bid}/entries?from=2026-09-01&to=2026-10-31&user=${sam.id}`);
    return ids.map((i) => list.find((e) => e.id === i).paid_cents);
  };
  // Part of a pay period goes to the oldest shift first
  await mark({ ...sep, owed_cents: 8000, amount_cents: 5000 });
  assert.deepEqual(await paid(), [4000, 1000, 0]);
  let r = await pay(dad, '2026-09-01');
  assert.equal(r.totals.owed_cents, 3000);
  assert.equal((await dad('GET', `/b/${bid}`)).outstanding.find((p) => p.start === '2026-09-01').owed_cents, 3000);
  assert.equal((await pay(sam, '2026-09-01')).totals.owed_cents, 3000);
  // Part of one shift
  await mark({ entry_id: ids[2], owed_cents: 4000, amount_cents: 1500 });
  assert.deepEqual(await paid(), [4000, 1000, 1500]);
  await mark({ ...sep, owed_cents: 3000, amount_cents: 3001 }, 400);
  await mark({ ...sep, owed_cents: 3000, amount_cents: 0 }, 400);
  await mark({ ...sep, owed_cents: 8000, amount_cents: 100 }, 409);
  await mark({ user_id: dad.id, entry_id: ids[2], owed_cents: 2500 }, 404);
  // A shift that shrinks after it was paid passes the extra along
  await dad('PATCH', `/b/${bid}/entries/${ids[0]}`, { clock_out: '2026-09-01T10:00' });
  await mark({ ...sep, owed_cents: 1000, amount_cents: 400 });
  assert.deepEqual(await paid(), [2000, 3400, 1500]);
  // Toward everything, across pay periods
  r = await pay(dad, '2026-09-01');
  const total = r.balances.find((p) => p.user_id === sam.id).owed_cents;
  await mark({ owed_cents: total, amount_cents: total - 1 });
  assert.equal((await pay(sam, '2026-09-01')).balances[0].owed_cents, 1);
  await sam('PATCH', `/b/${bid}/entries/${ids[2]}`, { note: 'x' }, 403);
  // Undo just one shift, then clean up
  await mark({ entry_id: ids[2], paid: false });
  assert.equal((await paid())[2], 0);
  for (const i of ids) await dad('DELETE', `/b/${bid}/entries/${i}`);
});

test('one shift can pay a set amount', async () => {
  const set = (c, clock_in, clock_out, rate_cents, want) => add(c, hourly, clock_in, clock_out, want, { pay_type: 'shift', rate_cents, user_id: sam.id });
  await set(sam, '2026-11-02T09:00', '2026-11-02T10:00', 5000, 403);
  const { id } = await set(dad, '2026-11-02T09:00', '2026-11-02T12:00', 5000);
  await set(dad, '2026-11-02T13:00', '2026-11-02T14:00', 2500); // same job, same day, both count
  const third = (await add(sam, hourly, '2026-11-03T09:00', '2026-11-03T10:00')).id;
  assert.equal((await pay(dad, '2026-11-02')).totals.pay_cents, 5000 + 2500 + 2000);
  await sam('PATCH', `/b/${bid}/entries/${third}`, { pay_type: 'shift', rate_cents: 9000 }, 403);
  await dad('PATCH', `/b/${bid}/entries/${third}`, { pay_type: 'shift', rate_cents: 6000 });
  await dad('PATCH', `/b/${bid}/entries/${id}`, { clock_out: '2026-11-02T12:30', job_id: daily }); // stays $50
  assert.equal((await pay(dad, '2026-11-02')).totals.pay_cents, 5000 + 2500 + 6000);
  await dad('PATCH', `/b/${bid}/entries/${third}`, { pay_type: 'hourly', rate_cents: 2000 });
  assert.equal((await pay(dad, '2026-11-02')).totals.pay_cents, 5000 + 2500 + 2000);
  await dad('POST', `/b/${bid}/jobs`, job('Nope', 'shift', 100), 400);
  for (const e of (await pay(dad, '2026-11-02')).entries) await dad('DELETE', `/b/${bid}/entries/${e.id}`);
});

test('a raise leaves old shifts alone unless asked', async () => {
  await add(sam, hourly, '2026-05-01T09:00', '2026-05-01T10:00');
  const raise = job('Smith', 'hourly', 1500, { rates: { [sam.id]: 2500 } });
  await dad('PATCH', `/b/${bid}/jobs/${hourly}`, raise);
  assert.equal((await pay(dad, '2026-05-01')).totals.pay_cents, 2000);
  await dad('PATCH', `/b/${bid}/jobs/${hourly}`, { ...raise, apply_unpaid: true });
  assert.equal((await pay(dad, '2026-05-01')).totals.pay_cents, 2500);
  assert.equal((await pay(dad, '2026-03-15')).totals.pay_cents, 44000, 'paid shifts stay the same');
});

test('schedule', async () => {
  await dad('POST', `/b/${bid}/shifts`, { user_id: sam.id, job_id: daily, day: '2026-06-02', start_time: '09:00', end_time: '12:00', note: '' });
  assert.equal((await sam('GET', `/b/${bid}/schedule?week=2026-06-04`)).shifts[0].user_name, 'Sam');
  assert.equal((await dad('POST', `/b/${bid}/schedule/copy`, { week: '2026-06-07' })).copied, 1);
  assert.equal((await dad('POST', `/b/${bid}/schedule/copy`, { week: '2026-06-07' })).copied, 0);
  assert.equal((await sam('GET', `/b/${bid}/schedule?week=2026-06-07`)).shifts[0].day, '2026-06-09');
});

test('spreadsheet can not run formulas', async () => {
  await sam('POST', `/b/${bid}/entries`, { job_id: hourly, clock_in: '2026-07-01T09:00', clock_out: '2026-07-01T10:00', note: '=1+1' });
  const { rows: [s] } = await pool.query('select count(*)::int n from sessions');
  assert.ok(s.n > 0);
  const login = await fetch(url + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'DAD@x.co', password: 'password1' }) });
  const csv = await (await fetch(`${url}/b/${bid}/pay.csv?date=2026-07-01`, { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } })).text();
  assert.match(csv, /"Sam","Smith","2026-07-01","7\/1, 9:00 AM".*,1,"Hourly",25,25,0,"'=1\+1"/);
});

test('punches saved with no signal', async () => {
  const day = 86_400_000, hour = 3_600_000;
  const now = Date.now();
  const punch = (body, want) => sam('POST', `/b/${bid}/punch`, { sent_at: Date.now(), ...body }, want);
  const list = async () => {
    const { rows } = await pool.query(`select job_id, clock_in, clock_out from entries
      where user_id = $1 and deleted_at is null and clock_in > now() - interval '6 days' order by clock_in`, [sam.id]);
    return rows.map((r) => [r.job_id, r.clock_in && Math.round((now - r.clock_in) / 60_000), r.clock_out && Math.round((now - r.clock_out) / 60_000)]);
  };
  const near = (got, want) => got.forEach((r, i) => r.forEach((v, k) => assert.ok(v === want[i][k] || Math.abs(v - want[i][k]) <= 1, JSON.stringify(got))));
  await punch({ action: 'in', job_id: hourly, key: 'a', at: now - 5 * hour });
  await punch({ action: 'in', job_id: hourly, key: 'a', at: now - 5 * hour }); // the reply got lost and it was sent again
  await punch({ action: 'switch', job_id: daily, key: 'b', at: now - 3 * hour });
  await punch({ action: 'out', key: 'c', at: now - hour });
  await punch({ action: 'out', key: 'c', at: now - hour });
  near(await list(), [[hourly, 300, 180], [daily, 180, 60]]);
  const [log] = await dad('GET', `/b/${bid}/changes`);
  assert.ok(Math.abs(Date.parse(log.details.at) - (now - hour)) < 1000, 'owner sees the real time');

  await punch({ action: 'in', job_id: hourly, key: 'd', at: now - 4 * hour }, 409); // lands on top of a saved shift
  await punch({ action: 'out', key: 'e', at: now - hour }, 409);
  await punch({ action: 'in', job_id: hourly, key: 'f', at: now - 20 * day }, 400);
  await punch({ action: 'in', job_id: hourly, key: 'g', at: now + day }, 400);

  // This phone's clock is a day fast, but it still knows it was 30 minutes ago
  await punch({ action: 'switch', job_id: hourly, key: 'h', at: now + day - hour / 2, sent_at: now + day });
  await punch({ action: 'out', key: 'i', at: now - 2 * hour }, 409);
  await punch({ action: 'out', key: 'j', at: now - 10 * 60_000 });
  near((await list()).slice(2), [[hourly, 30, 10]]);
});

test('removing someone and resetting passwords', async () => {
  const { invite_code } = await dad('GET', `/b/${bid}`);
  await sam('POST', `/b/${bid}/punch`, { action: 'in', job_id: hourly });
  await dad('DELETE', `/b/${bid}/members/${sam.id}`);
  await sam('GET', `/b/${bid}`, undefined, 404);
  await sam('POST', '/join', { code: invite_code }, 404);
  assert.equal((await dad('GET', `/b/${bid}`)).working.length, 0);
  assert.equal((await pay(dad, '2026-03-15')).totals.pay_cents, 44000, 'past hours stay');

  await sam('POST', '/auth/reset', { email: 'sam@x.co', key: 'nope', password: 'newpassword' }, 400);
  await sam('POST', '/auth/reset', { email: 'sam@x.co', key: 'reset me please', password: 'newpassword' });
  await sam('GET', '/me', undefined, 401);
  await sam('POST', '/auth/login', { email: 'sam@x.co', password: 'password1' }, 400);
  await sam('POST', '/auth/login', { email: 'sam@x.co', password: 'newpassword' });
  await dad('DELETE', `/b/${bid}`, { name: 'Work' });
});

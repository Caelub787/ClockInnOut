import { Router } from 'express';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { pool, row, tx } from './db.js';
import { HttpError, bad, text } from './check.js';

const scryptAsync = promisify(scrypt);
const YEAR = 365 * 86_400_000;
const COOKIE = 'cio_session';
const sha = (v) => createHash('sha256').update(v).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
async function checkPassword(password, stored) {
  const [salt, key] = stored.split(':').map((v) => Buffer.from(v, 'hex'));
  return timingSafeEqual(await scryptAsync(password, salt, 32), key);
}
const DUMMY = await hashPassword(randomBytes(8).toString('hex'));

function password(value) {
  if (typeof value !== 'string' || value.length < 8) throw bad('Use a password with at least 8 characters.');
  if (value.length > 200) throw bad('That password is too long.');
  return value;
}
function email(value) {
  value = text(value, 'Email', 200).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw bad('That email does not look right.');
  return value;
}

// Slows down guessing. Kept in memory, which is fine for one small server.
const tries = new Map();
export function limit(key, max, minutes = 15) {
  const now = Date.now();
  if (tries.size > 5000) for (const [k, v] of tries) if (v.until < now) tries.delete(k);
  let t = tries.get(key);
  if (!t || t.until < now) tries.set(key, (t = { n: 0, until: now + minutes * 60_000 }));
  if (++t.n > max) throw new HttpError(429, 'Too many tries. Wait a few minutes and try again.');
}

const cookieOptions = () => ({
  httpOnly: true, sameSite: 'lax', path: '/', secure: process.env.NODE_ENV === 'production',
});
const readToken = (req) =>
  (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);

async function startSession(db, res, userId) {
  const token = randomBytes(32).toString('base64url');
  await db.query('delete from sessions where expires_at < now()');
  await db.query('insert into sessions values ($1, $2, $3)', [sha(token), userId, new Date(Date.now() + YEAR)]);
  res.cookie(COOKIE, token, { ...cookieOptions(), maxAge: YEAR });
}

export async function requireUser(req, res, next) {
  const token = readToken(req);
  const user = token && await row(pool,
    `select u.id, u.name, u.email from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`, [sha(token)]);
  if (!user) throw new HttpError(401, 'Please log in.');
  req.user = user;
  next();
}

export const auth = Router();

auth.post('/auth/register', async (req, res) => {
  limit('reg:' + req.ip, 30, 60);
  const b = req.body;
  const values = [text(b.name, 'Name', 60), email(b.email), await hashPassword(password(b.password))];
  const user = await row(pool,
    `insert into users (name, email, password_hash) values ($1, $2, $3)
     on conflict (email) do nothing returning id, name, email`, values);
  if (!user) throw new HttpError(409, 'There is already an account with that email. Try logging in.');
  await startSession(pool, res, user.id);
  res.json({ user });
});

auth.post('/auth/login', async (req, res) => {
  const mail = email(req.body.email);
  limit(`login:${req.ip}:${mail}`, 10);
  const given = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '';
  const user = await row(pool, 'select * from users where email = $1', [mail]);
  const ok = await checkPassword(given, user?.password_hash ?? DUMMY);
  if (!user || !ok) throw new HttpError(400, 'Wrong email or password.');
  tries.delete(`login:${req.ip}:${mail}`);
  await startSession(pool, res, user.id);
  res.json({ user: { id: user.id, name: user.name, email: user.email } });
});

// No email service needed: whoever runs the app holds RESET_KEY and can set a new password for someone.
auth.post('/auth/reset', async (req, res) => {
  limit('reset:' + req.ip, 10);
  const key = process.env.RESET_KEY;
  if (!key) throw new HttpError(400, 'Password reset is not set up on this server.');
  if (typeof req.body.key !== 'string' || !timingSafeEqual(Buffer.from(sha(req.body.key.trim())), Buffer.from(sha(key))))
    throw new HttpError(400, 'That reset key is not right.');
  const mail = email(req.body.email);
  const hash = await hashPassword(password(req.body.password));
  await tx(async (db) => {
    const user = await row(db, 'update users set password_hash = $1 where email = $2 returning id', [hash, mail]);
    if (!user) throw bad('No account uses that email.');
    await db.query('delete from sessions where user_id = $1', [user.id]);
  });
  res.json({ ok: true });
});

auth.post('/auth/logout', async (req, res) => {
  const token = readToken(req);
  if (token) await pool.query('delete from sessions where token_hash = $1', [sha(token)]);
  res.clearCookie(COOKIE, cookieOptions());
  res.json({ ok: true });
});

auth.get('/me', requireUser, (req, res) => res.json({ user: req.user }));

auth.patch('/me', requireUser, async (req, res) => {
  const user = await row(pool, 'update users set name = $1 where id = $2 returning id, name, email',
    [text(req.body.name, 'Name', 60), req.user.id]);
  res.json({ user });
});

auth.post('/me/password', requireUser, async (req, res) => {
  limit('pw:' + req.user.id, 10);
  const { password_hash } = await row(pool, 'select password_hash from users where id = $1', [req.user.id]);
  if (!await checkPassword(String(req.body.current ?? '').slice(0, 200), password_hash))
    throw bad('Your current password is not right.');
  const hash = await hashPassword(password(req.body.password));
  await tx(async (db) => {
    await db.query('update users set password_hash = $1 where id = $2', [hash, req.user.id]);
    await db.query('delete from sessions where user_id = $1', [req.user.id]);
    await startSession(db, res, req.user.id);
  });
  res.json({ ok: true });
});

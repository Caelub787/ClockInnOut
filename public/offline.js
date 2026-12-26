/*
 * Lets the app work with no signal.
 * Pages: the last copy of everything loaded is kept on the phone and shown when the server can't be reached.
 * Punches: every clock in, switch and out is saved on the phone first with the real time, then sent.
 */
import { api } from './lib.js';

const PATIENCE = 2500; // how long to wait for the server before showing the saved copy
let who = null;
let quick = false;
let lagging = 0;
let lagFailed = false;
export const state = { stale: false, failed: false };
export const hooks = { fresh() {} };

const read = (key, fallback = null) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
export function clearCache() {
  for (const key of Object.keys(localStorage)) if (key.startsWith('cache:')) localStorage.removeItem(key);
}
function write(key, value) {
  const text = JSON.stringify(value);
  try { localStorage.setItem(key, text); } catch {
    clearCache(); // full, so drop old pages. Punches are never dropped.
    localStorage.setItem(key, text);
  }
}
const cacheKey = (path) => (path === '/me' ? 'cache:me' : `cache:${who}:${path}`);
const keep = (path, value) => { try { write(cacheKey(path), value); } catch { /* no room, so it just will not work offline */ } };

export function setWho(user) {
  who = user?.id ?? null;
  if (user) keep('/me', { user });
}
export function startPage(useSaved) {
  quick = useSaved;
  if (!useSaved) state.stale = false;
}

const unreachable = (err) => err.offline || err.status >= 500;

export async function get(path) {
  const saved = read(cacheKey(path));
  if (quick && saved) return saved;
  const live = api('GET', path).then((v) => { keep(path, v); return v; });
  if (!saved) return live;
  let timer;
  const late = new Promise((r) => { timer = setTimeout(r, navigator.onLine === false || state.stale ? 0 : PATIENCE, 'late'); });
  try {
    const first = await Promise.race([live.then((value) => ({ value })), late]);
    if (first !== 'late') return first.value;
  } catch (err) {
    if (!unreachable(err)) throw err;
    state.stale = true;
    return saved;
  } finally {
    clearTimeout(timer);
  }
  // Show the saved copy now and swap in the real one when it arrives
  state.stale = true;
  lagging++;
  live.catch((err) => {
    if (unreachable(err)) lagFailed = true;
  }).then(() => {
    if (--lagging) return;
    state.stale = lagFailed;
    lagFailed = false;
    hooks.fresh();
  });
  return saved;
}

/* Punches waiting to be sent */
const QUEUE = 'punches';
const PROBLEMS = 'punch-problems';
const mine = (list) => list.filter((p) => p.user === who);
export const pending = (biz) => mine(read(QUEUE, [])).filter((p) => !biz || p.biz === biz);
export const problems = (biz) => mine(read(PROBLEMS, [])).filter((p) => p.biz === biz);
const drop = (name, key) => write(name, read(name, []).filter((p) => p.key !== key));
export const dismiss = (key) => drop(PROBLEMS, key);

export function savePunch(punch) {
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
  write(QUEUE, [...read(QUEUE, []), { ...punch, key, user: who, at: Date.now() }]);
  navigator.storage?.persist?.().catch(() => {});
}

// What the clock looks like once the waiting punches are counted
export function withPending(biz) {
  for (const p of pending(biz.id)) {
    if (p.action === 'out') biz.open = null;
    else if (biz.open?.job_id !== p.job_id)
      biz.open = { job_id: p.job_id, clock_in: new Date(p.at - (p.at % 60_000)).toISOString(), note: '', pending: true };
  }
  return biz;
}

let running = null;
async function sendAll() {
  const result = { sent: 0, discarded: false };
  for (let p; (p = pending()[0]);) {
    try {
      const r = await api('POST', `/b/${p.biz}/punch`, {
        action: p.action, ...(p.job_id && { job_id: p.job_id }), key: p.key, at: p.at, sent_at: Date.now(),
      });
      result.discarded = r.discarded && p.action === 'out';
    } catch (err) {
      if (unreachable(err) || !err.status || [401, 408, 429].includes(err.status)) {
        state.failed = true;
        return result;
      }
      // The server said no for good. Keep it where the person can see it instead of losing it.
      write(PROBLEMS, [...read(PROBLEMS, []), { ...p, reason: err.message }]);
    }
    drop(QUEUE, p.key);
    result.sent++;
  }
  state.failed = false;
  return result;
}
// Punches go one at a time and in order, even with the app open in two tabs
export function flush() {
  running ??= (navigator.locks ? navigator.locks.request('punches', sendAll) : sendAll()).finally(() => { running = null; });
  return running;
}

import { $, actions, api, ApiError, closeSheets, countUp, face, forms, html, setZone, sheet, toast } from './lib.js';
import { clearCache, flush, get, hooks, pending, setWho, startPage, state } from './offline.js';
import { businessView, markTab, periodFields, rank, readPeriod } from './business.js';

let user = null;
let turn = 0;
let updateReady = false;
const app = $('#app');

export function go(path, replace = false) {
  if (updateReady) return location.assign(path);
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  scrollTo(0, 0);
  toast('');
  return render();
}
addEventListener('popstate', () => { closeSheets(); render(); });
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]:not([download])');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  closeSheets();
  go(a.getAttribute('href'));
});

const skeleton = html`<main class="skel" aria-label="Loading"><i class="tall"></i><i class="line"></i><i></i><i></i><i></i></main>`;

// Puts a new page in place. The tab bar stays put so its marker can slide.
function swap(view, slide) {
  const t = document.createElement('template');
  t.innerHTML = view;
  const nav = $('.tabs', app);
  const next = $('.tabs', t.content);
  if (nav && next && nav.dataset.biz === next.dataset.biz) {
    markTab(nav, location.pathname);
    next.remove();
    for (const el of [...app.children]) if (el !== nav) el.remove();
    nav.before(t.content);
  } else app.replaceChildren(t.content);
  if (slide === undefined) return;
  const main = $('main', app);
  main.classList.add('enter', slide > 0 ? 'fwd' : slide < 0 ? 'rev' : 'rise');
  countUp(main);
}

/*
 * slide: 1 comes in from the right, -1 from the left, 0 from below.
 * Leave it out to refresh the page someone is already on without moving anything.
 */
let shown = null;
let loading = false;
export async function render(slide, saved = false) {
  const mine = ++turn;
  loading = true;
  startPage(saved);
  const path = location.pathname;
  if (path !== shown) slide = shown === null ? 0 : Math.sign(rank(path) - rank(shown));
  let view;
  let wait;
  if (slide !== undefined && shown !== null) {
    if ($('.tabs', app)) markTab($('.tabs', app), path);
    $('main', app)?.classList.add('leave');
    // Only shows up when the page takes a moment to load
    wait = setTimeout(() => {
      $('main', app)?.replaceWith(Object.assign(document.createElement('template'), { innerHTML: skeleton }).content);
    }, 180);
  }
  try {
    if (!user && !['/login', '/signup', '/reset'].includes(path)) {
      const found = (await get('/me')).user;
      if (mine !== turn) return;
      user = found;
      setWho(user);
      sync();
    }
    const m = path.match(/^\/b\/(\d+)(?:\/(\w+))?$/);
    if (m) view = await businessView(+m[1], m[2] ?? 'clock', user);
    else if (path.startsWith('/join/')) view = await joinView(path.slice(6));
    else view = await ({ '/login': loginView, '/signup': signupView, '/reset': resetView, '/account': accountView }[path] ?? homeView)();
  } catch (err) {
    if (mine !== turn) return;
    clearTimeout(wait);
    if (err.status === 401) {
      user = null;
      clearCache();
      if (path !== '/') sessionStorage.next = path;
      return go(path.startsWith('/join/') ? '/signup' : '/login', true);
    }
    if (!(err instanceof ApiError)) console.error(err);
    view = html`<main class="narrow front"><h1>That did not load</h1><p>${err instanceof ApiError ? err.message : 'Something went wrong.'}</p>
      <div class="row"><button data-act="retry">Try again</button><a class="button plain" href="/">Go home</a></div></main>`;
  }
  clearTimeout(wait);
  // Someone may have moved to another page while this one was loading
  if (mine !== turn) return;
  loading = false;
  shown = path;
  swap(view, slide);
}

// Redraws without getting in the way of someone who is typing
const refresh = (saved) => {
  if (user && !loading && !document.activeElement?.matches('main :is(input, select, textarea)')) return render(undefined, saved);
};
hooks.fresh = () => refresh(true);

// Sends any clock ins and outs that were saved with no signal
export async function sync() {
  if (!user || !pending().length) return;
  const before = state.failed;
  const { sent, discarded } = await flush();
  if (discarded) toast('Clocked out. That was under a minute, so it was not saved.');
  else if (before && sent && !state.failed) toast('Back online. Your clock ins and outs were sent.');
  if (sent) await refresh(false);
  else if (state.failed !== before) await refresh(true);
}
addEventListener('online', async () => {
  if (pending().length) await sync();
  else if (state.stale) refresh(false);
});
setInterval(sync, 30_000);
actions.retry = () => render(0);

const signedIn = (data) => {
  user = data.user;
  setWho(user);
  sync();
  const next = sessionStorage.next || '/';
  delete sessionStorage.next;
  return go(next, true);
};

const front = (title, body) => html`<main class="narrow front">${title ? html`<h1>${title}</h1>` : html`<div class="logo">${face()}<h1><small>Clock</small>In N Out</h1></div>`}${body}</main><i class="palms" aria-hidden="true"></i>`;
const invited = () => sessionStorage.next?.startsWith('/join/') && html`<p class="note">You were invited to a business. Get into your account and you can join it.</p>`;

const loginView = () => front('', html`<p class="tagline">Fresh hours. Never frozen.</p>${invited()}
  <form data-form="login">
    <label>Email<input name="email" type="email" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <button>Log in</button>
  </form>
  <p>New here? <a href="/signup">Make an account</a></p>
  <p><a href="/reset">Forgot your password?</a></p>`);
forms.login = async (d) => signedIn(await api('POST', '/auth/login', d));

const signupView = () => front('Make an account', html`${invited()}
  <form data-form="signup">
    <label>Your name<input name="name" autocomplete="name" maxlength="60" required></label>
    <label>Email<input name="email" type="email" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="new-password" minlength="8" required><small>At least 8 characters</small></label>
    <button>Make my account</button>
  </form>
  <p>Already have one? <a href="/login">Log in</a></p>`);
forms.signup = async (d) => signedIn(await api('POST', '/auth/register', d));

const resetView = () => front('Set a new password', html`
  <p>Ask the person who set up this app. They have the reset key and can fill this in for you.</p>
  <form data-form="reset">
    <label>Email on the account<input name="email" type="email" autocomplete="off" required></label>
    <label>Reset key<input name="key" type="password" autocomplete="off" required></label>
    <label>New password<input name="password" type="password" autocomplete="new-password" minlength="8" required><small>At least 8 characters</small></label>
    <button>Save new password</button>
  </form>
  <p><a href="/login">Back to log in</a></p>`);
forms.reset = async (d) => {
  await api('POST', '/auth/reset', d);
  await go('/login');
  toast('Password changed. Log in with the new one.');
};

async function homeView() {
  const list = await get('/businesses');
  // Keep a copy of each one so it can open later with no signal
  if (!state.stale) for (const b of list) get(`/b/${b.id}`).catch(() => {});
  return html`<header class="top"><h1>Hi, ${user.name.split(' ')[0]}</h1><a href="/account">Account</a></header>
  <main class="home">
    ${state.stale && html`<p class="note">No connection. This is what was saved last time.</p>`}
    ${list.length ? html`<ul class="list">${list.map((b) => html`<li><a class="item" href="/b/${b.id}">
        <span class="grow"><strong>${b.name}</strong>
          <small>${b.is_owner ? `You own this. ${b.people} ${b.people === 1 ? 'person' : 'people'}` : `Run by ${b.owner_name}`}</small></span>
        ${pending(b.id).length > 0 ? html`<span class="tag">Waiting to send</span>` : b.working_on && html`<span class="tag on">On ${b.working_on}</span>`}</a></li>`)}</ul>`
      : html`<section class="empty"><h2>No businesses yet</h2><p>Start one if you pay people for work. If someone else runs it, join with the invite they sent you.</p></section>`}
    <div class="row">
      <button data-act="newBusiness" class="${list.length ? 'plain' : ''}">Create a business</button>
      <button data-act="joinBusiness" class="plain">Join with a code</button>
    </div>
  </main><i class="palms" aria-hidden="true"></i>`;
}

actions.newBusiness = () => sheet('Create a business', html`<form data-form="newBusiness">
  <label>Name<input name="name" maxlength="60" placeholder="Oak Street Yard Work" required></label>
  ${periodFields({ pay_period: 'monthly', period_day: 1 })}
  <button>Create it</button></form>`);
forms.newBusiness = async (d) => {
  const { id } = await api('POST', '/businesses', {
    name: d.name, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...readPeriod(d),
  });
  closeSheets();
  go(`/b/${id}/manage`);
};

actions.joinBusiness = () => sheet('Join a business', html`<form data-form="joinCode">
  <label>Invite code<input name="code" autocapitalize="characters" autocomplete="off" required></label>
  <button>Next</button></form>`);
forms.joinCode = async (d) => {
  const code = d.code.trim().split('/').pop();
  await api('GET', '/join/' + encodeURIComponent(code));
  closeSheets();
  go('/join/' + encodeURIComponent(code));
};

async function joinView(code) {
  const b = await api('GET', '/join/' + code);
  return front(`Join ${b.name}?`, html`<p>${b.owner_name} runs this business. They will be able to see and change the hours you clock here.</p>
    <button data-act="join" data-code="${code}">Join</button><p class="center"><a href="/">Not now</a></p>`);
}
actions.join = async ({ code }) => {
  const { id } = await api('POST', '/join', { code: decodeURIComponent(code) });
  go(`/b/${id}`, true);
};

const accountView = () => html`<header class="top"><a href="/" class="back">Home</a><h1>Account</h1></header>
  <main class="narrow">
    <form data-form="profile"><h2>Your name</h2>
      <label>Name<input name="name" value="${user.name}" maxlength="60" required></label>
      <p class="muted">You log in with ${user.email}</p>
      <button>Save name</button></form>
    <form data-form="password"><h2>Change password</h2>
      <input type="email" autocomplete="username" value="${user.email}" hidden>
      <label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
      <label>New password<input name="password" type="password" autocomplete="new-password" minlength="8" required></label>
      <button>Change password</button></form>
    <button class="plain" data-act="logout">Log out</button>
  </main>`;
forms.profile = async (d) => { user = (await api('PATCH', '/me', d)).user; setWho(user); toast('Saved.'); };
forms.password = async (d, form) => { await api('POST', '/me/password', d); form.reset(); toast('Password changed.'); };
actions.logout = async () => {
  if (pending().length) return toast('You have clock ins or outs that are not sent yet. Wait until you have signal, then log out.', 6000);
  await api('POST', '/auth/logout', {});
  clearCache();
  user = null;
  setWho(null);
  setZone(undefined);
  go('/login');
};

if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { updateReady = had; });
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
// Catch up when someone comes back to the app after a while, but never while they are typing
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !user) return;
  sync();
  if (!$('dialog[open]')) refresh(false);
});
render();

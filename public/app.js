import { $, actions, api, ApiError, closeSheets, forms, html, setZone, sheet, toast } from './lib.js';
import { businessView, periodFields, readPeriod } from './business.js';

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

export async function render() {
  const mine = ++turn;
  const path = location.pathname;
  let view;
  try {
    if (!user && !['/login', '/signup', '/reset'].includes(path)) {
      user = (await api('GET', '/me')).user;
      if (mine !== turn) return;
    }
    const m = path.match(/^\/b\/(\d+)(?:\/(\w+))?$/);
    if (m) view = await businessView(+m[1], m[2] ?? 'clock', user);
    else if (path.startsWith('/join/')) view = await joinView(path.slice(6));
    else view = await ({ '/login': loginView, '/signup': signupView, '/reset': resetView, '/account': accountView }[path] ?? homeView)();
  } catch (err) {
    if (mine !== turn) return;
    if (err.status === 401) {
      user = null;
      if (path !== '/') sessionStorage.next = path;
      return go(path.startsWith('/join/') ? '/signup' : '/login', true);
    }
    if (!(err instanceof ApiError)) console.error(err);
    view = html`<main class="narrow front"><h1>That did not load</h1><p>${err instanceof ApiError ? err.message : 'Something went wrong.'}</p>
      <div class="row"><button data-act="retry">Try again</button><a class="button plain" href="/">Go home</a></div></main>`;
  }
  // Someone may have moved to another page while this one was loading
  if (mine !== turn) return;
  app.innerHTML = view;
}
actions.retry = render;

const signedIn = (data) => {
  user = data.user;
  const next = sessionStorage.next || '/';
  delete sessionStorage.next;
  return go(next, true);
};

const front = (title, body) => html`<main class="narrow front"><img src="/icon.svg" alt="" width="64" height="64"><h1>${title}</h1>${body}</main>`;
const invited = () => sessionStorage.next?.startsWith('/join/') && html`<p class="note">You were invited to a business. Get into your account and you can join it.</p>`;

const loginView = () => front('ClockInnOut', html`${invited()}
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
  const list = await api('GET', '/businesses');
  return html`<header class="top"><h1>Hi, ${user.name.split(' ')[0]}</h1><a href="/account">Account</a></header>
  <main>
    ${list.length ? html`<ul class="list">${list.map((b) => html`<li><a class="item" href="/b/${b.id}">
        <span class="grow"><strong>${b.name}</strong>
          <small>${b.is_owner ? `You own this. ${b.people} ${b.people === 1 ? 'person' : 'people'}` : `Run by ${b.owner_name}`}</small></span>
        ${b.working_on && html`<span class="tag on">On ${b.working_on}</span>`}</a></li>`)}</ul>`
      : html`<section class="empty"><h2>No businesses yet</h2><p>Start one if you pay people for work. If someone else runs it, join with the invite they sent you.</p></section>`}
    <div class="row">
      <button data-act="newBusiness" class="${list.length ? 'plain' : ''}">Create a business</button>
      <button data-act="joinBusiness" class="plain">Join with a code</button>
    </div>
  </main>`;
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
    <button data-act="join" data-code="${code}">Join</button><p><a href="/">Not now</a></p>`);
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
forms.profile = async (d) => { user = (await api('PATCH', '/me', d)).user; toast('Saved.'); };
forms.password = async (d, form) => { await api('POST', '/me/password', d); form.reset(); toast('Password changed.'); };
actions.logout = async () => { await api('POST', '/auth/logout', {}); user = null; setZone(undefined); go('/login'); };

if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { updateReady = had; });
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
// Catch up when someone comes back to the app after a while, but never while they are typing
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && user && !$('dialog') && !document.activeElement?.matches('input, select, textarea')) render();
});
render();

import * as auth from './saas-auth.mjs';
import { accountPage, adminPage, authPage, consoleStyle, docsPage } from './saas-console.mjs';
import { marketingPage, marketingStyle } from './saas-marketing.mjs';

const escape = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const redirect = (path, headers = new Headers()) => {
  headers.set('Location', path);
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status: 303, headers });
};

function page(title, body, status = 200, headers = new Headers(), style = '') {
  const nonce = crypto.randomUUID();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Content-Security-Policy',
    "default-src 'none'; style-src 'nonce-" + nonce + "'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Local Commander</title>
<style nonce="${nonce}">
:root{
  color-scheme:light;
  --lc-black:#000;--lc-white:#fff;--lc-rule:#cacaca;--lc-mist:#f1f1f1;
  --lc-iron:#404040;--lc-ash:#616161;
  --lc-font:"Inter","Helvetica Neue",Arial,system-ui,sans-serif;--lc-pill:9999px;
  --lc-gutter:clamp(16px,4vw,56px);--lc-section:clamp(48px,6vw,80px)
}
*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:var(--lc-white);color:var(--lc-black);font:400 16px/1.5 var(--lc-font);overflow-wrap:break-word}
h1,h2,h3,strong,b{font-weight:400}
h1,h2,h3{margin:0;line-height:1.1}
h1{font-size:clamp(2rem,4.8vw,3rem);line-height:.97;letter-spacing:-.48px;text-transform:uppercase}
h2{font-size:clamp(1.4rem,3.2vw,2rem);letter-spacing:-.16px;text-transform:uppercase}
p{margin:0 0 1rem}
a{color:inherit;text-underline-offset:.2em}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:2px solid var(--lc-black);outline-offset:4px}
.lc-wrap{width:min(100%,1440px);margin-inline:auto;padding-inline:var(--lc-gutter)}
.lc-skip{position:absolute;z-index:1;inset-inline-start:var(--lc-gutter);top:8px;transform:translateY(-180%);padding:10px 16px;background:var(--lc-white);border:1px solid var(--lc-black)}
.lc-skip:focus{transform:none}
.lc-site-nav{border-bottom:1px solid var(--lc-rule);background:var(--lc-white)}
.lc-nav-inner{min-height:68px;display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);align-items:center;gap:16px}
.lc-wordmark{display:inline-grid;place-items:center;min-height:40px;padding:9px 16px;background:var(--lc-black);color:var(--lc-white);text-decoration:none;text-transform:uppercase;font-size:13px;letter-spacing:.09em;white-space:nowrap}
.lc-doc-link,.lc-nav-links a{display:inline-flex;align-items:center;min-height:44px;padding:0 8px;text-decoration:none;text-transform:uppercase;font-size:11px;letter-spacing:.05em}
.lc-doc-link:hover,.lc-nav-links a:hover{text-decoration:underline}
.lc-nav-links{justify-self:end;display:flex;gap:12px;align-items:center}
main.lc-wrap{padding-block:var(--lc-section)}
main.lc-wide{padding:0}
input,button,textarea{font:inherit;color:inherit}
input,textarea{width:100%;min-width:0;min-height:44px;padding:10px 12px;border:1px solid var(--lc-ash);border-radius:0;background:var(--lc-white)}
button,.lc-pill{min-height:44px;display:inline-flex;align-items:center;justify-content:center;padding:10px 22px;border:1px solid var(--lc-black);border-radius:var(--lc-pill);background:var(--lc-white);color:var(--lc-black);font-size:11px;line-height:1.15;letter-spacing:.05em;text-decoration:none;text-transform:uppercase}
button{cursor:pointer}
button:hover,.lc-pill:hover{background:var(--lc-mist)}
button.primary,.lc-pill.primary{background:var(--lc-black);color:var(--lc-white)}
button.primary:hover,.lc-pill.primary:hover{background:var(--lc-iron)}
pre{white-space:pre-wrap;overflow-wrap:anywhere}
.lc-error{max-width:36rem;display:grid;gap:18px;border:1px solid var(--lc-rule);padding:clamp(16px,4vw,32px)}
.lc-error .lc-pill{justify-self:start}
@media(max-width:40rem){
  .lc-nav-inner{grid-template-columns:1fr 1fr;gap:0 12px;padding-top:10px}
  .lc-wordmark{grid-row:1;grid-column:1/-1;justify-self:center}
  .lc-doc-link{grid-row:2;grid-column:1}
  .lc-nav-links{grid-row:2;grid-column:2;gap:4px}
  .lc-doc-link,.lc-nav-links a{padding-inline:4px}
}
${consoleStyle}${style}</style></head><body>
<a class="lc-skip" href="#main-content">Skip to content</a>
<header class="lc-site-nav"><div class="lc-wrap lc-nav-inner">
<a class="lc-doc-link" href="/docs">Docs</a>
<a class="lc-wordmark" href="/">Local Commander</a>
<nav class="lc-nav-links" aria-label="Account"><a href="/dashboard">Dashboard</a><a href="/sign-in">Sign in</a></nav>
</div></header>
<main id="main-content" class="lc-wrap${style ? ' lc-wide' : ''}">${body}</main></body></html>`, { status, headers });
}

async function boundedText(request, limit) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return text + decoder.decode();
      size += next.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('Request body too large');
      }
      text += decoder.decode(next.value, { stream: true });
    }
  } finally { reader.releaseLock(); }
}
async function formData(request) {
  if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) throw new Error('Invalid form');
  return new URLSearchParams(await boundedText(request, 8192));
}
const bad = (message, status = 400) => page('Request not completed', `<section class="lc-error"><h1>Request not completed</h1><p>${escape(message)}</p><a class="lc-pill" href="/dashboard">Back to dashboard</a></section>`, status);
const allowed = new Map([
  ['/', ['GET', 'HEAD']], ['/docs', ['GET', 'HEAD']], ['/sign-up', ['GET', 'POST']],
  ['/sign-in', ['GET', 'POST']], ['/sign-out', ['POST']], ['/dashboard', ['GET']],
  ['/dashboard/headless', ['POST']], ['/dashboard/devices/revoke', ['POST']],
  ['/admin', ['GET']], ['/admin/account', ['POST']], ['/api/host/session', ['POST']],
]);

export async function webRequest(request, env) {
  const { origin, pathname: path } = new URL(request.url);
  const method = request.method;
  const db = env.SAAS_DB;
  const signupsOpen = env.SAAS_SIGNUPS === 'open';
  if (!allowed.has(path)) return null;
  if (!allowed.get(path).includes(method)) return new Response(null, { status: 405, headers: { Allow: allowed.get(path).join(', ') } });

  if (path === '/api/host/session') {
    if (request.headers.has('Origin') || !request.headers.get('Content-Type')?.startsWith('application/json')) {
      return auth.json({ error: 'invalid_request' }, 400);
    }
    let data;
    try { data = JSON.parse(await boundedText(request, 2048)); } catch { return auth.json({ error: 'invalid_request' }, 400); }
    const email = auth.normalizeEmail(data?.account);
    if (!await auth.throttle(db, request, 'headless', email)) return auth.json({ error: 'try_later' }, 429);
    const row = await auth.loginHost(db, email, data?.password, data?.device);
    return row ? auth.json(row) : auth.json({ error: 'headless_sign_in_denied' }, 403);
  }
  if (method === 'POST' && request.headers.get('Origin') !== origin) return bad('Submit this form from Local Commander.', 403);
  if (path === '/' || path === '/docs') {
    const response = path === '/' ? page('Connect your devices', marketingPage({ signupsOpen }), 200, new Headers(), marketingStyle)
      : page('Connection guide', docsPage());
    return method === 'HEAD' ? new Response(null, { headers: response.headers }) : response;
  }
  if (path === '/sign-in' || path === '/sign-up') {
    const signup = path === '/sign-up';
    const title = signup ? 'Create account' : 'Sign in';
    if (signup && !signupsOpen) return bad('Account registration is not open on this relay.', 403);
    if (method === 'GET') return page(title, authPage(signup, '', signupsOpen));
    let form;
    try { form = await formData(request); } catch { return bad('Invalid form submission.'); }
    const email = auth.normalizeEmail(form.get('email'));
    const password = form.get('password');
    if (!await auth.throttle(db, request, signup ? 'signup' : 'signin', email)) {
      return page(title, authPage(signup, 'Too many attempts. Try again in a few minutes.', signupsOpen), 429);
    }
    if (signup && (!email || !auth.validPassword(password))) {
      return page(title, authPage(true, 'Enter an email address and a password of 15 to 256 characters.'), 400);
    }
    const account = signup ? await auth.signup(db, email, password) : await auth.signin(db, email, password);
    if (!account) return page(title, authPage(signup, signup ? 'Could not create that account. Try signing in if you already registered.'
      : 'Sign-in failed. Check your account email and password.', signupsOpen), 403);
    const headers = new Headers();
    await auth.startSession(db, account, headers);
    return redirect('/dashboard', headers);
  }
  const account = await auth.accountForSession(db, request);
  if (!account) return redirect('/sign-in');
  if (path.startsWith('/admin') && account.role !== 'platform_admin') return bad('Platform administrator access is required.', 403);
  if (path === '/sign-out') {
    await auth.endSession(db, request);
    return redirect('/sign-in', new Headers({ 'Set-Cookie': auth.cookie() }));
  }
  if (path === '/dashboard') return page('Dashboard', accountPage(account,
    await auth.listDevices(db, account), await auth.listAudit(db, account)));
  if (path === '/admin') return page('Platform admin', adminPage(await auth.listAccounts(db), await auth.listAudit(db)));
  let form;
  try { form = await formData(request); } catch { return bad('Invalid form submission.'); }
  const current = form.get('current_password');
  if (!await auth.throttle(db, request, 'manage', account.id)) return bad('Too many attempts. Try again later.', 429);
  if (!await auth.reauthenticate(db, account, current)) return bad('Your current account password did not match.', 403);
  if (path === '/dashboard/headless') {
    const mode = form.get('mode'), password = form.get('password');
    if (!['enable','disable'].includes(mode)) return bad('Choose whether to enable or disable headless mode.');
    if (mode === 'enable' && (password === current || !auth.validPassword(password))) {
      return bad('Choose a different headless password of 15 to 256 characters.');
    }
    await auth.setHeadless(db, account, mode === 'disable' ? null : password);
  } else if (path === '/dashboard/devices/revoke') {
    if (!await auth.revokeDevice(db, account, form.get('device'))) return bad('That device is not active on this account.', 404);
  } else if (path === '/admin/account') {
    const action = form.get('action');
    if (!['suspend','restore'].includes(action) || !await auth.suspendAccount(db, account, form.get('account_id'), Number(action === 'suspend'))) {
      return bad('This account cannot be changed.', 400);
    }
    return redirect('/admin');
  }
  return redirect('/dashboard');
}

export async function saasAuthorize(request, env, roleFor, deviceFor) {
  const { origin, pathname } = new URL(request.url);
  if (pathname !== '/authorize') return new Response(null, { status: 404 });
  const provider = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const requested = await provider.parseAuthRequest(request);
      const role = roleFor(requested, origin);
      if (role === "mcp" && (requested.scope.length !== 1 || requested.scope[0] !== "mcp:read")) return bad("Request only the MCP read scope.", 403);
      if (role === 'dashboard' || (role === 'host' && new URL(requested.redirectUri).origin === origin)) {
        return bad('Use the account dashboard or the updated host client.', 403);
      }
      const description = await provider.describeConsent(requested);
      const { handle, headers } = await provider.beginConsent(requested);
      const account = await auth.accountForSession(env.SAAS_DB, request);
      const identity = account ? `<p>Signed in as <strong>${escape(account.email)}</strong>.</p>` : `
<label for="email">Account email</label><input id="email" type="email" name="email" required maxlength="254" autocomplete="username">
<label for="password">Account password</label><input id="password" type="password" name="password" required maxlength="256" autocomplete="current-password">`;
      return page('Authorize connection', `<section class="lc-console"><div class="lc-panel lc-single">
<h1>Authorize ${role === 'host' ? 'this host' : 'this MCP client'}</h1>
<p>Only approve clients you trust. A connected MCP client can request tools on devices in your account, subject to device permissions.</p>
<p>Client: <strong>${escape(description.clientName || requested.clientId)}</strong></p>
<p>Scope: <code>${escape(requested.scope.join(", "))}</code></p>
<p>Return destination: <code>${escape(requested.redirectUri)}</code></p>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(handle)}">
${identity}<button class="primary" type="submit">Approve connection</button></form>
</div></section>`, 200, headers);
    }
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (request.headers.get('Origin') !== origin) return bad('Submit this form from Local Commander.', 403);
    const form = await formData(request);
    let account = await auth.accountForSession(env.SAAS_DB, request);
    if (!account) {
      const email = auth.normalizeEmail(form.get('email'));
      if (!await auth.throttle(env.SAAS_DB, request, 'signin', email)) return bad('Too many attempts.', 429);
      account = await auth.signin(env.SAAS_DB, email, form.get('password'));
    }
    if (!account) return bad('Sign-in failed. Start a new connection and check your login.', 403);
    const approved = await provider.approveConsent(request, String(form.get('handle') || ''));
    const role = roleFor(approved.request, origin);
    if (role === "mcp" && (approved.request.scope.length !== 1 || approved.request.scope[0] !== "mcp:read")) return bad("Request only the MCP read scope.", 403);
    if (role === 'dashboard' || (role === 'host' && new URL(approved.request.redirectUri).origin === origin)) {
      return bad('Use the account dashboard or the updated host client.', 403);
    }
    let device;
    if (role === 'host') {
      device = await auth.registerDevice(env.SAAS_DB, account, deviceFor(approved.request));
      if (!device || device.revoked) return bad('This device name is unavailable.', 403);
    }
    const { redirectTo } = await provider.completeAuthorization({
      request: approved.request, userId: account.id, metadata: {}, scope: approved.request.scope,
      props: { tenant: account.id, epoch: account.auth_epoch, role, ...(device ? { device: device.name, deviceId: device.id } : {}) },
    });
    return redirect(redirectTo, approved.headers);
  } catch {
    return bad('Authorization failed. Start a new connection from your client.');
  }
}

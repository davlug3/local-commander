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
<style nonce="${nonce}">body{margin:0;background:#f7f7f2;color:#213129;font:16px/1.55 system-ui,sans-serif}
.wrap{width:min(100% - 2rem,68rem);margin:auto}.site-nav .wrap{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
.site-nav{border-bottom:1px solid #d6ded7;padding:.65rem 0}nav a{display:inline-block;padding:.25rem}
main.wrap{padding:2rem 0 4rem}a{color:#174f39;text-underline-offset:.2em}
input,button{font:inherit;padding:.6rem .8rem;border:1px solid #688477;border-radius:.35rem}
input{width:100%;box-sizing:border-box;min-width:0}button{cursor:pointer;color:#174f39;background:#fff}
button.primary{background:#174f39;color:#fff}button:hover{filter:brightness(.92)}
:focus-visible{outline:3px solid #21795b;outline-offset:3px}pre{white-space:pre-wrap;overflow-wrap:anywhere}
${consoleStyle}${style}</style></head><body>
<header class="site-nav"><div class="wrap"><a href="/">Local Commander</a>
<nav aria-label="Site"><a href="/docs">Docs</a> <a href="/dashboard">Dashboard</a> <a href="/sign-in">Sign in</a></nav></div></header>
<main class="wrap">${body}</main></body></html>`, { status, headers });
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
const bad = (message, status = 400) => page('Request not completed', `<h1>Request not completed</h1><p>${escape(message)}</p><p><a href="/dashboard">Back to dashboard</a></p>`, status);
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
    const response = path === '/' ? page('Connect your devices', marketingPage(), 200, new Headers(), marketingStyle)
      : page('Connection guide', docsPage());
    return method === 'HEAD' ? new Response(null, { headers: response.headers }) : response;
  }
  if (path === '/sign-in' || path === '/sign-up') {
    const signup = path === '/sign-up';
    const title = signup ? 'Create account' : 'Sign in';
    if (signup && env.SAAS_SIGNUPS !== 'open') return bad('Account registration is not open on this relay.', 403);
    if (method === 'GET') return page(title, authPage(signup));
    let form;
    try { form = await formData(request); } catch { return bad('Invalid form submission.'); }
    const email = auth.normalizeEmail(form.get('email'));
    const password = form.get('password');
    if (!await auth.throttle(db, request, signup ? 'signup' : 'signin', email)) {
      return page(title, authPage(signup, 'Too many attempts. Try again in a few minutes.'), 429);
    }
    if (signup && (!email || !auth.validPassword(password))) {
      return page(title, authPage(true, 'Enter an email address and a password of 15 to 256 characters.'), 400);
    }
    const account = signup ? await auth.signup(db, email, password) : await auth.signin(db, email, password);
    if (!account) return page(title, authPage(signup, signup ? 'Could not create that account. Try signing in if you already registered.'
      : 'Sign-in failed. Check your account email and password.'), 403);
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

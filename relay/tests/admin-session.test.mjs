import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const ORIGIN = 'https://relay.example';
const STORAGE_KEY = 'lc-admin-session-v1';

const workerSource = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8');
const stylesMatch = workerSource.match(/const UI_STYLES = `([\s\S]*?)`;/);
assert.ok(stylesMatch, 'UI_STYLES found');
const adminStart = workerSource.indexOf('function adminDashboard() {');
const adminEnd = workerSource.indexOf('\nconst repositoryURL', adminStart);
assert.ok(adminStart >= 0 && adminEnd > adminStart);
const adminFnSource = workerSource.slice(adminStart, adminEnd);

function adminScript() {
  const html = runInNewContext(adminFnSource + '\nadminDashboard();', {
    UI_STYLES: stylesMatch[1],
    crypto: { randomUUID: () => 'nonce-test' },
    Response: class { constructor(body, init) { this.body = body; this.init = init; } },
  }).body;
  const open = html.indexOf('<script nonce="nonce-test">') + '<script nonce="nonce-test">'.length;
  const close = html.indexOf('</script>', open);
  assert.ok(open > 0 && close > open);
  return html.slice(open, close);
}

const SCRIPT = adminScript();

class El {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.textContent = '';
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.type = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  focus() {}
  select() {}
}

function textOf(el) {
  return (el.textContent || '') + el.children.map(textOf).join('');
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
  };
}

async function flush(rounds = 30) {
  for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve));
}

function makeBackend() {
  const state = {
    calls: [],
    validAccess: new Map([['at-1', 'sess-1']]),
    validRefresh: new Map([['rt-1', 'sess-1']]),
    revoked: [],
    nextId: 2,
    meStatus: 200,
    devices: [{ name: 'laptop', active: true, enrolledAt: Date.now(), lastSeen: Date.now(), sessionExpiresAt: Date.now() + 3600_000 }],
    extendQueue: [],
    extendCalls: [],
  };

  function json(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, async json() { return body; } };
  }

  async function fetchMock(path, options = {}) {
    const method = options.method || 'GET';
    const headers = options.headers || {};
    const bodyText = options.body !== undefined ? String(options.body) : '';
    const params = new URLSearchParams(bodyText);
    state.calls.push({ path, method, headers, params, rawBody: bodyText });

    if (path === '/register') {
      const reg = JSON.parse(bodyText);
      assert.ok(reg.grant_types.includes('refresh_token'), 'admin client requests refresh_token grant');
      return json({ client_id: 'client-admin-1' });
    }

    if (path === '/token') {
      if (!params.get('grant_type') && params.get('token')) {
        state.revoked.push(params.get('token'));
        state.validRefresh.delete(params.get('token'));
        return json({}, 200);
      }
      if (params.get('grant_type') === 'authorization_code') {
        assert.equal(params.get('resource'), ORIGIN + '/mcp');
        return json({
          access_token: 'at-1', refresh_token: 'rt-1', token_type: 'bearer', expires_in: 3600,
          scope: 'dashboard:read',
        });
      }
      if (params.get('grant_type') === 'refresh_token') {
        const rt = params.get('refresh_token');
        assert.equal(params.get('resource'), ORIGIN + '/mcp');
        if (!state.validRefresh.has(rt)) return json({ error: 'invalid_grant' }, 400);
        const sessionId = state.validRefresh.get(rt);
        const n = state.nextId++;
        const nextRt = `rt-${n}`, nextAt = `at-${n}`;
        // Rotate refresh token like workers-oauth-provider.
        state.validRefresh.delete(rt);
        state.validRefresh.set(nextRt, sessionId);
        state.validAccess.set(nextAt, sessionId);
        return json({ access_token: nextAt, refresh_token: nextRt, token_type: 'bearer', expires_in: 3600 });
      }
      return json({ error: 'unsupported_grant_type' }, 400);
    }

    const auth = (headers.Authorization || '').replace(/^Bearer /, '');
    if (path === '/admin/me' || path === '/admin/devices') {
      if (path === '/admin/me' && state.meStatus !== 200) return json({ error: 'forbidden' }, state.meStatus);
      if (!state.validAccess.has(auth)) return json({ error: 'unauthorized' }, 401);
      if (path === '/admin/me') {
        return json({ id: '112188845', login: 'davlug3', name: 'Dav Lug' });
      }
      if (path === '/admin/devices') return json({ devices: state.devices });
    }
    if (path === '/admin/devices/extend' && method === 'POST') {
      if (!state.validAccess.has(auth)) return json({ error: 'unauthorized' }, 401);
      const body = JSON.parse(bodyText);
      state.extendCalls.push(body);
      const next = state.extendQueue.length
        ? state.extendQueue.shift()
        : { ok: true, device: body.device, extendedGrants: 1, sessionExpiresAt: Date.now() + 30 * 86400_000, expiresAt: Date.now() + 30 * 86400_000 };
      return json(next);
    }
    if (path === '/admin/enrollments') {
      if (!state.validAccess.has(auth)) return json({ error: 'unauthorized' }, 401);
      return json({ token: 'K'.repeat(43), device: 'laptop', expiresAt: Date.now() + 300_000 });
    }

    throw new Error('Unexpected fetch: ' + path);
  }

  return { state, fetchMock };
}

function loadPage({ localStorage, sessionStorage, search = '' }, fetchMock) {
  const ids = {};
  for (const id of [
    'state', 'sign-in', 'controls', 'identity', 'token', 'one-liner', 'token-panel',
    'devices', 'device', 'token-device', 'token-device-name', 'expiry', 'enroll', 'copy', 'copy-cmd', 'sign-out',
  ]) ids[id] = new El(id === 'devices' ? 'ul' : 'div');
  ids.controls.hidden = true;
  ids.identity.hidden = true;
  ids['token-panel'].hidden = true;
  ids.device.value = 'laptop';

  const location = {
    origin: ORIGIN, pathname: '/admin', search, href: ORIGIN + '/admin' + search,
    assignedTo: '',
    assign(target) { this.assignedTo = target; },
  };
  const sandbox = {
    document: {
      querySelector(selector) {
        const el = ids[selector.slice(1)];
        assert.ok(el, 'element exists for ' + selector);
        return el;
      },
      createElement: tag => new El(tag),
    },
    localStorage,
    sessionStorage,
    location,
    history: { replaceState(_a, _b, url) { location.pathname = url; location.search = ''; } },
    navigator: {},
    fetch: fetchMock,
    crypto: globalThis.crypto,
    TextEncoder,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    URL,
    URLSearchParams,
  };
  runInNewContext(SCRIPT, sandbox);
  return { ids, location };
}

test('admin sign-in persists across page reload via stored refresh token', async () => {
  const { state, fetchMock } = makeBackend();
  const localStorage = makeStorage();

  // 1. First visit: no session yet -> Sign in button shown.
  const ss = makeStorage();
  const first = loadPage({ localStorage, sessionStorage: ss, search: '' }, fetchMock);
  await flush();
  assert.equal(first.ids['sign-in'].hidden, false);
  assert.equal(first.ids.controls.hidden, true);

  // Click Sign in -> registers client with refresh_token and redirects to /authorize.
  await first.ids['sign-in'].onclick();
  assert.ok(first.location.assignedTo.startsWith('/authorize?'), 'redirected to /authorize');
  const authorizeUrl = new URL(first.location.assignedTo, ORIGIN);
  assert.equal(authorizeUrl.searchParams.get('scope'), 'dashboard:read');
  assert.equal(authorizeUrl.searchParams.get('resource'), ORIGIN + '/mcp');

  // 2. Return from OAuth redirect in the same tab (sessionStorage kept, localStorage kept).
  assert.ok(ss.getItem('lc-admin-oauth'), 'PKCE state stored in sessionStorage');
  const pending = JSON.parse(ss.getItem('lc-admin-oauth'));
  const callbackSearch = `?code=auth-code&state=${pending.state}&iss=${encodeURIComponent(ORIGIN)}`;
  const returned = loadPage({ localStorage, sessionStorage: ss, search: callbackSearch }, fetchMock);
  await flush();

  assert.equal(returned.ids.controls.hidden, false, 'admin controls shown after OAuth callback');
  assert.equal(returned.ids['sign-in'].hidden, true, 'sign-in button hidden after login');
  assert.ok(textOf(returned.ids.identity).includes('@davlug3'), 'identity shows GitHub username');
  assert.ok(textOf(returned.ids.identity).includes('Dav Lug'), 'identity shows GitHub name');

  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  assert.equal(saved.client_id, 'client-admin-1');
  assert.equal(saved.access_token, 'at-1');
  assert.equal(saved.refresh_token, 'rt-1');
  assert.ok(saved.expires_at > Date.now());

  // 3. Full page reload (brand new JS memory, fresh sessionStorage, same localStorage).
  state.calls.length = 0;
  const reloaded = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();

  assert.equal(reloaded.ids.controls.hidden, false, 'controls restored without signing in again');
  assert.equal(reloaded.ids['sign-in'].hidden, true, 'sign-in stays hidden on reload');
  assert.equal(textOf(reloaded.ids['#state'.slice(1)]), 'Signed in with GitHub as @davlug3.');
  assert.ok(!state.calls.some(c => c.path === '/token'), 'no token exchange needed while access token is fresh');
  assert.ok(!state.calls.some(c => c.path === '/register'), 'no client re-registration on reload');
});

test('expired access token reloads via refresh grant and persists rotated refresh token', async () => {
  const { state, fetchMock } = makeBackend();
  const localStorage = makeStorage({
    [STORAGE_KEY]: JSON.stringify({
      client_id: 'client-admin-1', access_token: 'stale-at', refresh_token: 'rt-1', expires_at: Date.now() - 1000,
    }),
  });

  const page = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();

  assert.equal(page.ids.controls.hidden, false);
  assert.equal(page.ids['sign-in'].hidden, true);
  const tokenCalls = state.calls.filter(c => c.path === '/token');
  assert.equal(tokenCalls.length, 1);
  assert.equal(tokenCalls[0].params.get('grant_type'), 'refresh_token');

  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  assert.notEqual(saved.refresh_token, 'rt-1', 'rotated refresh token replaced old one');
  assert.equal(saved.access_token, 'at-2');
  assert.ok(saved.expires_at > Date.now());

  // And an action later with an invalidated access token auto-refreshes once on 401.
  state.validAccess.clear();
  page.ids.device.value = 'laptop';
  await page.ids.enroll.onsubmit({ preventDefault() {}, submitter: new El('button') });
  await flush();
  assert.equal(page.ids['token-panel'].hidden, false, 'action succeeded after automatic token refresh');
  assert.equal(JSON.parse(localStorage.getItem(STORAGE_KEY)).access_token, 'at-3');
});

test('rejected refresh token clears persisted session and prompts sign-in', async () => {
  const { fetchMock } = makeBackend();
  const localStorage = makeStorage({
    [STORAGE_KEY]: JSON.stringify({
      client_id: 'client-admin-1', access_token: 'stale-at', refresh_token: 'revoked-rt', expires_at: Date.now() - 1000,
    }),
  });

  const page = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();

  assert.equal(localStorage.getItem(STORAGE_KEY), null, 'invalid session removed from localStorage');
  assert.equal(page.ids.controls.hidden, true);
  assert.equal(page.ids['sign-in'].hidden, false);
  assert.match(page.ids.state.textContent, /Saved GitHub session expired/);
});

test('sign out clears localStorage, revokes refresh token on server, and stays signed out on reload', async () => {
  const { state, fetchMock } = makeBackend();
  const localStorage = makeStorage({
    [STORAGE_KEY]: JSON.stringify({
      client_id: 'client-admin-1', access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 3600_000,
    }),
  });

  const page = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();
  assert.equal(page.ids.controls.hidden, false);

  state.calls.length = 0;
  await page.ids['sign-out'].onclick();
  await flush();

  assert.equal(localStorage.getItem(STORAGE_KEY), null);
  assert.equal(page.ids.controls.hidden, true);
  assert.equal(page.ids['sign-in'].hidden, false);
  assert.equal(page.ids.identity.hidden, true);
  const revokeCalls = state.calls.filter(c => c.path === '/token' && c.params.get('token'));
  assert.equal(revokeCalls.length, 1);
  assert.equal(revokeCalls[0].params.get('token'), 'rt-1');
  assert.equal(revokeCalls[0].params.get('token_type_hint'), 'refresh_token');
  assert.equal(state.validRefresh.size, 0, 'server revoked refresh token');
  assert.deepEqual(state.revoked, ['rt-1']);

  const reloaded = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();
  assert.equal(reloaded.ids.controls.hidden, true);
  assert.equal(reloaded.ids['sign-in'].hidden, false);
});

function findButton(el, label) {
  if (el.tagName === 'button' && el.textContent === label) return el;
  for (const child of el.children) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

test('dashboard Extend session extends a live device session in place without showing a token', async () => {
  const { state, fetchMock } = makeBackend();
  const localStorage = makeStorage({
    [STORAGE_KEY]: JSON.stringify({ client_id: 'client-admin-1', access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 3600_000 }),
  });

  const page = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();

  const extendBtn = findButton(page.ids.devices, 'Extend session');
  assert.ok(extendBtn, 'active device row renders an Extend session button');
  assert.ok(textOf(page.ids.devices).includes('Session expires'), 'device row shows session expiry');

  state.extendQueue.push({ ok: true, device: 'laptop', extendedGrants: 1, sessionExpiresAt: Date.now() + 30 * 86400_000, expiresAt: Date.now() + 30 * 86400_000 });
  await extendBtn.onclick();
  await flush();

  assert.deepEqual(state.extendCalls, [{ device: 'laptop' }]);
  assert.match(page.ids.state.textContent, /Extended session for laptop until/);
  assert.match(page.ids.state.textContent, /no restart or new token needed/);
  assert.equal(page.ids['token-panel'].hidden, true, 'token panel stays hidden when session was extended in place');
});

test('dashboard Extend session shows fresh one-line token when previous session already expired', async () => {
  const { state, fetchMock } = makeBackend();
  const localStorage = makeStorage({
    [STORAGE_KEY]: JSON.stringify({ client_id: 'client-admin-1', access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 3600_000 }),
  });

  const page = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();
  const extendBtn = findButton(page.ids.devices, 'Extend session');
  assert.ok(extendBtn);

  state.extendQueue.push({
    ok: true, device: 'laptop', extendedGrants: 0, sessionExpiresAt: null,
    token: 'K'.repeat(43), expiresAt: Date.now() + 300_000,
  });
  await extendBtn.onclick();
  await flush();

  assert.equal(page.ids['token-panel'].hidden, false, 'token panel shown for re-enrollment token');
  assert.equal(page.ids.token.value, 'K'.repeat(43));
  assert.ok(page.ids['one-liner'].value.includes('LOCAL_COMMANDER_KEY="' + 'K'.repeat(43) + '"'));
  assert.match(page.ids['one-liner'].value, /--device laptop /);
  assert.match(page.ids.state.textContent, /previous session for laptop had already expired/);
});

test('allowlist removal (403 on /admin/me) discards stored session', async () => {
  const { state, fetchMock } = makeBackend();
  state.meStatus = 403;
  const localStorage = makeStorage({
    [STORAGE_KEY]: JSON.stringify({
      client_id: 'client-admin-1', access_token: 'at-1', refresh_token: 'rt-1', expires_at: Date.now() + 3600_000,
    }),
  });

  const page = loadPage({ localStorage, sessionStorage: makeStorage(), search: '' }, fetchMock);
  await flush();

  assert.equal(localStorage.getItem(STORAGE_KEY), null);
  assert.equal(page.ids.controls.hidden, true);
  assert.equal(page.ids['sign-in'].hidden, false);
});

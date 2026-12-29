import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantMatchesDevice, handleAdminRequest, handleHeadlessAuthorize } from '../auth.mjs';

const ORIGIN = 'https://relay.example';
const ENV = {
  RELAY_ORIGIN: ORIGIN,
  GH_ACCOUNT_ID: '112188845',
  GH_CLIENT_ID: 'gh-client',
  GH_CLIENT_SECRET: 'gh-secret',
};

const workerSource = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8');
const start = workerSource.indexOf('export class Relay extends DurableObject {');
const end = workerSource.indexOf('\nfunction remoteDashboard()', start);
const Relay = runInNewContext(
  workerSource.slice(start, end).replace('export class Relay', 'class Relay') + '\nRelay',
  {
    DurableObject: class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } },
    json: (value, status = 200) => Response.json(value, { status }),
    devicePattern: /^[a-z0-9][a-z0-9-]{0,31}$/,
    resultContent: () => null,
    shellSchema: { name: 'run_shell_command' },
    setTimeout,
    clearTimeout,
    Date,
    Response,
    Request,
    URL,
  },
);

function makeDurableObject() {
  const values = new Map();
  const storage = {
    get: async key => values.get(key),
    put: async (key, value) => { values.set(key, value); },
    delete: async key => values.delete(key),
    list: async ({ prefix, limit = 256 }) => new Map([...values].filter(([k]) => k.startsWith(prefix)).slice(0, limit)),
  };
  const ctx = { storage, blockConcurrencyWhile: callback => callback() };
  const instance = new Relay(ctx, {});
  return {
    values,
    call: (path, body) => instance.fetch(new Request('https://do.internal' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })),
  };
}

function makeKv(initial = {}) {
  const store = new Map();
  const puts = [];
  for (const [key, record] of Object.entries(initial)) {
    store.set(key, { value: record.grant, expiration: record.expiration ?? Math.floor(Date.now() / 1000) + 3600, metadata: record.metadata });
  }
  return {
    store,
    puts,
    async get(key, opts) {
      const entry = store.get(key);
      if (!entry) return null;
      return opts?.type === 'json' ? entry.value : JSON.stringify(entry.value);
    },
    async put(key, value, opts = {}) {
      puts.push({ key, value: JSON.parse(value), opts });
      store.set(key, { value: JSON.parse(value), expiration: opts.expiration ?? null, metadata: opts.metadata });
    },
    async list({ prefix }) {
      return {
        keys: [...store.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })),
        list_complete: true,
      };
    },
  };
}

function adminDeps({ doState = {}, tokenInfo = null, kv } = {}) {
  const relayCalls = [];
  const kvMock = kv || makeKv();
  return {
    kv: kvMock,
    env: { ...ENV, OAUTH_KV: kvMock },
    relayCalls,
    deps: {
      verifyToken: async () => tokenInfo ?? {
        userId: '112188845',
        audience: ORIGIN + '/mcp',
        scope: ['dashboard:read'],
        grant: { props: { owner: true, admin: true, role: 'dashboard' } },
      },
      relay: async (path, data) => {
        relayCalls.push({ path, data });
        if (path === '/devices/get') return Response.json({ record: doState[data.device] ?? null });
        if (path === '/devices/list-managed') return Response.json({ devices: Object.values(doState) });
        if (path === '/enrollment/create') return Response.json({ ok: true, device: data.device });
        if (path === '/enrollment/attach-grant') return Response.json({ ok: true });
        if (path === '/devices/revoke') return Response.json({ ok: true });
        throw new Error('Unexpected relay call: ' + path);
      },
    },
  };
}

function adminPost(path, body, origin = ORIGIN) {
  return new Request(ORIGIN + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
}

test('grantMatchesDevice matches only host grants for the exact device redirect', () => {
  const hostGrant = { scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/laptop` };
  assert.equal(grantMatchesDevice(hostGrant, ORIGIN, 'laptop'), true);
  assert.equal(grantMatchesDevice(hostGrant, ORIGIN, 'other'), false);
  assert.equal(grantMatchesDevice(hostGrant, 'https://evil.example', 'laptop'), false);
  assert.equal(grantMatchesDevice({ ...hostGrant, redirectUri: `${ORIGIN}/headless/laptop?x=1` }, ORIGIN, 'laptop'), false);
  assert.equal(grantMatchesDevice({ ...hostGrant, scope: ['dashboard:read'] }, ORIGIN, 'laptop'), false);

  const loopback = { scope: ['host:connect'], redirectUri: 'http://127.0.0.1:54321/callback/laptop' };
  assert.equal(grantMatchesDevice(loopback, ORIGIN, 'laptop'), true);
  assert.equal(grantMatchesDevice({ scope: ['host:connect'], redirectUri: 'http://127.0.0.1:54321/callback' }, ORIGIN, 'default'), true);
  assert.equal(grantMatchesDevice({ scope: ['host:connect'], redirectUri: 'https://127.0.0.1:54321/callback/laptop' }, ORIGIN, 'laptop'), false);
});

test('headless authorize attaches oauth grant id to managed device record (non-fatal on failure)', async () => {
  const provider = {
    async parseAuthRequest(request) {
      const p = new URL(request.url).searchParams;
      return {
        redirectUri: p.get('redirect_uri'),
        scope: (p.get('scope') || '').split(' ').filter(Boolean),
        codeChallenge: p.get('code_challenge'),
        codeChallengeMethod: p.get('code_challenge_method'),
        state: p.get('state'),
      };
    },
    async completeAuthorization() {
      return { redirectTo: `${ORIGIN}/headless/colab?code=112188845:AbCdEfGhIjKlMn12:secretpart1234567890123456789012&state=${'s'.repeat(43)}` };
    },
  };
  const raw = JSON.stringify({
    client_id: 'c1', redirect_uri: `${ORIGIN}/headless/colab`, resource: `${ORIGIN}/mcp`,
    response_type: 'code', scope: 'host:connect', state: 's'.repeat(43),
    code_challenge: 'c'.repeat(43), code_challenge_method: 'S256', enrollment_token: 'T'.repeat(43),
  });

  const calls = [];
  const res = await handleHeadlessAuthorize(provider, raw, ENV, async (path, data) => {
    calls.push({ path, data });
    if (path === '/enrollment/redeem') return Response.json({ ok: true, createdBy: '112188845' });
    return Response.json({ ok: true });
  });
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, '/enrollment/attach-grant');
  assert.equal(calls[1].data.device, 'colab');
  assert.equal(calls[1].data.grantId, 'AbCdEfGhIjKlMn12');
  assert.equal(calls[1].data.userId, '112188845');
  assert.equal(calls[1].data.enrollmentId, calls[0].data.enrollmentId);

  // Attach failure still returns the authorization code (session extension falls back to lookup).
  const flaky = await handleHeadlessAuthorize(provider, raw, ENV, async path => {
    if (path === '/enrollment/redeem') return Response.json({ ok: true, createdBy: '112188845' });
    return Response.json({ error: 'stale_enrollment' }, 409);
  });
  assert.equal(flaky.status, 200);
  assert.equal(typeof (await flaky.json()).code, 'string');
});

test('Relay DO /enrollment/attach-grant and /devices/get guard enrollmentId and active status', async () => {
  const doMock = makeDurableObject();
  const body = { tokenHash: 'a'.repeat(64), device: 'laptop', createdBy: '112188845', expiresAt: Date.now() + 60_000 };
  assert.equal((await doMock.call('/enrollment/create', body)).status, 200);
  const enrId = '11111111-1111-4111-8111-111111111111';
  assert.equal((await doMock.call('/enrollment/redeem', {
    tokenHash: body.tokenHash, device: 'laptop', enrollmentId: enrId,
  })).status, 200);

  const grantId = 'AbCdEfGhIjKlMn12';
  assert.equal((await doMock.call('/enrollment/attach-grant', {
    device: 'laptop', enrollmentId: 'stale-enr', userId: '112188845', grantId,
  })).status, 409);
  assert.equal((await doMock.call('/enrollment/attach-grant', {
    device: 'laptop', enrollmentId: enrId, userId: '112188845', grantId: 'bad',
  })).status, 400);

  const attached = await doMock.call('/enrollment/attach-grant', {
    device: 'laptop', enrollmentId: enrId, userId: '112188845', grantId,
  });
  assert.equal(attached.status, 200);

  const got = await (await doMock.call('/devices/get', { device: 'laptop' })).json();
  assert.equal(got.record.oauthGrantId, grantId);
  assert.equal(got.record.oauthUserId, '112188845');
  assert.equal(got.record.enrolledBy, '112188845');

  await doMock.call('/heartbeat', { device: 'laptop' });
  const listed = await (await doMock.call('/devices/list-managed', {})).json();
  assert.equal(listed.devices.length, 1);
  assert.equal(listed.devices[0].oauthGrantId, grantId);
  assert.equal(typeof listed.devices[0].lastSeen, 'number');
});

test('GET /admin/devices reports live sessionExpiresAt and hides internal grant ids', async () => {
  const futureSec = Math.floor(Date.now() / 1000) + 10 * 86400;
  const pastSec = Math.floor(Date.now() / 1000) - 60;
  const kv = makeKv({
    'grant:112188845:LiveGrant0000001': { grant: { scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/laptop`, expiresAt: futureSec, clientId: 'c-laptop' } },
    'grant:112188845:DeadGrant0000001': { grant: { scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/expired-pc`, expiresAt: pastSec, clientId: 'c-exp' } },
    'grant:112188845:LegacyListGrant01': { grant: { scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/legacy-pc`, expiresAt: futureSec - 3600, clientId: 'c-legacy' } },
  });
  const doState = {
    laptop: { name: 'laptop', active: true, enrolledBy: '112188845', enrollmentId: 'e1', oauthGrantId: 'LiveGrant0000001', oauthUserId: '112188845' },
    'expired-pc': { name: 'expired-pc', active: true, enrolledBy: '112188845', enrollmentId: 'e2', oauthGrantId: 'DeadGrant0000001', oauthUserId: '112188845' },
    revoked: { name: 'revoked', active: false, enrolledBy: '112188845', enrollmentId: 'e3', oauthGrantId: 'LiveGrant0000001', oauthUserId: '112188845' },
    legacy: { name: 'legacy-pc', active: true, enrolledBy: '112188845', enrollmentId: 'e4' },
  };
  const { deps, env } = adminDeps({ doState, kv });
  const res = await handleAdminRequest(new Request(ORIGIN + '/admin/devices', { headers: { Authorization: 'Bearer tok' } }), env, deps);
  assert.equal(res.status, 200);
  const { devices } = await res.json();
  const byName = Object.fromEntries(devices.map(d => [d.name, d]));
  assert.equal(byName.laptop.sessionExpiresAt, futureSec * 1000);
  assert.equal(byName['expired-pc'].sessionExpiresAt, null);
  assert.equal(byName.revoked.sessionExpiresAt, null);
  assert.equal(byName['legacy-pc'].sessionExpiresAt, (futureSec - 3600) * 1000, 'legacy devices show expiry via prefix lookup');
  assert.ok(devices.every(d => !('oauthGrantId' in d) && !('oauthUserId' in d)));
});

test('POST /admin/devices/extend extends live OAuth grant in place without rotating refresh token', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const oldExpiry = nowSec + 3600; // 1 hour left
  const grantKey = 'grant:112188845:LiveGrant0000002';
  const kv = makeKv({
    [grantKey]: {
      grant: {
        id: 'LiveGrant0000002', clientId: 'client-laptop', userId: '112188845',
        scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/laptop`, resource: `${ORIGIN}/mcp`,
        refreshTokenId: 'keep-this-refresh-hash', encryptedProps: 'enc-blob', expiresAt: oldExpiry,
      },
      expiration: oldExpiry,
      metadata: { clientId: 'client-laptop', resource: `${ORIGIN}/mcp` },
    },
    'grant:112188845:OtherDeviceGrant1': {
      grant: { id: 'OtherDeviceGrant1', clientId: 'client-other', scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/other`, expiresAt: oldExpiry },
    },
  });
  const doState = {
    laptop: { name: 'laptop', active: true, enrolledBy: '112188845', enrollmentId: 'e1', oauthGrantId: 'LiveGrant0000002', oauthUserId: '112188845' },
  };
  const { deps, env, relayCalls } = adminDeps({ doState, kv });
  const res = await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'laptop' }), env, deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.extendedGrants, 1);
  assert.equal(body.token, undefined, 'no new token minted when existing grant is extended');
  assert.ok(body.sessionExpiresAt > Date.now() + 29 * 86400_000 && body.sessionExpiresAt <= Date.now() + 30 * 86400_000);

  assert.equal(kv.puts.length, 1);
  const write = kv.puts[0];
  assert.equal(write.key, grantKey);
  assert.equal(write.value.refreshTokenId, 'keep-this-refresh-hash', 'existing refresh token stays valid');
  assert.equal(write.value.encryptedProps, 'enc-blob');
  assert.equal(write.value.expiresAt, Math.floor(write.opts.expiration));
  assert.deepEqual(write.opts.metadata, { clientId: 'client-laptop', resource: `${ORIGIN}/mcp` });
  assert.deepEqual(write.opts.expiration, Math.floor(body.sessionExpiresAt / 1000));
  assert.equal(kv.store.get('grant:112188845:OtherDeviceGrant1').value.expiresAt, oldExpiry, 'other device untouched');
  assert.ok(!relayCalls.some(c => c.path === '/enrollment/create'));
  assert.ok(!relayCalls.some(c => c.path === '/enrollment/attach-grant'), 'already-attached grant needs no re-attach');
});

test('POST /admin/devices/extend extends legacy interactive grants via prefix lookup and attaches grant id', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const oldExpiry = nowSec + 1200;
  const legacyKey = 'grant:112188845:LegacyLoopback001';
  const kv = makeKv({
    [legacyKey]: {
      grant: { id: 'LegacyLoopback001', clientId: 'client-loop', scope: ['host:connect'], redirectUri: 'http://127.0.0.1:41234/callback/laptop', expiresAt: oldExpiry },
    },
    'grant:112188845:OtherDeviceGrant2': {
      grant: { id: 'OtherDeviceGrant2', clientId: 'client-other', scope: ['host:connect'], redirectUri: 'http://127.0.0.1:41235/callback/workstation', expiresAt: oldExpiry },
    },
    'grant:112188845:DashboardGrant0001': {
      grant: { id: 'DashboardGrant0001', clientId: 'client-dash', scope: ['dashboard:read'], redirectUri: `${ORIGIN}/admin`, expiresAt: oldExpiry },
    },
  });
  const doState = { laptop: { name: 'laptop', active: true, enrolledBy: '112188845', enrollmentId: 'e1' } };
  const { deps, env, relayCalls } = adminDeps({ doState, kv });
  const res = await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'laptop' }), env, deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.extendedGrants, 1);
  assert.equal(kv.store.get(legacyKey).value.expiresAt, Math.floor(body.sessionExpiresAt / 1000));
  assert.equal(kv.store.get('grant:112188845:OtherDeviceGrant2').value.expiresAt, oldExpiry);
  assert.equal(kv.store.get('grant:112188845:DashboardGrant0001').value.expiresAt, oldExpiry);
  const attach = relayCalls.find(c => c.path === '/enrollment/attach-grant');
  assert.ok(attach);
  assert.equal(attach.data.grantId, 'LegacyLoopback001');
  assert.equal(attach.data.enrollmentId, 'e1');
});

test('POST /admin/devices/extend mints a fresh one-time token when the OAuth grant already expired', async () => {
  const pastSec = Math.floor(Date.now() / 1000) - 120;
  const kv = makeKv({
    'grant:112188845:ExpiredGrant00001': {
      grant: { id: 'ExpiredGrant00001', clientId: 'c1', scope: ['host:connect'], redirectUri: `${ORIGIN}/headless/laptop`, expiresAt: pastSec },
    },
  });
  const doState = {
    laptop: { name: 'laptop', active: true, enrolledBy: '112188845', enrollmentId: 'e1', oauthGrantId: 'ExpiredGrant00001', oauthUserId: '112188845' },
  };
  const { deps, env, relayCalls } = adminDeps({ doState, kv });
  const res = await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'laptop' }), env, deps);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.extendedGrants, 0);
  assert.equal(body.sessionExpiresAt, null);
  assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(body.device, 'laptop');
  assert.ok(body.expiresAt > Date.now() + 4 * 60_000 && body.expiresAt <= Date.now() + 5 * 60_000);
  assert.equal(kv.puts.length, 0, 'expired grant is not resurrected');
  const create = relayCalls.find(c => c.path === '/enrollment/create');
  assert.ok(create);
  assert.equal(create.data.device, 'laptop');
  assert.equal(create.data.createdBy, '112188845');
});

test('POST /admin/devices/extend rejects revoked, missing, invalid, cross-origin, and non-allowlisted callers', async () => {
  const baseRecord = { name: 'laptop', active: true, enrolledBy: '112188845', enrollmentId: 'e1' };

  const revoked = adminDeps({ doState: { laptop: { ...baseRecord, active: false } } });
  const revokedRes = await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'laptop' }), ENV, revoked.deps);
  assert.equal(revokedRes.status, 403);
  assert.deepEqual(await revokedRes.json(), { error: 'device_revoked' });
  assert.equal(revoked.kv.puts.length, 0);
  assert.ok(!revoked.relayCalls.some(c => c.path === '/enrollment/create'));

  const missing = adminDeps({ doState: {} });
  assert.equal((await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'ghost' }), ENV, missing.deps)).status, 404);

  const invalid = adminDeps({ doState: { laptop: baseRecord } });
  assert.equal((await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'BAD DEVICE' }), ENV, invalid.deps)).status, 400);
  assert.equal(invalid.relayCalls.length, 0);

  const crossOrigin = adminDeps({ doState: { laptop: baseRecord } });
  assert.equal((await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'laptop' }, 'https://evil.example'), ENV, crossOrigin.deps)).status, 403);
  assert.equal(crossOrigin.relayCalls.length, 0);

  const nonAllowlisted = adminDeps({ doState: { laptop: baseRecord } });
  nonAllowlisted.deps.verifyToken = async () => ({
    userId: '999999', audience: ORIGIN + '/mcp', scope: ['dashboard:read'],
    grant: { props: { owner: true, admin: true, role: 'dashboard' } },
  });
  assert.equal((await handleAdminRequest(adminPost('/admin/devices/extend', { device: 'laptop' }), ENV, nonAllowlisted.deps)).status, 403);
  assert.equal(nonAllowlisted.relayCalls.length, 0);
});

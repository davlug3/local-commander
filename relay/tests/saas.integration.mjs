import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const origin = 'https://local-commander.test';
const runtime = await build({
  entryPoints: [new URL('../worker.mjs', import.meta.url).pathname],
  bundle: true, write: false, format: 'esm', platform: 'node', external: ['cloudflare:workers'],
});
const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1',
  modules: true, script: runtime.outputFiles[0].text,
  compatibilityDate: '2026-11-01', compatibilityFlags: ['nodejs_compat'],
  d1Databases: ['SAAS_DB'], kvNamespaces: ['OAUTH_KV'],
  durableObjects: { RELAY: { className: 'Relay', useSQLite: true } },
  bindings: { RELAY_ORIGIN: origin, SAAS_MODE: 'enabled', SAAS_SIGNUPS: 'open' },
}));
const userPass = 'Synthetic Account Passphrase 481';
const headlessPass = 'Synthetic Device Passphrase 912';
const rotatedPass = 'Rotated Headless Passphrase 287';

const hit = (path, opts = {}) => mf.dispatchFetch(origin + path, { redirect: 'manual', ...opts });
const post = (path, data, { cookie, bearer, json = false, site = origin } = {}) => hit(path, {
  method: 'POST', headers: {
    'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded',
    ...(json ? {} : { origin: site }), ...(cookie ? { cookie } : {}), ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
  },
  body: json ? JSON.stringify(data) : new URLSearchParams(data).toString(),
});
const cookieFrom = res => res.headers.getSetCookie().map(s => s.split(';')[0]).join('; ');
async function expect(res, status) {
  assert.equal(res.status, status, status === res.status ? '' : (await res.text()).slice(0, 1000));
  return res;
}
async function signup(email) {
  const res = await expect(await post('/sign-up', { email, password: userPass }), 303);
  assert.match(res.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  return cookieFrom(res);
}
const host = (account, password, device = 'shared') =>
  post('/api/host/session', { account, password, device }, { json: true });
const rpc = (bearer, method, params) =>
  post('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { bearer, json: true });

async function mcpGrant(cookie) {
  const redirect_uri = 'https://client.example.test/callback';
  const client = await (await expect(await post('/register', {
    client_name: 'Integration Test MCP Client', redirect_uris: [redirect_uri],
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, { json: true }), 201)).json();
  const verifier = randomBytes(48).toString('base64url');
  const authorize = await expect(await hit('/authorize?' + new URLSearchParams({
    client_id: client.client_id, redirect_uri, resource: origin + '/mcp', response_type: 'code',
    scope: 'mcp:read', state: 'synthetic-test-state',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }), { headers: { cookie } }), 200);
  const body = await authorize.text();
  const handle = body.match(/name="handle" value="([^"]+)"/)?.[1];
  assert.ok(handle);
  const approval = await expect(await post('/authorize', { handle }, { cookie: cookie + '; ' + cookieFrom(authorize) }), 303);
  const callback = new URL(approval.headers.get('location'));
  assert.equal(callback.searchParams.get('state'), 'synthetic-test-state');
  const token = await expect(await post('/token', {
    grant_type: 'authorization_code', client_id: client.client_id,
    redirect_uri, code: callback.searchParams.get('code'), code_verifier: verifier, resource: origin + '/mcp',
  }), 200);
  return (await token.json()).access_token;
}

try {
  const db = await mf.getD1Database('SAAS_DB');
  const migration = await readFile(new URL('../migrations/0001_saas.sql', import.meta.url), 'utf-8');
  await db.batch(migration.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  const landing = await expect(await hit('/'), 200);
  assert.match(await landing.text(), /Your tools\. Your machine\. Your call\./);
  for (const path of ['/docs', '/sign-in', '/sign-up']) await expect(await hit(path), 200);
  await expect(await hit('/dashboard'), 303);
  await expect(await post('/mcp/host/poll', {}, { json: true }), 401);
  const alice = 'alice@example.test', bob = 'bob@example.test', admin = 'admin@example.test';
  const aliceCookie = await signup(alice), bobCookie = await signup(bob);
  await expect(await hit('/admin', { headers: { cookie: aliceCookie } }), 403);
  await expect(await host(alice, headlessPass), 403);
  await expect(await post('/dashboard/headless', {
    mode: 'enable', password: headlessPass, current_password: userPass,
  }, { cookie: aliceCookie, site: 'https://other.example.test' }), 403);
  for (const cookie of [aliceCookie, bobCookie]) {
    await expect(await post('/dashboard/headless', {
      mode: 'enable', password: headlessPass, current_password: userPass,
    }, { cookie }), 303);
  }
  await expect(await host(alice, userPass), 403);
  const tokenA = (await (await expect(await host(alice, headlessPass), 200)).json()).access_token;
  const tokenB = (await (await expect(await host(bob, headlessPass), 200)).json()).access_token;
  const deviceRows = (await db.prepare('SELECT id, account_id FROM devices WHERE name = ?').bind('shared').all()).results;
  assert.equal(new Set(deviceRows.map(x => x.id)).size, 2);
  assert.equal(new Set(deviceRows.map(x => x.account_id)).size, 2);
  await expect(await post('/mcp/host/poll', {}, { bearer: tokenA, json: true }), 204);
  await expect(await rpc(tokenA, 'tools/list'), 401);

  const mcpA = await mcpGrant(aliceCookie);
  await expect(await post('/mcp/host/poll', {}, { bearer: mcpA, json: true }), 403);
  const aJob = rpc(mcpA, 'tools/call', { name: 'run_local_tool', arguments: { tool: 'python_version', device: 'shared' } });
  let jobResponse;
  for (let i = 0; i < 10; i++) {
    await expect(await post('/mcp/host/poll', {}, { bearer: tokenB, json: true }), 204);
    jobResponse = await post('/mcp/host/poll', {}, { bearer: tokenA, json: true });
    if (jobResponse.status === 200) break;
    await new Promise(resolve => setTimeout(resolve, 70));
  }
  const job = await (await expect(jobResponse, 200)).json();
  assert.equal(job.tool, 'python_version');
  await expect(await post('/mcp/host/result', { id: job.id, text: 'synthetic version result', failed: false }, { bearer: tokenA, json: true }), 204);
  assert.equal((await (await expect(await aJob, 200)).json()).result.content[0].text, 'synthetic version result');

  await expect(await post('/dashboard/headless', {
    mode: 'enable', password: rotatedPass, current_password: userPass,
  }, { cookie: aliceCookie }), 303);
  await expect(await post('/mcp/host/poll', {}, { bearer: tokenA, json: true }), 401);
  await expect(await host(alice, headlessPass), 403);
  const rotated = (await (await expect(await host(alice, rotatedPass), 200)).json()).access_token;
  await expect(await post('/dashboard/devices/revoke', {
    device: 'shared', current_password: userPass,
  }, { cookie: aliceCookie }), 303);
  await expect(await post('/mcp/host/poll', {}, { bearer: rotated, json: true }), 401);
  await expect(await post('/mcp/host/poll', {}, { bearer: tokenB, json: true }), 204);

  await signup(admin);
  await db.prepare("UPDATE accounts SET role = 'platform_admin' WHERE email = ?").bind(admin).run();
  const adminCookie = cookieFrom(await expect(await post('/sign-in', { email: admin, password: userPass }), 303));
  const bobId = (await db.prepare('SELECT id FROM accounts WHERE email = ?').bind(bob).first()).id;
  await expect(await hit('/admin', { headers: { cookie: adminCookie } }), 200);
  const adminMcp = await mcpGrant(adminCookie);
  const adminDevices = await (await expect(await rpc(adminMcp, 'tools/call', {
    name: 'list_devices', arguments: {},
  }), 200)).json();
  assert.match(adminDevices.result.content[0].text, /^No devices/);
  await expect(await post('/admin/account', {
    account_id: bobId, action: 'suspend', current_password: userPass,
  }, { cookie: adminCookie }), 303);
  await expect(await post('/mcp/host/poll', {}, { bearer: tokenB, json: true }), 401);
  await expect(await hit('/dashboard', { headers: { cookie: bobCookie } }), 303);
  console.log('SaaS Worker integration passed: web, OAuth, tenant relay, rotation, revocation, and platform admin.');
} finally {
  await mf.dispose();
}

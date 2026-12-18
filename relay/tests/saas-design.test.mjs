import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webRequest } from '../saas-web.mjs';
import { accountPage, adminPage } from '../saas-console.mjs';

const base = 'https://local-commander.test';
const get = (path, signups = 'closed') => webRequest(new Request(base + path),
  { SAAS_SIGNUPS: signups, SAAS_DB: {} });

test('public pages share monochrome presentation and keep registration links conditional', async () => {
  for (const path of ['/', '/docs', '/sign-in']) {
    const res = await get(path);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(html, /--lc-rule:#cacaca/);
    assert.match(html, /--lc-pill:9999px/);
    assert.match(html, /href="#main-content"/);
    assert.doesNotMatch(html, /href="\/sign-up"/);
    const [, nonce] = res.headers.get('Content-Security-Policy').match(/style-src 'nonce-([^']+)'/);
    assert.ok(html.includes('<style nonce="' + nonce + '">'));
  }
  assert.match(await (await get('/', 'open')).text(), /href="\/sign-up"/);
  assert.match(await (await get('/sign-in', 'open')).text(), /href="\/sign-up"/);
  assert.equal((await get('/sign-up')).status, 403);
});

test('styled console preserves controls and escapes account and device values', () => {
  const member = { id: 'synthetic', email: '<example>', role: 'member', headless_enabled: 1 };
  const dashboard = accountPage(member, [{ name: '<host>', revoked: 0 }]);
  assert.match(dashboard, /&lt;example&gt;/);
  assert.match(dashboard, /&lt;host&gt;/);
  for (const action of ['/dashboard/headless', '/dashboard/devices/revoke', '/sign-out']) {
    assert.ok(dashboard.includes('action="' + action + '"'));
  }
  assert.match(dashboard, /name="mode" value="disable"/);
  assert.match(adminPage([member]), /action="\/admin\/account"/);
});

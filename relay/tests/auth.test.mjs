import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedGithubIds, githubCallback, handleAdminRequest, handleHeadlessAuthorize, isAllowedGithubUser,
} from '../auth.mjs';

const ORIGIN = 'https://relay.example';
const BASE_ENV = {
  RELAY_ORIGIN: ORIGIN,
  GH_ACCOUNT_ID: '112188845, 987654',
  GH_CLIENT_ID: 'client-id',
  GH_CLIENT_SECRET: 'client-secret',
};

function fakeProvider() {
  const calls = [];
  return {
    calls,
    async finishUpstream() {
      return {
        request: {redirectUri: ORIGIN + '/admin', scope: ['dashboard:read'], state: 's'.repeat(43)},
        data: {verifier: 'v'.repeat(43)},
        headers: new Headers(),
      };
    },
    async parseAuthRequest(request) {
      const params = new URL(request.url).searchParams;
      return {
        redirectUri: params.get('redirect_uri'),
        scope: (params.get('scope') || '').split(' ').filter(Boolean),
        codeChallenge: params.get('code_challenge'),
        codeChallengeMethod: params.get('code_challenge_method'),
        state: params.get('state'),
      };
    },
    async completeAuthorization(options) {
      calls.push(options);
      const url = new URL(options.request.redirectUri);
      url.searchParams.set('code', 'auth-code-123');
      url.searchParams.set('state', options.request.state);
      return {redirectTo: url.href};
    },
  };
}

function githubFetch(profile) {
  return async url => {
    if (url === 'https://github.com/login/oauth/access_token') {
      return new Response(JSON.stringify({access_token: 'gh-token'}), {status: 200});
    }
    if (url === 'https://api.github.com/user') {
      return new Response(JSON.stringify(profile), {status: 200});
    }
    throw new Error('Unexpected fetch: ' + url);
  };
}

test('allowlist parser trims, validates numeric IDs, and fails closed when empty', () => {
  assert.deepEqual([...allowedGithubIds({GH_ACCOUNT_ID: ' 112188845 ,987654,abc,-1,0,112188845,'})], ['112188845', '987654']);
  assert.equal(allowedGithubIds({}) .size, 0);
  assert.equal(allowedGithubIds({GH_ACCOUNT_ID: 'davlug3, abc'}).size, 0);
  assert.equal(isAllowedGithubUser({GH_ACCOUNT_ID: '0112188845'}, 112188845), true);
  assert.equal(isAllowedGithubUser({GH_ACCOUNT_ID: ''}, 112188845), false);
  assert.equal(isAllowedGithubUser({GH_ACCOUNT_ID: '112188845'}, 'davlug3'), false);
});

test('GitHub callback allows only numeric IDs in GH_ACCOUNT_ID and sets userId to profile.id', async () => {
  const provider = fakeProvider();
  const req = new Request(ORIGIN + '/github/callback?code=abc');
  const response = await githubCallback(provider, req, BASE_ENV, () => {}, {
    fetch: githubFetch({id: 987654, login: 'renamed-login'}),
  });
  assert.equal(response.status, 303);
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].userId, '987654');
  assert.deepEqual(provider.calls[0].props, {owner: true, admin: true, role: 'dashboard', githubLogin: 'renamed-login'});

  const namedProvider = fakeProvider();
  await githubCallback(namedProvider, req, BASE_ENV, () => {}, {
    fetch: githubFetch({id: 112188845, login: 'davlug3', name: '  Dav\nLug\u0000  '}),
  });
  assert.deepEqual(namedProvider.calls[0].props, {
    owner: true, admin: true, role: 'dashboard', githubLogin: 'davlug3', githubName: 'Dav Lug',
  });

  const oddNameProvider = fakeProvider();
  await githubCallback(oddNameProvider, req, BASE_ENV, () => {}, {
    fetch: githubFetch({id: 112188845, login: '<script>alert(1)</script>', name: null}),
  });
  assert.deepEqual(oddNameProvider.calls[0].props, {owner: true, admin: true, role: 'dashboard'});

  const deniedProvider = fakeProvider();
  await assert.rejects(
    githubCallback(deniedProvider, req, BASE_ENV, () => {}, {
      fetch: githubFetch({id: 555, login: 'davlug3'}),
    }),
    /GitHub account is not allowed/,
  );
  assert.equal(deniedProvider.calls.length, 0);

  const emptyListProvider = fakeProvider();
  await assert.rejects(
    githubCallback(emptyListProvider, req, {...BASE_ENV, GH_ACCOUNT_ID: ''}, () => {}, {
      fetch: githubFetch({id: 112188845, login: 'davlug3'}),
    }),
    /GitHub account is not allowed/,
  );
  assert.equal(emptyListProvider.calls.length, 0);
});

function headlessBody(overrides = {}) {
  return JSON.stringify({
    client_id: 'client-1',
    redirect_uri: ORIGIN + '/headless/colab',
    resource: ORIGIN + '/mcp',
    response_type: 'code',
    scope: 'host:connect',
    state: 's'.repeat(43),
    code_challenge: 'c'.repeat(43),
    code_challenge_method: 'S256',
    enrollment_token: 'T'.repeat(43),
    ...overrides,
  });
}

test('headless authorize redeems token before creating grant and never writes grant on bad token', async () => {
  const order = [];
  const provider = fakeProvider();
  const origComplete = provider.completeAuthorization.bind(provider);
  provider.completeAuthorization = async options => {
    order.push('completeAuthorization');
    return origComplete(options);
  };

  const denied = await handleHeadlessAuthorize(provider, headlessBody(), BASE_ENV, async () => {
    order.push('redeem');
    return Response.json({error: 'invalid_or_expired_enrollment'}, {status: 403});
  });
  assert.equal(denied.status, 403);
  assert.deepEqual(order, ['redeem']);
  assert.equal(provider.calls.length, 0);

  order.length = 0;
  const ok = await handleHeadlessAuthorize(provider, headlessBody(), BASE_ENV, async (path, body) => {
    order.push('redeem');
    assert.equal(path, '/enrollment/redeem');
    assert.equal(body.device, 'colab');
    assert.match(body.tokenHash, /^[a-f0-9]{64}$/);
    return Response.json({ok: true, device: 'colab', createdBy: '987654'});
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(order, ['redeem', 'completeAuthorization']);
  const body = await ok.json();
  assert.equal(body.state, 's'.repeat(43));
  assert.equal(body.code, 'auth-code-123');
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].userId, '987654');
  assert.equal(provider.calls[0].props.role, 'host');
  assert.equal(provider.calls[0].props.admin, false);
  assert.equal(provider.calls[0].props.device, 'colab');
  assert.equal(typeof provider.calls[0].props.enrollmentId, 'string');
});

test('headless authorize forwards safe token rejection reasons and expected device', async () => {
  const provider = fakeProvider();
  for (const code of ['unknown_token', 'token_already_used', 'token_expired']) {
    const res = await handleHeadlessAuthorize(provider, headlessBody(), BASE_ENV, async () =>
      Response.json({error: code}, {status: 403}));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), {error: code});
  }
  const mismatch = await handleHeadlessAuthorize(provider, headlessBody(), BASE_ENV, async () =>
    Response.json({error: 'device_mismatch', expectedDevice: 'laptop'}, {status: 403}));
  assert.equal(mismatch.status, 403);
  assert.deepEqual(await mismatch.json(), {error: 'device_mismatch', expectedDevice: 'laptop'});

  const badExpected = await handleHeadlessAuthorize(provider, headlessBody(), BASE_ENV, async () =>
    Response.json({error: 'device_mismatch', expectedDevice: 'BAD DEVICE!!'}, {status: 403}));
  assert.deepEqual(await badExpected.json(), {error: 'device_mismatch'});

  const unexpected = await handleHeadlessAuthorize(provider, headlessBody(), BASE_ENV, async () =>
    Response.json({error: 'internal_detail', secret: 'x'}, {status: 403}));
  assert.deepEqual(await unexpected.json(), {error: 'invalid_or_expired_enrollment'});
  assert.equal(provider.calls.length, 0);
});

test('headless authorize rejects invalid tokens, empty allowlist, and non-host callbacks', async () => {
  const provider = fakeProvider();
  const neverRelay = async () => { throw new Error('relay should not be called'); };
  assert.equal((await handleHeadlessAuthorize(provider, headlessBody({enrollment_token: 'short'}), BASE_ENV, neverRelay)).status, 401);
  assert.equal((await handleHeadlessAuthorize(provider, headlessBody(), {...BASE_ENV, GH_ACCOUNT_ID: ''}, neverRelay)).status, 401);
  assert.equal((await handleHeadlessAuthorize(provider, headlessBody({redirect_uri: ORIGIN + '/admin', scope: 'dashboard:read'}), BASE_ENV, neverRelay)).status, 400);
  assert.equal(provider.calls.length, 0);
});

function adminDeps(tokenInfo) {
  const relayCalls = [];
  return {
    relayCalls,
    deps: {
      verifyToken: async () => tokenInfo,
      relay: async (path, data) => {
        relayCalls.push({path, data});
        if (path === '/devices/list-managed') return Response.json({devices: []});
        if (path === '/devices/revoke') return Response.json({ok: true});
        return Response.json({ok: true});
      },
    },
  };
}

function adminToken(userId = '112188845') {
  return {
    userId,
    audience: ORIGIN + '/mcp',
    scope: ['dashboard:read'],
    grant: {props: {owner: true, admin: true, role: 'dashboard'}},
  };
}

test('admin API enforces current allowlist membership even for previously minted admin tokens', async () => {
  const removed = adminDeps(adminToken('555'));
  const removedRes = await handleAdminRequest(new Request(ORIGIN + '/admin/devices', {
    headers: {Authorization: 'Bearer token'},
  }), BASE_ENV, removed.deps);
  assert.equal(removedRes.status, 403);
  assert.equal(removed.relayCalls.length, 0);

  const mcpOnly = adminDeps({...adminToken(), scope: ['mcp:read']});
  assert.equal((await handleAdminRequest(new Request(ORIGIN + '/admin/devices', {
    headers: {Authorization: 'Bearer token'},
  }), BASE_ENV, mcpOnly.deps)).status, 403);

  const allowed = adminDeps(adminToken('987654'));
  const minted = await handleAdminRequest(new Request(ORIGIN + '/admin/enrollments', {
    method: 'POST',
    headers: {Authorization: 'Bearer token', 'Content-Type': 'application/json', Origin: ORIGIN},
    body: JSON.stringify({device: 'colab'}),
  }), BASE_ENV, allowed.deps);
  assert.equal(minted.status, 200);
  const mintedBody = await minted.json();
  assert.match(mintedBody.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(mintedBody.device, 'colab');
  assert.equal(allowed.relayCalls.length, 1);
  assert.equal(allowed.relayCalls[0].path, '/enrollment/create');
  assert.equal(allowed.relayCalls[0].data.createdBy, '987654');
  assert.equal(allowed.relayCalls[0].data.tokenHash.length, 64);

  const crossOrigin = adminDeps(adminToken());
  assert.equal((await handleAdminRequest(new Request(ORIGIN + '/admin/enrollments', {
    method: 'POST',
    headers: {Authorization: 'Bearer token', Origin: 'https://evil.example'},
    body: JSON.stringify({device: 'colab'}),
  }), BASE_ENV, crossOrigin.deps)).status, 403);
  assert.equal(crossOrigin.relayCalls.length, 0);

  assert.equal((await handleAdminRequest(new Request(ORIGIN + '/admin/devices'), BASE_ENV, crossOrigin.deps)).status, 401);
});

test('admin /me returns verified GitHub identity and requires admin token', async () => {
  const token = adminToken('112188845');
  token.grant.props.githubLogin = 'davlug3';
  token.grant.props.githubName = 'Dav Lug';
  const {deps, relayCalls} = adminDeps(token);

  const res = await handleAdminRequest(new Request(ORIGIN + '/admin/me', {
    headers: {Authorization: 'Bearer token'},
  }), BASE_ENV, deps);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), {id: '112188845', login: 'davlug3', name: 'Dav Lug'});
  assert.equal(relayCalls.length, 0);

  const legacy = adminDeps(adminToken('987654'));
  const legacyRes = await handleAdminRequest(new Request(ORIGIN + '/admin/me', {
    headers: {Authorization: 'Bearer token'},
  }), BASE_ENV, legacy.deps);
  assert.equal(legacyRes.status, 200);
  assert.deepEqual(await legacyRes.json(), {id: '987654', login: null, name: null});

  const badProps = adminToken('112188845');
  badProps.grant.props.githubLogin = '<script>';
  badProps.grant.props.githubName = 'x'.repeat(200);
  const badRes = await handleAdminRequest(new Request(ORIGIN + '/admin/me', {
    headers: {Authorization: 'Bearer token'},
  }), BASE_ENV, adminDeps(badProps).deps);
  const badBody = await badRes.json();
  assert.equal(badBody.login, null);
  assert.equal(badBody.name.length, 100);

  assert.equal((await handleAdminRequest(new Request(ORIGIN + '/admin/me'), BASE_ENV, deps)).status, 401);
  assert.equal((await handleAdminRequest(new Request(ORIGIN + '/admin/me', {
    headers: {Authorization: 'Bearer token'},
  }), BASE_ENV, adminDeps(adminToken('555')).deps)).status, 403);
});

test('worker entrypoint and auth module use only GH_ bindings and no passphrase or legacy vars', () => {
  const source = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8') +
    readFileSync(new URL('../auth.mjs', import.meta.url), 'utf8');
  for (const legacy of [
    'OWNER_PASSPHRASE', 'GITHUB_ALLOWED_ACCOUNT', 'GITHUB_OWNER_ID', 'HEADLESS_ENROLLMENT_TOKEN',
    'env.GITHUB_ACCOUNT_ID', 'env.GITHUB_CLIENT_ID', 'env.GITHUB_CLIENT_SECRET',
  ]) {
    assert.equal(source.includes(legacy), false, legacy);
  }
});

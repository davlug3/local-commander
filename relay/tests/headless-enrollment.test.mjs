import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deviceFor, roleFor} from '../auth.mjs';

const source = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8');
const start = source.indexOf('export class Relay extends DurableObject {');
const end = source.indexOf('\nfunction remoteDashboard()', start);
assert.ok(start >= 0 && end > start);
const classSource = source.slice(start, end).replace('export class Relay', 'class Relay');
const Relay = runInNewContext(`${classSource}\nRelay`, {
  DurableObject: class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } },
  json: (value, status = 200) => Response.json(value, {status}),
  devicePattern: /^[a-z0-9][a-z0-9-]{0,31}$/,
  resultContent: () => null,
  shellSchema: {name:'run_shell_command'},
  setTimeout,
  clearTimeout,
  Date,
  Response,
  Request,
  URL,
});

function fixture() {
  const values = new Map();
  const storage = {
    get: async key => values.get(key),
    put: async (key, value) => { values.set(key, value); },
    delete: async key => values.delete(key),
    list: async ({prefix, limit = 256, startAfter}) => new Map(
      [...values].filter(([key]) => key.startsWith(prefix) && (!startAfter || key > startAfter)).slice(0, limit)
    ),
  };
  const ctx = {storage, blockConcurrencyWhile: callback => callback()};
  return {relay: new Relay(ctx, {}), values};
}

async function call(relay, path, body) {
  return relay.fetch(new Request('https://relay.internal' + path, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body),
  }));
}

test('enrollment token is device-bound, records creator, and can only be redeemed once', async () => {
  const {relay, values} = fixture();
  const tokenHash = 'a'.repeat(64);
  const enrollmentId = '11111111-1111-4111-8111-111111111111';
  await call(relay, '/enrollment/create', {tokenHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()+60_000});
  const wrongDevice = await call(relay, '/enrollment/redeem', {tokenHash, device:'laptop', enrollmentId});
  assert.equal(wrongDevice.status, 403);
  const mismatchBody = await wrongDevice.json();
  assert.equal(mismatchBody.error, 'device_mismatch');
  assert.equal(mismatchBody.expectedDevice, 'colab');
  const redeemed = await call(relay, '/enrollment/redeem', {tokenHash, device:'colab', enrollmentId});
  assert.equal(redeemed.status, 200);
  const body = await redeemed.json();
  assert.equal(body.ok, true);
  assert.equal(body.createdBy, '112188845');
  const replay = await call(relay, '/enrollment/redeem', {tokenHash, device:'colab', enrollmentId});
  assert.equal(replay.status, 403);
  assert.equal((await replay.json()).error, 'token_already_used');
  const missing = await call(relay, '/enrollment/redeem', {tokenHash:'f'.repeat(64), device:'colab', enrollmentId});
  assert.equal(missing.status, 403);
  assert.equal((await missing.json()).error, 'unknown_token');
  assert.equal((await values.get('managed-device:colab')).active, true);
});

test('expired enrollment token cannot be redeemed and create rejects missing creator', async () => {
  const {relay, values} = fixture();
  const tokenHash = 'b'.repeat(64);
  const enrollmentId = '22222222-2222-4222-8222-222222222222';
  const rejected = await call(relay, '/enrollment/create', {tokenHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()-1});
  assert.equal(rejected.status, 400);
  await call(relay, '/enrollment/create', {tokenHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()+60_000});
  values.set('enrollment:' + tokenHash, {...values.get('enrollment:' + tokenHash), expiresAt:Date.now()-1000});
  const response = await call(relay, '/enrollment/redeem', {tokenHash, device:'colab', enrollmentId});
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'token_expired');
  const missingCreator = await call(relay, '/enrollment/create', {tokenHash:'c'.repeat(64), device:'colab', expiresAt:Date.now()+60_000});
  assert.equal(missingCreator.status, 400);
});

test('revocation blocks a managed device while unknown legacy devices remain unaffected', async () => {
  const {relay} = fixture();
  const tokenHash = 'c'.repeat(64);
  const enrollmentId = '33333333-3333-4333-8333-333333333333';
  await call(relay, '/enrollment/create', {tokenHash, device:'laptop', createdBy:'112188845', expiresAt:Date.now()+60_000});
  await call(relay, '/enrollment/redeem', {tokenHash, device:'laptop', enrollmentId});
  let check = await call(relay, '/devices/check', {device:'laptop', enrollmentId});
  assert.deepEqual(await check.json(), {managed:true, active:true});
  await call(relay, '/devices/revoke', {device:'laptop'});
  check = await call(relay, '/devices/check', {device:'laptop', enrollmentId:'44444444-4444-4444-8444-444444444444'});
  assert.deepEqual(await check.json(), {managed:true, active:false});
  check = await call(relay, '/devices/check', {device:'legacy', enrollmentId});
  assert.deepEqual(await check.json(), {managed:false, active:true});
});

test('headless authorization is restricted to a valid device callback and host scope', () => {
  const valid = {scope:['host:connect'], redirectUri:'https://relay.example/headless/colab'};
  assert.equal(roleFor(valid, 'https://relay.example'), 'host');
  assert.equal(deviceFor(valid), 'colab');
  assert.throws(() => roleFor({...valid, redirectUri:'https://attacker.example/headless/colab'}, 'https://relay.example'));
  assert.throws(() => roleFor({...valid, scope:['mcp:read','host:connect']}, 'https://relay.example'));
  assert.equal(deviceFor({...valid, redirectUri:'https://relay.example/headless/INVALID'}), null);
});

test('re-enrollment rotates the device session identity', async () => {
  const {relay} = fixture();
  const firstId = '55555555-5555-4555-8555-555555555555';
  const secondId = '66666666-6666-4666-8666-666666666666';
  const firstHash = 'd'.repeat(64), secondHash = 'e'.repeat(64);
  await call(relay, '/enrollment/create', {tokenHash:firstHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()+60_000});
  await call(relay, '/enrollment/redeem', {tokenHash:firstHash, device:'colab', enrollmentId:firstId});
  await call(relay, '/enrollment/create', {tokenHash:secondHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()+60_000});
  await call(relay, '/enrollment/redeem', {tokenHash:secondHash, device:'colab', enrollmentId:secondId});
  const oldSession = await call(relay, '/devices/check', {device:'colab', enrollmentId:firstId});
  const newSession = await call(relay, '/devices/check', {device:'colab', enrollmentId:secondId});
  assert.deepEqual(await oldSession.json(), {managed:true, active:false});
  assert.deepEqual(await newSession.json(), {managed:true, active:true});
});

test('creating a newer enrollment token invalidates an older pending token for that device', async () => {
  const {relay} = fixture();
  const oldHash = 'f'.repeat(64), newHash = '0'.repeat(64);
  const enrollmentId = '77777777-7777-4777-8777-777777777777';
  await call(relay, '/enrollment/create', {tokenHash:oldHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()+60_000});
  await call(relay, '/enrollment/create', {tokenHash:newHash, device:'colab', createdBy:'112188845', expiresAt:Date.now()+60_000});
  const oldAttempt = await call(relay, '/enrollment/redeem', {tokenHash:oldHash, device:'colab', enrollmentId});
  const newAttempt = await call(relay, '/enrollment/redeem', {tokenHash:newHash, device:'colab', enrollmentId});
  assert.equal(oldAttempt.status, 403);
  assert.equal(newAttempt.status, 200);
});

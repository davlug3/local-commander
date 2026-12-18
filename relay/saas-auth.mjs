import { scrypt, timingSafeEqual } from "node:crypto";

const enc = new TextEncoder();
export const devicePattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const secretPattern = /^[a-f0-9]{64}$/;
const COOKIE = '__Host-lc_session';
// OWASP's scrypt profile using 32 MiB per derivation. Sign-in is rate-limited.
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 40 * 1024 * 1024 };
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const hex = (bytes) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const now = () => Date.now();
const sql = (db, query, ...args) => db.prepare(query).bind(...args);
const first = (db, query, ...args) => sql(db, query, ...args).first();
const all = async (db, query, ...args) => (await sql(db, query, ...args).all()).results;
const run = (db, query, ...args) => sql(db, query, ...args).run();

export function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

export const normalizeEmail = (input) => {
  const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
  return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email) ? email : '';
};
export const validPassword = p => typeof p === 'string' && p.length <= 512 &&
  Array.from(p).length >= 15 && Array.from(p).length <= 256;

async function digest(value) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(value)));
}
function derive(password, salt) {
  return new Promise((resolve, reject) => scrypt(password, salt, 32, scryptOptions,
    (error, value) => error ? reject(error) : resolve(value)));
}
async function passwordHash(password) {
  const salt = random();
  return 'scrypt-v1:' + salt + ':' + hex(await derive(password, salt));
}
async function matches(password, hash) {
  if (!validPassword(password)) return false;
  const [, salt, expected] = /^scrypt-v1:([a-f0-9]{64}):([a-f0-9]{64})$/.exec(hash || '') || [];
  const value = await derive(password, salt || '0'.repeat(64));
  const check = Uint8Array.from((expected || '0'.repeat(64)).match(/../g), s => parseInt(s, 16));
  return timingSafeEqual(value, check) && Boolean(expected);
}

export async function throttle(db, request, group, identifier = '') {
  const windowStart = Math.floor(now() / 600_000) * 600_000;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const keys = [[group + ':ip:' + ip, group === 'signup' ? 8 : 25]];
  if (identifier) keys.push([group + ':target:' + identifier, 10]);
  for (const [key, limit] of keys) {
    const row = await first(db, `INSERT INTO rate_buckets(key, window_start, count) VALUES (?, ?, 1)
      ON CONFLICT(key) DO UPDATE SET count = CASE WHEN window_start = excluded.window_start
        THEN MIN(count + 1, 10000) ELSE 1 END, window_start = excluded.window_start RETURNING count`,
      await digest(key), windowStart);
    if (!row || row.count > limit) return false;
  }
  return true;
}

const accountFields = 'id, email, role, suspended, auth_epoch, headless_hash IS NOT NULL AS headless_enabled';
const event = (db, subject, actor, action) => sql(db,
  'INSERT INTO audit_events(account_id, actor_id, action, created_at) VALUES (?, ?, ?, ?)', subject, actor, action, now());
const rawCookie = (request) => request.headers.get('Cookie')?.split(';').map(x => x.trim())
  .find(x => x.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
export const cookie = (token = '', maxAge = 0) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

export async function accountForSession(db, request) {
  const token = rawCookie(request);
  if (!secretPattern.test(token || '')) return null;
  return first(db, `SELECT ${accountFields} FROM accounts WHERE suspended = 0 AND EXISTS
    (SELECT 1 FROM web_sessions WHERE digest = ? AND account_id = accounts.id AND expires_at > ?
    AND auth_epoch = accounts.auth_epoch)`, await digest(token), now());
}

export const accountForGrant = (db, id, epoch) => typeof id === 'string' && Number.isInteger(epoch)
  ? first(db, `SELECT ${accountFields} FROM accounts WHERE id = ? AND auth_epoch = ? AND suspended = 0`, id, epoch)
  : null;

export async function signup(db, email, password) {
  if (!email || !validPassword(password)) return null;
  const id = crypto.randomUUID();
  const result = await run(db, 'INSERT INTO accounts(id, email, password_hash, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING',
    id, email, await passwordHash(password), now());
  if (result.meta.changes !== 1) return null;
  return { id, auth_epoch: 0 };
}

export async function signin(db, email, password) {
  const row = await first(db, 'SELECT id, password_hash, suspended, auth_epoch FROM accounts WHERE email = ?', email);
  if (!await matches(password, row?.password_hash) || row?.suspended) return null;
  return { id: row.id, auth_epoch: row.auth_epoch };
}

export async function startSession(db, account, headers) {
  const token = random();
  const ttl = 8 * 3600;
  await run(db, 'INSERT INTO web_sessions(digest, account_id, expires_at, auth_epoch) VALUES (?, ?, ?, ?)',
    await digest(token), account.id, now() + ttl * 1000, account.auth_epoch);
  headers.append('Set-Cookie', cookie(token, ttl));
}
export async function endSession(db, request) {
  const token = rawCookie(request);
  if (secretPattern.test(token || '')) await run(db, 'DELETE FROM web_sessions WHERE digest = ?', await digest(token));
}

export async function reauthenticate(db, account, password) {
  const row = await first(db, 'SELECT password_hash FROM accounts WHERE id = ? AND auth_epoch = ? AND suspended = 0',
    account.id, account.auth_epoch);
  return matches(password, row?.password_hash);
}

export async function setHeadless(db, account, password) {
  if (password !== null && !validPassword(password)) return false;
  const hash = password === null ? null : await passwordHash(password);
  await db.batch([
    sql(db, 'UPDATE accounts SET headless_hash = ? WHERE id = ?', hash, account.id),
    sql(db, 'DELETE FROM host_sessions WHERE account_id = ?', account.id),
    event(db, account.id, account.id, password === null ? 'Headless mode disabled' : 'Headless password set or rotated'),
  ]);
  return true;
}

export async function registerDevice(db, account, name) {
  if (!devicePattern.test(name || '')) return null;
  return first(db, `INSERT INTO devices(id, account_id, name) VALUES (?, ?, ?)
    ON CONFLICT(account_id, name) DO UPDATE SET name = excluded.name RETURNING id, name, revoked`,
    crypto.randomUUID(), account.id, name);
}

export const activeDevice = (db, account, name) => first(db, 'SELECT id, name FROM devices WHERE account_id = ? AND name = ? AND revoked = 0', account.id, name);
export const touchDevice = (db, account, id) => run(db, 'UPDATE devices SET last_seen = ? WHERE account_id = ? AND id = ? AND revoked = 0', now(), account.id, id);

export async function revokeDevice(db, account, name) {
  if (!devicePattern.test(name || '')) return false;
  const device = await activeDevice(db, account, name);
  if (!device) return false;
  await db.batch([
    sql(db, 'UPDATE devices SET revoked = 1 WHERE id = ? AND account_id = ?', device.id, account.id),
    sql(db, 'DELETE FROM host_sessions WHERE device_id = ? AND account_id = ?', device.id, account.id),
    event(db, account.id, account.id, 'Device revoked: ' + name),
  ]);
  return true;
}

export async function loginHost(db, email, password, deviceName) {
  if (!devicePattern.test(deviceName || '')) return null;
  const account = await first(db, 'SELECT id, suspended, headless_hash FROM accounts WHERE email = ?', email);
  if (!await matches(password, account?.headless_hash) || account?.suspended) return null;
  const device = await registerDevice(db, account, deviceName);
  if (!device || device.revoked) return null;
  const token = random();
  const expires_in = 20 * 60;
  const results = await db.batch([
    sql(db, `DELETE FROM host_sessions WHERE device_id = ? AND account_id = ? AND EXISTS
      (SELECT 1 FROM accounts WHERE id = ? AND headless_hash = ? AND suspended = 0)`,
      device.id, account.id, account.id, account.headless_hash),
    sql(db, `INSERT INTO host_sessions(digest, account_id, device_id, expires_at)
      SELECT ?, a.id, d.id, ? FROM accounts a JOIN devices d ON d.account_id = a.id
      WHERE a.id = ? AND a.headless_hash = ? AND a.suspended = 0 AND d.id = ? AND d.revoked = 0`,
      await digest(token), now() + expires_in * 1000, account.id, account.headless_hash, device.id),
  ]);
  if (results[1].meta.changes !== 1) return null;
  return { access_token: 'lc_host_' + token, token_type: 'Bearer', expires_in };
}

export function headlessToken(request) {
  return request.headers.get('Authorization')?.match(/^Bearer lc_host_([0-9a-f]{64})$/i)?.[1] || null;
}
export async function accountForHost(db, token) {
  return first(db, `SELECT a.id, d.id AS device_id, d.name FROM host_sessions s
    JOIN accounts a ON s.account_id = a.id JOIN devices d ON s.device_id = d.id AND d.account_id = a.id
    WHERE s.digest = ? AND s.expires_at > ? AND a.headless_hash IS NOT NULL AND a.suspended = 0 AND d.revoked = 0`,
    await digest(token), now());
}

export const listDevices = (db, account) => all(db, 'SELECT name, last_seen, revoked FROM devices WHERE account_id = ? ORDER BY name LIMIT 200', account.id);
export const listActiveDevices = (db, account) => all(db, 'SELECT name, last_seen AS lastSeen FROM devices WHERE account_id = ? AND revoked = 0 ORDER BY name LIMIT 200', account.id);
export const listAccounts = (db) => all(db, `SELECT ${accountFields},
  (SELECT COUNT(*) FROM devices WHERE account_id = accounts.id AND revoked = 0) AS device_count
  FROM accounts ORDER BY created_at DESC LIMIT 250`);
export const listAudit = (db, account = null) => account
  ? all(db, 'SELECT action, created_at FROM audit_events WHERE account_id = ? ORDER BY id DESC LIMIT 50', account.id)
  : all(db, 'SELECT action, created_at FROM audit_events ORDER BY id DESC LIMIT 50');

export async function suspendAccount(db, actor, id, suspended) {
  if (actor.role !== 'platform_admin' || actor.id === id || typeof id !== 'string') return false;
  const result = await run(db, `UPDATE accounts SET suspended = ?, auth_epoch = auth_epoch + 1
    WHERE id = ? AND role = 'member' AND suspended != ?`, suspended, id, suspended);
  if (result.meta.changes !== 1) return false;
  await db.batch([
    sql(db, 'DELETE FROM web_sessions WHERE account_id = ?', id),
    sql(db, 'DELETE FROM host_sessions WHERE account_id = ?', id),
    event(db, id, actor.id, suspended ? 'Account suspended' : 'Account restored'),
  ]);
  return true;
}

export async function cleanup(db) {
  await db.batch([
    sql(db, 'DELETE FROM rate_buckets WHERE window_start < ?', now() - 1_200_000),
    sql(db, 'DELETE FROM web_sessions WHERE expires_at <= ?', now()),
    sql(db, 'DELETE FROM host_sessions WHERE expires_at <= ?', now()),
  ]);
}

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createApi } from '../src/create-api.js';
import { clearDatabase, db, pool } from './helpers.js';

let api: Awaited<ReturnType<typeof createApi>>;
let url: string;

beforeAll(async () => {
  api = await createApi();
  await api.listen(0, '127.0.0.1');
  url = await api.getUrl();
});
beforeEach(clearDatabase);
afterAll(async () => {
  await api.close();
  await pool.end();
});

const admin = { 'x-admin-key': 'test-admin-key' };

async function request(method: string, path: string, headers: object = {}, body?: unknown) {
  const response = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const content = await response.text();
  return {
    status: response.status,
    cookie: response.headers.get('set-cookie') ?? '',
    body: (content ? JSON.parse(content) : undefined) as any,
  };
}

const signIn = (email: string, password = 'correct-horse') =>
  request('POST', '/auth/login', {}, { email, password });

/** A tenant with one user, signed in, and one batch per entry of `sizes`. */
async function signedInTenant(name: string, sizes: number[] = []) {
  const tenant = (await request('POST', '/tenants', admin, { name })).body;
  const email = `${name}@example.com`;
  const user = { email, password: 'correct-horse' };
  expect((await request('POST', `/tenants/${tenant.id}/users`, admin, user)).status).toBe(201);
  for (const [b, size] of sizes.entries()) {
    const messages = Array.from({ length: size }, (_, i) => ({ recipient: `${b}-${i}`, payload: { b } }));
    const batch = { idempotencyKey: `key-${b}`, channel: 'fake', messages };
    await request('POST', '/batches', { authorization: `Bearer ${tenant.apiKey}` }, batch);
  }
  const headers = { cookie: (await signIn(email)).cookie.split(';')[0]! };
  return { tenant, email, headers, get: (path: string) => request('GET', path, headers) };
}

it('signs in with a cookie that scripts cannot read, and out again', async () => {
  const { email, headers, get } = await signedInTenant('acme');
  const { cookie } = await signIn(email.toUpperCase());
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(cookie).toContain(flag);

  expect((await get('/auth/me')).body).toEqual({ email, tenantName: 'acme' });
  expect((await request('POST', '/auth/logout', headers)).status).toBe(204);
  expect((await get('/auth/me')).status).toBe(401);
});

it('answers the same for a wrong password and an unknown email', async () => {
  const { email } = await signedInTenant('acme');
  const wrong = await signIn(email, 'wrong-password');
  const unknown = await signIn('nobody@example.com');
  expect(wrong.status).toBe(401);
  expect([unknown.status, unknown.body]).toEqual([wrong.status, wrong.body]);
});

it('stops accepting expired sessions', async () => {
  const { get } = await signedInTenant('acme');
  await db.execute(sql`update sessions set expires_at = now() - interval '1 second'`);
  expect((await get('/messages')).status).toBe(401);
});

it('only lets the operator create users', async () => {
  const { tenant, email } = await signedInTenant('acme');
  const path = `/tenants/${tenant.id}/users`;
  const user = { email: 'new@example.com', password: 'long-enough' };
  expect((await request('POST', path, {}, user)).status).toBe(401);
  expect((await request('POST', path, admin, { ...user, password: 'short' })).status).toBe(400);
  expect((await request('POST', path, admin, { ...user, email })).status).toBe(409);
  const nowhere = `/tenants/${crypto.randomUUID()}/users`;
  expect((await request('POST', nowhere, admin, user)).status).toBe(404);
});

it('keeps API keys and sessions separate', async () => {
  const { tenant, headers } = await signedInTenant('acme');
  const apiKey = { authorization: `Bearer ${tenant.apiKey}` };
  expect((await request('GET', '/messages', apiKey)).status).toBe(401);
  expect((await request('POST', '/batches', headers, {})).status).toBe(401);
});

it('pages through every message once, newest batch first', async () => {
  const { get } = await signedInTenant('acme', [3, 4]);
  const seen: string[] = [];
  let after = '';
  do {
    const { body } = await get(`/messages?limit=2${after && `&after=${after}`}`);
    seen.push(...body.messages.map((message: any) => message.recipient));
    after = body.next ?? '';
  } while (after);
  expect(seen).toEqual(['1-0', '1-1', '1-2', '1-3', '0-0', '0-1', '0-2']);
});

it('filters and counts by status, and shows the history of a message', async () => {
  const { get } = await signedInTenant('acme', [2]);
  // What a worker writes when the provider rejects a message.
  const { rows } = await db.execute<{ id: string }>(sql`
    update messages set status = 'failed', attempts = 1,
      failure_code = 'permanent_failure', failure_reason = 'rejected'
    where position = 0 returning id`);
  const [first] = rows;
  await db.execute(sql`
    insert into delivery_attempts (message_id, number, finished_at, outcome, reason)
    values (${first!.id}, 1, now(), 'permanent_failure', 'rejected')`);

  expect((await get('/messages/counts')).body).toEqual({ pending: 1, processing: 0, delivered: 0, failed: 1 });
  const failed = (await get('/messages?status=failed')).body.messages;
  expect(failed.map((message: any) => message.id)).toEqual([first!.id]);
  const { body } = await get(`/messages/${first!.id}`);
  expect(body).toMatchObject({ failureReason: 'rejected', payload: { b: 0 }, nextAttemptAt: null });
  expect(body.history).toMatchObject([{ number: 1, outcome: 'permanent_failure' }]);
  expect((await get('/messages?status=nope')).status).toBe(400);
});

it('filters and counts by channel', async () => {
  const { tenant, get } = await signedInTenant('acme', [2]);
  const messages = [{ recipient: 'ada@example.com', payload: { subject: 'Hi', text: 'Hello' } }];
  const batch = { idempotencyKey: 'email', channel: 'email', messages };
  const apiKey = { authorization: `Bearer ${tenant.apiKey}` };
  expect((await request('POST', '/batches', apiKey, batch)).status).toBeLessThan(300);

  const recipients = async (query: string) =>
    (await get(`/messages?${query}`)).body.messages.map((message: any) => message.recipient);
  expect(await recipients('channel=email')).toEqual(['ada@example.com']);
  expect(await recipients('channel=fake&status=pending')).toEqual(['0-0', '0-1']);
  expect(await recipients('channel=email&status=failed')).toEqual([]);
  expect((await get('/messages/counts?channel=email')).body.pending).toBe(1);
  expect((await get('/messages/counts')).body.pending).toBe(3);
  expect((await get('/messages?channel=nope')).status).toBe(400);
  expect((await get('/messages/counts?channel=nope')).status).toBe(400);
});

it("never shows another tenant's messages", async () => {
  const acme = await signedInTenant('acme', [1]);
  const other = await signedInTenant('other');
  const [message] = (await acme.get('/messages')).body.messages;
  expect((await other.get('/messages')).body).toEqual({ messages: [], next: null });
  expect((await other.get(`/messages?after=${message.id}`)).body.messages).toEqual([]);
  expect((await other.get('/messages/counts')).body.pending).toBe(0);
  expect((await other.get(`/messages/${message.id}`)).status).toBe(404);
});

it("lists only the tenant's own API keys, and never the full key", async () => {
  const { tenant, get } = await signedInTenant('acme');
  await signedInTenant('other');
  const { body } = await get('/api-keys');
  const hint = `${tenant.apiKey.slice(0, 11)}…${tenant.apiKey.slice(-4)}`;
  expect(body).toEqual([{ id: expect.any(String), hint, createdAt: expect.any(String) }]);
  expect((await request('GET', '/api-keys')).status).toBe(401);
});

it("shows the tenant's own limits", async () => {
  const { tenant, get } = await signedInTenant('acme', [2, 1]);
  const other = await signedInTenant('other');
  await request('PATCH', `/tenants/${tenant.id}/limits`, admin, { maxProcessing: 7 });
  const { body } = await get('/limits');
  expect(body).toEqual({
    maxProcessing: 7,
    maxUnfinished: 50_000,
    maxWeekly: 10_000,
    acceptedThisWeek: 3,
    weekEndsAt: expect.any(String),
  });
  const resets = new Date(body.weekEndsAt);
  expect([resets.getUTCDay(), resets.getUTCHours(), resets.getUTCMinutes()]).toEqual([1, 0, 0]);
  expect(resets.getTime() - Date.now()).toBeGreaterThan(0);
  expect(resets.getTime() - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
  expect((await other.get('/limits')).body.acceptedThisWeek).toBe(0);
  expect((await other.get('/limits')).body.maxProcessing).toBe(25);
  expect((await request('GET', '/limits')).status).toBe(401);
});

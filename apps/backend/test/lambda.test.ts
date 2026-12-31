import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { handler } from '../src/lambda.js';
import { clearDatabase, pool } from './helpers.js';

beforeEach(clearDatabase);
afterAll(() => pool.end());

/** Sends what API Gateway sends for an HTTP API: payload format 2.0. */
async function invoke(
  method: string,
  path: string,
  { headers = {}, cookies, body }: { headers?: Record<string, string>; cookies?: string[]; body?: unknown } = {},
) {
  const event = {
    version: '2.0',
    routeKey: 'ANY /{proxy+}',
    rawPath: path,
    rawQueryString: '',
    cookies,
    headers: { 'content-type': 'application/json', ...headers },
    requestContext: { http: { method, path, sourceIp: '127.0.0.1' }, stage: '$default' },
    // API Gateway may send bodies as base64.
    body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)).toString('base64'),
    isBase64Encoded: body !== undefined,
  } as unknown as APIGatewayProxyEventV2;
  const result = (await handler(event, {} as Context)) as APIGatewayProxyStructuredResultV2;
  return { ...result, json: result.body ? JSON.parse(result.body) : undefined };
}

const admin = { 'x-admin-key': 'test-admin-key' };

it('serves the API through API Gateway events', async () => {
  const tenant = await invoke('POST', '/tenants', { headers: admin, body: { name: 'Acme' } });
  expect(tenant.statusCode).toBe(201);

  const auth = { authorization: `Bearer ${tenant.json.apiKey}` };
  const batch = await invoke('POST', '/batches', {
    headers: auth,
    body: { idempotencyKey: 'key-1', channel: 'fake', messages: [{ recipient: 'ana', payload: {} }] },
  });
  expect(batch.statusCode).toBe(202);

  expect((await invoke('GET', '/nowhere')).statusCode).toBe(404);
  expect((await invoke('POST', '/tenants', { body: { name: 'Acme' } })).statusCode).toBe(401);
});

it('carries the session cookie both ways', async () => {
  const tenant = await invoke('POST', '/tenants', { headers: admin, body: { name: 'Acme' } });
  const user = { email: 'ana@acme.test', password: 'herald-local' };
  await invoke('POST', `/tenants/${tenant.json.id}/users`, { headers: admin, body: user });

  const signedIn = await invoke('POST', '/auth/login', { body: user });
  expect(signedIn.statusCode).toBe(204);
  const cookie = signedIn.cookies![0]!;
  expect(cookie).toContain('Secure');

  const me = await invoke('GET', '/auth/me', { cookies: [cookie.split(';')[0]!] });
  expect(me.json).toEqual({ email: 'ana@acme.test', tenantName: 'Acme' });
});

import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { EmailChannel } from '../src/channels/email-channel.js';

const FROM = 'herald@herald.test';
const message = (recipient: string, payload: unknown) => ({
  id: randomUUID(),
  recipient,
  payload,
  attempt: 1,
});
const hello = { subject: 'Hello', text: 'Hi Ana' };

let server: Server | undefined;
afterEach(() => server?.close());

/** A tiny SMTP server that says yes to everything, except for the given replies. */
async function smtpServer(replies: Record<string, string>) {
  server = createServer((socket) => {
    let inBody = false;
    let buffer = '';
    socket.on('error', () => {});
    socket.write('220 test\r\n');
    socket.on('data', (data) => {
      buffer += data;
      const lines = buffer.split('\r\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        if (inBody) {
          if (line !== '.') continue;
          inBody = false;
          socket.write(`${replies.BODY ?? '250 ok'}\r\n`);
          continue;
        }
        const verb = line.split(/[ :]/)[0]!.toUpperCase();
        inBody = verb === 'DATA';
        socket.write(`${replies[verb] ?? (inBody ? '354 go on' : '250 ok')}\r\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return new EmailChannel(`smtp://127.0.0.1:${(server.address() as AddressInfo).port}`, FROM, 1_000);
}

it('checks the recipient and the payload', () => {
  const channel = new EmailChannel('smtp://127.0.0.1:1', FROM, 1_000);
  const check = (recipient: string, payload: unknown) => channel.validate(message(recipient, payload));

  expect(check('ana@example.test', hello)).toBeUndefined();
  expect(check('ana@example.test', { subject: 'Hello', html: '<p>Hi</p>' })).toBeUndefined();
  expect(check('ana', hello)).toContain('email address');
  expect(check('a@example.test, b@example.test', hello)).toContain('email address');
  expect(check('ana@example.test', { text: 'Hi' })).toContain('subject');
  expect(check('ana@example.test', { subject: 'Hello' })).toContain('text or html');
  expect(check('ana@example.test', { ...hello, txet: 'typo' })).toContain('txet');
});

it('fails for good when the server refuses the recipient or the content', async () => {
  for (const replies of <Record<string, string>[]>[{ RCPT: '550 no such user' }, { BODY: '554 looks like spam' }]) {
    const channel = await smtpServer(replies);
    const result = await channel.send(message('ana@example.test', hello));
    expect(result).toMatchObject({ outcome: 'permanent_failure' });
    server!.close();
  }
});

it('throws, so it is retried, when the problem may pass or is our setup', async () => {
  for (const replies of <Record<string, string>[]>[{ RCPT: '451 try later' }, { MAIL: '550 sender refused' }]) {
    const channel = await smtpServer(replies);
    await expect(channel.send(message('ana@example.test', hello))).rejects.toThrow();
    server!.close();
  }
  const nobodyListening = new EmailChannel('smtp://127.0.0.1:1', FROM, 1_000);
  await expect(nobodyListening.send(message('ana@example.test', hello))).rejects.toThrow();
});

it('puts the email in Mailpit (needs pnpm db:up)', async () => {
  const channel = new EmailChannel('smtp://localhost:1026', FROM, 5_000);
  const outgoing = message(`ana-${randomUUID()}@example.test`, {
    subject: 'Olá, Ana',
    text: 'Hi Ana',
    html: '<p>Hi Ana</p>',
  });
  expect(channel.validate(outgoing)).toBeUndefined();
  expect(await channel.send(outgoing)).toEqual({ outcome: 'delivered' });

  const query = encodeURIComponent(`to:${outgoing.recipient}`);
  const found = (await (
    await fetch(`http://localhost:8026/api/v1/search?query=${query}`)
  ).json()) as { messages: { ID: string }[] };
  expect(found.messages).toHaveLength(1);
  const email = await (
    await fetch(`http://localhost:8026/api/v1/message/${found.messages[0]!.ID}`)
  ).json();
  expect(email).toMatchObject({
    MessageID: `${outgoing.id}@herald.test`,
    From: { Address: FROM },
    To: [{ Address: outgoing.recipient }],
    Subject: 'Olá, Ana',
    HTML: '<p>Hi Ana</p>',
  });
  // Leave the inbox as it was.
  await fetch('http://localhost:8026/api/v1/messages', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ IDs: [found.messages[0]!.ID] }),
  });
});

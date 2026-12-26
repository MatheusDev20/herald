# Herald

A multi-tenant notification platform, built to practise architecture. Tenants submit batches of
messages, Herald delivers them in the background and reports what happened. The design notes are
in [docs/](docs/getting-started.md).

Everything runs locally. There are two channels: `fake`, which simulates a provider, and `email`,
whose mail is caught by a local [Mailpit](https://mailpit.axllent.org) inbox and never sent.

## Run it

Needs Node 24, pnpm and Docker.

```sh
cp apps/backend/.env.example apps/backend/.env
pnpm install
pnpm db:up        # Postgres on 5433, Redis on 6380, RedisInsight on http://localhost:5541, Mailpit on http://localhost:8026
pnpm db:migrate
pnpm build
pnpm api          # terminal 1
pnpm worker       # terminal 2
pnpm web          # terminal 3, http://localhost:5173
```

Or, after `pnpm install` and creating `.env`, run everything with one command. It starts the
databases, migrates, builds the backend, then runs the API, worker and web app together:

```sh
pnpm dev
```

`WORKER` picks which worker runs with it:

```sh
pnpm dev                 # the Node worker (default)
WORKER=none pnpm dev     # no worker: start one yourself with pnpm worker or pnpm worker:ex
WORKER=elixir pnpm dev   # the Elixir worker in apps/worker-ex (needs Elixir 1.20+)
WORKER=both pnpm dev     # both, competing for the same messages
```

Shortcuts with the Redis queue: `pnpm dev:node:redis` and `pnpm dev:elixir:redis`.

See [apps/worker-ex](apps/worker-ex/README.md) for what the Elixir worker is for.

With Postman, import [herald.postman_collection.json](docs/herald.postman_collection.json) and send
the requests in order. With curl, create a tenant first. The API key is shown only once:

```sh
curl -s localhost:3000/tenants -H 'X-Admin-Key: local-admin-key' --json '{"name":"Acme"}'
```

Submit a batch, then track it:

```sh
KEY=herald_...
curl -s localhost:3000/batches -H "Authorization: Bearer $KEY" --json '{
  "idempotencyKey": "hello-1",
  "channel": "fake",
  "messages": [
    { "recipient": "ana", "payload": { "text": "Hello" } },
    { "recipient": "bob", "payload": { "simulate": "transient", "times": 1 } }
  ]
}'
curl -s localhost:3000/batches/<batchId> -H "Authorization: Bearer $KEY"
```

To sign in to the web app, create a user with the tenant's `id`:

```sh
curl -s localhost:3000/tenants/<tenantId>/users -H 'X-Admin-Key: local-admin-key' \
  --json '{"email":"ana@acme.test","password":"herald-local"}'
```

`simulate` can be `transient`, `permanent`, `lost_reply` or `hang`. `times` limits it to the first
N attempts. See [fake-channel.ts](apps/backend/src/channels/fake-channel.ts).

To send an email, use the `email` channel, then read it at http://localhost:8026. The payload takes
`subject` and `text`, `html` or both:

```sh
curl -s localhost:3000/batches -H "Authorization: Bearer $KEY" --json '{
  "idempotencyKey": "email-1",
  "channel": "email",
  "messages": [
    { "recipient": "ana@example.test", "payload": { "subject": "Hi", "text": "Hello from Herald" } }
  ]
}'
```

Both workers send it. `SMTP_URL` picks the mail server: pointing it at a real one sends real email.

Each tenant has three limits, shown on the web app's Limits page:

- `maxProcessing`: messages being sent at once, 25 by default. The rest wait.
- `maxUnfinished`: messages accepted but not delivered or failed, 50,000 by default.
- `maxWeekly`: messages accepted per week, 10,000 by default. Weeks start on Monday 00:00 UTC.

A batch that would go over one of the last two gets `429`. To change any of them for a tenant:

```sh
curl -s -X PATCH localhost:3000/tenants/<tenantId>/limits -H 'X-Admin-Key: local-admin-key' \
  --json '{"maxProcessing": 100, "maxWeekly": 50000}'
```

To watch concurrency, two more payload fields slow every attempt down: `delayMs` (the provider
takes that long to answer, default 50) and `cpuMs` (that much CPU work before sending). This
sends a batch of them and prints the progress every second:

```sh
HERALD_API_KEY=herald_... pnpm slow-batch --count 500 --delay 1000   # waiting: processing caps at the tenant's maxProcessing, or WORKER_CONCURRENCY if lower
HERALD_API_KEY=herald_... pnpm slow-batch --count 300 --delay 0 --cpu 50   # CPU: Node uses one core, Elixir all of them
```

`pnpm test` needs `pnpm db:up`. It uses its own `herald_test` database.

## Layout

```
apps/backend   the API and the worker (NestJS)
apps/web       the web app tenants sign in to (Vite, React, Tailwind)
apps/worker-ex the same worker in Elixir, to compare behaviour (optional)
docs/          requirements and design notes
```

There are two ways to authenticate, and neither works in place of the other:

- **Systems** send batches with an API key.
- **People** sign in to the web app with email and password, and get a session cookie. They can only read.

## How it works

```
tenant → API → Postgres (messages) ← relay → JobQueue → worker → ChannelAdapter → provider
                     ↑                                    │
                     └──────────── status ────────────────┘
```

1. The API saves the batch and its messages in one transaction, then replies `202`.
2. The relay, a step in the worker's loop, publishes the IDs of due messages to the queue.
3. The worker receives IDs, claims those messages in Postgres (`pending` → `processing`), and sends them.
4. A transient failure goes back to `pending` with a later due time, which returns it to step 2.
5. Messages stuck in `processing` (a dead worker) are also returned to `pending`.

Postgres always holds the truth. The queue only carries IDs, so it may lose or repeat them.

## Swap the queue

Set `QUEUE=postgres` or `QUEUE=redis` in `apps/backend/.env` and restart the worker, or set it for
one run: `QUEUE=redis pnpm dev`. Both workers support both queues. With Redis, the jobs are in the
stream `herald:jobs`: `docker compose exec redis redis-cli XRANGE herald:jobs - +` shows them, and
`MONITOR` shows every command as it happens.

To add another (SQS, RabbitMQ...):

1. Implement [`JobQueue`](apps/backend/src/queue/job-queue.ts): `publish`, `receive`, `ack`, `close`.
2. Add it to `apps/backend/src/queue/queue.module.ts` and to `QUEUE` in `apps/backend/src/config.ts`.
3. Add it to `adapters` in `apps/backend/test/job-queue.test.ts`, which checks what every queue must do.
4. To use it from the Elixir worker too, implement `HeraldWorker.Queue` in `apps/worker-ex`.

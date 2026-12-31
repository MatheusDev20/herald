# Herald

A multi-tenant notification platform, built to practise architecture. Tenants submit batches of
messages, Herald delivers them in the background and reports what happened. The design notes are
in [docs/](docs/getting-started.md).

Everything runs locally, and the API and the web app can also be [deployed to AWS](#deploy-the-api). There are two channels: `fake`, which simulates a provider, and `email`,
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
pnpm hermes       # terminal 2
pnpm web          # terminal 3, http://localhost:5173
```

Or, after `pnpm install` and creating `.env`, run everything with one command. It starts the
databases, migrates, builds the API and Hermes, then runs the API, a worker and the web app together:

```sh
pnpm dev
```

There are two workers that do the same job: **Hermes**, in Node, and **Iris**, in Elixir. `WORKER`
picks which one runs:

```sh
pnpm dev                 # Hermes (default)
WORKER=none pnpm dev     # no worker: start one yourself with pnpm hermes or pnpm iris
WORKER=iris pnpm dev     # Iris (needs Elixir 1.20+)
WORKER=both pnpm dev     # both, competing for the same messages
```

Shortcuts with the Redis queue: `pnpm dev:hermes:redis` and `pnpm dev:iris:redis`.

See [apps/iris](apps/iris/README.md) for why there are two.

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
N attempts. See [fake-channel.ts](apps/hermes/src/channels/fake-channel.ts).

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
HERALD_API_KEY=herald_... pnpm slow-batch --count 300 --delay 0 --cpu 50   # CPU: Hermes uses one core, Iris all of them
```

`pnpm test` needs `pnpm db:up`. It uses its own databases, `herald_test` and `herald_test_hermes`.

## Deploy the API

The API runs on Lambda behind an API Gateway that sends it every request (`ANY /{proxy+}`). The
Terraform is in [apps/backend/iac/terraform](apps/backend/iac/terraform), and its modules come from
[terraform-modules](https://github.com/MatheusDev20/terraform-modules). It uses the `matheus` AWS
profile and refuses any other account.

```sh
cp apps/backend/iac/terraform/backend.hcl.example apps/backend/iac/terraform/backend.hcl   # once
pnpm deploy:api --plan   # only show what would change
pnpm deploy:api          # show it, ask, then deploy
```

A push to `master` that changes the API, the shared package or their dependencies
[tests and deploys it](.github/workflows/deploy-api.yml). GitHub signs in to AWS with a role that
only `master` can use, so there are no stored keys. That role is in
[iac/github](iac/github). It can update what exists, but creating or
replacing the function, its role or the API is done with `pnpm deploy:api`.

There is no database in AWS yet, so requests that need one get a `500`. When there is one, put its
URL in the repository secret `DATABASE_URL`, and in `TF_VAR_database_url` when deploying by hand.
The workers aren't deployed. Lambda accepts requests of
up to 6 MB, less than the 10 MB the API takes locally.

## Deploy the web app

CloudFront serves the web app's files from a private S3 bucket, and sends `/api/*` to the API. The
browser only sees one address, as with Vite's proxy locally, so the session cookie works. The
Terraform is in [apps/web/iac/terraform](apps/web/iac/terraform) and is applied by hand.

A push to `master` that changes the web app [uploads it](.github/workflows/deploy-web.yml).
`pnpm deploy:web` does the same from a computer.

[iac/account](iac/account) has a budget that emails when the whole AWS account costs too much.

## Layout

```
apps/backend     the API (NestJS)
apps/hermes      the delivery worker (NestJS)
apps/iris        the same worker in Elixir, to compare behaviour (optional)
apps/web         the web app tenants sign in to (Vite, React, Tailwind)
packages/shared  what the API and Hermes share: the database schema and migrations, the settings
                 and the channel names
docs/            requirements and design notes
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

1. Implement [`JobQueue`](apps/hermes/src/queue/job-queue.ts): `publish`, `receive`, `ack`, `close`.
2. Add it to `apps/hermes/src/queue/queue.module.ts` and to `QUEUE` in `packages/shared/src/config.ts`.
3. Add it to `adapters` in `apps/hermes/test/job-queue.test.ts`, which checks what every queue must do.
4. To use it from Iris too, implement `Iris.Queue` in `apps/iris`.

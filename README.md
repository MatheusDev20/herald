# Herald

A multi-tenant notification platform, built to practise architecture. Tenants submit batches of
messages, Herald delivers them in the background and reports what happened. The design notes are
in [docs/](docs/getting-started.md).

Everything runs locally, and the only channel is a fake one.

## Run it

Needs Node 24, pnpm and Docker.

```sh
cp .env.example .env
pnpm install
pnpm db:up        # Postgres on 5433, Redis on 6380
pnpm db:migrate
pnpm build
pnpm api          # terminal 1
pnpm worker       # terminal 2
```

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

`simulate` can be `transient`, `permanent`, `lost_reply` or `hang`. `times` limits it to the first
N attempts. See [fake-channel.ts](src/channels/fake-channel.ts).

`pnpm test` needs `pnpm db:up`. It uses its own `herald_test` database.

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

Set `QUEUE=postgres` or `QUEUE=redis` in `.env` and restart the worker.

To add another (SQS, RabbitMQ...):

1. Implement [`JobQueue`](src/queue/job-queue.ts): `publish`, `receive`, `ack`, `close`.
2. Add it to `src/queue/queue.module.ts` and to `QUEUE` in `src/config.ts`.
3. Add it to `adapters` in `test/job-queue.test.ts`, which checks what every queue must do.

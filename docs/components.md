# Herald — Components

Task 5 of the [roadmap](getting-started.md). The components of the API (`apps/backend`) and
the worker (`apps/hermes`), what each one owns, and what it may depend on. Each app has a test that
enforces the rules ([API](../apps/backend/test/architecture.test.ts),
[Hermes](../apps/hermes/test/architecture.test.ts)). `db` and the channel names are in
`packages/shared`, which both use.

## Walking through "a tenant submits 10k messages"

1. **Tenants** checks the API key and says which tenant is calling.
2. **Batches** validates the request's shape, then saves the batch and its 10k messages in one
   transaction, and replies `202`.
3. In the worker, **Delivery**'s relay finds the due messages and publishes their IDs to the
   **Queue**.
4. **Delivery** receives IDs from the queue, claims the messages, and calls the **Channel** for
   each one.
5. **Delivery** records each outcome, and schedules a retry or ends the message.
6. **Batches** answers progress questions from the API. **Messages** answers them from the web
   app, where **Users** checks the session.

## Components

| Component | Responsibility | Owns (tables) | May depend on |
|-----------|----------------|---------------|---------------|
| `db` | The connection pool and the schema | (all definitions) | nothing |
| `tenants` | Creating tenants, their limits, API keys, authenticating systems and operators | `tenants`, `api_keys` | `db` |
| `users` | Tenant users, passwords and sessions | `users`, `sessions` | `db`, `tenants` |
| `api-keys` | Listing a tenant's API keys in the web app | (reads `api_keys`) | `tenants`, `users` |
| `limits` | Showing a tenant its limits in the web app | (reads `tenants`) | `batches`, `tenants`, `users` |
| `batches` | Accepting batches (idempotency, all or nothing, `max_unfinished`, `max_weekly`) and reporting a batch to the API | `batches`, and inserts `messages` | `db`, `tenants`, `channels` |
| `messages` | Listing, filtering and counting messages for the web app | (reads `messages`, `delivery_attempts`) | `db`, `tenants`, `users`, `channels` |
| `channels` | The port to providers, and its adapters (`fake`, `email`) | nothing | nothing |
| `queue` | The port to a job queue, and its adapters (Postgres, Redis) | `queue_jobs` | `db` |
| `delivery` | The worker: relay, claim (within `max_processing`), send, record, retry, recover | Status of `messages`, `delivery_attempts` | `db`, `channels`, `queue` |

Two rules on top of the table:

- **Only the wiring knows the adapters.** Code depends on the `ChannelAdapter` and `JobQueue`
  ports. Only the `*.module.ts` files name `FakeChannel`, `EmailChannel`, `PostgresQueue` or `RedisQueue`.
- **The API and the worker never import each other.** They're separate apps that meet only in the
  database. The one exception is Hermes' end-to-end test, which starts the API.

## Sketch

```mermaid
flowchart LR
  subgraph api["API process"]
    tenants
    users
    apikeys["api-keys"]
    limits
    batches
    messages
  end

  subgraph worker["Worker process"]
    delivery
    queue
  end

  channels
  db[(Postgres)]

  users --> tenants
  apikeys --> tenants
  apikeys --> users
  limits --> tenants
  limits --> users
  limits --> batches
  messages --> users
  messages --> tenants
  batches --> tenants
  batches --> channels
  messages --> channels
  delivery --> channels
  delivery --> queue

  tenants --> db
  users --> db
  batches --> db
  messages --> db
  queue --> db
  delivery --> db
```

`channels` is shared: the API uses only its list of channel names, to validate a request, and the
worker uses the adapters.

## Who writes what

Ownership of the `messages` table is split on purpose:

- **Batches** creates messages, always as `pending`.
- **Delivery** is the only component that changes a message's status, through `MessageStore`.
  Whatever queue is plugged in, the state machine lives in one place.
- **Batches** and **Messages** only read.

## Quanta

An architecture quantum is a part that can be deployed on its own and has its own
characteristics.

- **Two processes, one quantum.** The API and the worker deploy and scale separately, but they
  share one database and one schema, so a schema change touches both. They're one quantum.
- **The worker does have different characteristics.** It needs elasticity (more workers for a
  burst) and fault tolerance (a crash must lose nothing), while the API needs low latency. That's
  why it's a separate process, so it can be scaled, restarted and even rewritten on its own
  (see [`apps/iris`](../apps/iris/README.md)).
- **What would split them into two quanta:** giving the worker its own store, fed by events from
  the API. Nothing justifies that cost yet ([ADR 0001](adr/0001-architecture-style.md)).

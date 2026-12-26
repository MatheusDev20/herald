# Herald — Data Model and Message Lifecycle

Task 7 of the [roadmap](getting-started.md). The tables, who owns them, the states a message goes
through, and what has to happen atomically. The schema is
[`schema.ts`](../packages/shared/src/db/schema.ts), and every status change is in
[`message-store.ts`](../apps/hermes/src/delivery/message-store.ts).

## Tables

```mermaid
erDiagram
  tenants ||--o{ api_keys : has
  tenants ||--o{ users : has
  users ||--o{ sessions : has
  tenants ||--o{ batches : submits
  batches ||--|{ messages : contains
  messages ||--o{ delivery_attempts : "has history"
  messages ||..o{ queue_jobs : "ID carried by"
```

| Table | What a row is | Owner | `tenant_id` |
|-------|---------------|-------|-------------|
| `tenants` | A company using Herald, and its limits | `tenants` | is the tenant |
| `api_keys` | A system's credential. Only its SHA-256 hash and a short hint are stored | `tenants` | yes |
| `users` | A person who signs in to the web app, with an scrypt password hash | `users` | yes |
| `sessions` | A signed-in browser. Only the token's hash is stored | `users` | via `users` |
| `batches` | One submission, with its idempotency key, the request's hash and its channel | `batches` | yes |
| `messages` | One recipient and payload, with its status. Also the outbox | created by `batches`, changed by `delivery` | yes, copied from the batch |
| `delivery_attempts` | One try at sending a message, and its outcome | `delivery` | via `messages` |
| `queue_jobs` | A message ID waiting in the Postgres queue. Knows nothing else | `queue` | no |

**Why `tenant_id` isn't on every table:** attempts always belong to one message, and a tenant
reaches them through it. Repeating the column would be one more thing to keep consistent.
`messages` does repeat it, because workers look for each tenant's due messages on every poll and
need an index for it ([ADR 0004](adr/0004-per-tenant-limits.md)). It's set once and never changes
([Q4](characteristics.md#q4-what-does-tenant-isolation-mean-separate-dbs-separate-schemas-or-a-tenant_id-column)).

**Constraints that carry rules:**

- `batches (tenant_id, idempotency_key)` is unique: the same key from the same tenant creates one
  batch. Keys are scoped per tenant.
- `messages (batch_id, position)` is unique: each message keeps its place in the submitted list,
  so tenants can match results to input.
- `delivery_attempts (message_id, number)` is the primary key: one row per attempt.

## The message lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending: batch accepted
  pending --> processing: claimed by a worker, once due
  processing --> delivered: provider confirmed
  processing --> pending: transient failure or lost, with attempts left
  processing --> failed: invalid, permanent, or no attempts left
  delivered --> [*]
  failed --> [*]
```

The states and transitions are decided in
[Q3](characteristics.md#q3-what-states-can-a-notification-be-in). Columns that support them:

| Column | Purpose |
|--------|---------|
| `status` | `pending`, `processing`, `delivered` or `failed` |
| `attempts` | How many attempts have started. Also the **fence** that stops a late worker from overwriting a newer attempt |
| `next_attempt_at` | Not before this time. Holds the backoff |
| `enqueued_at` | When the relay last published it. Null means it still has to be published |
| `claimed_at` | When the current attempt started. Used to detect stuck messages |
| `failure_code`, `failure_reason` | Why it failed: `invalid_message`, `permanent_failure` or `retries_exhausted` |

Each attempt's outcome is one of `delivered`, `invalid_message`, `transient_failure`,
`permanent_failure` or `lost` (the worker never reported back).

## What happens atomically

Each line is one transaction. "All or nothing" is what makes crashes harmless.

| Operation | In one transaction | Why |
|-----------|--------------------|-----|
| **Submit** | The batch row and all its messages, as `pending`, if they fit in the tenant's `max_unfinished` and `max_weekly` | No half-saved batch. A failure saves nothing, and the tenant retries with the same key ([Q1](characteristics.md#q1-can-a-notification-be-lost-after-202-accepted-when-do-we-persist)) |
| **Relay** | Lock due messages (`SKIP LOCKED`), up to each tenant's free `max_processing`, publish their IDs, set `enqueued_at` | Two relays never publish the same message. If publishing fails, nothing is marked |
| **Claim** | Lock the tenants, then for messages within `max_processing`: `pending` → `processing`, `attempts + 1`, `claimed_at`, and a new `delivery_attempts` row, only for channels the worker can send | Only one worker wins a message. The attempt history always matches `attempts` |
| **Finish** | The message's next state and the attempt's outcome, only if `status = 'processing'` and `attempts` still matches | A slow worker that comes back after recovery can't undo a newer attempt |
| **Recover** | Lock messages stuck in `processing`, finish each one as `lost` | Same rules as a normal finish, so recovery and a late worker can't both win |

What's deliberately **not** atomic:

- **Sending and recording.** The provider call happens between claim and finish, outside any
  transaction, because holding a transaction open during a network call would block the
  database. A crash in between is what makes delivery at-least-once
  ([Q2](characteristics.md#q2-which-is-worse-a-duplicate-send-or-a-missed-one-what-makes-two-requests-the-same)).
- **Publishing to the queue and marking `enqueued_at`.** The publish goes through the queue's own
  connection (Redis, or a separate Postgres connection), so a crash in between publishes twice,
  which claiming tolerates ([ADR 0002](adr/0002-postgres-queue-and-outbox.md)).

## Indexes

| Index | Serves |
|-------|--------|
| `messages_due` on `(tenant_id, next_attempt_at)`, only where `status = 'pending'` | The relay's "what's due for this tenant" query, and counting unfinished messages |
| `messages_queued` on `tenant_id`, only where `pending` and already queued | Counting what each tenant has in the queue |
| `messages_claimed` on `claimed_at`, only where `status = 'processing'` | Stuck recovery |
| `batches_tenant_recent` on `(tenant_id, created_at, id)` | Paging a tenant's batches in the web app |
| `queue_jobs_visible` on `visible_at` | `receive` in the Postgres queue |

The partial indexes stay small: once delivered or failed, a message leaves them.

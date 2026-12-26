# ADR 0002: Postgres holds the truth, and the queue only carries IDs

- **Status:** accepted
- **Date:** 2026-12-21, written after the code (Task 10 of the [roadmap](../getting-started.md))

## Context

After the API saves a batch, its messages must reach a worker. Two things must never diverge:
"the message is saved" and "the message is scheduled". If a message is saved but never scheduled,
it's lost without anyone noticing, which breaks durability
([Q1](../characteristics.md#q1-can-a-notification-be-lost-after-202-accepted-when-do-we-persist)).

The queue also has to cope with crashes, with two workers getting the same job, and with retries
that must wait for a backoff.

## Options

1. **The API publishes to a broker after saving.** Simple, but if the API crashes between the
   commit and the publish, the message is saved and never scheduled. Publishing before the commit
   has the opposite problem.
2. **A broker as the source of truth** (messages live in the queue). The broker would need
   delayed delivery for backoff, durable storage and a way to answer "what's the status of
   message X?", which a queue isn't built for.
3. **Postgres as the queue, with `SELECT … FOR UPDATE SKIP LOCKED` on the messages table.** One
   system, one transaction. But the queue logic and the state machine become one thing, and
   replacing the queue later means rewriting both.
4. **Postgres holds the truth, an outbox relay publishes IDs, and the queue sits behind a port.**

## Decision

**Option 4.**

- **The API never talks to the queue.** It only saves messages as `pending` (the outbox).
- **A relay in the worker** finds due `pending` messages, publishes their IDs, and marks them
  `enqueued_at`, in one transaction. If publishing fails, nothing is marked and it tries again.
- **The queue only carries IDs**, behind the `JobQueue` port: `publish`, `receive`, `ack`. It may
  lose or repeat an ID. Two adapters exist: a `queue_jobs` table in Postgres (the default) and
  Redis.
- **Claiming happens in Postgres.** `UPDATE … SET status = 'processing' WHERE status = 'pending'`
  returns only the rows it changed, so of two workers holding the same ID, only one sends it.
- **A worker claims only the channels it can send.** It passes its adapters' names to the claim.
  A message for a channel it doesn't have stays `pending` for a worker that does, e.g. a newer
  build during a deploy, or the Node worker when the Elixir one lacks an adapter.
- **Backoff lives in Postgres too** (`next_attempt_at`), so the queue doesn't need delayed
  delivery. IDs are published only when due.
- **Lost IDs are republished.** A message still `pending` long after it was enqueued
  (`REQUEUE_AFTER_MS`) is published again.

## Consequences

- **Good:** saved and scheduled can't diverge. A crash anywhere loses nothing, it only delays.
- **Good:** queue adapters are small and dumb. Adding SQS or RabbitMQ means implementing four
  methods and passing [`job-queue.test.ts`](../../apps/backend/test/job-queue.test.ts).
- **Good:** any number of workers, in any language, can share the work safely. The Elixir worker
  runs the same SQL next to the Node one.
- **Bad:** the relay polls the database (every `POLL_INTERVAL_MS`, 500 ms). That's load on the
  database even when idle, and up to half a second of delivery latency.
- **Bad:** with the Postgres queue, every message is written several more times (`enqueued_at`,
  a `queue_jobs` row, its deletion). Throughput is bounded by the database.
- **Bad:** delivery is at-least-once. A worker that crashes after sending, before recording it,
  causes a resend ([Q2](../characteristics.md#q2-which-is-worse-a-duplicate-send-or-a-missed-one-what-makes-two-requests-the-same)).
- **Bad:** a message for a channel that **no** running worker supports stays `pending` forever,
  which breaks FR-05 (every message reaches a final state). This was chosen over failing it,
  because during a deploy an old worker would otherwise fail messages a new one could send.
  Each worker logs `Sending channels: …` at startup, so a missing adapter can be spotted.
- **Changed by [ADR 0004](0004-per-tenant-limits.md):** a worker that receives such an ID acks it
  and marks it as not queued, so a capable worker's relay publishes it again at once. Before, it
  waited for `REQUEUE_AFTER_MS` (5 min).

## When to revisit

- Database load from the relay or the `queue_jobs` table becomes the measured bottleneck: switch
  the default to Redis or a broker (the adapter already exists for Redis).
- Delivery latency needs to be well under a second: replace polling with `LISTEN/NOTIFY` or a
  broker push.

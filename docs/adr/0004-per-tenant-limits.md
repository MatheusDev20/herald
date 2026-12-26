# ADR 0004: Per-tenant limits, enforced where work starts

- **Status:** accepted
- **Date:** 2026-12-26

## Context

Nothing limited a tenant, so one tenant's 10k burst sat in the queue in front of everyone else's
messages ([Q5](../characteristics.md#q5-can-one-tenants-burst-slow-everyone-else-down)). This is
also the first per-tenant configuration, and two workers in two languages have to respect it.

## Options

1. **Messages per second or per day.** What providers and billing use, but it needs counters over
   time windows, and it doesn't directly stop one tenant from taking every worker slot.
2. **Limits on what is in progress now.** They can be counted from the `messages` table, so there's
   no second copy of the truth to drift.

## Decision

**Option 2, as columns on `tenants`, plus one quota per week.** Every process reads them from the database,
so a change applies to the next claim or batch, without a restart.

| Limit | Default | Meaning | Enforced by |
|-------|---------|---------|-------------|
| `max_processing` | 25 | Messages being sent at once, across all workers | The worker's claim. Extra messages wait |
| `max_unfinished` | 50,000 | Messages accepted but not delivered or failed | The API. Extra batches get `429` |
| `max_weekly` | 10,000 | Messages accepted since Monday 00:00 UTC | The API. Extra batches get `429` |

- **The claim is what enforces `max_processing`.** It locks the tenant's row, counts, and claims
  only what fits. The rest go back to the relay.
- **The relay keeps the queue fair.** It queues only as many messages per tenant as the tenant may
  process, so a burst waits in Postgres and not in the queue. It also skips channels its worker
  can't send.
- **The weekly quota counts accepted messages,** whether they're delivered or fail, and retries don't
  count again. So a batch that was accepted never fails later for being over the quota. It's counted
  from `messages` too, so there's still no counter to drift. A fixed week, not the last 7 days,
  because "resets on Monday" is easy to explain.
- **A batch is accepted whole or not at all.** Over the limit it gets `429` and nothing is saved.
  A batch bigger than the limit itself gets `422`, because retrying it would never work.
- **Only the operator changes limits** (`PATCH /tenants/:id/limits`). Tenants see them in the web app.
- **`messages` now has its own `tenant_id`,** copied from the batch. Finding each tenant's due
  messages through `batches` would scan the whole backlog on every poll.

## Consequences

- **Good:** a tenant's message no longer waits behind another tenant's burst.
- **Good:** any number of workers, in Node or Elixir, share one limit.
- **Bad:** one tenant alone can't use a whole worker (25 of 50 slots by default), even when it's idle.
- **Bad:** workers claiming for the same tenant take turns. The lock is held only for the claim.
- **Bad:** if the queue loses its jobs, the lost ones count as queued until `REQUEUE_AFTER_MS`, so a
  busy tenant can stall for up to that long.
- **Bad:** a tenant can use its whole week's quota in one batch, and again right after Monday 00:00 UTC.
- **Bad:** if old messages are ever deleted, the current week's must be kept, or the quota miscounts.

## When to revisit

- A provider needs a rate (per second), or plans need their own quotas (FR-L06).
- There are enough busy tenants that their limits together far exceed the workers' slots. Then the
  relay needs real round-robin.

# Herald — Architecture Characteristics

Task 3 of the [roadmap](getting-started.md). This section will be merged into `architecture-brief.md` in Task 4.

## 1. Questions

### Q1. Can a notification be lost after `202 Accepted`? When do we persist?

**Decision:** Save, then reply. No accepted message can be lost after the `202`, because losing a message is worse than a slower reply.

- **What is saved:** the batch, all its messages and its idempotency key are written in **one transaction**, with a bulk insert (not one write per message).
- **When to reply:** the `202` and the batch ID are sent only after the transaction **commits**.
- **All or nothing:** if any part of the write fails, the whole transaction rolls back and nothing is saved, not even the idempotency key. Herald returns `5xx`, and the tenant can safely retry with the same key.
- **Why a write fails here:** request problems are rejected earlier with `400` (FR-04), and a message that breaks channel rules fails on its own later (FR-03). So a failed insert is an infrastructure problem (database down, lost connection, timeout), which is Herald's fault and so gets a `5xx`.
- **Timeout:** the transaction has a maximum duration. Past it, it rolls back and Herald returns `503`. The limit comes from the measurement below.

**Why bulk insert:** it's the simplest option. Every message has a row and a status as soon as the batch is accepted. Rejected alternatives:

- Saving the raw request and expanding it into messages later: the reply time would not depend on batch size, but expanding adds a step that can fail.
- Lowering the row limit: tenants would have to split large sends.

**Cost:** each submission waits for the write, so reply time grows with batch size, and the database limits how fast Herald can accept.

**How safe "saved" is:** a committed transaction in a single database instance. There are no replicas and no backup strategy for now.

**Accepted risk:** if the database server or its disk is lost, accepted messages can be lost. Revisit before deploying (Task 16).

**Assumption:** batches have at most 10k messages. The bulk insert time for 10k messages is still to be measured (Task 15).

**Open for later:** saving a message and scheduling it for processing must not be able to diverge. (Solved in Tasks 10/12.)

### Q2. Which is worse, a duplicate send or a missed one? What makes two requests "the same"?

A "request" is one batch submission from a tenant. Duplicates can happen at two levels:

| Level | Duplicate of what | Who prevents it | How |
|-------|-------------------|-----------------|-----|
| Batch | The tenant submits the same batch twice | Herald | The batch's idempotency key (FR-09) |
| Message | Herald sends the same message to the provider twice | The provider, with Herald's help | The message ID, passed to the provider |

#### Message level: duplicate vs. missed

**Decision:** at-least-once for every message. When Herald can't tell whether a send worked (e.g. the worker crashed after calling the provider), it resends.

**Why:**

- One rule for every message is simpler for V1 than letting each tenant choose.
- A missed message is silent: the tenant can't tell it never arrived. That breaks the same promise as Q1.
- Duplicates can be reduced (the provider drops repeats of the same message ID). A missed message can't be recovered.

Which is worse really depends on the message (a duplicate payment notice vs. a missed login code), but Herald treats the payload as opaque, so only the tenant knows. Letting the tenant choose is deferred (FR-L09).

**Cost:** recipients may occasionally get a message twice.

**Consequences:**

- Every delivery attempt includes the message ID, so the provider can drop repeats.
- The fake channel (FR-11) must be able to simulate "sent, but the reply was lost", to test resends.
- Two workers must never send the same message at the same time. (Task 12.)

#### Batch level: what makes two requests "the same"

**Decision:** two requests are the same if they come from the same tenant with the same idempotency key.

- **Same key, same contents:** Herald returns the original batch ID and creates nothing (FR-09).
- **Same key, different contents:** Herald returns `422` and creates nothing. Herald stores a hash of the request body with the key and compares hashes.
- **Same key while the first request is still being saved:** the second request waits for the first transaction to end, then gets the same batch ID. This was chosen over `409` because the tenant gets the answer it wants without retrying. (Task 12, `batches.service.ts`.)
- **Key retention:** 24 hours. After that, the key is forgotten. **Not built yet:** keys are currently kept forever, so a resend is never duplicated. Expiring them needs a cleanup job.

**Cost:** a retry with the same key after 24 hours creates a new batch, so every message is sent twice. Expired keys need cleaning up.

**Still to answer:**

- Why 24 hours? (How late can a tenant's retry arrive?)

### Q3. What states can a notification be in?

**Decision:** four states, to keep the model small.

| State | Meaning | Final? |
|-------|---------|--------|
| `pending` | Saved and waiting for an attempt: the first one, or the next retry | No |
| `processing` | A worker is sending it now | No |
| `delivered` | The provider confirmed the send | Yes |
| `failed` | Will not be sent; see the reason | Yes |

A message in a final state never changes again. Every accepted message must reach one (FR-05).

**Allowed transitions:**

| From | To | When |
|------|----|------|
| `pending` | `processing` | A worker picks it up, once its next attempt time has passed |
| `processing` | `delivered` | The provider confirms the send |
| `processing` | `pending` | Transient failure with attempts left (FR-12) |
| `processing` | `pending` | Stuck in processing past the timeout, with attempts left (FR-15) |
| `processing` | `failed` | Breaks the channel rules (FR-03), permanent failure (FR-13), or no attempts left (FR-14) |

Any other transition is a bug.

**Retries go back to `pending`** instead of a separate `retrying` state, to keep fewer states. So a message stores:

- its **next attempt time**, so a worker doesn't pick it up before the backoff is over;
- its **attempts**, so "never tried" and "waiting to retry" can still be told apart (shown to the tenant by FR-06).

**`failed` is one state with a reason.** The reason is a fixed code plus readable text, so a tenant's backend can act on it:

| Code | Cause | What the tenant can do |
|------|-------|------------------------|
| `invalid_message` | Broke the channel's rules (FR-03) | Fix the data and send again |
| `permanent_failure` | The provider refused it (FR-13) | Don't send again |
| `retries_exhausted` | No attempts left (FR-14), e.g. a long outage | Send again later |

**A message stuck in processing goes back to `pending`, and the lost attempt counts.**

- Not straight to `failed`: Herald can't know whether it was sent, and giving up would contradict at-least-once (Q2).
- It counts as an attempt, so a message that crashes the worker every time ends as `failed` (`retries_exhausted`) instead of looping forever.
- Cost: a resend may duplicate a message that was actually sent, which Q2 already accepted.

**Batch progress is calculated from its messages**, not stored separately. Progress counts messages in every state (e.g. "8,200 delivered, 37 failed, 1,763 pending"). A batch is **complete** when none of its messages are `pending` or `processing`.

- Cost: each progress check counts up to 10k rows. Fine for now; a candidate for "Not optimizing now".
### Q4. What does tenant isolation mean: separate DBs, separate schemas, or a `tenant_id` column?

**Decision:** one shared database and schema, with a `tenant_id` column. Every query a tenant can trigger is filtered by the tenant that authenticated.

| Option | Isolation | Cost |
|--------|-----------|------|
| A database per tenant | Strongest. A bug can't cross tenants | One migration per tenant, one connection pool per tenant, slow onboarding |
| A schema per tenant | Strong | Same migration problem, and the number of schemas grows with tenants |
| **A `tenant_id` column** | Only as strong as the code | One schema, one migration, onboarding is an `INSERT` |

**Why:** a solo developer with a few dozen tenants can't afford per-tenant migrations, and V1 has no customer asking for physical separation.

**Where `tenant_id` lives:** on `batches`, `api_keys`, `users` and `messages`. Attempts reach their tenant through their message, so they don't repeat the column.

**How it's enforced:**

- The tenant comes only from credentials (API key or session), never from the request body or URL.
- Reads filter by it. Asking for another tenant's batch returns `404`, the same as a batch that doesn't exist, so IDs can't be probed.
- Tests prove that a tenant can't read another's batches, messages or API keys (`herald.test.ts`, `web.test.ts`).

**Cost:** one missing `WHERE tenant_id = …` leaks data. Nothing in the database stops it. Postgres row-level security would, and is the next step if a leak ever happens or a customer asks for it.

### Q5. Can one tenant's burst slow everyone else down?

**Not much.** Each tenant has three limits ([ADR 0004](adr/0004-per-tenant-limits.md)):

- **Sending at once** (`max_processing`, 25 by default), across all workers. The rest of a burst waits in Postgres, not in the queue in front of other tenants.
- **Unfinished messages** (`max_unfinished`, 50,000 by default). A batch that would exceed it gets `429`.
- **Messages per week** (`max_weekly`, 10,000 by default). A batch that would exceed it gets `429`.

**Measured locally (2026-12-26):** with a 50k backlog from one tenant (before the weekly limit existed), another tenant's single message had its first attempt within 30 ms (3 tries, one Node and one Elixir worker).

**Cost:** a tenant alone on the system can't use every worker slot. And if many tenants burst together, their limits can add up to more than the workers' slots, so they still slow each other down. Taking turns by tenant is the next step.

### Q6. What is the expected throughput (average and peak)? Which latency matters: the API response or the delivery?

**Assumptions (guesses, revisit in Task 15):**

- 50 tenants, 1M messages a day in total. That's about 12 messages a second on average.
- Peak: a single 10k-message batch, several of which can arrive close together.

**Both latencies matter, for different people:**

- **API response:** the tenant's system waits for it, so it must stay short even for a full batch. It depends on batch size, because the whole batch is saved before replying (Q1).
- **Delivery:** the recipient waits for it, but nobody is blocked. Minutes are fine. Hours are not.

The API response is the one Herald can fully control, so it gets a hard target. Delivery depends on the provider, so its target is about how fast Herald *starts* a delivery, not how fast the provider finishes it.

### Q7. Which failures are transient and which are permanent? How many retries, and what happens after the last one?

**The adapter decides,** because only it understands the provider. The core only sees the outcome.

| Outcome | Examples | What Herald does |
|---------|----------|------------------|
| `delivered` | The provider accepted it | Done |
| `invalid_message` | The payload breaks the channel's rules | `failed`, no retry |
| `permanent_failure` | The provider rejected the recipient | `failed`, no retry |
| `transient_failure` | The provider is down, a timeout, a lost reply, an exception | Retry after a backoff |
| `lost` | The worker disappeared mid-attempt (Q8) | Retry after a backoff |

**When in doubt, it's transient.** If the adapter throws or doesn't answer in time, Herald can't know whether it was sent, so it retries (at-least-once, Q2).

**Retry policy:** 5 attempts, with waits of 10 s, 30 s, 2 min and 10 min between them. That's about 13 minutes from the first attempt to the last. After the last one, the message ends as `failed` with `retries_exhausted` and the last reason.

- The waits are configuration (`RETRY_DELAYS_MS`), so they can change without code.
- A send that takes longer than 10 s (`SEND_TIMEOUT_MS`) counts as a transient failure.

**Cost:** an outage longer than about 13 minutes fails every message caught in it, and the tenant has to send them again.

### Q8. If the worker crashes mid-delivery, what happens to the message?

It stays in `processing`, and is recovered.

1. Any worker checks for messages in `processing` for longer than `STUCK_TIMEOUT_MS` (60 s).
2. It records the attempt as `lost`, and the message goes back to `pending` with a backoff, like a transient failure (Q3, Q7).
3. If the crashed worker comes back and reports its result late, the result is ignored: the attempt number no longer matches.

The stuck timeout must be longer than the send timeout, or healthy sends would be recovered while they're still running. The configuration refuses to start otherwise.

**Cost:** a message the worker actually sent before crashing is sent again (Q2). A worker that dies right after claiming delays its messages by about a minute.

## 2. Characteristics and scenarios

Pattern: **when** [situation], [what must happen], **measured by** [number]. None of the numbers have been measured yet; that's Task 15.

| Characteristic | Scenario | Source |
|----------------|----------|--------|
| Durability | When the API has replied `202`, every message in the batch reaches `delivered` or `failed`, even if workers crash. Measured by: 0 messages without a final state after a test where workers are killed mid-batch. | Q1, Q8 |
| Reliability | When the provider fails transiently, the message is retried and delivered once the provider recovers within the retry window. Measured by: 100% of messages delivered in a test where the provider fails the first 2 attempts. | Q7 |
| Data integrity | When the same batch is submitted several times at once, exactly one batch is created, and no message is sent by two workers at the same time. Measured by: 1 batch and 0 overlapping attempts in a concurrency test. | Q2 |
| Tenant isolation | When a tenant asks for another tenant's data, by any route, Herald answers as if it didn't exist. Measured by: 0 leaks in tests covering every read route. | Q4 |
| Performance (API) | When a tenant submits a 10k-message batch, the API replies within 2 s. Measured by: p99 under 2 s, with 5 batches submitted at once. | Q1, Q6 |
| Performance (delivery) | When messages are accepted under the average load, delivery starts quickly. Measured by: 99% of messages have a first attempt within 5 s of being accepted. | Q6 |
| Fairness | When one tenant submits a 10k burst, another tenant's single message isn't stuck behind it. Measured by: its first attempt within 5 s. | Q5 |
| Simplicity | One developer can run the whole system locally with one command, and change a queue or channel by writing one adapter. | Constraint |

## 3. Top 3

1. **Durability.** It's the core promise: an accepted message is never lost. Every other characteristic would be meaningless without it.
2. **Data integrity.** Duplicates and races are the bugs tenants see first, and the hardest to fix later.
3. **Tenant isolation.** One leak between tenants ends trust in the product.

Performance and fairness matter, but they can be improved later without redesigning anything. These three can't.

## 4. Not optimizing now

| Characteristic | Reason |
|----------------|--------|
| High availability | One API, one worker and one database instance. A crash means downtime, but not data loss (durability covers that). Revisit before deploying (Task 16). |
| Horizontal scalability | Workers can already run several at once, but nothing has been load tested. Wait for numbers (Task 15). |
| Full fairness between tenants | Per-tenant limits cover one tenant's burst (Q5). Many bursting at once still compete. |
| Delivery latency | Minutes are acceptable, and the provider dominates it. |
| Batch progress speed | Progress is counted from up to 10k rows on each read (Q3). Fine until measured otherwise. |
| Exactly-once delivery | Impossible without the provider's help. At-least-once is the decision (Q2). |
| Elasticity and cost | No cloud yet. Task 16. |

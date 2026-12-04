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
- **Same key while the first request is still being saved:** decided in Task 12 (probably `409`).
- **Key retention:** 24 hours. After that, the key is forgotten.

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

### Q5. Can one tenant's burst slow everyone else down?

### Q6. What is the expected throughput (average and peak)? Which latency matters: the API response or the delivery?

### Q7. Which failures are transient and which are permanent? How many retries, and what happens after the last one?

### Q8. If the worker crashes mid-delivery, what happens to the message?

## 2. Characteristics and scenarios

Pattern: **when** [situation], [what must happen], **measured by** [number].

| Characteristic | Scenario | Source |
|----------------|----------|--------|
| | | |

## 3. Top 3

1.
2.
3.

## 4. Not optimizing now

| Characteristic | Reason |
|----------------|--------|
| | |

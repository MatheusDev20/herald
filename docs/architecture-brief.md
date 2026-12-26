# Herald — Architecture Brief

Task 4 of the [roadmap](getting-started.md). It combines the [user journey](user-journey.md), the
[requirements](requirements.md) and the [characteristics](characteristics.md), and adds what they
leave out: constraints, assumptions and trade-offs. The details stay in those documents; this one
is the summary to defend.

## The problem

Companies (tenants) need to send batches of notifications, up to 10k at a time, through
providers that are slow, rate limited and sometimes down. They want to hand a batch over, get an
answer at once, and later see what happened to every message. Herald accepts the batch, delivers
it in the background, retries what can be retried, and reports a final state for every message.

## Actors

| Actor | What they do | How they authenticate |
|-------|--------------|-----------------------|
| Tenant's backend system | Submits batches and tracks them | API key |
| Tenant's people | Look at batches, messages and API keys in the web app | Email and password, then a session cookie |
| Herald operator | Creates tenants and their users | Admin key |
| Provider | Receives the sends (the fake channel in V1) | n/a |
| Recipient | Receives the message, through the provider | n/a |

## Scope

V1 is [FR-01 to FR-15](requirements.md#v1): submit a JSON batch for one channel, get `202` and a
batch ID, deliver through a fake channel that fails on demand, retry, recover stuck messages,
and report progress and each message's history.

Changes since the requirements were written:

- **A read-only web app was built**, which the requirements deferred (FR-L08). Tenants still
  submit through the API only. See [ADR 0003](adr/0003-web-app-and-sessions.md).
- **Idempotency keys are kept forever**, not 24 hours ([Q2](characteristics.md#q2-which-is-worse-a-duplicate-send-or-a-missed-one-what-makes-two-requests-the-same)).

## Top 3 characteristics

From [characteristics.md](characteristics.md#3-top-3), with their scenarios:

1. **Durability.** Once the API replies `202`, every message reaches `delivered` or `failed`,
   even if workers crash.
2. **Data integrity.** The same batch submitted many times creates one batch, and no message is
   sent by two workers at the same time.
3. **Tenant isolation.** A tenant can never see another tenant's data.

## Constraints

Fixed facts, not choices:

- **One developer**, with a limited budget. Every moving part has to be run, debugged and paid
  for by one person.
- **A fake provider.** No real channel in V1, so provider behaviour (latency, failures, lost
  replies) is simulated, and the simulation is part of the design.
- **The stack:** TypeScript, NestJS, PostgreSQL and Docker. A broker or the cloud only when a
  task justifies it.
- **A learning project.** Each decision has to be explainable, so simpler wins over clever.

## Assumptions

Guesses, with numbers, to revisit when measured (Task 15) or deployed (Task 16):

| Assumption | Number | If it's wrong |
|------------|--------|---------------|
| Tenants | 50 | Thousands would make per-tenant fairness urgent (Q5) |
| Volume | 1M messages a day, about 12 a second on average | 10× more may need more workers or a real broker ([ADR 0002](adr/0002-postgres-queue-and-outbox.md)) |
| Peak | A 10k-message batch, several close together | Larger batches would need an async import instead of one transaction (Q1) |
| Batch size | At most 10k messages | Enforced by the API |
| Provider latency | Around 50 ms per send, like the fake | Slower providers mean more sends in flight, so more concurrency per worker |
| Tolerable delivery delay | Minutes, not hours | If seconds were required, the polling relay would have to change |
| Retry window | An outage of about 13 minutes is survived | Longer outages fail messages, and tenants resend |

## Trade-offs

Three decisions where something real was given up:

1. **Save the whole batch before replying, instead of replying first.** Durability over API
   latency: the reply waits for up to 10k rows to be written, so it grows with batch size, and
   the database limits how fast Herald accepts. In exchange an accepted message can't be lost
   ([Q1](characteristics.md#q1-can-a-notification-be-lost-after-202-accepted-when-do-we-persist)).
2. **At-least-once delivery, instead of at-most-once.** A message is never silently missed, but a
   recipient may occasionally get it twice, when Herald can't tell whether a send worked. Only the
   provider can drop the repeat, using the message ID Herald sends it
   ([Q2](characteristics.md#q2-which-is-worse-a-duplicate-send-or-a-missed-one-what-makes-two-requests-the-same),
   [ADR 0002](adr/0002-postgres-queue-and-outbox.md)).
3. **Postgres as the source of truth and the queue, instead of a broker.** One system to run and
   one transaction for "saved and scheduled", at the cost of throughput, since the relay polls
   the database. The queue sits behind a port, so a broker can replace it later
   ([ADR 0002](adr/0002-postgres-queue-and-outbox.md)).

## Shape of the system

A modular monolith with two processes, the API and the worker, that share one codebase and talk
only through Postgres ([ADR 0001](adr/0001-architecture-style.md)). The modules and their rules
are in [components.md](components.md), the tables and states in [data-model.md](data-model.md),
and the diagrams in [diagrams/](diagrams/).

## Known gaps

What the design accepts today, and where it's handled:

| Gap | Risk | Handled in |
|-----|------|------------|
| No per-tenant rate (per second), only a weekly quota and limits on work in progress | A tenant can spend its whole week at once, and many bursting at once still compete (Q5, [ADR 0004](adr/0004-per-tenant-limits.md)) | Task 13 |
| No metrics or SLOs | Problems are only visible in logs | Task 14 |
| No load test | The performance scenarios are unmeasured | Task 15 |
| One database, no replicas or backups | Losing the disk loses accepted messages (Q1) | Task 16 |
| Messages for a channel no worker supports stay `pending` forever | Breaks FR-05, silently. Needs an alert on old `pending` messages ([ADR 0002](adr/0002-postgres-queue-and-outbox.md)) | Task 14 |
| Idempotency keys never expire | The `batches` table only grows | [later.md](../later.md) |

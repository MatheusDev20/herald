# ADR 0001: A modular monolith with a separate worker process

- **Status:** accepted
- **Date:** 2026-12-21, written after the code (Task 6 of the [roadmap](../getting-started.md))

## Context

Herald has to accept batches fast and deliver them slowly, through providers that fail. Its top
characteristics are durability, data integrity and tenant isolation
([characteristics.md](../characteristics.md#3-top-3)). It's built and run by one developer.

Accepting and delivering have different needs: accepting must be quick and always available,
while delivering must survive crashes and scale with the backlog.

## Options

Each option is rated against the top 3 characteristics, plus the cost of running it.

| Style | Durability | Data integrity | Tenant isolation | Cost for one developer |
|-------|------------|----------------|------------------|------------------------|
| **Layered monolith, one process** | Good: one database | Good: one transaction | Good: one place to filter | Lowest. But a slow provider ties up the API, and the API and delivery can't scale apart |
| **Modular monolith + worker process** | Good: one database | Good: claims and outbox in one database | Good | Low: one codebase, two processes |
| **Hexagonal** (ports and adapters) | Same as the monolith it's applied to | Same | Same | Low. It's a way to organise code, not to deploy it, so it combines with the others |
| **Microservices** (intake, delivery, reporting) | Harder: data crosses services, and needs an outbox per service | Harder: no transaction across services | Harder: each service must enforce it | High: several deployments, a broker, distributed tracing |

## Decision

**A modular monolith, deployed as two processes: the API and the worker.** Inside it, providers
and queues sit behind ports (hexagonal), so they can be swapped.

- One repo with an app per process: `apps/backend` (the API) and `apps/hermes` (the worker). They
  were one app with two entry points until 2026-12-26.
- They meet only in the database: no HTTP calls between them. `packages/shared` holds its schema,
  the settings and the channel names.
- Modules have explicit dependency rules, checked by an
  `architecture.test.ts` in each app (see [components.md](../components.md)).

## Consequences

- **Good:** one transaction can save a batch and its messages, and one transaction can claim a
  message. Data integrity costs nothing extra.
- **Good:** the worker scales, restarts and fails on its own. A provider outage never slows the
  API down.
- **Good:** the ports make adapters cheap: a second queue (Redis) and even a second worker in
  another language ([`apps/iris`](../../apps/iris/README.md)) were added without
  touching the core.
- **Bad:** the database is shared, so a schema change affects both processes, and the database is
  the bottleneck for both.
- **Bad:** module boundaries are only as strong as the architecture test. Nothing stops one module
  from reading another's tables except review.

## When to revisit

- The database becomes the measured bottleneck, and adding workers no longer helps (Task 15).
- A component needs to be deployed by a different team, or on a different schedule.
- Delivery needs its own store, e.g. because it has to keep running while the database is down.

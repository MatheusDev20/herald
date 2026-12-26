# C4 — Containers

Task 8 of the [roadmap](../getting-started.md). What runs inside Herald, and how the parts talk.

```mermaid
flowchart TB
  tenantSystem["<b>Tenant's backend system</b><br/>[Software system]"]
  tenantPerson["<b>Tenant user</b><br/>[Person]"]
  operator["<b>Herald operator</b><br/>[Person]"]
  provider["<b>Provider</b><br/>[External system]<br/>The fake channel in V1"]

  subgraph herald["Herald"]
    web["<b>Web app</b><br/>[Vite, React]<br/>Read-only views of batches,<br/>messages and API keys"]
    api["<b>API</b><br/>[Node, NestJS]<br/>Authenticates, validates,<br/>saves batches, answers reads"]
    worker["<b>Worker</b><br/>[Node, NestJS. Or Elixir, OTP]<br/>Relays due messages, claims,<br/>sends, retries, recovers"]
    db[("<b>Database</b><br/>[PostgreSQL]<br/>Tenants, batches, messages,<br/>attempts. The source of truth")]
    queue[("<b>Job queue</b><br/>[Postgres table or Redis]<br/>Carries message IDs only")]
  end

  tenantSystem -- "Submits and tracks batches<br/>[JSON/HTTPS]" --> api
  operator -- "Creates tenants and users<br/>[JSON/HTTPS]" --> api
  tenantPerson -- "Uses<br/>[HTTPS]" --> web
  web -- "Reads<br/>[JSON/HTTPS, cookie]" --> api
  api -- "Saves batches, reads status<br/>[SQL]" --> db
  worker -- "Relays, claims, records outcomes<br/>[SQL]" --> db
  worker -- "Publishes and receives IDs" --> queue
  worker -- "Sends messages<br/>[Channel adapter]" --> provider

  classDef container fill:#438dd5,stroke:#2e6295,color:#fff
  classDef store fill:#438dd5,stroke:#2e6295,color:#fff
  classDef external fill:#999,stroke:#6b6b6b,color:#fff
  classDef person fill:#08427b,stroke:#052e56,color:#fff
  class web,api,worker container
  class db,queue store
  class tenantSystem,provider external
  class tenantPerson,operator person
```

**What the picture says:**

- **The API and the worker never call each other.** The database is the only thing between them
  ([ADR 0001](../adr/0001-architecture-style.md)).
- **The API never touches the queue.** It saves messages as `pending`, and the worker's relay
  publishes them (the outbox, [ADR 0002](../adr/0002-postgres-queue-and-outbox.md)).
- **The queue is replaceable.** With `QUEUE=postgres` it's a table in the same database. With
  `QUEUE=redis` it's a separate container.
- **The worker is replaceable too.** Hermes (Node) and Iris (Elixir) run the same SQL, and can run one
  at a time or together.

**Locally** everything runs on one machine: Postgres and Redis in Docker (`compose.yaml`), the
rest as processes started by `pnpm dev`. A deployment diagram is Task 16.

# Later

Tangential ideas, parked so they don't derail the current task (see the working rule in
[getting-started.md](docs/getting-started.md)). Each has a reason it can wait.

- **Expire idempotency keys after 24 hours**, as decided in
  [Q2](docs/characteristics.md#q2-which-is-worse-a-duplicate-send-or-a-missed-one-what-makes-two-requests-the-same).
  Today they're kept forever, which is safer for tenants, but `batches` only grows. Needs a
  cleanup job, and a decision on what happens to the batch's messages.
- **Clean up old data**: delivered and failed messages, attempts and expired sessions. Nothing is
  ever deleted. Waits for a retention requirement.
- **Record which worker made each attempt** (e.g. a `worker` column on `delivery_attempts`), to
  compare the Node and Elixir workers from the database instead of the logs.
- **Redis queue in the Elixir worker.** It only supports `QUEUE=postgres`.
- **Postgres row-level security** as a second line of tenant isolation
  ([Q4](docs/characteristics.md#q4-what-does-tenant-isolation-mean-separate-dbs-separate-schemas-or-a-tenant_id-column)).
- **`LISTEN/NOTIFY` instead of polling** in the relay, if delivery latency ever needs to be well
  under a second ([ADR 0002](docs/adr/0002-postgres-queue-and-outbox.md)).
- **Store batch progress** instead of counting up to 10k rows on each read
  ([Q3](docs/characteristics.md#q3-what-states-can-a-notification-be-in)). Only if measured slow.

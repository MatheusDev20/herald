# Herald worker, in Elixir

A second implementation of the delivery worker in `apps/backend`, built to compare how the two
behave. It talks to the same Postgres with the same SQL, so it can run **instead of** the Node
worker or **next to it**. The two coordinate through the database and never send a message twice
at the same time.

## Run it

Needs Elixir 1.20+ and the databases from the repo root (`pnpm db:up`, `pnpm db:migrate`).

```sh
cd apps/worker-ex && mix deps.get   # once
pnpm worker:ex                      # from the repo root
WORKER=elixir pnpm dev              # or with the API and web app
```

It reads `apps/backend/.env`, like the Node worker. Variables set in the shell win, e.g.
`WORKER_CONCURRENCY=5 pnpm worker:ex`. It supports both queues, `QUEUE=postgres` and
`QUEUE=redis`.

With Redis, it joins the same stream (`herald:jobs`) and consumer group (`workers`) as the Node
worker. So with `QUEUE=redis WORKER=both pnpm dev`, the two are consumers in one group, and Redis
splits the jobs between them.

Its log lines are tagged `[elixir]`. To see which worker sent a message, compare the logs:
both print `Sent <message id> to <recipient>`.

## Tests

```sh
cd apps/worker-ex && mix test                         # everything, needs pnpm db:up
cd apps/worker-ex && mix test --exclude integration   # no database
```

The integration tests use the `herald_test` database, which `pnpm test` creates and migrates.
Run that once first, and don't run both suites at the same time.

## What's the same

| Node (`apps/backend/src`)       | Elixir (`lib/herald_worker`)                   |
| ------------------------------- | ---------------------------------------------- |
| `delivery/message-store.ts`     | `store.ex`: same queries, same state machine   |
| `queue/job-queue.ts`            | `queue.ex`: the port, as a behaviour           |
| `queue/postgres-queue.ts`       | `queue/postgres.ex`                            |
| `queue/redis-queue.ts`          | `queue/redis.ex`: same stream, group, commands |
| `channels/channel.ts`           | `channel.ex`: the port, as a behaviour         |
| `channels/fake-channel.ts`      | `fake_channel.ex`: same `simulate` and `times` |
| `channels/email-channel.ts`     | `email_channel.ex`: same rules, over SMTP      |
| `delivery/delivery-worker.ts`   | `dispatcher.ex`: same loop                     |
| `config.ts`                     | `config.ex`: same variables                    |

## What differs, and is worth comparing

- **Each send is a process.** In Node, sends are promises in one event loop. Here each runs
  in its own process under `HeraldWorker.TaskSupervisor`.
- **Timeouts really stop the send.** When a provider never answers (`simulate: "hang"`), Node
  stops waiting but can't cancel the send itself: a real HTTP request keeps its socket and
  memory until something else closes it. Here the timeout kills the process, which frees
  everything it held.
- **Crashes are contained.** An exception in a send is an `{:exit, _}` result, recorded as a
  transient failure. It can't take the loop down.
- **Shutdown.** On stop, the dispatcher stops claiming and waits up to `SEND_TIMEOUT_MS` + 5 s
  for running sends, like the Node worker's `onModuleDestroy`.
- **Error messages.** An invalid payload's reason is worded differently. Node's comes from zod.
- **SMTP logins.** With a user in `SMTP_URL`, this worker refuses to log in without TLS. Node uses
  TLS only if the server offers it.

Things to try:

- **Throughput:** run only one worker at a time, and time a large batch on each.
- **Many hangs:** send a few thousand `hang` messages to each worker and compare how they cope.
- **A worker dying:** run both workers, kill one with `kill -9` mid-batch, and watch the other
  recover its messages after `STUCK_TIMEOUT_MS`.

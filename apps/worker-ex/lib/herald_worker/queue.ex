defmodule HeraldWorker.Queue do
  @moduledoc """
  The port between the worker and a job queue, like `JobQueue` in
  apps/backend/src/queue/job-queue.ts. It carries only message IDs; state, retries and backoff
  live in Postgres. So an adapter:

    * may deliver a job twice, or out of order (claiming in Postgres makes that harmless)
    * must redeliver a job that was received but never acked
    * doesn't need delayed delivery (IDs are published only when they're due)

  Adapters: `HeraldWorker.Queue.Postgres` and `HeraldWorker.Queue.Redis`.
  """

  @typedoc "`receipt` identifies this delivery to the queue that produced it. Opaque to everyone else."
  @type job :: %{message_id: String.t(), receipt: term()}

  @callback publish([String.t()]) :: :ok
  @doc "Up to `limit` jobs, without waiting for more to arrive."
  @callback receive_jobs(limit :: non_neg_integer()) :: [job()]
  @callback ack([job()]) :: :ok

  @doc "A received job that isn't acked within this time is given to someone else."
  def visibility_ms, do: 30_000
end

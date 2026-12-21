defmodule HeraldWorker.Queue do
  @moduledoc """
  The Postgres job queue, the same as apps/backend/src/queue/postgres-queue.ts. It carries only
  message IDs, may deliver one twice, and redelivers a job that was received but never acked.
  """

  @db HeraldWorker.DB
  # A received job that isn't acked within this time is given to someone else.
  @visibility_ms 30_000

  @type job :: %{message_id: String.t(), receipt: integer()}

  @spec publish([String.t()]) :: :ok
  def publish([]), do: :ok

  def publish(message_ids) do
    Postgrex.query!(
      @db,
      "INSERT INTO queue_jobs (message_id) SELECT unnest($1::text[])::uuid",
      [message_ids]
    )

    :ok
  end

  @doc "Up to `limit` jobs, without waiting for more to arrive."
  @spec receive_jobs(non_neg_integer()) :: [job()]
  def receive_jobs(limit) when limit <= 0, do: []

  def receive_jobs(limit) do
    # SKIP LOCKED: jobs another worker (Node or Elixir) is taking right now are ignored.
    # They're hidden instead of deleted, so they reappear if this worker dies before acking.
    %Postgrex.Result{rows: rows} =
      Postgrex.query!(
        @db,
        """
        WITH visible AS (
          SELECT id FROM queue_jobs
          WHERE visible_at <= now()
          ORDER BY visible_at
          LIMIT $1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE queue_jobs q
        SET visible_at = now() + $2::int * interval '1 ms'
        FROM visible
        WHERE q.id = visible.id
        RETURNING q.id, q.message_id::text
        """,
        [limit, @visibility_ms]
      )

    for [id, message_id] <- rows, do: %{message_id: message_id, receipt: id}
  end

  @spec ack([job()]) :: :ok
  def ack([]), do: :ok

  def ack(jobs) do
    Postgrex.query!(@db, "DELETE FROM queue_jobs WHERE id = ANY($1::bigint[])", [
      Enum.map(jobs, & &1.receipt)
    ])

    :ok
  end
end

defmodule HeraldWorker.Store do
  @moduledoc """
  Changes a message's status, with the same SQL as apps/backend/src/delivery/message-store.ts.
  Both workers can run against the same database at once: SKIP LOCKED, the `pending` check in
  `claim` and the attempt-number check in `finish` keep them from stepping on each other.
  All times come from the database clock.
  """

  @db HeraldWorker.DB

  @type claimed :: %{
          id: String.t(),
          recipient: String.t(),
          payload: term(),
          attempt: pos_integer(),
          channel: String.t()
        }

  @type result ::
          :delivered
          | {:invalid_message, String.t()}
          | {:permanent_failure, String.t()}
          | {:transient_failure, String.t()}
          | {:lost, String.t()}

  @doc """
  The outbox relay: hands due messages to the queue, then marks them as queued.
  If `publish` raises nothing is marked. If we crash in between they're published twice,
  which `claim/2` tolerates.

  Each tenant gets only as many messages in the queue as it may process, so one tenant's burst
  waits in Postgres, and not in the queue in front of everyone else. Two relays running at once can
  publish more than that; `claim/2` is what enforces the limit.
  """
  @spec publish_due(pos_integer(), [String.t()], non_neg_integer(), ([String.t()] -> :ok)) ::
          non_neg_integer()
  def publish_due(limit, channels, requeue_after_ms, publish) do
    transaction(fn conn ->
      %Postgrex.Result{rows: rows} =
        Postgrex.query!(
          conn,
          """
          SELECT due.id::text
          FROM tenants t
          LEFT JOIN (
            SELECT tenant_id, count(*) AS count
            FROM (
              SELECT tenant_id FROM messages WHERE status = 'processing'
              UNION ALL
              SELECT tenant_id FROM messages
              WHERE status = 'pending' AND enqueued_at IS NOT NULL
                AND enqueued_at >= now() - $2::int * interval '1 ms'
            ) taken
            GROUP BY tenant_id
          ) busy ON busy.tenant_id = t.id
          CROSS JOIN LATERAL (
            SELECT m.id, m.next_attempt_at
            FROM messages m
            JOIN batches b ON b.id = m.batch_id
            WHERE m.tenant_id = t.id
              AND b.channel = ANY($3::text[])
              AND m.status = 'pending'
              AND m.next_attempt_at <= now()
              AND (m.enqueued_at IS NULL OR m.enqueued_at < now() - $2::int * interval '1 ms')
            ORDER BY m.next_attempt_at
            LIMIT greatest(t.max_processing - coalesce(busy.count, 0), 0)
            FOR UPDATE OF m SKIP LOCKED
          ) due
          ORDER BY due.next_attempt_at
          LIMIT $1
          """,
          [limit, requeue_after_ms, channels]
        )

      ids = List.flatten(rows)

      if ids != [] do
        :ok = publish.(ids)

        Postgrex.query!(
          conn,
          "UPDATE messages SET enqueued_at = now() WHERE id = ANY($1::text[]::uuid[])",
          [ids]
        )
      end

      length(ids)
    end)
  end

  @doc """
  pending → processing. Returns only the messages this call moved, so when the queue delivers
  an ID twice, just one worker gets to send it.

  It leaves two kinds of messages pending, and un-queues them so the relay publishes them again:

    * over the tenant's `max_processing`: once the tenant has room
    * for a channel not in `channels` (the ones the calling worker can send): for a worker that can
  """
  @spec claim([String.t()], [String.t()]) :: [claimed()]
  def claim([], _channels), do: []

  def claim(ids, channels) do
    transaction(fn conn ->
      # Workers claiming for the same tenant take turns, or both could take its last free slot.
      # The count below must be a separate statement, to see what the previous one committed.
      Postgrex.query!(
        conn,
        """
        SELECT id FROM tenants
        WHERE id IN (SELECT tenant_id FROM messages WHERE id = ANY($1::text[]::uuid[]))
        ORDER BY id
        FOR NO KEY UPDATE
        """,
        [ids]
      )

      %Postgrex.Result{rows: rows} =
        Postgrex.query!(
          conn,
          """
          WITH candidates AS (
            SELECT m.id, m.tenant_id, b.channel,
              row_number() OVER (PARTITION BY m.tenant_id ORDER BY m.next_attempt_at, m.id) AS rank
            FROM messages m
            JOIN batches b ON b.id = m.batch_id
            WHERE m.id = ANY($1::text[]::uuid[])
              AND b.channel = ANY($2::text[])
              AND m.status = 'pending'
              AND m.next_attempt_at <= now()
          ), busy AS (
            SELECT tenant_id, count(*) AS count
            FROM messages WHERE status = 'processing' GROUP BY tenant_id
          )
          UPDATE messages m
          SET status = 'processing', attempts = m.attempts + 1, claimed_at = now()
          FROM candidates c
          JOIN tenants t ON t.id = c.tenant_id
          LEFT JOIN busy ON busy.tenant_id = c.tenant_id
          WHERE m.id = c.id
            AND c.rank <= t.max_processing - coalesce(busy.count, 0)
            AND m.status = 'pending'
            AND m.next_attempt_at <= now()
          RETURNING m.id::text, m.recipient, m.payload, m.attempts, c.channel
          """,
          [ids, channels]
        )

      claimed =
        for [id, recipient, payload, attempt, channel] <- rows do
          %{id: id, recipient: recipient, payload: payload, attempt: attempt, channel: channel}
        end

      if claimed != [] do
        Postgrex.query!(
          conn,
          """
          INSERT INTO delivery_attempts (message_id, number)
          SELECT unnest($1::text[])::uuid, unnest($2::int[])
          """,
          [Enum.map(claimed, & &1.id), Enum.map(claimed, & &1.attempt)]
        )
      end

      if length(claimed) < length(ids) do
        Postgrex.query!(
          conn,
          """
          UPDATE messages SET enqueued_at = NULL
          WHERE id = ANY($1::text[]::uuid[]) AND status = 'pending'
          """,
          [ids]
        )
      end

      claimed
    end)
  end

  @doc "Returns false if this attempt was already given up on, in which case nothing changes."
  @spec finish(%{id: String.t(), attempt: pos_integer()}, result(), [pos_integer()]) :: boolean()
  def finish(message, result, retry_delays_ms) do
    transaction(&finish_in(&1, message, result, retry_delays_ms))
  end

  @doc "Ends attempts whose worker disappeared. Whether they were sent is unknown, so they're retried."
  @spec recover_stuck(pos_integer(), [pos_integer()]) :: non_neg_integer()
  def recover_stuck(stuck_timeout_ms, retry_delays_ms) do
    transaction(fn conn ->
      %Postgrex.Result{rows: rows} =
        Postgrex.query!(
          conn,
          """
          SELECT id::text, attempts FROM messages
          WHERE status = 'processing' AND claimed_at < now() - $1::int * interval '1 ms'
          LIMIT 500
          FOR UPDATE SKIP LOCKED
          """,
          [stuck_timeout_ms]
        )

      for [id, attempt] <- rows do
        finish_in(
          conn,
          %{id: id, attempt: attempt},
          {:lost, "The worker stopped before reporting a result"},
          retry_delays_ms
        )
      end

      length(rows)
    end)
  end

  # Matching the attempt number stops a slow worker from overwriting a newer attempt.
  defp finish_in(conn, %{id: id, attempt: attempt}, result, retry_delays_ms) do
    {set, params} = next_state(attempt, result, retry_delays_ms)

    %Postgrex.Result{num_rows: updated} =
      Postgrex.query!(
        conn,
        """
        UPDATE messages SET claimed_at = NULL, #{set}
        WHERE id = $1::text::uuid AND status = 'processing' AND attempts = $2
        """,
        [id, attempt | params]
      )

    if updated == 0 do
      false
    else
      {outcome, reason} = outcome(result)

      Postgrex.query!(
        conn,
        """
        UPDATE delivery_attempts
        SET finished_at = now(), outcome = $3::text::attempt_outcome, reason = $4
        WHERE message_id = $1::text::uuid AND number = $2
        """,
        [id, attempt, outcome, reason]
      )

      true
    end
  end

  # The state machine from docs/characteristics.md, Q3. Parameters start at $3.
  defp next_state(_attempt, :delivered, _delays), do: {"status = 'delivered'", []}

  defp next_state(_attempt, {code, reason}, _delays)
       when code in [:invalid_message, :permanent_failure] do
    {"status = 'failed', failure_code = $3::text::failure_code, failure_reason = $4",
     [Atom.to_string(code), reason]}
  end

  defp next_state(attempt, {code, reason}, delays) when code in [:transient_failure, :lost] do
    case Enum.at(delays, attempt - 1) do
      nil ->
        {"status = 'failed', failure_code = 'retries_exhausted', failure_reason = $3", [reason]}

      # enqueued_at = NULL: the relay publishes it again once the backoff is over
      delay ->
        {"status = 'pending', enqueued_at = NULL, next_attempt_at = now() + $3::int * interval '1 ms'",
         [delay]}
    end
  end

  defp outcome(:delivered), do: {"delivered", nil}
  defp outcome({code, reason}), do: {Atom.to_string(code), reason}

  defp transaction(fun) do
    case Postgrex.transaction(@db, fun) do
      {:ok, value} -> value
      {:error, reason} -> raise "Transaction failed: #{inspect(reason)}"
    end
  end
end

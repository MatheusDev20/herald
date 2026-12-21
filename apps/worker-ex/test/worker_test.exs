defmodule HeraldWorker.WorkerTest do
  @moduledoc """
  Runs the whole worker against the herald_test database, which the backend's tests create
  and migrate (`pnpm --filter @herald/backend test`). Needs `pnpm db:up`.
  """
  use ExUnit.Case, async: false

  @moduletag :integration

  alias HeraldWorker.{Config, Dispatcher}

  @url "postgres://herald:herald@localhost:5433/herald_test"

  setup_all do
    config = %Config{
      database_url: @url,
      retry_delays_ms: [100, 100],
      send_timeout_ms: 300,
      stuck_timeout_ms: 1_000,
      poll_interval_ms: 50
    }

    start_supervised!(
      {Postgrex, [name: HeraldWorker.DB, pool_size: 5] ++ Config.postgrex_opts(@url)}
    )

    start_supervised!({Task.Supervisor, name: HeraldWorker.TaskSupervisor})
    start_supervised!({Dispatcher, config})
    :ok
  end

  test "delivers, retries, times out and fails messages like the Node worker" do
    batch =
      submit([
        %{},
        %{"simulate" => "transient", "times" => 1},
        %{"simulate" => "lost_reply", "times" => 1},
        %{"simulate" => "hang", "times" => 1},
        %{"simulate" => "permanent"},
        %{"simulate" => "explode"},
        %{"simulate" => "transient"}
      ])

    assert wait_until_done(batch) == [
             {"delivered", nil, ["delivered"]},
             {"delivered", nil, ["transient_failure", "delivered"]},
             {"delivered", nil, ["transient_failure", "delivered"]},
             {"delivered", nil, ["transient_failure", "delivered"]},
             {"failed", "permanent_failure", ["permanent_failure"]},
             {"failed", "invalid_message", ["invalid_message"]},
             # 2 retry delays = 3 attempts
             {"failed", "retries_exhausted",
              ["transient_failure", "transient_failure", "transient_failure"]}
           ]

    [[hang_reason]] =
      query!(
        """
        SELECT a.reason FROM delivery_attempts a JOIN messages m ON m.id = a.message_id
        WHERE m.batch_id = $1::text::uuid AND m.position = 3 AND a.number = 1
        """,
        [batch]
      )

    assert hang_reason == "No answer from the provider in 300ms"
  end

  test "recovers a message whose worker disappeared" do
    batch = submit([%{}])

    # Pretend another worker claimed it long ago and died.
    query!(
      """
      UPDATE messages SET status = 'processing', attempts = 1,
        claimed_at = now() - interval '1 hour', next_attempt_at = now() + interval '1 hour'
      WHERE batch_id = $1::text::uuid
      """,
      [batch]
    )

    query!(
      "INSERT INTO delivery_attempts (message_id, number) SELECT id, 1 FROM messages WHERE batch_id = $1::text::uuid",
      [batch]
    )

    assert wait_until_done(batch) == [{"delivered", nil, ["lost", "delivered"]}]
  end

  test "leaves a message for a channel it can't send to a worker that can" do
    other = submit([%{}])
    query!("UPDATE batches SET channel = 'whatsapp' WHERE id = $1::text::uuid", [other])
    fake = submit([%{}])

    # The fake message is delivered while the whatsapp one is left alone.
    assert wait_until_done(fake) == [{"delivered", nil, ["delivered"]}]

    assert query!(
             "SELECT status::text, attempts FROM messages WHERE batch_id = $1::text::uuid",
             [other]
           ) == [["pending", 0]]
  end

  defp submit(payloads) do
    [[tenant]] = query!("INSERT INTO tenants (name) VALUES ('ex-test') RETURNING id::text", [])

    [[batch]] =
      query!(
        """
        INSERT INTO batches (tenant_id, idempotency_key, request_hash, channel)
        VALUES ($1::text::uuid, gen_random_uuid()::text, 'x', 'fake') RETURNING id::text
        """,
        [tenant]
      )

    for {payload, position} <- Enum.with_index(payloads) do
      query!(
        """
        INSERT INTO messages (batch_id, position, recipient, payload)
        VALUES ($1::text::uuid, $2, $3, $4)
        """,
        [batch, position, "r#{position}", payload]
      )
    end

    batch
  end

  defp wait_until_done(batch, tries \\ 100) do
    rows =
      query!(
        """
        SELECT m.status::text, m.failure_code::text,
          array(SELECT outcome::text FROM delivery_attempts a WHERE a.message_id = m.id ORDER BY number)
        FROM messages m WHERE m.batch_id = $1::text::uuid ORDER BY m.position
        """,
        [batch]
      )

    done = Enum.all?(rows, fn [status | _] -> status in ["delivered", "failed"] end)

    cond do
      done -> Enum.map(rows, &List.to_tuple/1)
      tries == 0 -> flunk("Batch not done: #{inspect(rows)}")
      true -> Process.sleep(100) && wait_until_done(batch, tries - 1)
    end
  end

  defp query!(sql, params), do: Postgrex.query!(HeraldWorker.DB, sql, params).rows
end

defmodule HeraldWorker.WorkerTest do
  @moduledoc """
  Runs the whole worker against the herald_test database, which the backend's tests create
  and migrate (`pnpm --filter @herald/backend test`). Needs `pnpm db:up`.
  """
  use ExUnit.Case, async: false

  @moduletag :integration

  alias HeraldWorker.{Config, Dispatcher, TestDB}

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

  test "sends at most max_processing messages of a tenant at once, without waiting for the poll" do
    started = System.monotonic_time(:millisecond)
    batch = submit(List.duplicate(%{"delayMs" => 20}, 12), 2)
    done = wait_until_done(batch)
    elapsed = System.monotonic_time(:millisecond) - started

    assert done == List.duplicate({"delivered", nil, ["delivered"]}, 12)
    # 6 rounds of 20 ms. Polling every 50 ms between them would take over 300 ms.
    assert elapsed < 1_000

    # At the start of each attempt, how many of the batch's attempts were running?
    [[most]] =
      query!(
        """
        SELECT max((SELECT count(*) FROM delivery_attempts b JOIN messages n ON n.id = b.message_id
          WHERE n.batch_id = m.batch_id AND b.started_at <= a.started_at AND b.finished_at > a.started_at))
        FROM delivery_attempts a JOIN messages m ON m.id = a.message_id
        WHERE m.batch_id = $1::text::uuid
        """,
        [batch]
      )

    assert most == 2
  end

  defp submit(payloads, max_processing \\ 25), do: TestDB.submit(payloads, max_processing)
  defp wait_until_done(batch), do: TestDB.wait_until_done(batch)
  defp query!(sql, params), do: TestDB.query!(sql, params)
end

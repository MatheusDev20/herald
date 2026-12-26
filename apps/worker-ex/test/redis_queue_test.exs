defmodule HeraldWorker.RedisQueueTest do
  @moduledoc """
  The Redis queue against the local Redis (`pnpm db:up`), with the same rules as the Node
  adapters in apps/backend/test/job-queue.test.ts. Each test uses its own stream and deletes it.
  """
  use ExUnit.Case, async: false

  @moduletag :integration

  alias HeraldWorker.Queue.Redis, as: Queue

  @url "redis://localhost:6380"
  @visibility_ms 300

  setup do
    stream = "herald:test:#{System.unique_integer([:positive])}-#{:rand.uniform(1_000_000)}"
    {:ok, redis} = Redix.start_link(@url)
    on_exit(fn -> cleanup(stream) end)
    %{stream: stream, redis: redis}
  end

  defp start_queue(stream) do
    start_supervised!({Queue, url: @url, stream: stream, visibility_ms: @visibility_ms})
  end

  defp ids(count),
    do: for(i <- 1..count, do: "00000000-0000-0000-0000-#{String.pad_leading("#{i}", 12, "0")}")

  defp consumers(redis, stream) do
    for fields <- Redix.command!(redis, ["XINFO", "CONSUMERS", stream, "workers"]) do
      fields |> Enum.chunk_every(2) |> Map.new(fn [k, v] -> {k, v} end)
    end
  end

  defp cleanup(stream) do
    {:ok, redis} = Redix.start_link(@url)
    Redix.command!(redis, ["DEL", stream])
    Redix.stop(redis)
  end

  test "delivers what was published, up to the limit", %{stream: stream} do
    start_queue(stream)
    published = ids(5)
    :ok = Queue.publish(published)

    first = Queue.receive_jobs(3)
    second = Queue.receive_jobs(3)
    assert length(first) == 3
    assert Enum.sort(Enum.map(first ++ second, & &1.message_id)) == published
  end

  test "returns nothing when empty", %{stream: stream} do
    start_queue(stream)
    assert Queue.receive_jobs(10) == []
  end

  test "redelivers a job that was never acked, but not one that was", %{stream: stream} do
    start_queue(stream)
    [lost, done] = ids(2)
    :ok = Queue.publish([lost, done])
    jobs = Queue.receive_jobs(2)
    :ok = Queue.ack(Enum.filter(jobs, &(&1.message_id == done)))

    # Another worker: the first one stopped while still holding `lost`.
    stop_supervised!(Queue)
    start_queue(stream)
    assert Queue.receive_jobs(10) == []

    Process.sleep(@visibility_ms + 100)
    assert Enum.map(Queue.receive_jobs(10), & &1.message_id) == [lost]
  end

  test "leaves the group when it stops, unless it holds jobs", %{stream: stream, redis: redis} do
    start_queue(stream)
    # A consumer only exists once it has read.
    assert Queue.receive_jobs(1) == []
    assert length(consumers(redis, stream)) == 1
    stop_supervised!(Queue)
    assert consumers(redis, stream) == []

    start_queue(stream)
    :ok = Queue.publish(ids(1))
    [_job] = Queue.receive_jobs(1)
    stop_supervised!(Queue)
    assert [%{"pending" => 1}] = consumers(redis, stream)
  end

  test "removes consumers of workers that stopped without leaving", %{
    stream: stream,
    redis: redis
  } do
    Redix.command!(redis, ["XGROUP", "CREATE", stream, "workers", "0", "MKSTREAM"])
    Redix.command!(redis, ["XGROUP", "CREATECONSUMER", stream, "workers", "crashed-worker"])
    Process.sleep(@visibility_ms + 50)

    start_queue(stream)
    assert consumers(redis, stream) == []
  end

  test "carries a whole batch through the worker", %{stream: stream, redis: redis} do
    url = "postgres://herald:herald@localhost:5433/herald_test"

    config = %HeraldWorker.Config{
      database_url: url,
      queue: "redis",
      retry_delays_ms: [100],
      send_timeout_ms: 300,
      stuck_timeout_ms: 1_000,
      poll_interval_ms: 50
    }

    start_supervised!(
      {Postgrex, [name: HeraldWorker.DB, pool_size: 5] ++ HeraldWorker.Config.postgrex_opts(url)}
    )

    start_queue(stream)
    start_supervised!({Task.Supervisor, name: HeraldWorker.TaskSupervisor})

    # Watch the stream: the relay must put the IDs in Redis, not in queue_jobs.
    queued_before = Postgrex.query!(HeraldWorker.DB, "SELECT count(*) FROM queue_jobs", []).rows

    batch =
      HeraldWorker.TestDB.submit([
        %{},
        %{"simulate" => "transient", "times" => 1},
        %{"simulate" => "permanent"}
      ])

    start_supervised!({HeraldWorker.Dispatcher, config})

    assert HeraldWorker.TestDB.wait_until_done(batch) == [
             {"delivered", nil, ["delivered"]},
             {"delivered", nil, ["transient_failure", "delivered"]},
             {"failed", "permanent_failure", ["permanent_failure"]}
           ]

    [[read]] =
      for group <- Redix.command!(redis, ["XINFO", "GROUPS", stream]) do
        group
        |> Enum.chunk_every(2)
        |> Map.new(fn [k, v] -> {k, v} end)
        |> then(&[&1["entries-read"]])
      end

    # 3 first attempts and 1 retry went through the stream.
    assert read >= 4

    assert Postgrex.query!(HeraldWorker.DB, "SELECT count(*) FROM queue_jobs", []).rows ==
             queued_before
  end
end

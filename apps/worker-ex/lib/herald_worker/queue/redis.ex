defmodule HeraldWorker.Queue.Redis do
  @moduledoc """
  A Redis stream with one consumer group, the same as apps/backend/src/queue/redis-queue.ts:
  the same stream (`herald:jobs`), group (`workers`) and commands. So the Node and Elixir workers
  can be consumers in the same group, splitting one stream between them.

  It's a process because it owns the connection and the consumer: it joins the group when it
  starts, and leaves when it stops.
  """

  use GenServer
  @behaviour HeraldWorker.Queue

  @group "workers"
  @conn HeraldWorker.Redis

  ## Starting and stopping

  @doc """
  Options: `:url`, `:stream` (default `"herald:jobs"`) and `:visibility_ms`
  (default `HeraldWorker.Queue.visibility_ms/0`).
  """
  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @impl GenServer
  def init(opts) do
    # So terminate/2 runs on shutdown and can leave the group.
    Process.flag(:trap_exit, true)
    {:ok, _} = Redix.start_link(Keyword.fetch!(opts, :url), name: @conn)

    settings = %{
      stream: Keyword.get(opts, :stream, "herald:jobs"),
      visibility_ms: Keyword.get(opts, :visibility_ms, HeraldWorker.Queue.visibility_ms()),
      consumer: random_consumer_name()
    }

    :persistent_term.put(__MODULE__, settings)
    create_group(settings.stream)
    remove_consumers(settings.stream, &(&1.pending == 0 and &1.idle > settings.visibility_ms))
    {:ok, settings}
  end

  # The connection died for good (Redix reconnects by itself otherwise): let the supervisor restart us.
  @impl GenServer
  def handle_info({:EXIT, _pid, reason}, state), do: {:stop, reason, state}

  @impl GenServer
  def terminate(_reason, %{stream: stream, consumer: consumer}) do
    # Holding jobs means they weren't acked: keep the consumer, so XAUTOCLAIM can hand them on.
    remove_consumers(stream, &(&1.name == consumer and &1.pending == 0))
  rescue
    _ -> :ok
  after
    # Close it now, so a restarted queue can take the connection's name straight away.
    if Process.whereis(@conn), do: Redix.stop(@conn)
  end

  ## The queue

  @impl HeraldWorker.Queue
  def publish([]), do: :ok

  def publish(message_ids) do
    %{stream: stream} = settings()
    commands = for id <- message_ids, do: ["XADD", stream, "*", "messageId", id]
    Redix.transaction_pipeline!(@conn, commands)
    :ok
  end

  @impl HeraldWorker.Queue
  def receive_jobs(limit) when limit <= 0, do: []

  def receive_jobs(limit) do
    %{stream: stream, consumer: consumer, visibility_ms: visibility_ms} = settings()

    # Jobs another worker received but never acked come first.
    [_next, abandoned | _] =
      Redix.command!(@conn, [
        "XAUTOCLAIM",
        stream,
        @group,
        consumer,
        visibility_ms,
        "0-0",
        "COUNT",
        limit
      ])

    jobs = to_jobs(abandoned)

    if length(jobs) >= limit do
      jobs
    else
      fresh =
        Redix.command!(@conn, [
          "XREADGROUP",
          "GROUP",
          @group,
          consumer,
          "COUNT",
          limit - length(jobs),
          "STREAMS",
          stream,
          ">"
        ])

      jobs ++ to_jobs(entries(fresh))
    end
  rescue
    # Redis restarted empty. The relay publishes the lost jobs again after REQUEUE_AFTER_MS.
    error in Redix.Error ->
      if String.starts_with?(error.message, "NOGROUP") do
        create_group(settings().stream)
        []
      else
        reraise error, __STACKTRACE__
      end
  end

  @impl HeraldWorker.Queue
  def ack([]), do: :ok

  def ack(jobs) do
    %{stream: stream} = settings()
    ids = Enum.map(jobs, & &1.receipt)
    Redix.transaction_pipeline!(@conn, [["XACK", stream, @group | ids], ["XDEL", stream | ids]])
    :ok
  end

  ## Helpers

  defp settings, do: :persistent_term.get(__MODULE__)

  defp create_group(stream) do
    case Redix.command(@conn, ["XGROUP", "CREATE", stream, @group, "0", "MKSTREAM"]) do
      {:ok, _} -> :ok
      {:error, %Redix.Error{message: "BUSYGROUP" <> _}} -> :ok
      {:error, error} -> raise error
    end
  end

  # Every worker joins the group as a new consumer, and Redis never forgets one. Removing a
  # consumer that holds no jobs is safe: if it was still alive, its next read recreates it.
  # One that holds jobs is kept, because removing it would drop them from the pending list.
  defp remove_consumers(stream, should_remove?) do
    for fields <- Redix.command!(@conn, ["XINFO", "CONSUMERS", stream, @group]),
        consumer = fields |> Enum.chunk_every(2) |> Map.new(fn [k, v] -> {k, v} end),
        consumer = %{
          name: consumer["name"],
          pending: consumer["pending"],
          idle: consumer["idle"]
        },
        should_remove?.(consumer) do
      Redix.command!(@conn, ["XGROUP", "DELCONSUMER", stream, @group, consumer.name])
    end

    :ok
  end

  # XREADGROUP answers nil when there's nothing, or [[stream, entries]].
  defp entries(nil), do: []
  defp entries([[_stream, entries]]), do: entries

  # An entry is [id, ["messageId", value]]. XAUTOCLAIM may return nil for a deleted entry.
  defp to_jobs(entries) do
    for [id, fields] <- entries,
        fields = Map.new(Enum.chunk_every(fields, 2), &List.to_tuple/1) do
      %{message_id: fields["messageId"], receipt: id}
    end
  end

  defp random_consumer_name do
    <<a::32, b::16, c::16, d::16, e::48>> = :crypto.strong_rand_bytes(16)

    :io_lib.format("~8.16.0b-~4.16.0b-~4.16.0b-~4.16.0b-~12.16.0b", [a, b, c, d, e])
    |> IO.iodata_to_binary()
  end
end

defmodule HeraldWorker.Dispatcher do
  @moduledoc """
  The loop of apps/backend/src/delivery/delivery-worker.ts: recovers stuck messages, publishes
  due ones, and keeps up to `worker_concurrency` sends running.

  The difference is how sends run. In Node they're promises in one event loop, and a provider
  that never answers leaves its promise pending forever. Here each send is its own process
  under a Task.Supervisor: a timeout kills it, and a crash in it can't take the loop down.
  """

  use GenServer
  require Logger

  alias HeraldWorker.{Config, EmailChannel, FakeChannel, Store}

  @relay_limit 500
  @adapters %{"fake" => FakeChannel, "email" => EmailChannel}

  def start_link(config), do: GenServer.start_link(__MODULE__, config, name: __MODULE__)

  @impl true
  def init(config) do
    # So the supervisor's shutdown goes through terminate/2, which waits for running sends.
    Process.flag(:trap_exit, true)
    Logger.info("Sending channels: #{Enum.join(channels(), ", ")}")
    send(self(), :tick)

    # Monotonic time can be negative, so start from "now" rather than 0: recover on the first tick.
    now = System.monotonic_time(:millisecond)
    state = %{config: config, queue: Config.queue_module(config), in_flight: %{}, timer: nil}
    {:ok, Map.put(state, :next_recovery, now)}
  end

  @impl true
  def handle_info(:tick, state) do
    state = %{state | timer: nil}

    try do
      state = maybe_recover(state)
      queue = state.queue

      published =
        Store.publish_due(
          @relay_limit,
          channels(),
          state.config.requeue_after_ms,
          &queue.publish/1
        )

      free = state.config.worker_concurrency - map_size(state.in_flight)
      jobs = queue.receive_jobs(free)

      state =
        if jobs == [] do
          state
        else
          claimed = Store.claim(Enum.map(jobs, & &1.message_id), channels())
          state = Enum.reduce(claimed, state, &start_delivery/2)
          # Safe before sending: the database now says `processing`, so a crash is recovered.
          queue.ack(jobs)
          state
        end

      cond do
        # Full: the next :DOWN of a finished send triggers the next tick.
        map_size(state.in_flight) >= state.config.worker_concurrency ->
          {:noreply, state}

        published == 0 and length(jobs) < free ->
          {:noreply, schedule(state, state.config.poll_interval_ms)}

        true ->
          {:noreply, schedule(state, 0)}
      end
    rescue
      error ->
        Logger.error("Worker loop failed, trying again: " <> Exception.message(error))
        {:noreply, schedule(state, state.config.poll_interval_ms)}
    end
  end

  # A delivery finished (it already recorded its result).
  def handle_info({ref, _result}, state) when is_map_key(state.in_flight, ref) do
    Process.demonitor(ref, [:flush])
    send_finished(state, ref)
  end

  # A delivery crashed while recording its result. Nothing is lost: the message stays in
  # `processing` and is recovered as stuck.
  def handle_info({:DOWN, ref, :process, _pid, reason}, state)
      when is_map_key(state.in_flight, ref) do
    Logger.error("Could not record the result of #{state.in_flight[ref]}: #{inspect(reason)}")
    send_finished(state, ref)
  end

  def handle_info({:EXIT, _pid, _reason}, state), do: {:noreply, state}

  @impl true
  def terminate(_reason, state) do
    # Stop claiming, and let the sends already running finish.
    if state.timer, do: Process.cancel_timer(state.timer)
    wait_for(Map.keys(state.in_flight), state.config.send_timeout_ms + 5_000)
  end

  defp send_finished(state, ref) do
    state = %{state | in_flight: Map.delete(state.in_flight, ref)}
    # A slot is free, for this worker and for the message's tenant: look for work now rather than
    # at the next poll. If the timer already fired, its :tick is in the mailbox, so don't add one.
    if state.timer && Process.cancel_timer(state.timer) == false,
      do: {:noreply, state},
      else: {:noreply, schedule(state, 0)}
  end

  defp maybe_recover(state) do
    now = System.monotonic_time(:millisecond)

    if now >= state.next_recovery do
      recovered = Store.recover_stuck(state.config.stuck_timeout_ms, state.config.retry_delays_ms)
      if recovered > 0, do: Logger.warning("Recovered #{recovered} stuck messages")
      %{state | next_recovery: now + div(state.config.stuck_timeout_ms, 4)}
    else
      state
    end
  end

  defp start_delivery(message, state) do
    config = state.config

    task =
      Task.Supervisor.async_nolink(HeraldWorker.TaskSupervisor, fn ->
        deliver(message, config)
      end)

    %{state | in_flight: Map.put(state.in_flight, task.ref, message.id)}
  end

  defp deliver(message, config) do
    result = attempt(message, config)

    cond do
      not Store.finish(message, result, config.retry_delays_ms) ->
        Logger.warning("Ignored a late result for #{message.id}, attempt #{message.attempt}")

      result != :delivered ->
        {outcome, reason} = result
        Logger.warning("Attempt #{message.attempt} of #{message.id}: #{outcome} (#{reason})")

      true ->
        :ok
    end
  end

  defp attempt(message, config) do
    adapter = Map.fetch!(@adapters, message.channel)

    case adapter.validate(message) do
      nil -> send_with_timeout(adapter, message, config)
      reason -> {:invalid_message, reason}
    end
  end

  # The send runs in a process of its own, so a timeout can kill it and a crash is just a result.
  defp send_with_timeout(adapter, message, %{send_timeout_ms: timeout_ms} = config) do
    task =
      Task.Supervisor.async_nolink(HeraldWorker.TaskSupervisor, fn ->
        adapter.send_message(message, config)
      end)

    case Task.yield(task, timeout_ms) || Task.shutdown(task, :brutal_kill) do
      {:ok, result} ->
        result

      {:exit, {exception, _stacktrace}} when is_exception(exception) ->
        {:transient_failure, Exception.message(exception)}

      {:exit, reason} ->
        {:transient_failure, "The send crashed: #{inspect(reason)}"}

      nil ->
        {:transient_failure, "No answer from the provider in #{timeout_ms}ms"}
    end
  end

  # Only these are claimed. Messages for other channels are left for a worker that has them.
  defp channels, do: Map.keys(@adapters)

  defp schedule(state, delay_ms) do
    %{state | timer: Process.send_after(self(), :tick, delay_ms)}
  end

  defp wait_for([], _timeout), do: :ok

  defp wait_for(refs, timeout) do
    deadline = System.monotonic_time(:millisecond) + timeout

    Enum.each(refs, fn ref ->
      left = max(deadline - System.monotonic_time(:millisecond), 0)

      receive do
        {^ref, _result} -> Process.demonitor(ref, [:flush])
        {:DOWN, ^ref, :process, _pid, _reason} -> :ok
      after
        left -> :ok
      end
    end)
  end
end

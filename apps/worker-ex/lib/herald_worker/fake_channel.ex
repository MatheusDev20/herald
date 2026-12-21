defmodule HeraldWorker.FakeChannel do
  @moduledoc """
  The same fake provider as apps/backend/src/channels/fake-channel.ts. `simulate` picks how a
  message behaves:

    * `transient`  - fails, but may be retried
    * `permanent`  - fails for good
    * `lost_reply` - is sent, but Herald never hears back
    * `hang`       - never answers

  `times` limits it to the first N attempts, so `%{simulate: "transient", times: 2}` is delivered
  on the third. Any other payload is just delivered.

  Two more knobs slow every attempt down, to watch concurrency:

    * `delayMs` - how long the provider takes to answer (default 50). Waiting: no CPU used
    * `cpuMs`   - busy computation before sending, like rendering a template. Here it only
      occupies its own process, so cpuMs sends run in parallel, one per CPU core
  """

  require Logger

  @simulations ~w(transient permanent lost_reply hang)

  @doc "Returns why the message breaks the channel's rules, or nil if it's fine."
  @spec validate(map()) :: String.t() | nil
  def validate(%{payload: payload}) when is_map(payload) do
    cond do
      Map.has_key?(payload, "simulate") and payload["simulate"] not in @simulations ->
        "simulate must be one of #{Enum.join(@simulations, ", ")}"

      Map.has_key?(payload, "times") and
          not (is_integer(payload["times"]) and payload["times"] > 0) ->
        "times must be a positive integer"

      not valid_ms?(payload, "delayMs") ->
        "delayMs must be an integer from 0 to 60000"

      not valid_ms?(payload, "cpuMs") ->
        "cpuMs must be an integer from 0 to 60000"

      true ->
        nil
    end
  end

  def validate(_message), do: "payload must be an object"

  defp valid_ms?(payload, key) do
    case Map.fetch(payload, key) do
      :error -> true
      {:ok, ms} -> is_integer(ms) and ms in 0..60_000
    end
  end

  @doc "Raising (or crashing) counts as a transient failure: we can't tell whether it was sent."
  @spec send_message(map()) :: :delivered | {:transient_failure | :permanent_failure, String.t()}
  def send_message(%{id: id, recipient: recipient, payload: payload, attempt: attempt}) do
    simulate = if attempt <= Map.get(payload, "times", :infinity), do: payload["simulate"]
    burn_cpu(Map.get(payload, "cpuMs", 0))
    # a provider's network latency
    Process.sleep(Map.get(payload, "delayMs", 50))

    case simulate do
      "transient" ->
        {:transient_failure, "Fake provider is unavailable"}

      "permanent" ->
        {:permanent_failure, "Fake provider rejected the recipient"}

      "hang" ->
        Process.sleep(:infinity)

      "lost_reply" ->
        Logger.info("Sent #{id} to #{recipient}, but the reply was lost")
        raise "Connection closed before the reply"

      nil ->
        Logger.info("Sent #{id} to #{recipient}")
        :delivered
    end
  end

  @doc """
  Measures how many iterations of the busy loop one core does per millisecond. Called once at
  startup, before any sends compete for the CPU.

  `cpuMs` is a fixed amount of work, not time: the BEAM preempts busy processes, so a process
  spinning for 50 ms of clock time while sharing a core would do less than 50 ms of work.
  """
  def calibrate do
    spin(5_000_000, 0)
    iterations = 20_000_000
    {elapsed_us, _} = :timer.tc(fn -> spin(iterations, 0) end)
    :persistent_term.put({__MODULE__, :iterations_per_ms}, iterations * 1000 / elapsed_us)
  end

  defp burn_cpu(0), do: :ok

  defp burn_cpu(ms) do
    spin(round(ms * :persistent_term.get({__MODULE__, :iterations_per_ms})), 0)
    :ok
  end

  defp spin(0, acc), do: acc
  defp spin(n, acc), do: spin(n - 1, rem(acc * 31 + n, 1_000_003))
end

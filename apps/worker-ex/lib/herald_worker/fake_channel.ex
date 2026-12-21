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

      true ->
        nil
    end
  end

  def validate(_message), do: "payload must be an object"

  @doc "Raising (or crashing) counts as a transient failure: we can't tell whether it was sent."
  @spec send_message(map()) :: :delivered | {:transient_failure | :permanent_failure, String.t()}
  def send_message(%{id: id, recipient: recipient, payload: payload, attempt: attempt}) do
    simulate = if attempt <= Map.get(payload, "times", :infinity), do: payload["simulate"]
    # a provider's network latency
    Process.sleep(50)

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
end

defmodule Iris.Channel do
  @moduledoc """
  The port between the worker and a provider, like `ChannelAdapter` in
  apps/hermes/src/channels/channel.ts. Only adapters understand recipient and payload.

  Adapters: `Iris.FakeChannel` and `Iris.EmailChannel`.
  """

  @type message :: %{
          :id => String.t(),
          :recipient => String.t(),
          :payload => term(),
          :attempt => pos_integer(),
          optional(atom()) => term()
        }

  @doc "Returns why the message breaks the channel's rules, or nil if it's fine."
  @callback validate(message()) :: String.t() | nil

  @doc "Raising (or crashing) counts as a transient failure: we can't tell whether it was sent."
  @callback send_message(message(), Iris.Config.t()) ::
              :delivered | {:transient_failure | :permanent_failure, String.t()}
end

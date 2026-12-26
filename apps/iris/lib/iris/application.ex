defmodule Iris.Application do
  @moduledoc false

  use Application
  require Logger

  alias Iris.Config

  @impl true
  def start(_type, _args) do
    children =
      if Application.get_env(:iris, :start_worker, true) do
        config = Config.load()
        # Before any sends compete for the CPU (see FakeChannel.calibrate/0).
        Iris.FakeChannel.calibrate()

        Logger.info(
          "Iris starting, queue #{config.queue}, concurrency #{config.worker_concurrency}"
        )

        [
          {Postgrex, [name: Iris.DB, pool_size: 10] ++ Config.postgrex_opts(config.database_url)}
        ] ++
          queue_children(config) ++
          [
            {Task.Supervisor, name: Iris.TaskSupervisor},
            # Gets enough time to let running sends finish before it's killed.
            Supervisor.child_spec({Iris.Dispatcher, config},
              shutdown: config.send_timeout_ms + 10_000
            )
          ]
      else
        []
      end

    Supervisor.start_link(children, strategy: :rest_for_one, name: Iris.Supervisor)
  end

  # The Postgres queue uses the database pool. Redis needs its own connection and consumer.
  defp queue_children(%Config{queue: "redis"} = config),
    do: [{Iris.Queue.Redis, url: config.redis_url}]

  defp queue_children(_config), do: []
end

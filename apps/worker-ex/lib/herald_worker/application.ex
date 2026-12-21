defmodule HeraldWorker.Application do
  @moduledoc false

  use Application
  require Logger

  alias HeraldWorker.Config

  @impl true
  def start(_type, _args) do
    children =
      if Application.get_env(:herald_worker, :start_worker, true) do
        config = Config.load()
        Logger.info("Herald Elixir worker starting, concurrency #{config.worker_concurrency}")

        [
          {Postgrex,
           [name: HeraldWorker.DB, pool_size: 10] ++ Config.postgrex_opts(config.database_url)},
          {Task.Supervisor, name: HeraldWorker.TaskSupervisor},
          # Gets enough time to let running sends finish before it's killed.
          Supervisor.child_spec({HeraldWorker.Dispatcher, config},
            shutdown: config.send_timeout_ms + 10_000
          )
        ]
      else
        []
      end

    Supervisor.start_link(children, strategy: :rest_for_one, name: HeraldWorker.Supervisor)
  end
end

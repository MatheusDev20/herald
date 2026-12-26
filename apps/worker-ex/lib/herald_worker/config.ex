defmodule HeraldWorker.Config do
  @moduledoc """
  The same settings as the Node worker (apps/backend/src/config.ts), read from the same
  `apps/backend/.env`. Variables already set in the environment win over the file.
  """

  @enforce_keys [:database_url]
  defstruct [
    :database_url,
    queue: "postgres",
    redis_url: "redis://localhost:6380",
    # Mailpit, which catches every email and sends none.
    smtp_url: "smtp://localhost:1026",
    email_from: "herald@herald.test",
    retry_delays_ms: [10_000, 30_000, 120_000, 600_000],
    send_timeout_ms: 10_000,
    stuck_timeout_ms: 60_000,
    requeue_after_ms: 300_000,
    worker_concurrency: 50,
    poll_interval_ms: 500
  ]

  @type t :: %__MODULE__{}

  @default_env_file Path.expand("../../../backend/.env", __DIR__)

  @spec load() :: t()
  def load do
    env_file = System.get_env("HERALD_ENV_FILE", @default_env_file)
    env = Map.merge(read_env_file(env_file), System.get_env())
    from_env(env)
  end

  @doc false
  @spec from_env(%{String.t() => String.t()}) :: t()
  def from_env(env) do
    defaults = %__MODULE__{database_url: nil}

    config = %__MODULE__{
      database_url: Map.get(env, "DATABASE_URL") || raise("DATABASE_URL is not set"),
      queue: Map.get(env, "QUEUE", defaults.queue),
      redis_url: Map.get(env, "REDIS_URL", defaults.redis_url),
      smtp_url: Map.get(env, "SMTP_URL", defaults.smtp_url),
      email_from: Map.get(env, "EMAIL_FROM", defaults.email_from),
      retry_delays_ms: delays(Map.get(env, "RETRY_DELAYS_MS")) || defaults.retry_delays_ms,
      send_timeout_ms: positive(env, "SEND_TIMEOUT_MS", defaults.send_timeout_ms),
      stuck_timeout_ms: positive(env, "STUCK_TIMEOUT_MS", defaults.stuck_timeout_ms),
      requeue_after_ms: positive(env, "REQUEUE_AFTER_MS", defaults.requeue_after_ms),
      worker_concurrency: positive(env, "WORKER_CONCURRENCY", defaults.worker_concurrency),
      poll_interval_ms: positive(env, "POLL_INTERVAL_MS", defaults.poll_interval_ms)
    }

    if config.stuck_timeout_ms <= config.send_timeout_ms,
      do: raise("STUCK_TIMEOUT_MS must be longer than SEND_TIMEOUT_MS")

    if not HeraldWorker.EmailChannel.email?(config.email_from),
      do: raise("EMAIL_FROM must be an email address, got #{inspect(config.email_from)}")

    queue_module(config)
    config
  end

  @doc "The `HeraldWorker.Queue` adapter that QUEUE names."
  @spec queue_module(t()) :: module()
  def queue_module(%__MODULE__{queue: "postgres"}), do: HeraldWorker.Queue.Postgres
  def queue_module(%__MODULE__{queue: "redis"}), do: HeraldWorker.Queue.Redis

  def queue_module(%__MODULE__{queue: other}),
    do: raise("QUEUE must be postgres or redis, got #{inspect(other)}")

  @doc "Postgrex connection options from a postgres:// URL."
  @spec postgrex_opts(String.t()) :: keyword()
  def postgrex_opts(url) do
    uri = URI.parse(url)
    [username, password] = String.split(uri.userinfo || ":", ":", parts: 2)

    [
      hostname: uri.host,
      port: uri.port || 5432,
      database: String.trim_leading(uri.path || "", "/"),
      username: URI.decode(username),
      password: URI.decode(password)
    ]
  end

  defp read_env_file(path) do
    case File.read(path) do
      {:ok, contents} ->
        for line <- String.split(contents, "\n"),
            line = String.trim(line),
            line != "" and not String.starts_with?(line, "#"),
            [key, value] <- [String.split(line, "=", parts: 2)],
            into: %{},
            do: {String.trim(key), value |> String.trim() |> String.trim("\"")}

      {:error, _} ->
        %{}
    end
  end

  defp positive(env, key, default) do
    case Map.fetch(env, key) do
      :error ->
        default

      {:ok, value} ->
        case Integer.parse(value) do
          {n, ""} when n > 0 -> n
          _ -> raise "#{key} must be a positive integer, got #{inspect(value)}"
        end
    end
  end

  defp delays(nil), do: nil

  defp delays(value) do
    value
    |> String.split(",")
    |> Enum.map(fn part ->
      case Integer.parse(String.trim(part)) do
        {n, ""} when n > 0 -> n
        _ -> raise "RETRY_DELAYS_MS must be positive integers, got #{inspect(value)}"
      end
    end)
  end
end

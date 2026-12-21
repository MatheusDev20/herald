defmodule HeraldWorker.ConfigTest do
  use ExUnit.Case, async: true

  alias HeraldWorker.Config

  test "reads the same variables as the Node worker" do
    config =
      Config.from_env(%{
        "DATABASE_URL" => "postgres://herald:herald@localhost:5433/herald",
        "RETRY_DELAYS_MS" => "1000,2000",
        "WORKER_CONCURRENCY" => "7"
      })

    assert config.retry_delays_ms == [1000, 2000]
    assert config.worker_concurrency == 7
    assert config.send_timeout_ms == 10_000
  end

  test "refuses a queue it doesn't implement" do
    assert_raise RuntimeError, ~r/only supports QUEUE=postgres/, fn ->
      Config.from_env(%{"DATABASE_URL" => "postgres://x@y/z", "QUEUE" => "redis"})
    end
  end

  test "refuses a stuck timeout shorter than the send timeout" do
    assert_raise RuntimeError, ~r/STUCK_TIMEOUT_MS/, fn ->
      Config.from_env(%{"DATABASE_URL" => "postgres://x@y/z", "STUCK_TIMEOUT_MS" => "5000"})
    end
  end

  test "turns a URL into Postgrex options" do
    assert Config.postgrex_opts("postgres://herald:s%40cret@localhost:5433/herald") == [
             hostname: "localhost",
             port: 5433,
             database: "herald",
             username: "herald",
             password: "s@cret"
           ]
  end
end

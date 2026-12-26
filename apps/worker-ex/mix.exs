defmodule HeraldWorker.MixProject do
  use Mix.Project

  def project do
    [
      app: :herald_worker,
      version: "0.1.0",
      elixir: "~> 1.20",
      start_permanent: Mix.env() == :prod,
      elixirc_paths: if(Mix.env() == :test, do: ["lib", "test/support"], else: ["lib"]),
      deps: deps()
    ]
  end

  # Run "mix help compile.app" to learn about applications.
  def application do
    [
      # inets: the tests read Mailpit over HTTP.
      extra_applications: if(Mix.env() == :test, do: [:logger, :inets], else: [:logger]),
      mod: {HeraldWorker.Application, []}
    ]
  end

  # Run "mix help deps" to learn about dependencies.
  defp deps do
    [
      {:postgrex, "~> 0.20"},
      {:jason, "~> 1.4"},
      {:redix, "~> 1.5"},
      {:gen_smtp, "~> 1.3"}
    ]
  end
end

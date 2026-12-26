import Config

# Unit tests don't need a database, so don't start the worker for them.
config :iris, start_worker: config_env() != :test

config :logger, :default_formatter, format: "$time [iris] [$level] $message\n"

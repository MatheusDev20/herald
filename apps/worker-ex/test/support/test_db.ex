defmodule HeraldWorker.TestDB do
  @moduledoc "Seeds and reads the herald_test database through the HeraldWorker.DB pool."

  import ExUnit.Assertions, only: [flunk: 1]

  def submit(payloads, max_processing \\ 25) do
    [[tenant]] =
      query!(
        "INSERT INTO tenants (name, max_processing) VALUES ('ex-test', $1) RETURNING id::text",
        [max_processing]
      )

    [[batch]] =
      query!(
        """
        INSERT INTO batches (tenant_id, idempotency_key, request_hash, channel)
        VALUES ($1::text::uuid, gen_random_uuid()::text, 'x', 'fake') RETURNING id::text
        """,
        [tenant]
      )

    for {payload, position} <- Enum.with_index(payloads) do
      query!(
        """
        INSERT INTO messages (batch_id, tenant_id, position, recipient, payload)
        VALUES ($1::text::uuid, $2::text::uuid, $3, $4, $5)
        """,
        [batch, tenant, position, "r#{position}", payload]
      )
    end

    batch
  end

  def wait_until_done(batch, tries \\ 100) do
    rows =
      query!(
        """
        SELECT m.status::text, m.failure_code::text,
          array(SELECT outcome::text FROM delivery_attempts a WHERE a.message_id = m.id ORDER BY number)
        FROM messages m WHERE m.batch_id = $1::text::uuid ORDER BY m.position
        """,
        [batch]
      )

    done = Enum.all?(rows, fn [status | _] -> status in ["delivered", "failed"] end)

    cond do
      done -> Enum.map(rows, &List.to_tuple/1)
      tries == 0 -> flunk("Batch not done: #{inspect(rows)}")
      true -> Process.sleep(100) && wait_until_done(batch, tries - 1)
    end
  end

  def query!(sql, params), do: Postgrex.query!(HeraldWorker.DB, sql, params).rows
end

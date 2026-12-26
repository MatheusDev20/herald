defmodule HeraldWorker.EmailChannel do
  @moduledoc """
  Sends email over SMTP, with the same rules as apps/backend/src/channels/email-channel.ts.
  Locally the server is Mailpit, which catches everything.

  A server that goes silent needs no socket timeout here: the worker kills the sending process,
  and its socket closes with it.
  """

  @behaviour HeraldWorker.Channel

  # The pattern zod uses in the Node worker, so both accept the same addresses.
  @email ~r/\A(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}\z/

  @fields ~w(subject text html)

  @spec email?(term()) :: boolean()
  def email?(value), do: is_binary(value) and value =~ @email

  @impl true
  def validate(%{recipient: recipient, payload: payload}) when is_map(payload) do
    unknown = Map.keys(payload) -- @fields

    cond do
      not email?(recipient) ->
        "recipient must be an email address"

      unknown != [] ->
        "unknown payload fields: #{Enum.join(unknown, ", ")}"

      not (text?(payload["subject"]) and String.length(payload["subject"]) <= 998) ->
        "subject must be a string of 1 to 998 characters"

      invalid = Enum.find(~w(text html), &(Map.has_key?(payload, &1) and not text?(payload[&1]))) ->
        "#{invalid} must be a string that isn't empty"

      not (Map.has_key?(payload, "text") or Map.has_key?(payload, "html")) ->
        "text or html is required"

      true ->
        nil
    end
  end

  def validate(_message), do: "payload must be an object"

  defp text?(value), do: is_binary(value) and value != ""

  @impl true
  def send_message(message, config) do
    email = {config.email_from, [message.recipient], encode(message, config.email_from)}

    case :gen_smtp_client.send_blocking(email, smtp_options(config)) do
      receipt when is_binary(receipt) ->
        :delivered

      # The server refused this recipient or this content for good. Other 5xx replies, like a
      # failed login or a refused sender, are our setup's fault, so they're retried.
      {:error, :send, {:permanent_failure, _host, "5" <> _ = reply}} ->
        if Process.delete(:sender_refused),
          do: {:transient_failure, "Sender refused: " <> String.trim(reply)},
          else: {:permanent_failure, String.trim(reply)}

      {:error, _stage, {type, _host, reason}} ->
        {:transient_failure, "#{type}: #{describe(reason)}"}

      {:error, reason} ->
        {:transient_failure, "Bad SMTP settings: #{inspect(reason)}"}
    end
  end

  defp describe(reason) when is_binary(reason), do: String.trim(reason)
  defp describe(reason), do: inspect(reason)

  defp encode(%{id: id, recipient: recipient, payload: payload}, from) do
    [_, domain] = String.split(from, "@")

    headers = [
      {"From", from},
      {"To", recipient},
      # On one line, or its rest would become headers of its own.
      {"Subject", String.replace(payload["subject"], ~r/[\r\n]+/, " ")},
      # The same on every attempt, so a repeat can be recognised.
      {"Message-ID", "<#{id}@#{domain}>"}
    ]

    parts =
      for {field, subtype} <- [{"text", "plain"}, {"html", "html"}], body = payload[field] do
        {subtype, body}
      end

    :mimemail.encode(
      case parts do
        [{subtype, body}] ->
          {"text", subtype, headers, text_params(), body}

        both ->
          {"multipart", "alternative", headers, %{},
           for({subtype, body} <- both, do: {"text", subtype, [], text_params(), body})}
      end
    )
  end

  defp text_params do
    %{content_type_params: [{"charset", "utf-8"}], transfer_encoding: "base64"}
  end

  @doc false
  def smtp_options(%{smtp_url: url, send_timeout_ms: timeout_ms}) do
    uri = URI.parse(url)
    host = String.to_charlist(uri.host)

    tls_options = [
      verify: :verify_peer,
      cacerts: :public_key.cacerts_get(),
      server_name_indication: host,
      customize_hostname_check: [match_fun: :public_key.pkix_verify_hostname_match_fun(:https)]
    ]

    # Never sends a password unencrypted.
    security =
      case {uri.scheme, uri.userinfo} do
        {"smtps", _} -> [ssl: true, tls: :never, sockopts: tls_options]
        {"smtp", nil} -> [tls: :if_available, tls_options: tls_options]
        {"smtp", _} -> [tls: :always, tls_options: tls_options]
      end

    [
      relay: host,
      port: uri.port || if(uri.scheme == "smtps", do: 465, else: 587),
      no_mx_lookups: true,
      timeout: timeout_ms,
      # Herald does the retrying.
      retries: 0,
      trace_fun: &note_refused_sender/2
    ] ++ security ++ login(uri.userinfo)
  end

  defp login(nil), do: [auth: :never]

  defp login(userinfo) do
    [username, password] = userinfo |> String.split(":", parts: 2) |> Enum.map(&URI.decode/1)
    [auth: :always, username: username, password: password]
  end

  # gen_smtp returns the same error for a refused sender and a refused recipient. Only its trace,
  # which runs in the sending process, tells them apart.
  defp note_refused_sender(~c"Mail FROM rejected" ++ _, _args),
    do: Process.put(:sender_refused, true)

  defp note_refused_sender(_format, _args), do: :ok
end

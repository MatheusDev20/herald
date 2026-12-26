defmodule HeraldWorker.EmailChannelTest do
  # Not async: it would take CPU from the timing test in fake_channel_test.exs.
  use ExUnit.Case, async: false

  alias HeraldWorker.{Config, EmailChannel}

  @hello %{"subject" => "Hello", "text" => "Hi Ana"}

  defp message(recipient, payload) do
    id = "00000000-0000-4000-8000-#{:rand.uniform(899_999_999_999) + 100_000_000_000}"
    %{id: id, recipient: recipient, payload: payload, attempt: 1}
  end

  defp config(smtp_url),
    do: %Config{database_url: nil, smtp_url: smtp_url, send_timeout_ms: 1_000}

  # A tiny SMTP server for one connection that says yes to everything, except for the given replies.
  defp smtp_server(replies) do
    {:ok, listener} =
      :gen_tcp.listen(0, [:binary, packet: :line, active: false, ip: {127, 0, 0, 1}])

    {:ok, port} = :inet.port(listener)

    start_supervised!(
      {Task,
       fn ->
         {:ok, socket} = :gen_tcp.accept(listener)
         :gen_tcp.send(socket, "220 test\r\n")
         serve(socket, replies)
       end},
      id: port
    )

    config("smtp://127.0.0.1:#{port}")
  end

  defp serve(socket, replies) do
    with {:ok, line} <- :gen_tcp.recv(socket, 0) do
      verb = line |> String.split([" ", ":", "\r\n"]) |> hd() |> String.upcase()
      default = if verb == "DATA", do: "354 go on", else: "250 ok"
      reply = Map.get(replies, verb, default)
      :gen_tcp.send(socket, reply <> "\r\n")

      if String.starts_with?(reply, "354") do
        skip_body(socket)
        :gen_tcp.send(socket, Map.get(replies, "BODY", "250 ok") <> "\r\n")
      end

      serve(socket, replies)
    end
  end

  defp skip_body(socket) do
    case :gen_tcp.recv(socket, 0) do
      {:ok, ".\r\n"} -> :ok
      {:ok, _} -> skip_body(socket)
    end
  end

  test "checks the recipient and the payload" do
    check = fn recipient, payload -> EmailChannel.validate(message(recipient, payload)) end

    assert check.("ana@example.test", @hello) == nil
    assert check.("ana@example.test", %{"subject" => "Hello", "html" => "<p>Hi</p>"}) == nil
    assert check.("ana", @hello) =~ "email address"
    assert check.("a@example.test, b@example.test", @hello) =~ "email address"
    assert check.("ana@example.test\n", @hello) =~ "email address"
    assert check.("ana@example.test", %{"text" => "Hi"}) =~ "subject"
    assert check.("ana@example.test", %{"subject" => "Hello"}) =~ "text or html"
    assert check.("ana@example.test", %{"subject" => "Hello", "text" => ""}) =~ "text"
    assert check.("ana@example.test", Map.put(@hello, "txet", "typo")) =~ "txet"
    assert check.("ana@example.test", "not an object") =~ "object"
  end

  test "fails for good when the server refuses the recipient or the content" do
    for replies <- [%{"RCPT" => "550 no such user"}, %{"BODY" => "554 looks like spam"}] do
      result =
        EmailChannel.send_message(message("ana@example.test", @hello), smtp_server(replies))

      assert {:permanent_failure, "55" <> _} = result
    end
  end

  test "is retried when the problem may pass or is our setup" do
    for replies <- [%{"RCPT" => "451 try later"}, %{"MAIL" => "550 sender refused"}] do
      result =
        EmailChannel.send_message(message("ana@example.test", @hello), smtp_server(replies))

      assert {:transient_failure, _} = result
    end

    nobody_listening = config("smtp://127.0.0.1:1")

    assert {:transient_failure, reason} =
             EmailChannel.send_message(message("ana@example.test", @hello), nobody_listening)

    assert reason =~ "econnrefused"
  end

  test "logs in only over TLS" do
    message = message("ana@example.test", @hello)
    options = EmailChannel.smtp_options(config("smtp://ana:s%40cret@mail.test"))
    assert options[:tls] == :always
    assert options[:auth] == :always
    assert options[:password] == "s@cret"
    assert options[:port] == 587

    # This server doesn't offer TLS.
    %{smtp_url: url} = smtp_server(%{})
    with_login = config(String.replace(url, "smtp://", "smtp://ana:secret@"))
    assert {:transient_failure, reason} = EmailChannel.send_message(message, with_login)
    assert reason =~ "tls"
  end

  @tag :integration
  test "puts the email in Mailpit" do
    text = "Hi Ana\n.a line that starts with a dot\nOlá"

    outgoing =
      message("ana-#{System.unique_integer([:positive])}-#{System.os_time()}@example.test", %{
        "subject" => "Olá,\r\nBcc: bob@example.test",
        "text" => text,
        "html" => "<p>Hi Ana</p>"
      })

    assert EmailChannel.validate(outgoing) == nil
    config = %Config{database_url: nil}
    assert EmailChannel.send_message(outgoing, config) == :delivered

    query = URI.encode_www_form("to:" <> outgoing.recipient)
    assert %{"messages" => [%{"ID" => id}]} = mailpit(:get, "/search?query=#{query}")
    email = mailpit(:get, "/message/#{id}")
    # Leave the inbox as it was.
    mailpit(:delete, "/messages", Jason.encode!(%{"IDs" => [id]}))

    assert email["MessageID"] == outgoing.id <> "@herald.test"
    assert email["From"]["Address"] == "herald@herald.test"
    assert [%{"Address" => address}] = email["To"]
    assert address == outgoing.recipient
    assert email["Subject"] == "Olá, Bcc: bob@example.test"
    assert email["Bcc"] in [nil, []]
    assert email["HTML"] =~ "<p>Hi Ana</p>"
    assert email["Text"] |> String.replace("\r\n", "\n") |> String.trim() == text
  end

  defp mailpit(method, path, body \\ nil) do
    url = ~c"http://localhost:8026/api/v1" ++ String.to_charlist(path)
    request = if body, do: {url, [], ~c"application/json", body}, else: {url, []}

    {:ok, {{_, 200, _}, _, response}} =
      :httpc.request(method, request, [], body_format: :binary)

    case Jason.decode(response) do
      {:ok, json} -> json
      _ -> response
    end
  end
end

defmodule HeraldWorker.FakeChannelTest do
  use ExUnit.Case, async: true

  alias HeraldWorker.FakeChannel

  defp message(payload, attempt \\ 1),
    do: %{id: "m1", recipient: "ana", payload: payload, attempt: attempt}

  test "validates the payload" do
    assert FakeChannel.validate(message(%{"text" => "hi"})) == nil
    assert FakeChannel.validate(message(%{"simulate" => "explode"})) =~ "simulate"
    assert FakeChannel.validate(message(%{"times" => 0})) =~ "times"
    assert FakeChannel.validate(message("not an object")) =~ "object"
  end

  test "simulates outcomes, limited by times" do
    assert FakeChannel.send_message(message(%{})) == :delivered

    assert {:permanent_failure, _} =
             FakeChannel.send_message(message(%{"simulate" => "permanent"}))

    transient = %{"simulate" => "transient", "times" => 1}
    assert {:transient_failure, _} = FakeChannel.send_message(message(transient, 1))
    assert FakeChannel.send_message(message(transient, 2)) == :delivered
  end

  test "a lost reply raises" do
    assert_raise RuntimeError, fn ->
      FakeChannel.send_message(message(%{"simulate" => "lost_reply"}))
    end
  end

  test "validates delayMs and cpuMs" do
    assert FakeChannel.validate(message(%{"delayMs" => 0, "cpuMs" => 10})) == nil
    assert FakeChannel.validate(message(%{"delayMs" => -1})) =~ "delayMs"
    assert FakeChannel.validate(message(%{"cpuMs" => 60_001})) =~ "cpuMs"
  end

  test "waits delayMs and burns cpuMs before answering" do
    FakeChannel.calibrate()

    {elapsed_us, result} =
      :timer.tc(fn -> FakeChannel.send_message(message(%{"delayMs" => 100, "cpuMs" => 50})) end)

    assert result == :delivered
    # 150 ms, less some slack: the calibration is never exact.
    assert elapsed_us >= 145_000
  end
end

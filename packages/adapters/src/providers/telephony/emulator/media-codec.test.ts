import { describe, expect, it } from "vitest";
import { emulatorMediaCodec } from "./media-codec.js";

const CALL = "CA-emulator-1";

describe("emulatorMediaCodec", () => {
  it("parses media stream messages", () => {
    const parse = (value: unknown) => emulatorMediaCodec.parse(JSON.stringify(value));
    expect(parse({ event: "connected", protocol: "Call", version: "1.0.0" })).toBeUndefined();
    expect(
      parse({
        event: "start",
        streamSid: "MZ1",
        start: { streamSid: "MZ1", callSid: CALL, customParameters: { callId: "call-1" } },
      }),
    ).toEqual({
      type: "start",
      streamId: "MZ1",
      callExternalId: CALL,
      parameters: { callId: "call-1" },
    });
    expect(parse({ event: "media", media: { track: "inbound", payload: "AAA=" } })).toEqual({
      type: "audio",
      payload: "AAA=",
    });
    expect(
      parse({ event: "media", media: { track: "outbound", payload: "AAA=" } }),
    ).toBeUndefined();
    expect(parse({ event: "dtmf", dtmf: { track: "inbound_track", digit: "5" } })).toEqual({
      type: "keys",
      digits: "5",
    });
    expect(parse({ event: "mark", mark: { name: "x" } })).toBeUndefined();
    expect(parse({ event: "stop", stop: { callSid: CALL } })).toEqual({ type: "stop" });
    expect(emulatorMediaCodec.parse("not json")).toBeUndefined();
  });

  it("formats outbound messages", () => {
    expect(JSON.parse(emulatorMediaCodec.audio("MZ1", "AAA="))).toEqual({
      event: "media",
      streamSid: "MZ1",
      media: { payload: "AAA=" },
    });
    expect(JSON.parse(emulatorMediaCodec.clear("MZ1"))).toEqual({
      event: "clear",
      streamSid: "MZ1",
    });
    expect(JSON.parse(emulatorMediaCodec.keys("MZ1", "1#"))).toEqual({
      event: "dtmf",
      streamSid: "MZ1",
      dtmf: { digits: "1#" },
    });
  });
});

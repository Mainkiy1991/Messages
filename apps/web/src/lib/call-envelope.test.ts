import { describe, expect, it } from "vitest";
import { CALL_SIGNAL_MAX_PLAINTEXT_BYTES } from "@messages/crypto";
import {
  decodeCallEnvelope,
  encodeCallEnvelope,
  type CallEnvelope,
} from "./call-envelope.js";

const offer: CallEnvelope = {
  v: 1,
  type: "offer",
  sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n",
};
const answer: CallEnvelope = { ...offer, type: "answer" };
const videoOffer: CallEnvelope = {
  ...offer,
  sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n",
};
const candidate: CallEnvelope = {
  v: 1,
  type: "candidate",
  candidate: {
    candidate: "candidate:1 1 UDP 1 127.0.0.1 9 typ host",
    sdpMid: "0",
    sdpMLineIndex: 0,
    usernameFragment: null,
  },
};
const encode = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));

describe("call envelope", () => {
  it("round trips offer, answer, and candidate", () => {
    for (const value of [offer, videoOffer, answer, candidate])
      expect(
        decodeCallEnvelope(encodeCallEnvelope(value)!, value.type),
      ).toEqual(value);
  });
  it("accepts restart descriptions only as exact ICE envelopes", () => {
    for (const type of ["restart_offer", "restart_answer"] as const) {
      const value = { v: 1 as const, type, n: 7, sdp: offer.sdp };
      expect(decodeCallEnvelope(encode(value)!, "ice")).toEqual(value);
      for (const n of [0, 1001, 1.5])
        expect(decodeCallEnvelope(encode({ ...value, n })!, "ice")).toBeNull();
      expect(
        decodeCallEnvelope(encode({ ...value, extra: true })!, "ice"),
      ).toBeNull();
    }
    expect(
      decodeCallEnvelope(encode({ ...candidate, extra: true })!, "ice"),
    ).toBeNull();
  });
  it("rejects a mismatched expected type", () =>
    expect(decodeCallEnvelope(encode(answer)!, "offer")).toBeNull());
  it("rejects invalid UTF-8, JSON, and arrays", () => {
    expect(decodeCallEnvelope(new Uint8Array([0xff]), "offer")).toBeNull();
    expect(
      decodeCallEnvelope(new TextEncoder().encode("{"), "offer"),
    ).toBeNull();
    expect(decodeCallEnvelope(encode([]), "offer")).toBeNull();
  });
  it("rejects extra keys and unsupported versions", () => {
    expect(
      decodeCallEnvelope(encode({ ...offer, extra: 1 }), "offer"),
    ).toBeNull();
    expect(
      decodeCallEnvelope(
        encode({
          ...candidate,
          candidate: { ...candidate.candidate, extra: 1 },
        }),
        "candidate",
      ),
    ).toBeNull();
    expect(decodeCallEnvelope(encode({ ...offer, v: 2 }), "offer")).toBeNull();
  });
  it("enforces SDP syntax and size", () => {
    expect(
      decodeCallEnvelope(encode({ ...offer, sdp: "m=audio" }), "offer"),
    ).toBeNull();
    expect(
      decodeCallEnvelope(encode({ ...offer, sdp: "v=0" }), "offer"),
    ).toBeNull();
    expect(
      decodeCallEnvelope(
        encode({ ...offer, sdp: `v=0\nm=audio ${"x".repeat(10_000)}` }),
        "offer",
      ),
    ).toBeNull();
  });
  it("enforces ICE field boundaries", () => {
    for (const patch of [
      { candidate: "bad" },
      { candidate: `candidate:${"x".repeat(512)}` },
      { sdpMLineIndex: -1 },
      { sdpMLineIndex: 256 },
      { sdpMLineIndex: 1.5 },
    ])
      expect(
        decodeCallEnvelope(
          encode({
            ...candidate,
            candidate: { ...candidate.candidate, ...patch },
          }),
          "candidate",
        ),
      ).toBeNull();
  });
  it("caps encoded plaintext at the crypto limit", () => {
    const sdp = (n: number) =>
      ({
        v: 1,
        type: "offer",
        sdp: `v=0\nm=audio ${"x".repeat(n)}`,
      }) as CallEnvelope;
    let low = 0,
      high = CALL_SIGNAL_MAX_PLAINTEXT_BYTES;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (encodeCallEnvelope(sdp(mid))) low = mid;
      else high = mid - 1;
    }
    expect(encodeCallEnvelope(sdp(low))).not.toBeNull();
    expect(encodeCallEnvelope(sdp(low + 1))).toBeNull();
  });
});

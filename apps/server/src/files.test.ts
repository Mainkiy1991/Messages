import { describe, expect, it } from "vitest";
import { createFileRegistry, type FileFrame } from "./files.js";

describe("file registry", () => {
  let time = 10_000;
  const make = () => createFileRegistry({ now: () => time });
  const frame = (kind: FileFrame["kind"], transferId = "id1"): FileFrame => ({
    kind,
    transferId,
    from: "alice",
    counter: 0,
    sentAt: time,
    ciphertext: "cipher",
  });
  const offer = (
    r: ReturnType<typeof make>,
    transferId = "id1",
    to = "bob",
    recipientEndpoints = ["b1", "b2"],
  ) =>
    r.offer({
      transferId,
      from: "alice",
      to,
      endpoint: "a1",
      recipientEndpoints,
      sentAt: time,
      frame: frame("offer", transferId),
    });
  const send = (
    r: ReturnType<typeof make>,
    kind: FileFrame["kind"],
    from: string,
    endpoint: string,
    transferId = "id1",
  ) => r.signal({ transferId, from, endpoint, frame: frame(kind, transferId) });

  it("requires recipient acceptance and pins both endpoints", () => {
    const r = make();
    expect(offer(r).ok).toBe(true);
    expect(send(r, "signal", "alice", "a1")).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(send(r, "accept", "alice", "a1")).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(send(r, "accept", "bob", "b2").ok).toBe(true);
    expect(send(r, "signal", "bob", "b1")).toEqual({
      ok: false,
      code: "not_found",
    });
    expect(send(r, "signal", "alice", "a1").ok).toBe(true);
    expect(send(r, "done", "bob", "b2").ok).toBe(true);
    expect(offer(r, "id2").ok).toBe(true);
  });
  it("enforces one transfer per user, offer rate, offline and self rules", () => {
    const r = make();
    expect(offer(r, "id1", "bob", []).ok).toBe(false);
    expect(offer(r, "id1", "alice")).toEqual({
      ok: false,
      code: "not_allowed",
    });
    expect(offer(r).ok).toBe(true);
    expect(offer(r, "id2", "carol")).toEqual({ ok: false, code: "busy" });
    const rate = createFileRegistry({ now: () => time });
    for (let i = 0; i < 10; i++) {
      expect(
        rate.offer({
          transferId: `rate${i}`,
          from: "alice",
          to: `u${i}`,
          endpoint: "a1",
          recipientEndpoints: ["b"],
          sentAt: time,
          frame: frame("offer", `rate${i}`),
        }).ok,
      ).toBe(true);
      expect(
        rate.signal({
          transferId: `rate${i}`,
          from: `u${i}`,
          endpoint: "b",
          frame: { ...frame("reject", `rate${i}`), from: `u${i}` },
        }).ok,
      ).toBe(true);
    }
    expect(
      rate.offer({
        transferId: "last",
        from: "alice",
        to: "last",
        endpoint: "a1",
        recipientEndpoints: ["b"],
        sentAt: time,
        frame: frame("offer", "last"),
      }),
    ).toEqual({
      ok: false,
      code: "rate_limited",
    });
  });
  it("closes unanswered and accepted transfers on timeout", () => {
    const r = make();
    offer(r);
    time += 60_001;
    expect(r.sweep().map((event) => event.reason)).toEqual([
      "timeout",
      "timeout",
      "timeout",
    ]);
    offer(r, "id2");
    send(r, "accept", "bob", "b1", "id2");
    time += 30 * 60_000 + 1;
    expect(r.sweep()).toHaveLength(2);
  });
  it("releases transfers when a pinned endpoint disconnects", () => {
    const r = make();
    offer(r);
    send(r, "accept", "bob", "b1");
    expect(
      r.endpointClosed({ userId: "alice", endpoint: "a1" })[0]?.reason,
    ).toBe("disconnected");
    expect(offer(r, "id2").ok).toBe(true);
  });
  it("only lets the recipient cancel after accepting; reject remains available before accept", () => {
    const r = make();
    offer(r);
    expect(send(r, "cancel", "bob", "b1")).toEqual({
      ok: false,
      code: "not_found",
    });
    const rejected = send(r, "reject", "bob", "b1");
    expect(rejected.ok).toBe(true);
    expect(rejected.ok && rejected.events[0]).toMatchObject({
      type: "forward",
      userId: "alice",
      endpoint: "a1",
      frame: { kind: "reject" },
    });
  });
  it("limits signals and closes other recipient connections after answering", () => {
    const r = make();
    offer(r);
    const accepted = send(r, "accept", "bob", "b1");
    expect(
      accepted.ok &&
        accepted.events.some((event) => event.reason === "answered_elsewhere"),
    ).toBe(true);
    for (let i = 0; i < 200; i++)
      expect(send(r, "signal", "alice", "a1").ok).toBe(true);
    expect(send(r, "signal", "alice", "a1")).toEqual({
      ok: false,
      code: "rate_limited",
    });
  });
});

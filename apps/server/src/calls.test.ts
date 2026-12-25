import { describe, expect, it } from "vitest";
import {
  createCallRegistry,
  type CallDelivery,
  type CallFrame,
  type CallRegistryOptions,
} from "./calls.js";

describe("call registry", () => {
  let time = 1_000_000;
  const registry = (options: CallRegistryOptions = {}) =>
    createCallRegistry({ now: () => time, ...options });
  const invite = (
    r: ReturnType<typeof registry>,
    callId = "call-1",
    from = "alice",
    to = "bob",
    endpoint = "a1",
    counter = 1,
    calleeOnline = true,
    calleePushable?: boolean,
    frame?: CallFrame,
  ) =>
    r.invite({
      callId,
      from,
      to,
      endpoint,
      counter,
      sentAt: time,
      calleeOnline,
      calleePushable,
      frame,
    });
  const signal = (
    r: ReturnType<typeof registry>,
    kind: "accept" | "reject" | "cancel" | "end" | "ice",
    from: string,
    endpoint: string,
    counter: number,
    callId = "call-1",
    sentAt = time,
    frame?: CallFrame,
  ) => r.signal({ kind, callId, from, endpoint, counter, sentAt, frame });
  const ok = (deliveries: CallDelivery[]) => ({ ok: true, deliveries });
  const fail = (code: string) => ({ ok: false, code });
  const forward = (userId: string): CallDelivery => ({
    userId,
    message: { type: "forward" },
  });
  const ended = (
    userId: string,
    callId: string,
    reason: "rejected" | "timeout" | "peer_offline",
    endpoint?: string,
  ): CallDelivery => ({
    userId,
    ...(endpoint === undefined ? {} : { endpoint }),
    message: { type: "call_ended", callId, reason },
  });

  it("starts a ringing call and marks both users busy", () => {
    const r = registry();
    expect(invite(r)).toEqual(ok([forward("bob")]));
    expect(invite(r, "call-2", "alice", "carol")).toEqual(
      fail("already_in_call"),
    );
    expect(invite(r, "call-3", "carol", "bob")).toEqual(fail("busy"));
  });

  it("refuses a caller or callee that is already in a call", () => {
    const r = registry();
    invite(r);
    expect(invite(r, "2", "alice", "carol")).toEqual(fail("already_in_call"));
    expect(invite(r, "3", "carol", "bob")).toEqual(fail("busy"));
  });

  it("refuses calls to yourself and to offline callees", () => {
    const r = registry();
    expect(invite(r, "1", "alice", "alice")).toEqual(fail("self_call"));
    expect(invite(r, "2", "alice", "bob", "a", 1, false)).toEqual(
      fail("offline"),
    );
  });

  it("limits a user to five invites per minute and slides the window", () => {
    const r = registry({ now: () => time, maxInvitesPerMinute: 5 });
    expect(invite(r)).toEqual(ok([forward("bob")]));
    for (let i = 0; i < 4; i++)
      expect(invite(r)).toEqual(fail("invalid_state"));
    expect(invite(r)).toEqual(fail("rate_limited"));
    expect(signal(r, "cancel", "alice", "a1", 2)).toEqual(ok([forward("bob")]));
    time += 60_001;
    expect(invite(r, "call-2")).toEqual(ok([forward("bob")]));
  });

  it("uses thirty invites per minute by default", () => {
    const r = registry({ now: () => time });
    expect(invite(r)).toEqual(ok([forward("bob")]));
    for (let i = 0; i < 29; i++)
      expect(invite(r)).toEqual(fail("invalid_state"));
    expect(invite(r)).toEqual(fail("rate_limited"));
  });

  it("lets only the callee accept or reject and only the caller cancel", () => {
    const r = registry();
    expect(signal(r, "accept", "outsider", "x", 1)).toEqual(
      fail("unknown_call"),
    );
    invite(r);
    let outsiderCounter = 1;
    for (const kind of ["accept", "reject", "cancel", "end", "ice"] as const) {
      expect(signal(r, kind, "outsider", "x", outsiderCounter++)).toEqual(
        fail("unknown_call"),
      );
    }
    expect(signal(r, "accept", "alice", "a1", 2)).toEqual(
      fail("invalid_state"),
    );
    expect(signal(r, "reject", "alice", "a1", 2)).toEqual(
      fail("invalid_state"),
    );
    expect(signal(r, "cancel", "bob", "b1", 2)).toEqual(fail("invalid_state"));
    expect(signal(r, "accept", "bob", "b1", 1)).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_taken", callId: "call-1" },
        },
      ]),
    );

    const rejectingRegistry = registry();
    invite(rejectingRegistry);
    expect(signal(rejectingRegistry, "reject", "bob", "b1", 1)).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_ended", callId: "call-1", reason: "rejected" },
        },
      ]),
    );
  });

  it("activates on accept, notifies other callee endpoints and routes later signals to the accepting endpoint", () => {
    const r = registry();
    invite(r);
    expect(signal(r, "ice", "bob", "b1", 1)).toEqual(fail("invalid_state"));
    expect(signal(r, "accept", "bob", "b1", 1)).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_taken", callId: "call-1" },
        },
      ]),
    );
    expect(signal(r, "ice", "alice", "a1", 2)).toEqual(
      ok([{ userId: "bob", endpoint: "b1", message: { type: "forward" } }]),
    );
    expect(signal(r, "ice", "bob", "b2", 2)).toEqual(fail("invalid_state"));
    expect(signal(r, "ice", "bob", "b1", 2)).toEqual(ok([forward("alice")]));
  });

  it("routes ice from the caller to all callee endpoints before accept", () => {
    const r = registry();
    invite(r);
    expect(signal(r, "ice", "alice", "a1", 2)).toEqual(ok([forward("bob")]));
  });

  it("requires strictly increasing counters per sender", () => {
    const r = registry();
    invite(r, "call-1", "alice", "bob", "a1", 4);
    expect(signal(r, "ice", "alice", "a1", 4)).toEqual(fail("stale_counter"));
    expect(signal(r, "accept", "bob", "b1", 1)).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_taken", callId: "call-1" },
        },
      ]),
    );
    expect(signal(r, "ice", "bob", "b1", 1)).toEqual(fail("stale_counter"));
  });

  it("rejects stale and future timestamps", () => {
    const r = registry();
    expect(
      r.invite({
        callId: "old",
        from: "a",
        to: "b",
        endpoint: "a1",
        counter: 1,
        sentAt: time - 60_001,
        calleeOnline: true,
      }),
    ).toEqual(fail("invalid_time"));
    expect(
      r.invite({
        callId: "future",
        from: "a",
        to: "b",
        endpoint: "a1",
        counter: 1,
        sentAt: time + 60_001,
        calleeOnline: true,
      }),
    ).toEqual(fail("invalid_time"));
    invite(r);
    expect(
      signal(r, "accept", "bob", "b1", 1, "call-1", time - 60_001),
    ).toEqual(fail("invalid_time"));
    expect(
      signal(r, "accept", "bob", "b1", 1, "call-1", time + 60_001),
    ).toEqual(fail("invalid_time"));
    expect(signal(r, "accept", "bob", "b1", 1)).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_taken", callId: "call-1" },
        },
      ]),
    );
  });

  it("ends the call from either side and frees both users", () => {
    const r = registry();
    invite(r);
    expect(signal(r, "end", "alice", "a1", 2)).toEqual(fail("invalid_state"));
    expect(signal(r, "cancel", "alice", "a1", 2)).toEqual(ok([forward("bob")]));
    expect(invite(r, "call-2", "alice", "bob")).toEqual(ok([forward("bob")]));
    signal(r, "accept", "bob", "b1", 1, "call-2");
    expect(signal(r, "end", "alice", "wrong-endpoint", 2, "call-2")).toEqual(
      fail("invalid_state"),
    );
    expect(signal(r, "end", "alice", "a1", 2, "call-2")).toEqual(
      ok([{ userId: "bob", endpoint: "b1", message: { type: "forward" } }]),
    );
    expect(invite(r, "call-3", "alice", "bob")).toEqual(ok([forward("bob")]));
    signal(r, "accept", "bob", "b1", 1, "call-3");
    expect(signal(r, "end", "bob", "b2", 2, "call-3")).toEqual(
      fail("invalid_state"),
    );
    expect(signal(r, "end", "bob", "b1", 2, "call-3")).toEqual(
      ok([forward("alice")]),
    );
    expect(invite(r, "call-4", "alice", "bob")).toEqual(ok([forward("bob")]));
  });

  it("remembers finished call ids so an old invite cannot be replayed", () => {
    const r = registry();
    invite(r);
    expect(signal(r, "cancel", "alice", "a1", 2)).toEqual(ok([forward("bob")]));
    expect(invite(r)).toEqual(fail("invalid_state"));
  });

  it("expires ringing and over-long active calls on sweep", () => {
    const r = createCallRegistry({
      now: () => time,
      ringingTimeoutMs: 100,
      maxActiveMs: 200,
    });
    invite(r, "ringing");
    time += 101;
    expect(r.sweep()).toEqual([
      ended("alice", "ringing", "timeout"),
      ended("bob", "ringing", "timeout"),
    ]);
    expect(invite(r, "active")).toEqual(ok([forward("bob")]));
    expect(signal(r, "accept", "bob", "b1", 1, "active")).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_taken", callId: "active" },
        },
      ]),
    );
    time += 201;
    expect(r.sweep()).toEqual([
      ended("alice", "active", "timeout"),
      ended("bob", "active", "timeout", "b1"),
    ]);
  });

  it("ends the call when the accepting endpoint or the last endpoint of a user closes", () => {
    const r = registry();
    invite(r);
    expect(
      r.endpointClosed({
        endpoint: "b-other",
        userId: "bob",
        userHasOtherEndpoints: true,
      }),
    ).toEqual([]);
    expect(signal(r, "accept", "bob", "b1", 1)).toEqual(
      ok([
        forward("alice"),
        {
          userId: "bob",
          exceptEndpoint: "b1",
          message: { type: "call_taken", callId: "call-1" },
        },
      ]),
    );
    expect(
      r.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: true,
      }),
    ).toEqual([ended("alice", "call-1", "peer_offline")]);
    invite(r, "call-2");
    expect(
      r.endpointClosed({
        endpoint: "b-other",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([ended("alice", "call-2", "peer_offline")]);
  });

  it("ends a pushable call when its active callee endpoint closes", () => {
    const r = registry();
    invite(r, "pushable-active", "alice", "bob", "a1", 1, true, true);
    signal(r, "accept", "bob", "b1", 1, "pushable-active");
    expect(
      r.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([ended("alice", "pushable-active", "peer_offline")]);
  });

  it("accepts an offline callee only when call push is available", () => {
    const r = registry();
    expect(invite(r, "pushable", "alice", "bob", "a1", 1, false, true)).toEqual(
      ok([forward("bob")]),
    );
    expect(
      invite(r, "offline", "carol", "dave", "c1", 1, false, false),
    ).toEqual(fail("offline"));
  });

  it("buffers ordered invite and caller ice frames and clears them on accept", () => {
    const r = registry();
    const frame = (kind: "invite" | "ice", counter: number): CallFrame => ({
      kind,
      callId: "buffered",
      from: "alice",
      counter,
      sentAt: time,
      ciphertext: `cipher-${counter}`,
    });
    expect(
      invite(
        r,
        "buffered",
        "alice",
        "bob",
        "a1",
        1,
        false,
        true,
        frame("invite", 1),
      ),
    ).toEqual(ok([forward("bob")]));
    signal(r, "ice", "alice", "a1", 2, "buffered", time, frame("ice", 2));
    signal(r, "ice", "alice", "a1", 3, "buffered", time, frame("ice", 3));
    const pending = r.pendingFramesFor("bob");
    expect(r.pendingFramesFor("alice")).toEqual([]);
    expect(pending.map(({ counter }) => counter)).toEqual([1, 2, 3]);
    pending[0]!.ciphertext = "mutated";
    expect(r.pendingFramesFor("bob")[0]!.ciphertext).toBe("cipher-1");
    signal(r, "accept", "bob", "b1", 1, "buffered");
    expect(r.pendingFramesFor("bob")).toEqual([]);
  });

  it("limits pending buffers to 64 frames and clears them on every ringing removal", () => {
    const r = registry({ ringingTimeoutMs: 10 });
    const frame = (
      kind: "invite" | "ice",
      callId: string,
      counter: number,
    ): CallFrame => ({
      kind,
      callId,
      from: "alice",
      counter,
      sentAt: time,
      ciphertext: "x",
    });
    invite(
      r,
      "capped",
      "alice",
      "bob",
      "a1",
      1,
      false,
      true,
      frame("invite", "capped", 1),
    );
    for (let counter = 2; counter <= 70; counter++)
      signal(
        r,
        "ice",
        "alice",
        "a1",
        counter,
        "capped",
        time,
        frame("ice", "capped", counter),
      );
    expect(r.pendingFramesFor("bob")).toHaveLength(64);

    const cancelled = registry();
    invite(
      cancelled,
      "cancelled",
      "a",
      "b",
      "a1",
      1,
      false,
      true,
      frame("invite", "cancelled", 1),
    );
    signal(cancelled, "cancel", "a", "a1", 2, "cancelled");
    expect(cancelled.pendingFramesFor("b")).toEqual([]);
    const rejected = registry();
    invite(
      rejected,
      "rejected",
      "a",
      "b",
      "a1",
      1,
      false,
      true,
      frame("invite", "rejected", 1),
    );
    signal(rejected, "reject", "b", "b1", 1, "rejected");
    expect(rejected.pendingFramesFor("b")).toEqual([]);
    time += 11;
    r.sweep();
    expect(r.pendingFramesFor("bob")).toEqual([]);
  });

  it("limits the pending ciphertext total to 256 KB", () => {
    const r = registry();
    const frame: CallFrame = {
      kind: "invite",
      callId: "bytes",
      from: "alice",
      counter: 1,
      sentAt: time,
      ciphertext: "x".repeat(256 * 1024),
    };
    invite(r, "bytes", "alice", "bob", "a1", 1, false, true, frame);
    signal(r, "ice", "alice", "a1", 2, "bytes", time, {
      ...frame,
      kind: "ice",
      counter: 2,
      ciphertext: "y",
    });
    expect(r.pendingFramesFor("bob")).toHaveLength(1);
  });

  it("keeps a pushable ringing call when its last callee endpoint closes", () => {
    const r = registry();
    invite(r, "kept", "alice", "bob", "a1", 1, false, true);
    expect(
      r.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(r.pendingFramesFor("bob")).toEqual([]);
    const legacy = registry();
    invite(legacy, "closed", "alice", "bob", "a1", 1, true, false);
    expect(
      legacy.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([ended("alice", "closed", "peer_offline")]);
  });

  it("reports each ringing exit once and excludes active-call end and timeout", () => {
    const exits: Array<{ callId: string; callee: string; reason: string }> = [];
    const r = createCallRegistry({
      now: () => time,
      ringingTimeoutMs: 10,
      onRingingEnd: (event) => exits.push(event),
    });
    invite(r, "accept", "a", "b");
    signal(r, "accept", "b", "b1", 1, "accept");
    signal(r, "end", "a", "a1", 2, "accept");
    invite(r, "reject", "a", "b");
    signal(r, "reject", "b", "b1", 1, "reject");
    invite(r, "cancel", "a", "b");
    signal(r, "cancel", "a", "a1", 2, "cancel");
    invite(r, "gone", "a", "b");
    r.endpointClosed({
      endpoint: "a1",
      userId: "a",
      userHasOtherEndpoints: false,
    });
    invite(r, "timeout", "a", "b");
    time += 11;
    r.sweep();
    expect(exits.map(({ callId, reason }) => [callId, reason])).toEqual([
      ["accept", "answered"],
      ["reject", "rejected"],
      ["cancel", "cancelled"],
      ["gone", "caller_gone"],
      ["timeout", "timeout"],
    ]);
  });
});

describe("call resume", () => {
  let time = 2_000_000;
  const registry = (options: CallRegistryOptions = {}) =>
    createCallRegistry({ now: () => time, ...options });
  const ok = (deliveries: CallDelivery[]) => ({ ok: true, deliveries });
  const fail = (code: string) => ({ ok: false, code });
  const forward = (userId: string): CallDelivery => ({
    userId,
    message: { type: "forward" },
  });
  const ended = (
    userId: string,
    callId: string,
    reason: "rejected" | "timeout" | "peer_offline",
    endpoint?: string,
  ): CallDelivery => ({
    userId,
    ...(endpoint === undefined ? {} : { endpoint }),
    message: { type: "call_ended", callId, reason },
  });
  const invite = (
    r: ReturnType<typeof registry>,
    resumeKey?: string,
    callId = "call-1",
    from = "alice",
    to = "bob",
  ) =>
    r.invite({
      callId,
      from,
      to,
      endpoint: "a1",
      counter: 1,
      sentAt: time,
      calleeOnline: true,
      resumeKey,
    });
  const accept = (
    r: ReturnType<typeof registry>,
    resumeKey?: string,
    callId = "call-1",
  ) =>
    r.signal({
      kind: "accept",
      callId,
      from: "bob",
      endpoint: "b1",
      counter: 1,
      sentAt: time,
      resumeKey,
    });
  const signal = (
    r: ReturnType<typeof registry>,
    kind: "ice" | "end" | "cancel",
    from: string,
    endpoint: string,
    counter: number,
    callId = "call-1",
  ) => r.signal({ kind, callId, from, endpoint, counter, sentAt: time });
  const startActive = (
    r: ReturnType<typeof registry>,
    callerKey?: string,
    calleeKey?: string,
  ) => {
    invite(r, callerKey);
    accept(r, calleeKey);
  };

  it("keeps an active call when the accepting side with a resume key disconnects", () => {
    const r = registry();
    startActive(r, undefined, "device-b");
    expect(
      r.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(invite(r, undefined, "call-2", "alice", "carol")).toEqual(
      fail("already_in_call"),
    );
    expect(invite(r, "device-c", "call-3", "carol", "bob")).toEqual(
      fail("busy"),
    );
  });

  it("keeps an active call when the caller with a resume key loses its last endpoint", () => {
    const r = registry();
    startActive(r, "device-a", "device-b");
    expect(
      r.endpointClosed({
        endpoint: "a1",
        userId: "alice",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(invite(r, "device-a", "call-2", "alice", "carol")).toEqual(
      fail("already_in_call"),
    );
    expect(invite(r, "device-c", "call-3", "carol", "bob")).toEqual(
      fail("busy"),
    );
  });

  it("ends the call on disconnect without a resume key as before", () => {
    const callee = registry();
    startActive(callee);
    expect(
      callee.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: true,
      }),
    ).toEqual([ended("alice", "call-1", "peer_offline")]);
    const caller = registry();
    startActive(caller);
    expect(
      caller.endpointClosed({
        endpoint: "a1",
        userId: "alice",
        userHasOtherEndpoints: true,
      }),
    ).toEqual([ended("bob", "call-1", "peer_offline", "b1")]);
  });

  it("accepts ice and end from the resumed endpoint only", () => {
    const r = registry();
    startActive(r, "device-a", "device-b");
    r.endpointClosed({
      endpoint: "b1",
      userId: "bob",
      userHasOtherEndpoints: false,
    });
    expect(
      r.resume({
        callId: "call-1",
        userId: "bob",
        endpoint: "b2",
        resumeKey: "device-b",
      }),
    ).toEqual(
      ok([
        {
          userId: "bob",
          endpoint: "b2",
          message: { type: "call_resumed", callId: "call-1" },
        },
        {
          userId: "alice",
          endpoint: "a1",
          message: { type: "call_peer_resumed", callId: "call-1" },
        },
      ]),
    );
    expect(signal(r, "ice", "bob", "b1", 2)).toEqual(fail("invalid_state"));
    expect(signal(r, "ice", "bob", "b2", 2)).toEqual(ok([forward("alice")]));
    expect(signal(r, "ice", "alice", "a1", 2)).toEqual(
      ok([{ userId: "bob", endpoint: "b2", message: { type: "forward" } }]),
    );
    expect(signal(r, "end", "bob", "b1", 3)).toEqual(fail("invalid_state"));
    expect(signal(r, "end", "bob", "b2", 3)).toEqual(ok([forward("alice")]));
    expect(signal(r, "ice", "bob", "b2", 4)).toEqual(fail("unknown_call"));
  });

  it("resumes while the old endpoint is still open and survives its closing", () => {
    const r = registry();
    startActive(r, "device-a", "device-b");
    expect(
      r.resume({
        callId: "call-1",
        userId: "bob",
        endpoint: "b2",
        resumeKey: "device-b",
      }),
    ).toEqual(
      ok([
        {
          userId: "bob",
          endpoint: "b2",
          message: { type: "call_resumed", callId: "call-1" },
        },
        {
          userId: "alice",
          endpoint: "a1",
          message: { type: "call_peer_resumed", callId: "call-1" },
        },
      ]),
    );
    expect(
      r.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: true,
      }),
    ).toEqual([]);
    expect(signal(r, "ice", "bob", "b2", 2)).toEqual(ok([forward("alice")]));
    expect(r.sweep()).toEqual([]);
  });

  it("answers unknown_call to a foreign key, a stranger, a ringing call and a missing key", () => {
    const r = registry();
    startActive(r, "device-a", "device-b");
    expect(
      r.resume({
        callId: "call-1",
        userId: "bob",
        endpoint: "b2",
        resumeKey: "device-a",
      }),
    ).toEqual(fail("unknown_call"));
    expect(
      r.resume({ callId: "call-1", userId: "bob", endpoint: "b2" }),
    ).toEqual(fail("unknown_call"));
    expect(
      r.resume({
        callId: "call-1",
        userId: "carol",
        endpoint: "c1",
        resumeKey: "device-b",
      }),
    ).toEqual(fail("unknown_call"));
    expect(
      r.resume({
        callId: "call-9",
        userId: "bob",
        endpoint: "b2",
        resumeKey: "device-b",
      }),
    ).toEqual(fail("unknown_call"));
    expect(signal(r, "ice", "bob", "b1", 2)).toEqual(ok([forward("alice")]));
    expect(signal(r, "ice", "alice", "a1", 2)).toEqual(
      ok([{ userId: "bob", endpoint: "b1", message: { type: "forward" } }]),
    );
    const ringing = registry();
    invite(ringing, "device-a");
    expect(
      ringing.resume({
        callId: "call-1",
        userId: "alice",
        endpoint: "a2",
        resumeKey: "device-a",
      }),
    ).toEqual(fail("unknown_call"));
  });

  it("sweeps a waiting side only after strictly more than resumeTimeoutMs", () => {
    const r = registry({ resumeTimeoutMs: 100 });
    startActive(r, "device-a", "device-b");
    expect(
      r.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    time += 100;
    expect(r.sweep()).toEqual([]);
    time += 1;
    expect(r.sweep()).toEqual([ended("alice", "call-1", "peer_offline")]);

    const resumed = registry({ resumeTimeoutMs: 100 });
    startActive(resumed, "device-a", "device-b");
    resumed.endpointClosed({
      endpoint: "b1",
      userId: "bob",
      userHasOtherEndpoints: false,
    });
    time += 100;
    expect(
      resumed.resume({
        callId: "call-1",
        userId: "bob",
        endpoint: "b2",
        resumeKey: "device-b",
      }).ok,
    ).toBe(true);
    time += 1;
    expect(resumed.sweep()).toEqual([]);
    expect(signal(resumed, "ice", "bob", "b2", 2)).toEqual(
      ok([forward("alice")]),
    );
  });

  it("ends the call immediately when the waiting endpoint is revoked", () => {
    const callee = registry();
    startActive(callee, "device-a", "device-b");
    expect(
      callee.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: true,
        revoked: true,
      }),
    ).toEqual([ended("alice", "call-1", "peer_offline")]);
    const caller = registry();
    startActive(caller, "device-a", "device-b");
    expect(
      caller.endpointClosed({
        endpoint: "a1",
        userId: "alice",
        userHasOtherEndpoints: true,
        revoked: true,
      }),
    ).toEqual([ended("bob", "call-1", "peer_offline", "b1")]);
  });

  it("ignores other endpoints closing while a side waits for a resume", () => {
    const callee = registry();
    startActive(callee, "device-a", "device-b");
    expect(
      callee.endpointClosed({
        endpoint: "b1",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(
      callee.endpointClosed({
        endpoint: "b-other",
        userId: "bob",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(signal(callee, "ice", "alice", "a1", 2)).toEqual(
      ok([{ userId: "bob", endpoint: "b1", message: { type: "forward" } }]),
    );
    const caller = registry();
    startActive(caller, "device-a", "device-b");
    expect(
      caller.endpointClosed({
        endpoint: "a1",
        userId: "alice",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(
      caller.endpointClosed({
        endpoint: "a-other",
        userId: "alice",
        userHasOtherEndpoints: false,
      }),
    ).toEqual([]);
    expect(signal(caller, "ice", "alice", "a-other", 2)).toEqual(
      ok([{ userId: "bob", endpoint: "b1", message: { type: "forward" } }]),
    );
  });

  it("leaves an active call only from its current endpoint", () => {
    const r = registry();
    startActive(r, "device-a", "device-b");
    expect(
      r.leave({ callId: "call-1", userId: "bob", endpoint: "b2" }),
    ).toEqual([]);
    expect(
      r.leave({ callId: "call-1", userId: "carol", endpoint: "b1" }),
    ).toEqual([]);
    expect(
      r.leave({ callId: "call-2", userId: "bob", endpoint: "b1" }),
    ).toEqual([]);
    expect(
      r.leave({ callId: "call-1", userId: "bob", endpoint: "b1" }),
    ).toEqual([ended("alice", "call-1", "peer_offline")]);
    expect(signal(r, "ice", "bob", "b1", 2)).toEqual(fail("unknown_call"));
    const caller = registry();
    startActive(caller, "device-a", "device-b");
    expect(
      caller.leave({ callId: "call-1", userId: "alice", endpoint: "a2" }),
    ).toEqual([]);
    expect(
      caller.leave({ callId: "call-1", userId: "alice", endpoint: "a1" }),
    ).toEqual([ended("bob", "call-1", "peer_offline", "b1")]);
    const ringing = registry();
    invite(ringing, "device-a");
    expect(
      ringing.leave({ callId: "call-1", userId: "alice", endpoint: "a1" }),
    ).toEqual([]);
    expect(
      ringing.leave({ callId: "call-1", userId: "bob", endpoint: "b1" }),
    ).toEqual([]);
    expect(signal(ringing, "cancel", "alice", "a1", 2)).toEqual(
      ok([forward("bob")]),
    );
  });
});

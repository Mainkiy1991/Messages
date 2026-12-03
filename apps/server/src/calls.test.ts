import { describe, expect, it } from "vitest";
import {
  createCallRegistry,
  type CallDelivery,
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
  ) =>
    r.invite({
      callId,
      from,
      to,
      endpoint,
      counter,
      sentAt: time,
      calleeOnline,
    });
  const signal = (
    r: ReturnType<typeof registry>,
    kind: "accept" | "reject" | "cancel" | "end" | "ice",
    from: string,
    endpoint: string,
    counter: number,
    callId = "call-1",
    sentAt = time,
  ) => r.signal({ kind, callId, from, endpoint, counter, sentAt });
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
});

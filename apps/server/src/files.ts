export type FileKind =
  "offer" | "accept" | "reject" | "cancel" | "signal" | "done";
export type FileCode =
  "not_allowed" | "offline" | "busy" | "rate_limited" | "not_found";
export type FileFrame = {
  kind: FileKind;
  transferId: string;
  from: string;
  counter: number;
  sentAt: number;
  ciphertext: string;
};
export type FileEvent = {
  userId: string;
  endpoint?: string;
  transferId: string;
  frame?: FileFrame;
  type: "forward" | "closed";
  reason?: "answered_elsewhere" | "timeout" | "disconnected";
};
export type FileResult =
  { ok: true; events: FileEvent[] } | { ok: false; code: FileCode };
type Transfer = {
  id: string;
  from: string;
  to: string;
  senderEndpoint: string;
  recipientEndpoints: Set<string>;
  recipientEndpoint?: string;
  accepted: boolean;
  createdAt: number;
  signals: number;
};

export function createFileRegistry(
  options: {
    now?: () => number;
    timeoutMs?: number;
    acceptedTimeoutMs?: number;
    maxOffersPerMinute?: number;
  } = {},
) {
  const now = options.now ?? Date.now;
  const transfers = new Map<string, Transfer>();
  const users = new Map<string, string>();
  const offers = new Map<string, number[]>();
  const remove = (transfer: Transfer) => {
    transfers.delete(transfer.id);
    users.delete(transfer.from);
    users.delete(transfer.to);
  };
  const fail = (code: FileCode): FileResult => ({ ok: false, code });
  return {
    offer(input: {
      transferId: string;
      from: string;
      to: string;
      endpoint: string;
      recipientEndpoints: string[];
      sentAt: number;
      frame: FileFrame;
    }): FileResult {
      const current = now();
      if (input.from === input.to) return fail("not_allowed");
      const times = (offers.get(input.from) ?? []).filter(
        (at) => current - at < 60_000,
      );
      if (times.length >= (options.maxOffersPerMinute ?? 10)) {
        offers.set(input.from, times);
        return fail("rate_limited");
      }
      times.push(current);
      offers.set(input.from, times);
      if (transfers.has(input.transferId)) return fail("busy");
      if (!input.recipientEndpoints.length) return fail("offline");
      if (users.has(input.from) || users.has(input.to)) return fail("busy");
      const transfer: Transfer = {
        id: input.transferId,
        from: input.from,
        to: input.to,
        senderEndpoint: input.endpoint,
        recipientEndpoints: new Set(input.recipientEndpoints),
        accepted: false,
        createdAt: current,
        signals: 0,
      };
      transfers.set(transfer.id, transfer);
      users.set(transfer.from, transfer.id);
      users.set(transfer.to, transfer.id);
      return {
        ok: true,
        events: [...transfer.recipientEndpoints].map((endpoint) => ({
          type: "forward",
          userId: transfer.to,
          transferId: transfer.id,
          endpoint,
          frame: input.frame,
        })),
      };
    },
    signal(input: {
      transferId: string;
      from: string;
      endpoint: string;
      frame: FileFrame;
    }): FileResult {
      const transfer = transfers.get(input.transferId);
      if (
        !transfer ||
        (input.from !== transfer.from && input.from !== transfer.to)
      )
        return fail("not_found");
      const isSender = input.from === transfer.from;
      const kind = input.frame.kind;
      if (kind === "accept" || kind === "reject") {
        if (
          isSender ||
          transfer.accepted ||
          !transfer.recipientEndpoints.has(input.endpoint)
        )
          return fail("not_found");
      } else if (kind === "cancel") {
        if (
          isSender
            ? input.endpoint !== transfer.senderEndpoint
            : transfer.accepted
              ? input.endpoint !== transfer.recipientEndpoint
              : !transfer.recipientEndpoints.has(input.endpoint)
        )
          return fail("not_found");
      } else if (
        !transfer.accepted ||
        (isSender
          ? input.endpoint !== transfer.senderEndpoint
          : input.endpoint !== transfer.recipientEndpoint)
      )
        return fail("not_found");
      if (kind === "done" && isSender) return fail("not_found");
      if (kind === "signal") {
        if (++transfer.signals > 200) return fail("rate_limited");
      } else if (kind === "accept") {
        transfer.accepted = true;
        transfer.recipientEndpoint = input.endpoint;
      } else if (kind !== "done" && kind !== "cancel" && kind !== "reject")
        return fail("not_found");
      let events: FileEvent[] = [];
      if (kind === "accept" || kind === "reject")
        events = [
          {
            type: "forward",
            userId: transfer.from,
            transferId: transfer.id,
            endpoint: transfer.senderEndpoint,
            frame: input.frame,
          },
          ...[...transfer.recipientEndpoints]
            .filter((endpoint) => endpoint !== input.endpoint)
            .map((endpoint) => ({
              type: "closed" as const,
              userId: transfer.to,
              transferId: transfer.id,
              endpoint,
              reason: "answered_elsewhere" as const,
            })),
        ];
      else if (kind === "cancel" && !transfer.accepted)
        events = [...transfer.recipientEndpoints].map((endpoint) => ({
          type: "forward" as const,
          userId: transfer.to,
          transferId: transfer.id,
          endpoint,
          frame: input.frame,
        }));
      else
        events = [
          {
            type: "forward",
            userId: isSender ? transfer.to : transfer.from,
            transferId: transfer.id,
            endpoint: isSender
              ? transfer.recipientEndpoint
              : transfer.senderEndpoint,
            frame: input.frame,
          },
        ];
      if (kind === "reject" || kind === "cancel" || kind === "done")
        remove(transfer);
      return { ok: true, events };
    },
    endpointClosed(input: { userId: string; endpoint: string }): FileEvent[] {
      const id = users.get(input.userId);
      const transfer = id ? transfers.get(id) : undefined;
      if (!transfer) return [];
      if (
        (input.userId === transfer.from &&
          input.endpoint === transfer.senderEndpoint) ||
        (input.userId === transfer.to &&
          transfer.accepted &&
          input.endpoint === transfer.recipientEndpoint)
      ) {
        const userId =
          input.userId === transfer.from ? transfer.to : transfer.from;
        const endpoint =
          userId === transfer.from
            ? transfer.senderEndpoint
            : transfer.recipientEndpoint;
        remove(transfer);
        return [
          {
            type: "closed",
            userId,
            transferId: transfer.id,
            endpoint,
            reason: "disconnected",
          },
        ];
      }
      transfer.recipientEndpoints.delete(input.endpoint);
      return [];
    },
    sweep(): FileEvent[] {
      const current = now();
      const events: FileEvent[] = [];
      for (const transfer of transfers.values())
        if (
          current - transfer.createdAt >
          (transfer.accepted
            ? (options.acceptedTimeoutMs ?? 30 * 60_000)
            : (options.timeoutMs ?? 60_000))
        ) {
          events.push({
            type: "closed",
            userId: transfer.from,
            transferId: transfer.id,
            endpoint: transfer.senderEndpoint,
            reason: "timeout",
          });
          for (const endpoint of transfer.accepted
            ? [transfer.recipientEndpoint!]
            : transfer.recipientEndpoints)
            events.push({
              type: "closed",
              userId: transfer.to,
              transferId: transfer.id,
              endpoint,
              reason: "timeout",
            });
          remove(transfer);
        }
      return events;
    },
  };
}

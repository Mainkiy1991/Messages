import { describe, expect, it } from "vitest";
import {
  computeMenuPosition,
  getMessageMenuItems,
  shouldSuppressMenuOpen,
} from "./message-menu.js";

describe("shouldSuppressMenuOpen", () => {
  it("suppresses openings only before the deadline", () => {
    expect(shouldSuppressMenuOpen(499, 500)).toBe(true);
    expect(shouldSuppressMenuOpen(500, 500)).toBe(false);
    expect(shouldSuppressMenuOpen(501, 500)).toBe(false);
  });
});

describe("getMessageMenuItems", () => {
  it("returns copy for an incoming message", () => {
    expect(
      getMessageMenuItems({
        direction: "in",
        deleted: false,
        hasText: true,
        decryptFailed: false,
        canReply: false,
        canForward: false,
        canEdit: false,
        canDelete: false,
        canSelect: false,
        cleared: false,
      }),
    ).toEqual(["copy"]);
  });

  it("never gives edit to an incoming message even if canEdit is true", () => {
    expect(
      getMessageMenuItems({
        direction: "in",
        deleted: false,
        hasText: true,
        decryptFailed: false,
        canReply: false,
        canForward: false,
        canEdit: true,
        canDelete: true,
        canSelect: false,
        cleared: false,
      }),
    ).toEqual(["copy"]);
  });

  it("returns copy, edit and delete for a fully actionable own message", () => {
    expect(
      getMessageMenuItems({
        direction: "out",
        deleted: false,
        hasText: true,
        decryptFailed: false,
        canReply: false,
        canForward: false,
        canEdit: true,
        canDelete: true,
        canSelect: false,
        cleared: false,
      }),
    ).toEqual(["copy", "edit", "delete"]);
  });

  it("returns copy and delete when only delete is allowed", () => {
    expect(
      getMessageMenuItems({
        direction: "out",
        deleted: false,
        hasText: true,
        decryptFailed: false,
        canReply: false,
        canForward: false,
        canEdit: false,
        canDelete: true,
        canSelect: false,
        cleared: false,
      }),
    ).toEqual(["copy", "delete"]);
  });

  it("returns nothing for deleted or cleared messages", () => {
    expect(
      getMessageMenuItems({
        direction: "out",
        deleted: true,
        hasText: true,
        decryptFailed: false,
        canReply: true,
        canForward: true,
        canEdit: true,
        canDelete: true,
        canSelect: true,
        cleared: false,
      }),
    ).toEqual([]);
    expect(
      getMessageMenuItems({
        direction: "in",
        deleted: false,
        hasText: true,
        decryptFailed: false,
        canReply: false,
        canForward: false,
        canEdit: false,
        canDelete: false,
        canSelect: true,
        cleared: true,
      }),
    ).toEqual([]);
  });

  it("keeps edit and delete for own undecryptable messages but not copy", () => {
    expect(
      getMessageMenuItems({
        direction: "out",
        deleted: false,
        hasText: true,
        decryptFailed: true,
        canReply: true,
        canForward: true,
        canEdit: true,
        canDelete: true,
        canSelect: true,
        cleared: false,
      }),
    ).toEqual(["edit", "delete"]);
  });

  it("returns no items for an incoming undecryptable message", () => {
    expect(
      getMessageMenuItems({
        direction: "in",
        deleted: false,
        hasText: true,
        decryptFailed: true,
        canReply: true,
        canForward: true,
        canEdit: false,
        canDelete: false,
        canSelect: true,
        cleared: false,
      }),
    ).toEqual([]);
  });

  it("omits copy for a message with empty text", () => {
    expect(
      getMessageMenuItems({
        direction: "out",
        deleted: false,
        hasText: false,
        decryptFailed: false,
        canReply: false,
        canForward: false,
        canEdit: true,
        canDelete: true,
        canSelect: true,
        cleared: false,
      }),
    ).toEqual(["edit", "delete"]);
  });

  it("places reply first and forward right after it when allowed", () => {
    const input = {
      direction: "out" as const,
      deleted: false,
      hasText: true,
      decryptFailed: false,
      canReply: true,
      canForward: true,
      canEdit: true,
      canDelete: true,
      canSelect: false,
      cleared: false,
    };
    expect(getMessageMenuItems(input)).toEqual([
      "reply",
      "forward",
      "copy",
      "edit",
      "delete",
    ]);
    expect(
      getMessageMenuItems({ ...input, canReply: false, canForward: false }),
    ).toEqual(["copy", "edit", "delete"]);
    expect(getMessageMenuItems({ ...input, canForward: false })).toEqual([
      "reply",
      "copy",
      "edit",
      "delete",
    ]);
  });

  it("omits forward for deleted and undecryptable messages", () => {
    const base = {
      direction: "out" as const,
      deleted: false,
      hasText: true,
      decryptFailed: false,
      canReply: true,
      canForward: true,
      canEdit: true,
      canDelete: true,
      canSelect: false,
      cleared: false,
    };
    expect(getMessageMenuItems({ ...base, deleted: true })).toEqual([]);
    expect(getMessageMenuItems({ ...base, decryptFailed: true })).toEqual([
      "edit",
      "delete",
    ]);
  });

  it("adds select as the last item only when selecting is allowed", () => {
    const base = {
      direction: "out" as const,
      deleted: false,
      hasText: true,
      decryptFailed: false,
      canReply: true,
      canForward: true,
      canEdit: true,
      canDelete: true,
      cleared: false,
    };
    expect(getMessageMenuItems({ ...base, canSelect: true })).toEqual([
      "reply",
      "forward",
      "copy",
      "edit",
      "delete",
      "select",
    ]);
    expect(getMessageMenuItems({ ...base, canSelect: false })).toEqual([
      "reply",
      "forward",
      "copy",
      "edit",
      "delete",
    ]);
  });

  it("omits select for deleted, cleared, empty and undecryptable messages", () => {
    const base = {
      direction: "in" as const,
      deleted: false,
      hasText: true,
      decryptFailed: false,
      canReply: false,
      canForward: false,
      canEdit: false,
      canDelete: false,
      canSelect: true,
      cleared: false,
    };
    expect(getMessageMenuItems({ ...base, deleted: true })).toEqual([]);
    expect(getMessageMenuItems({ ...base, cleared: true })).toEqual([]);
    expect(getMessageMenuItems({ ...base, hasText: false })).toEqual([]);
    expect(getMessageMenuItems({ ...base, decryptFailed: true })).toEqual([]);
  });
});

describe("computeMenuPosition", () => {
  it("places the menu below the bubble when it fits", () => {
    expect(
      computeMenuPosition({
        bubbleRect: { top: 100, bottom: 140, left: 40, right: 160 },
        viewportWidth: 360,
        viewportHeight: 640,
        menuWidth: 280,
        menuHeight: 132,
      }),
    ).toEqual({ left: 40, top: 148, width: 280 });
  });

  it("places the menu above when it does not fit below", () => {
    expect(
      computeMenuPosition({
        bubbleRect: { top: 500, bottom: 540, left: 40, right: 160 },
        viewportWidth: 360,
        viewportHeight: 640,
        menuWidth: 280,
        menuHeight: 132,
      }),
    ).toEqual({ left: 40, top: 360, width: 280 });
  });

  it("clamps the menu to viewport boundaries", () => {
    expect(
      computeMenuPosition({
        bubbleRect: { top: 300, bottom: 620, left: 0, right: 360 },
        viewportWidth: 360,
        viewportHeight: 640,
        menuWidth: 280,
        menuHeight: 600,
      }).top,
    ).toBeGreaterThanOrEqual(8);
  });

  it("uses the narrow-screen width with 16px side margin", () => {
    expect(
      computeMenuPosition({
        bubbleRect: { top: 100, bottom: 140, left: 0, right: 100 },
        viewportWidth: 300,
        viewportHeight: 640,
        menuWidth: 280,
        menuHeight: 132,
      }).width,
    ).toBe(268);
  });
});

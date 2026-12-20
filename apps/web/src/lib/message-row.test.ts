import { describe, expect, it } from "vitest";
import {
  messageRowBlocksContextMenu,
  messageRowClickAction,
  messageRowPointerDownPlan,
  messageRowTargetsEmptyArea,
} from "./message-row.js";

describe("messageRowTargetsEmptyArea", () => {
  it("accepts only events targeting the row itself", () => {
    const row = new EventTarget();
    const bubble = new EventTarget();
    expect(messageRowTargetsEmptyArea(row, row)).toBe(true);
    expect(messageRowTargetsEmptyArea(bubble, row)).toBe(false);
    expect(messageRowTargetsEmptyArea(null, row)).toBe(false);
  });
});

describe("messageRowPointerDownPlan", () => {
  it("ignores non-selectable rows and events from the bubble", () => {
    expect(
      messageRowPointerDownPlan({
        emptyArea: false,
        selectable: true,
        selectionMode: false,
      }),
    ).toEqual({
      trackPointer: false,
      consumeSuppressedClick: false,
      startLongPress: false,
    });
    expect(
      messageRowPointerDownPlan({
        emptyArea: true,
        selectable: false,
        selectionMode: false,
      }),
    ).toEqual({
      trackPointer: false,
      consumeSuppressedClick: false,
      startLongPress: false,
    });
  });

  it("starts a long press in the empty row area outside selection mode", () => {
    expect(
      messageRowPointerDownPlan({
        emptyArea: true,
        selectable: true,
        selectionMode: false,
      }),
    ).toEqual({
      trackPointer: true,
      consumeSuppressedClick: false,
      startLongPress: true,
    });
  });

  it("consumes the suppressed click instead of long pressing in selection mode", () => {
    expect(
      messageRowPointerDownPlan({
        emptyArea: true,
        selectable: true,
        selectionMode: true,
      }),
    ).toEqual({
      trackPointer: true,
      consumeSuppressedClick: true,
      startLongPress: false,
    });
  });
});

describe("messageRowClickAction", () => {
  it("opens the menu only for touch and pen outside selection mode", () => {
    expect(
      messageRowClickAction({
        selectionMode: false,
        pointerType: "touch",
        suppressedClick: false,
      }),
    ).toBe("menu");
    expect(
      messageRowClickAction({
        selectionMode: false,
        pointerType: "pen",
        suppressedClick: false,
      }),
    ).toBe("menu");
    expect(
      messageRowClickAction({
        selectionMode: false,
        pointerType: "mouse",
        suppressedClick: false,
      }),
    ).toBe("ignore");
    expect(
      messageRowClickAction({
        selectionMode: false,
        pointerType: undefined,
        suppressedClick: false,
      }),
    ).toBe("ignore");
  });

  it("toggles selection for any pointer in selection mode", () => {
    expect(
      messageRowClickAction({
        selectionMode: true,
        pointerType: "touch",
        suppressedClick: false,
      }),
    ).toBe("toggle");
    expect(
      messageRowClickAction({
        selectionMode: true,
        pointerType: "mouse",
        suppressedClick: false,
      }),
    ).toBe("toggle");
  });

  it("suppresses the click that follows a long press", () => {
    expect(
      messageRowClickAction({
        selectionMode: true,
        pointerType: "touch",
        suppressedClick: true,
      }),
    ).toBe("suppress");
  });
});

describe("messageRowBlocksContextMenu", () => {
  it("blocks the native menu for touch and pen outside selection mode", () => {
    expect(
      messageRowBlocksContextMenu({
        selectionMode: false,
        pointerType: "touch",
      }),
    ).toBe(true);
    expect(
      messageRowBlocksContextMenu({
        selectionMode: false,
        pointerType: "pen",
      }),
    ).toBe(true);
    expect(
      messageRowBlocksContextMenu({
        selectionMode: false,
        pointerType: "mouse",
      }),
    ).toBe(false);
    expect(
      messageRowBlocksContextMenu({
        selectionMode: true,
        pointerType: "touch",
      }),
    ).toBe(false);
  });
});

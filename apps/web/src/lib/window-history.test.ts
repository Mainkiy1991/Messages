import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  useRef: (value: unknown) => ({ current: value }),
}));

import { popstateDecision, useHistoryWindow } from "./window-history.js";

let historyState: unknown;
let calls: string[];

function installWindow() {
  historyState = null;
  calls = [];
  vi.stubGlobal("window", {
    location: { href: "https://messages.test/" },
    history: {
      get state() {
        return historyState;
      },
      pushState(state: unknown) {
        calls.push("pushState");
        historyState = state;
      },
      replaceState(state: unknown) {
        calls.push("replaceState");
        historyState = state;
      },
      back() {
        calls.push("back");
      },
      forward() {
        calls.push("forward");
      },
    },
  });
}

function makeWindow(
  stepBack = () => false,
  onClosed = vi.fn(),
  key: "profile" | "forward" | "selection" | "composerBar" = "profile",
) {
  return {
    window: useHistoryWindow({ key, stepBack, onClosed }),
    onClosed,
  };
}

beforeEach(() => {
  installWindow();
});

describe("popstateDecision", () => {
  it.each([
    {
      name: "ignores the matching restored window entry",
      input: { restoring: true, stateHasKey: true, closing: false },
      expected: "ignore",
    },
    {
      name: "does not ignore a restored entry without the window key",
      input: { restoring: true, stateHasKey: false, closing: false },
      expected: "try-step",
    },
    {
      name: "closes when the window is closing",
      input: { restoring: false, stateHasKey: false, closing: true },
      expected: "close",
    },
    {
      name: "tries an internal step for a regular Back event",
      input: { restoring: false, stateHasKey: false, closing: false },
      expected: "try-step",
    },
  ] as const)("$name", ({ input, expected }) => {
    expect(popstateDecision(input)).toBe(expected);
  });
});

describe("useHistoryWindow", () => {
  it("pushes one keyed entry and ignores repeated open calls", () => {
    const { window } = makeWindow();
    window.open();
    window.open();
    expect(calls).toEqual(["pushState"]);
    expect(historyState).toEqual({ profile: true });
    expect(window.isOpen()).toBe(true);
  });

  it("restores an internal step and ignores the matching forward popstate", () => {
    const stepBack = vi.fn(() => true);
    const { window, onClosed } = makeWindow(stepBack);
    window.open();
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(calls).toEqual(["pushState", "forward"]);
    expect(window.isOpen()).toBe(true);
    expect(onClosed).not.toHaveBeenCalled();
    expect(
      window.handlePopState({ state: { profile: true } } as PopStateEvent),
    ).toBe(true);
    expect(stepBack).toHaveBeenCalledTimes(1);
    expect(window.isOpen()).toBe(true);
  });

  it("closes once when there is no internal step", () => {
    const { window, onClosed } = makeWindow();
    window.open();
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["pushState"]);
    expect(window.isOpen()).toBe(false);
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(false);
  });

  it("backs out of its history entry and closes on the following popstate", () => {
    const stepBack = vi.fn(() => true);
    const { window, onClosed } = makeWindow(stepBack);
    window.open();
    window.close();
    expect(calls).toEqual(["pushState", "back"]);
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(stepBack).not.toHaveBeenCalled();
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(window.isOpen()).toBe(false);
  });

  it("ignores repeated close calls while a back step is pending", () => {
    const { window, onClosed } = makeWindow();
    window.open();
    window.close();
    window.close();
    expect(calls).toEqual(["pushState", "back"]);
    expect(onClosed).not.toHaveBeenCalled();
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(window.isOpen()).toBe(false);
  });

  it("closes without history.back after its entry is replaced", () => {
    const { window, onClosed } = makeWindow();
    window.open();
    window.entryReplacedByChat();
    window.close();
    expect(calls).toEqual(["pushState"]);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(window.isOpen()).toBe(false);
  });

  it("closes the forward window on popstate without an internal step", () => {
    const stepBack = vi.fn(() => false);
    const { window, onClosed } = makeWindow(stepBack, vi.fn(), "forward");
    window.open();
    expect(calls).toEqual(["pushState"]);
    expect(historyState).toEqual({ forward: true });
    expect(window.isOpen()).toBe(true);
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(stepBack).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["pushState"]);
    expect(window.isOpen()).toBe(false);
  });

  it("closes the composer bar window on popstate without an internal step", () => {
    const stepBack = vi.fn(() => false);
    const { window, onClosed } = makeWindow(stepBack, vi.fn(), "composerBar");
    window.open();
    expect(calls).toEqual(["pushState"]);
    expect(historyState).toEqual({ composerBar: true });
    expect(window.isOpen()).toBe(true);
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(stepBack).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["pushState"]);
    expect(window.isOpen()).toBe(false);
  });

  it("closes the selection window on popstate without an internal step", () => {
    const stepBack = vi.fn(() => false);
    const { window, onClosed } = makeWindow(stepBack, vi.fn(), "selection");
    window.open();
    expect(calls).toEqual(["pushState"]);
    expect(historyState).toEqual({ selection: true });
    expect(window.isOpen()).toBe(true);
    expect(window.handlePopState({ state: null } as PopStateEvent)).toBe(true);
    expect(stepBack).toHaveBeenCalledTimes(1);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["pushState"]);
    expect(window.isOpen()).toBe(false);
  });

  it("closes a selection window whose entry was replaced without history.back", () => {
    const { window, onClosed } = makeWindow(
      vi.fn(() => false),
      vi.fn(),
      "selection",
    );
    window.open();
    window.entryReplacedByChat();
    window.close();
    expect(calls).toEqual(["pushState"]);
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(window.isOpen()).toBe(false);
  });

  it("resets without calling onClosed", () => {
    const { window, onClosed } = makeWindow();
    window.open();
    window.reset();
    expect(window.isOpen()).toBe(false);
    expect(onClosed).not.toHaveBeenCalled();
  });
});

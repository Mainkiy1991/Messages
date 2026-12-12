import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeFloatingDay,
  createFloatingDayHideTimer,
  shouldShowFloatingDay,
} from "./floating-day.js";

describe("computeFloatingDay", () => {
  it("returns null when no separator is above the line", () => {
    expect(computeFloatingDay([{ top: 100, label: "Today" }], 100, 20)).toBe(
      null,
    );
  });

  it("returns null when a separator is exactly on the line", () => {
    expect(computeFloatingDay([{ top: 100, label: "Today" }], 100, 20)).toBe(
      null,
    );
  });

  it("uses a separator one pixel above the line", () => {
    expect(computeFloatingDay([{ top: 99, label: "Today" }], 100, 20)).toEqual({
      index: 0,
      label: "Today",
      offset: 0,
    });
  });

  it("uses the last separator above the line", () => {
    expect(
      computeFloatingDay(
        [
          { top: 80, label: "Yesterday" },
          { top: 99, label: "Today" },
        ],
        100,
        20,
      ),
    ).toEqual({ index: 1, label: "Today", offset: 0 });
  });

  it("does not offset for a distant next separator", () => {
    expect(
      computeFloatingDay(
        [
          { top: 80, label: "Yesterday" },
          { top: 200, label: "Today" },
        ],
        100,
        20,
        4,
      ),
    ).toEqual({ index: 0, label: "Yesterday", offset: 0 });
  });

  it("offsets a close next separator upward", () => {
    expect(
      computeFloatingDay(
        [
          { top: 80, label: "Yesterday" },
          { top: 120, label: "Today" },
        ],
        100,
        20,
        4,
      ),
    ).toEqual({ index: 0, label: "Yesterday", offset: -4 });
  });

  it("uses zero offset when there is no next separator", () => {
    expect(computeFloatingDay([{ top: 80, label: "Today" }], 100, 20)).toEqual({
      index: 0,
      label: "Today",
      offset: 0,
    });
  });
});

describe("shouldShowFloatingDay", () => {
  it("shows only when the list moves upward", () => {
    expect(shouldShowFloatingDay(100, 50)).toBe(true);
    expect(shouldShowFloatingDay(50, 100)).toBe(false);
    expect(shouldShowFloatingDay(50, 50)).toBe(false);
  });
});

describe("createFloatingDayHideTimer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides after one second of inactivity", () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    const timer = createFloatingDayHideTimer(onHide);

    timer.schedule();
    vi.advanceTimersByTime(999);
    expect(onHide).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onHide).toHaveBeenCalledOnce();
  });

  it("restarts the timeout and clears it on disposal", () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    const timer = createFloatingDayHideTimer(onHide);

    timer.schedule();
    vi.advanceTimersByTime(500);
    timer.schedule();
    vi.advanceTimersByTime(999);
    expect(onHide).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onHide).toHaveBeenCalledOnce();

    timer.schedule();
    timer.dispose();
    vi.advanceTimersByTime(1000);
    expect(onHide).toHaveBeenCalledOnce();
  });

  it("cancels the scheduled hide", () => {
    vi.useFakeTimers();
    const onHide = vi.fn();
    const timer = createFloatingDayHideTimer(onHide);

    timer.schedule();
    timer.cancel();
    vi.advanceTimersByTime(1000);

    expect(onHide).not.toHaveBeenCalled();
  });
});

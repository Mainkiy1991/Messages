import { afterEach, describe, expect, it, vi } from "vitest";
import { createFloatingDayHideTimer } from "./floating-day.js";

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
});

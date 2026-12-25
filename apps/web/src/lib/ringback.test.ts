import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRingback } from "./ringback.js";

function fakeOscillator() {
  return {
    type: "square" as OscillatorType,
    frequency: { value: 0 },
    connect: vi.fn(),
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

function fakeGain() {
  const gain = {
    value: 0,
    setValueAtTime: vi.fn((value: number) => {
      gain.value = value;
      return undefined;
    }),
    linearRampToValueAtTime: vi.fn((value: number) => {
      gain.value = value;
      return undefined;
    }),
  };
  return { gain, connect: vi.fn(), disconnect: vi.fn() };
}

function harness(options: { resume?: () => Promise<unknown> } = {}) {
  const oscillators: ReturnType<typeof fakeOscillator>[] = [];
  const gains: ReturnType<typeof fakeGain>[] = [];
  const resume = vi.fn(options.resume ?? (async () => undefined));
  const context = {
    currentTime: 0,
    state: "suspended",
    destination: { name: "destination" },
    createOscillator() {
      const oscillator = fakeOscillator();
      oscillators.push(oscillator);
      return oscillator;
    },
    createGain() {
      const gain = fakeGain();
      gains.push(gain);
      return gain;
    },
    resume,
  };
  const createContext = vi.fn(() => context);
  return {
    ringback: createRingback({ createContext }),
    createContext,
    resume,
    oscillators,
    gains,
  };
}

describe("call ringback tone", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("plays a 425 Hz tone immediately and repeats after five seconds", () => {
    const h = harness();
    h.ringback.setActive(true);
    expect(h.oscillators).toHaveLength(1);
    const first = h.oscillators[0];
    expect(first.type).toBe("sine");
    expect(first.frequency.value).toBe(425);
    expect(first.start).toHaveBeenCalledWith(0);
    expect(first.stop).toHaveBeenCalledWith(1);
    const gain = h.gains[0].gain;
    expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.1, 0.02);
    expect(gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, 1);

    vi.advanceTimersByTime(4999);
    expect(h.oscillators).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(h.oscillators).toHaveLength(2);
    expect(h.oscillators[1].frequency.value).toBe(425);
  });

  it("stops the current tone and schedules nothing after deactivation", () => {
    const h = harness();
    h.ringback.setActive(true);
    const first = h.oscillators[0];
    first.stop.mockClear();
    h.ringback.setActive(false);
    expect(first.stop).toHaveBeenCalledOnce();
    expect(first.stop).toHaveBeenCalledWith();
    expect(first.disconnect).toHaveBeenCalled();
    vi.advanceTimersByTime(20000);
    expect(h.oscillators).toHaveLength(1);
  });

  it("does not double the tones when activated twice", () => {
    const h = harness();
    h.ringback.setActive(true);
    h.ringback.setActive(true);
    expect(h.oscillators).toHaveLength(1);
    vi.advanceTimersByTime(5000);
    expect(h.oscillators).toHaveLength(2);
    h.ringback.setActive(false);
    h.ringback.setActive(true);
    expect(h.oscillators).toHaveLength(3);
  });

  it("stays silent without an AudioContext or when the constructor throws", () => {
    const missing = createRingback({ createContext: () => undefined });
    const broken = createRingback({
      createContext: () => {
        throw new Error("no audio");
      },
    });
    expect(() => {
      missing.prime();
      missing.setActive(true);
      vi.advanceTimersByTime(20000);
      missing.setActive(false);
      broken.prime();
      broken.setActive(true);
      vi.advanceTimersByTime(20000);
      broken.setActive(false);
    }).not.toThrow();
  });

  it("resumes the AudioContext on prime without creating a second one", () => {
    const h = harness();
    h.ringback.prime();
    h.ringback.prime();
    expect(h.resume).toHaveBeenCalledTimes(2);
    expect(h.createContext).toHaveBeenCalledOnce();
  });

  it("stops the tones when the AudioContext rejects resume", async () => {
    const h = harness({
      resume: () => Promise.reject(new Error("denied")),
    });
    expect(() => h.ringback.prime()).not.toThrow();
    expect(() => h.ringback.setActive(true)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(20000);
    expect(h.oscillators).toHaveLength(1);
    expect(h.oscillators[0].stop).toHaveBeenCalledWith();
  });
});

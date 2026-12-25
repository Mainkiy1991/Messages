export type RingbackOscillatorNode = {
  type: OscillatorType;
  frequency: { value: number };
  connect(node: unknown): void;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
};

export type RingbackGainNode = {
  gain: {
    value: number;
    setValueAtTime(value: number, time: number): unknown;
    linearRampToValueAtTime(value: number, time: number): unknown;
  };
  connect(node: unknown): void;
  disconnect(): void;
};

export type RingbackAudioContext = {
  currentTime: number;
  state?: string;
  destination: unknown;
  createOscillator(): RingbackOscillatorNode;
  createGain(): RingbackGainNode;
  resume?(): Promise<unknown>;
};

export type Ringback = {
  prime(): void;
  setActive(active: boolean): void;
};

export const RINGBACK_FREQUENCY_HZ = 425;
export const RINGBACK_LEVEL = 0.1;
export const RINGBACK_TONE_MS = 1000;
export const RINGBACK_PAUSE_MS = 4000;
export const RINGBACK_RAMP_MS = 20;
const RINGBACK_PERIOD_MS = RINGBACK_TONE_MS + RINGBACK_PAUSE_MS;

type AudioContextConstructor = new () => RingbackAudioContext;

function defaultCreateContext(): RingbackAudioContext | undefined {
  const scope = globalThis as unknown as {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
  return Constructor ? new Constructor() : undefined;
}

export function createRingback(
  deps: {
    createContext?: () => RingbackAudioContext | undefined;
  } = {},
): Ringback {
  const createContext = deps.createContext ?? defaultCreateContext;
  let context: RingbackAudioContext | null = null;
  let active = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let tone: { stop(): void } | null = null;

  const getContext = (): RingbackAudioContext | null => {
    if (context) return context;
    try {
      context = createContext() ?? null;
    } catch {
      context = null;
    }
    return context;
  };

  const clearTimer = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const stopTone = () => {
    const current = tone;
    tone = null;
    if (!current) return;
    try {
      current.stop();
    } catch {
      // Stopping a finished oscillator must not break call state updates.
    }
  };

  const halt = () => {
    clearTimer();
    stopTone();
  };

  const playTone = () => {
    const ctx = getContext();
    if (!ctx) return;
    try {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime;
      const ramp = RINGBACK_RAMP_MS / 1000;
      const end = start + RINGBACK_TONE_MS / 1000;
      oscillator.type = "sine";
      oscillator.frequency.value = RINGBACK_FREQUENCY_HZ;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(RINGBACK_LEVEL, start + ramp);
      gain.gain.setValueAtTime(RINGBACK_LEVEL, end - ramp);
      gain.gain.linearRampToValueAtTime(0, end);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(end);
      tone = {
        stop() {
          oscillator.stop();
          oscillator.disconnect();
          gain.disconnect();
        },
      };
    } catch {
      tone = null;
    }
  };

  const resume = (ctx: RingbackAudioContext) => {
    let result: Promise<unknown> | undefined;
    try {
      result = ctx.resume?.();
    } catch {
      return;
    }
    if (!result || typeof result.then !== "function") return;
    void Promise.resolve(result).then(undefined, () => {
      if (active && ctx.state !== "running") {
        active = false;
        halt();
      }
    });
  };

  const beat = () => {
    if (!active) return;
    playTone();
    timer = setTimeout(beat, RINGBACK_PERIOD_MS);
  };

  return {
    prime() {
      try {
        const ctx = getContext();
        if (ctx) resume(ctx);
      } catch {
        // The ringback tone is optional; the call must start regardless.
      }
    },
    setActive(next) {
      try {
        if (next === active) return;
        active = next;
        if (!next) {
          halt();
          return;
        }
        const ctx = getContext();
        if (!ctx) return;
        resume(ctx);
        beat();
      } catch {
        halt();
      }
    },
  };
}

export const ringback = createRingback();

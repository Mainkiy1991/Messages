import { describe, expect, it, vi } from "vitest";
import process from "node:process";
import { registerServiceWorker } from "./service-worker.js";

function dependencies(isProduction = true) {
  const register = vi.fn(() => Promise.resolve());
  const onLoad = vi.fn((callback: () => void) => callback());
  return {
    deps: {
      isProduction,
      serviceWorker: { register },
      onLoad,
    },
    register,
    onLoad,
  };
}

describe("registerServiceWorker", () => {
  it("does nothing outside production", () => {
    const { deps, register, onLoad } = dependencies(false);
    registerServiceWorker(deps);
    expect(register).not.toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
  });

  it("does nothing when service workers are unavailable", () => {
    const onLoad = vi.fn();
    expect(() =>
      registerServiceWorker({
        isProduction: true,
        serviceWorker: undefined,
        onLoad,
      }),
    ).not.toThrow();
    expect(onLoad).not.toHaveBeenCalled();
  });

  it("registers the root service worker after load", () => {
    const { deps, register } = dependencies();
    registerServiceWorker(deps);
    expect(register).toHaveBeenCalledOnce();
    expect(register).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  });

  it("waits for the onLoad callback before registering", () => {
    const { deps, register, onLoad } = dependencies();
    let callback: (() => void) | undefined;
    onLoad.mockImplementation((next) => {
      callback = next;
    });
    registerServiceWorker(deps);
    expect(onLoad).toHaveBeenCalledOnce();
    expect(register).not.toHaveBeenCalled();
    callback?.();
    expect(register).toHaveBeenCalledOnce();
  });

  it("handles a rejected registration promise", async () => {
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on("unhandledRejection", onUnhandledRejection);
    try {
      expect(() =>
        registerServiceWorker({
          isProduction: true,
          serviceWorker: {
            register: () => Promise.reject(new Error("registration failed")),
          },
          onLoad: (callback) => callback(),
        }),
      ).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });
});

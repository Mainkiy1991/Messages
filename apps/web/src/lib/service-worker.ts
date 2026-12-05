type ServiceWorkerDependencies = {
  isProduction: boolean;
  serviceWorker:
    | {
        register(
          url: string,
          options: { scope: string; updateViaCache: "none" },
        ): Promise<unknown>;
      }
    | undefined;
  onLoad(callback: () => void): void;
};

export function registerServiceWorker(
  deps: ServiceWorkerDependencies = {
    isProduction: import.meta.env.PROD,
    serviceWorker:
      typeof navigator === "undefined" ? undefined : navigator.serviceWorker,
    onLoad: (callback) => {
      if (document.readyState === "complete") callback();
      else window.addEventListener("load", callback, { once: true });
    },
  },
): void {
  if (!deps.isProduction || !deps.serviceWorker) return;

  deps.onLoad(() => {
    deps.serviceWorker
      ?.register("/sw.js", {
        scope: "/",
        updateViaCache: "none",
      })
      .catch(() => {});
  });
}

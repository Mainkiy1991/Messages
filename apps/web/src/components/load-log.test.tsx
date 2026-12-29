import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { strings } from "../i18n.js";
import { LoadLog } from "./load-log.js";

const storage = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    clear: () => storage.clear(),
  },
});

afterEach(() => localStorage.clear());

describe("load log component", () => {
  it("renders nothing when there are no entries", () => {
    expect(renderToStaticMarkup(<LoadLog t={strings.ru} />)).toBe("");
  });

  it("shows only the five newest entries", () => {
    localStorage.setItem(
      "messages.loadFailures",
      JSON.stringify(
        Array.from({ length: 7 }, (_, index) => ({
          at: index + 1,
          what: "contacts",
          kind: "other",
          durationMs: (index + 1) * 1000,
          online: true,
          visible: true,
          ws: "offline",
        })),
      ),
    );
    const html = renderToStaticMarkup(<LoadLog t={strings.ru} />);
    expect(html).toContain("· 7.0 с");
    expect(html).toContain("· 3.0 с");
    expect(html).not.toContain("· 2.0 с");
    expect(html).not.toContain("· 1.0 с");
  });
});

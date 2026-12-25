import { describe, expect, it } from "vitest";
import mainSource from "./main.tsx?raw";

function before(source: string, start: string, end: string) {
  const from = source.indexOf(start);
  if (from < 0) throw new Error("Missing source marker: " + start);
  const to = source.indexOf(end, from + start.length);
  return source.slice(from, to < 0 ? source.length : to);
}

describe("main ringback wiring", () => {
  it("primes the ringback tone synchronously before the first await", () => {
    const body = before(
      mainSource,
      "async function startCallTo(",
      "\n  async function ",
    );
    const prime = body.indexOf("ringback.prime()");
    expect(prime).toBeGreaterThanOrEqual(0);
    expect(prime).toBeLessThan(body.indexOf("await"));
  });
});

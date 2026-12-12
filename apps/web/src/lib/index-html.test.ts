import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("web document translation settings", () => {
  it("disables automatic page translation", async () => {
    const html = await readFile(
      new URL("../../index.html", import.meta.url),
      "utf8",
    );

    expect(html).toMatch(/<html\b[^>]*\btranslate="no"/u);
    expect(html).toMatch(
      /<meta\b(?=[^>]*\bname="google")(?=[^>]*\bcontent="notranslate")[^>]*\/?>/u,
    );
  });

  it("resizes the content when the on-screen keyboard opens", async () => {
    const html = await readFile(
      new URL("../../index.html", import.meta.url),
      "utf8",
    );

    expect(html).toMatch(
      /<meta\b(?=[^>]*\bname="viewport")(?=[^>]*\bcontent="[^"]*\binteractive-widget=resizes-content\b)[^>]*\/?>/u,
    );
  });
});

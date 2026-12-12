import { describe, expect, it } from "vitest";
import { splitTextWithLinks } from "./linkify.js";

describe("splitTextWithLinks", () => {
  it("keeps text without links intact", () => {
    expect(splitTextWithLinks("Hello, world!\n🙂")).toEqual([
      { type: "text", value: "Hello, world!\n🙂" },
    ]);
  });

  it("links a URL in the middle of text", () => {
    expect(splitTextWithLinks("See https://example.com/path today")).toEqual([
      { type: "text", value: "See " },
      {
        type: "link",
        value: "https://example.com/path",
        href: "https://example.com/path",
      },
      { type: "text", value: " today" },
    ]);
  });

  it("links two URLs in one message", () => {
    expect(splitTextWithLinks("https://a.org and http://b.org")).toEqual([
      { type: "link", value: "https://a.org", href: "https://a.org" },
      { type: "text", value: " and " },
      { type: "link", value: "http://b.org", href: "http://b.org" },
    ]);
  });

  it("leaves trailing punctuation outside the link", () => {
    expect(splitTextWithLinks("https://a.org.,;:!?\"'»")).toEqual([
      { type: "link", value: "https://a.org", href: "https://a.org" },
      { type: "text", value: ".,;:!?\"'»" },
    ]);
  });

  it("excludes unmatched closing brackets and keeps balanced URL parentheses", () => {
    expect(
      splitTextWithLinks(
        "(см. https://a.org/x) [https://b.org/x] https://ru.wikipedia.org/wiki/Тест_(значения)",
      ),
    ).toEqual([
      { type: "text", value: "(см. " },
      { type: "link", value: "https://a.org/x", href: "https://a.org/x" },
      { type: "text", value: ") [" },
      { type: "link", value: "https://b.org/x", href: "https://b.org/x" },
      { type: "text", value: "] " },
      {
        type: "link",
        value: "https://ru.wikipedia.org/wiki/Тест_(значения)",
        href: "https://ru.wikipedia.org/wiki/Тест_(значения)",
      },
    ]);
  });

  it("adds HTTPS to www links without changing their displayed value", () => {
    expect(splitTextWithLinks("www.example.com")).toEqual([
      {
        type: "link",
        value: "www.example.com",
        href: "https://www.example.com",
      },
    ]);
  });

  it("does not link unsupported or invalid URLs", () => {
    const text = "javascript:alert(1) ftp://x.org http:// mailto:a@b.c";
    expect(splitTextWithLinks(text)).toEqual([{ type: "text", value: text }]);
  });

  it("keeps query strings and fragments", () => {
    expect(splitTextWithLinks("https://example.com/path?q=one#part")).toEqual([
      {
        type: "link",
        value: "https://example.com/path?q=one#part",
        href: "https://example.com/path?q=one#part",
      },
    ]);
  });

  it("supports case-insensitive schemes and Cyrillic next to links", () => {
    expect(splitTextWithLinks("Тест HTTPS://example.org/путь готово")).toEqual([
      { type: "text", value: "Тест " },
      {
        type: "link",
        value: "HTTPS://example.org/путь",
        href: "HTTPS://example.org/путь",
      },
      { type: "text", value: " готово" },
    ]);
  });

  it("preserves the original text when all values are joined", () => {
    const examples = [
      "",
      "plain text\nwith 🙂",
      "Начало https://example.com/test. конец",
      "(см. https://a.org/x) www.example.org",
      "https://ru.wikipedia.org/wiki/Тест_(значения)",
    ];

    for (const text of examples) {
      expect(
        splitTextWithLinks(text)
          .map((part) => part.value)
          .join(""),
      ).toBe(text);
    }
  });

  it("processes a 100,000-character link candidate in under 100ms", () => {
    const text = `${"http://".repeat(14_285)}http:`;
    expect(text).toHaveLength(100_000);
    const startedAt = performance.now();
    splitTextWithLinks(text);
    expect(performance.now() - startedAt).toBeLessThan(100);
  });
});

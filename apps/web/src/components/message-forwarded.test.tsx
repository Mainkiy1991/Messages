import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings } from "../i18n.js";
import { ForwardedMark } from "./message-forwarded.js";

function render(
  message: { forwarded?: boolean; deleted?: boolean; replyTo?: undefined },
  label = "Переслано",
) {
  return renderToStaticMarkup(
    <ForwardedMark message={message} label={label} />,
  );
}

describe("ForwardedMark", () => {
  it("shows the caption for a forwarded message", () => {
    const html = render({ forwarded: true, deleted: false });
    expect(html).toContain('data-testid="message-forwarded"');
    expect(html).toContain("Переслано");
    expect(html).not.toContain("<button");
  });

  it("stays hidden for deleted messages and ordinary messages", () => {
    expect(render({ forwarded: true, deleted: true })).toBe("");
    expect(render({ deleted: false })).toBe("");
    expect(render({ forwarded: false, deleted: false })).toBe("");
  });

  it("uses the translated caption in every language", () => {
    expect(strings.ru.forwarded).toBe("Переслано");
    expect(strings.en.forwarded).toBe("Forwarded");
    expect(strings.uk.forwarded).toBe("Переслано");
    for (const language of ["ru", "en", "uk"] as const)
      expect(
        render({ forwarded: true }, strings[language].forwarded),
      ).toContain(strings[language].forwarded);
  });
});

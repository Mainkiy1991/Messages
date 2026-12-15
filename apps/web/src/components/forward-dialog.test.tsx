import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ForwardDialog } from "./forward-dialog.js";

describe("ForwardDialog", () => {
  it("renders a modal chat list with a close button and no autofocus", () => {
    const html = renderToStaticMarkup(
      <ForwardDialog
        title="Переслать в…"
        closeLabel="Закрыть"
        targets={[
          { peerId: "self-id", label: "Избранное" },
          { peerId: "peer-id", label: "Bob" },
        ]}
        onPick={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Переслать в…"');
    expect(html).toContain("Переслать в…");
    expect(html).toContain('aria-label="Закрыть"');
    expect(html).toContain("Избранное");
    expect(html).toContain("Bob");
    expect(html.match(/data-testid="forward-target"/gu)?.length).toBe(2);
    expect(html.toLowerCase()).not.toContain("autofocus");
  });
});

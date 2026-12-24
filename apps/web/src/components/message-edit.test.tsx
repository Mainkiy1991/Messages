import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EditBanner, EditedMark } from "./message-edit.js";

describe("message edit banner", () => {
  it("shows the editing label and the cancel button", () => {
    const html = renderToStaticMarkup(
      <EditBanner
        label="Правка сообщения"
        cancelLabel="Отмена"
        onCancel={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="edit-banner"');
    expect(html).toContain("Правка сообщения");
    expect(html).toContain('data-testid="cancel-edit"');
    expect(html).toContain(">Отмена</button>");
  });
});

describe("edited mark", () => {
  it("renders the muted note as its own line under the status", () => {
    const html = renderToStaticMarkup(<EditedMark label="изменено" />);
    expect(html).toContain('class="edited-mark"');
    expect(html).toContain('data-testid="edited-mark"');
    expect(html).toContain("изменено</span>");
    expect(html).not.toContain("·");
  });
});

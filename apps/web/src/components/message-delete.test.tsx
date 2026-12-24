import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeleteConfirmBar, DeletedMessageText } from "./message-delete.js";

describe("delete confirmation bar", () => {
  it("shows the confirmation text and both buttons", () => {
    const html = renderToStaticMarkup(
      <DeleteConfirmBar
        text="Удалить это сообщение?"
        sendLabel="Удалить"
        cancelLabel="Отмена"
        onSend={() => undefined}
        onCancel={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="delete-confirm"');
    expect(html).toContain('class="edit-banner delete-confirm"');
    expect(html).toContain("Удалить это сообщение?");
    expect(html).toContain('data-testid="confirm-delete-message"');
    expect(html).toContain(">Удалить</button>");
    expect(html).toContain('data-testid="cancel-delete-message"');
    expect(html).toContain(">Отмена</button>");
  });
});

describe("deleted message stub", () => {
  it("renders the muted stub instead of the text", () => {
    const html = renderToStaticMarkup(
      <DeletedMessageText label="Вы удалили сообщение" />,
    );
    expect(html).toContain('class="message-deleted"');
    expect(html).toContain('data-testid="message-deleted"');
    expect(html).toContain("Вы удалили сообщение</span>");
    /* The stub is the note alone: no text of the erased message is rendered. */
    expect(html.replace(/<[^>]+>/gu, "")).toBe("Вы удалили сообщение");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageMenu } from "./message-menu.js";

describe("MessageMenu", () => {
  it("renders a menu with accessible menuitem buttons", () => {
    const html = renderToStaticMarkup(
      <MessageMenu
        position={{ left: 40, top: 100, width: 280 }}
        items={["reply", "forward", "copy", "edit", "delete", "select"]}
        labels={{
          reply: "Ответить",
          forward: "Переслать",
          copy: "Копировать",
          edit: "Изменить",
          delete: "Удалить",
          select: "Выбрать",
        }}
        onAction={() => undefined}
        onBackdrop={() => undefined}
      />,
    );
    expect(html).toContain('role="menu"');
    expect(html.match(/role="menuitem"/gu)?.length).toBe(6);
    expect(html).toContain('data-testid="message-menu-select"');
    expect(html).toContain("Выбрать");
    expect(html).toContain("Ответить");
    expect(html).toContain("Переслать");
    expect(html).toContain("Копировать");
    expect(html).toContain("Изменить");
    expect(html).toContain("Удалить");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatSearchBar } from "./chat-search-bar.js";

describe("ChatSearchBar", () => {
  it("renders count, progress and disabled edge controls", () => {
    const html = renderToStaticMarkup(
      <ChatSearchBar
        value="word"
        onChange={() => undefined}
        onEnter={() => undefined}
        count="1 из 7"
        status="Ищем…"
        canEarlier={false}
        canLater={true}
        onEarlier={() => undefined}
        onLater={() => undefined}
        onClose={() => undefined}
        labels={{
          query: "Слово для поиска",
          earlier: "Раньше",
          later: "Позже",
          close: "Закрыть поиск",
        }}
      />,
    );
    expect(html).toContain("1 из 7");
    expect(html).toContain("Ищем…");
    expect(html).toContain('aria-label="Раньше" title="Раньше" disabled=""');
    expect(html).toContain('data-testid="chat-search-bar"');
  });

  it("renders a complete status line without putting it in the counter", () => {
    const status = "Не удалось загрузить старые сообщения";
    const html = renderToStaticMarkup(
      <ChatSearchBar
        value="x"
        onChange={() => undefined}
        onEnter={() => undefined}
        count=""
        status={status}
        canEarlier={false}
        canLater={false}
        onEarlier={() => undefined}
        onLater={() => undefined}
        onClose={() => undefined}
        labels={{
          query: "Слово для поиска",
          earlier: "Раньше",
          later: "Позже",
          close: "Закрыть поиск",
        }}
      />,
    );
    expect(html).toContain('data-testid="chat-search-count"></span>');
    expect(html).toContain(
      `data-testid="chat-search-status" role="status">${status}</p>`,
    );
  });
});

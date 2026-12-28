import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GlobalSearchPanel } from "./global-search-panel.js";

describe("GlobalSearchPanel", () => {
  it("shows a highlighted result, date, and continue action", () => {
    const html = renderToStaticMarkup(
      createElement(GlobalSearchPanel, {
        open: true,
        placeholder: "Search chats",
        closeLabel: "Close",
        earlierLabel: "Search earlier",
        value: "word",
        status: "Some chats were not checked",
        canContinue: true,
        results: [
          {
            peerId: "peer",
            message: {
              id: "m",
              text: "a word here",
              createdAt: "2025-01-02",
              direction: "in",
              arrivalOrder: 0,
            },
            match: { messageId: "m", start: 2, end: 6 },
          },
        ],
        getTitle: () => "Room",
        formatDate: () => "Jan 2",
        onChange: vi.fn(),
        onSubmit: vi.fn(),
        onClose: vi.fn(),
        onContinue: vi.fn(),
        onPick: vi.fn(),
      }),
    );
    expect(html).toContain("Room");
    expect(html).toContain("<mark>word</mark>");
    expect(html).toContain("Jan 2");
    expect(html).toContain("Search earlier");
  });
});

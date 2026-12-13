import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MessageQuote } from "./message-quote.js";

describe("MessageQuote", () => {
  it("renders a button with plain quote text and a local source", () => {
    const html = renderToStaticMarkup(
      <MessageQuote
        replyRef={{
          id: "source-id",
          author: "self",
          preview: "stale text",
        }}
        replyDirection="out"
        messages={[
          {
            replayId: "source-id",
            direction: "out",
            text: "https://example.com",
          },
        ]}
        myLabel="You"
        peerLabel="Bob"
        isSavedChat={false}
        missingLabel="Message not loaded"
        deletedLabel="Message deleted"
        onJump={() => undefined}
      />,
    );

    expect(html).toContain('<button type="button" class="message-quote"');
    expect(html).toContain('aria-label="You: https://example.com"');
    expect(html).toContain("https://example.com");
    expect(html).not.toContain("<a ");
  });
});

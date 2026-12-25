import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CallRecordView } from "./call-record.js";

const createdAt = "2026-01-02T03:04:05.000Z";

describe("CallRecordView", () => {
  it("renders a bold title, the outgoing arrow, time, duration and the handset", () => {
    const html = renderToStaticMarkup(
      <CallRecordView
        record={{ kind: "audio", outcome: "done", durationSec: 65 }}
        direction="out"
        createdAt={createdAt}
        language="en"
        canStartCall
      />,
    );
    expect(html).toContain('class="call-record-title"');
    expect(html).toContain("Outgoing call");
    expect(html).toContain("↗");
    expect(html).toContain(", 1:05");
    expect(html).toContain('data-kind="audio"');
    expect(html).toContain('data-disabled="false"');
    expect(html).not.toContain("call-record-missed");
  });

  it("marks a missed incoming video call red and dims the icon when calling is unavailable", () => {
    const html = renderToStaticMarkup(
      <CallRecordView
        record={{ kind: "video", outcome: "missed" }}
        direction="in"
        createdAt={createdAt}
        language="ru"
        canStartCall={false}
      />,
    );
    expect(html).toContain("Пропущенный звонок");
    expect(html).toContain("↙");
    expect(html).toContain("call-record-missed");
    expect(html).toContain("call-record-icon disabled");
    expect(html).toContain('data-kind="video"');
    expect(html).toContain('data-disabled="true"');
    expect(html).not.toContain(", 0:");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings, type Language } from "../i18n.js";
import { CallPanel, type CallPanelProps } from "./call-panel.js";

function render(overrides: Partial<CallPanelProps> = {}) {
  const props: CallPanelProps = {
    view: "incoming",
    t: strings.ru,
    label: "Имя",
    text: "Причина",
    durationText: "1:05",
    muted: false,
    onAccept() {},
    onDecline() {},
    onCancel() {},
    onHangUp() {},
    onToggleMute() {},
    onClose() {},
    onIpContinue() {},
    onIpCancel() {},
    ...overrides,
  };
  return renderToStaticMarkup(<CallPanel {...props} />);
}

describe("CallPanel markup", () => {
  it("exposes an alertdialog only for the incoming call", () => {
    const incoming = render({ view: "incoming" });
    expect(incoming).toContain('role="alertdialog"');
    expect(incoming).toContain(
      `aria-label="${strings.ru.callIncoming("Имя")}"`,
    );
    expect(incoming).not.toContain('role="status"');

    for (const view of [
      "outgoing",
      "connecting",
      "active",
      "ended",
      "notice",
    ] as const) {
      const html = render({ view });
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).not.toContain('role="alertdialog"');
    }
  });

  it("renders incoming actions without mute or hangup", () => {
    const html = render({ view: "incoming" });
    expect(html).toContain('data-testid="call-incoming"');
    expect(html).toContain('data-testid="call-accept"');
    expect(html).toContain('data-testid="call-decline"');
    expect(html).toContain("Звонит Имя");
    expect(html).not.toContain('data-testid="call-mute"');
    expect(html).not.toContain('data-testid="call-hangup"');
  });

  it("renders outgoing cancel without accept", () => {
    const html = render({ view: "outgoing" });
    expect(html).toContain('data-testid="call-outgoing"');
    expect(html).toContain('data-testid="call-cancel"');
    expect(html).not.toContain('data-testid="call-accept"');
  });

  it("renders connecting mute and hangup without a timer", () => {
    const html = render({ view: "connecting" });
    expect(html).toContain('data-testid="call-connecting"');
    expect(html).toContain('data-testid="call-mute"');
    expect(html).toContain('data-testid="call-hangup"');
    expect(html).not.toContain('data-testid="call-timer"');
  });

  it.each([false, true])("renders active with mute state %s", (muted) => {
    const html = render({ view: "active", durationText: "1:05", muted });
    expect(html).toContain('data-testid="call-active"');
    expect(html).toContain('data-testid="call-timer">1:05</div>');
    expect(html).toContain('data-testid="call-mute"');
    expect(html).toContain('data-testid="call-hangup"');
    expect(html).toContain(`aria-pressed="${muted}"`);
    expect(html).toContain(muted ? strings.ru.callUnmute : strings.ru.callMute);
  });

  it("renders ended text and close without hangup", () => {
    const html = render({ view: "ended", text: "Причина звонка" });
    expect(html).toContain('data-testid="call-ended"');
    expect(html).toContain("Причина звонка");
    expect(html).toContain('data-testid="call-close"');
    expect(html).not.toContain('data-testid="call-hangup"');
  });

  it("renders a notice and close action", () => {
    const html = render({ view: "notice", text: "Ошибка звонка" });
    expect(html).toContain('data-testid="call-notice"');
    expect(html).toContain("Ошибка звонка");
    expect(html).toContain('data-testid="call-close"');
  });

  it("uses incoming text in all three languages", () => {
    const translated = (language: Language) =>
      render({ view: "incoming", t: strings[language] });
    expect(translated("en")).toContain("is calling");
    expect(translated("uk")).toContain("Дзвонить");
    expect(translated("ru")).not.toContain("is calling");
  });

  it("does not autofocus any button", () => {
    expect(render({ view: "active", muted: true })).not.toMatch(
      /\sautofocus(?:\s|=|>)/iu,
    );
  });

  it("renders the IP notice with its alert dialog and both actions", () => {
    const html = render({ view: "ipNotice" });
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain(`aria-label="${strings.ru.callIpTitle}"`);
    expect(html).toContain('data-testid="call-ip-notice"');
    expect(html).toContain(strings.ru.callIpTitle);
    expect(html).toContain(strings.ru.callIpBody);
    expect(html).toContain('data-testid="call-ip-continue"');
    expect(html).toContain(strings.ru.callIpContinue);
    expect(html).toContain('data-testid="call-ip-cancel"');
    expect(html).toContain(strings.ru.cancel);
    expect(html).not.toMatch(/data-testid="call-(?:hangup|accept|mute)"/u);
    expect(html).not.toMatch(/\sautofocus(?:\s|=|>)/iu);
  });

  it("shows the incoming IP hint and preserves the call actions", () => {
    const hinted = render({ view: "incoming", ipHint: true });
    expect(hinted).toContain('data-testid="call-ip-hint"');
    expect(hinted).toContain(strings.ru.callIpHintIncoming);
    expect(hinted).toContain('data-testid="call-accept"');
    expect(hinted).toContain('data-testid="call-decline"');
  });

  it("omits the incoming IP hint unless explicitly enabled", () => {
    for (const ipHint of [undefined, false]) {
      expect(render({ view: "incoming", ipHint })).not.toContain(
        'data-testid="call-ip-hint"',
      );
    }
  });

  it("has translated IP notice keys in every supported language", () => {
    for (const language of ["ru", "en", "uk"] as const) {
      const t = strings[language];
      expect(t.callIpTitle).toBeTruthy();
      expect(t.callIpBody).toBeTruthy();
      expect(t.callIpContinue).toBeTruthy();
      expect(t.callIpHintIncoming).toBeTruthy();
      expect(t.callIpBody).toContain(
        language === "en" ? "IP address" : "IP-адрес",
      );
    }
  });

  it("does not autofocus controls in the IP notice", () => {
    expect(render({ view: "ipNotice" })).not.toMatch(/\sautofocus(?:\s|=|>)/iu);
  });
});

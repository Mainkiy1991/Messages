import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { strings, type Language } from "../i18n.js";
import { CALL_END_REASONS } from "../lib/call-view.js";
import { CallPanel, type CallPanelProps } from "./call-panel.js";

function render(overrides: Partial<CallPanelProps> = {}) {
  const props: CallPanelProps = {
    view: "incoming",
    mode: "window",
    t: strings.ru,
    label: "Имя",
    text: "Причина",
    durationText: "1:05",
    muted: false,
    incomingHasVideo: false,
    videoActive: false,
    remoteVideoActive: false,
    cameraEnabled: false,
    accepting: false,
    remoteVideoRef: { current: null },
    localVideoRef: { current: null },
    onAccept() {},
    onAcceptVideo() {},
    onAcceptAudio() {},
    onDecline() {},
    onCancel() {},
    onHangUp() {},
    onToggleMute() {},
    onToggleCamera() {},
    onClose() {},
    onMinimize() {},
    onExpand() {},
    ...overrides,
  };
  return renderToStaticMarkup(<CallPanel {...props} />);
}

function findByTestId(
  node: ReactNode,
  testId: string,
): ReactNode & {
  props: { onClick?: () => void };
} {
  if (!isValidElement(node)) throw new Error(`Missing ${testId}`);
  const element = node as ReactElement<{
    "data-testid"?: string;
    children?: ReactNode;
  }>;
  if (element.props["data-testid"] === testId) {
    return element as ReactNode & {
      props: { onClick?: () => void };
    };
  }
  let match: ReturnType<typeof findByTestId> | undefined;
  Children.forEach(element.props.children, (child) => {
    if (!match) {
      try {
        match = findByTestId(child, testId);
      } catch {
        // Continue searching sibling elements.
      }
    }
  });
  if (!match) throw new Error(`Missing ${testId}`);
  return match;
}

describe("CallPanel markup", () => {
  it("wires each action button to its matching callback", () => {
    const onAccept = vi.fn();
    const onAcceptVideo = vi.fn();
    const onAcceptAudio = vi.fn();
    const onToggleCamera = vi.fn();
    const props: CallPanelProps = {
      view: "incoming",
      mode: "window",
      t: strings.ru,
      label: "Имя",
      text: "Причина",
      durationText: "1:05",
      muted: false,
      incomingHasVideo: true,
      videoActive: false,
      remoteVideoActive: false,
      cameraEnabled: false,
      accepting: false,
      remoteVideoRef: { current: null },
      localVideoRef: { current: null },
      onAccept,
      onAcceptVideo,
      onAcceptAudio,
      onDecline: vi.fn(),
      onCancel: vi.fn(),
      onHangUp: vi.fn(),
      onToggleMute: vi.fn(),
      onToggleCamera,
      onClose: vi.fn(),
      onMinimize: vi.fn(),
      onExpand: vi.fn(),
    };

    const incoming = CallPanel(props);
    findByTestId(incoming, "call-accept-video").props.onClick?.();
    expect(onAcceptVideo).toHaveBeenCalledOnce();
    expect(onAcceptAudio).not.toHaveBeenCalled();

    findByTestId(incoming, "call-accept-audio").props.onClick?.();
    expect(onAcceptAudio).toHaveBeenCalledOnce();
    expect(onAcceptVideo).toHaveBeenCalledOnce();

    const normalIncoming = CallPanel({ ...props, incomingHasVideo: false });
    findByTestId(normalIncoming, "call-accept").props.onClick?.();
    expect(onAccept).toHaveBeenCalledOnce();

    const active = CallPanel({
      ...props,
      view: "active",
      videoActive: true,
      cameraEnabled: true,
    });
    findByTestId(active, "call-camera").props.onClick?.();
    expect(onToggleCamera).toHaveBeenCalledOnce();
  });

  it("renders incoming as a full window with IP hint and red/green actions", () => {
    const html = render();
    expect(html).toContain('data-mode="window"');
    expect(html).toContain(
      `role="alertdialog" aria-label="${strings.ru.callIncoming("Имя")}"`,
    );
    expect(html).toContain('data-testid="call-avatar">И</div>');
    expect(html).toContain('data-testid="call-name">Имя</div>');
    expect(html).toContain(
      `data-testid="call-incoming">${strings.ru.callStatusIncoming}</div>`,
    );
    expect(html).toContain(
      `data-testid="call-ip-hint">${strings.ru.callIpHint}</p>`,
    );
    expect(html).toMatch(
      /class="call-round call-round-end" data-testid="call-decline"/u,
    );
    expect(html).toMatch(
      /class="call-round call-round-accept" data-testid="call-accept"/u,
    );
    expect(html).not.toMatch(/data-testid="call-(?:minimize|mute|hangup)"/u);
  });

  it("renders three incoming video actions and keeps normal incoming UI unchanged", () => {
    const video = render({ incomingHasVideo: true });
    expect(video).toContain(
      `aria-label="${strings.ru.callIncomingVideo("Имя")}"`,
    );
    expect(video).toContain(
      `data-testid="call-incoming">${strings.ru.callIncomingVideo("Имя")}</div>`,
    );
    expect(video).toContain('data-testid="call-accept-video"');
    expect(video).toContain('data-testid="call-accept-audio"');
    expect(video).toContain('data-testid="call-decline"');
    expect(video).not.toContain('data-testid="call-accept"');

    const audio = render();
    expect(audio).not.toContain('data-testid="call-accept-video"');
    expect(audio).not.toContain('data-testid="call-accept-audio"');
    expect(audio).toContain('data-testid="call-accept"');
  });

  it("renders muted remote and mirrored local video", () => {
    const html = render({
      view: "active",
      videoActive: true,
      remoteVideoActive: true,
      cameraEnabled: true,
    });

    expect(html).toContain('data-testid="call-remote-video"');
    expect(html).toContain('data-testid="call-local-video"');
    expect(html).toMatch(
      /data-testid="call-remote-video"[^>]*class="call-remote-video"[^>]*autoPlay=""[^>]*playsInline=""[^>]*muted=""/,
    );
    expect(html).toMatch(
      /data-testid="call-local-video"[^>]*class="call-local-video"[^>]*aria-label="Ваша камера"[^>]*autoPlay=""[^>]*playsInline=""[^>]*muted=""/,
    );
    expect(html).toContain('data-testid="call-camera"');
  });

  it.each([false, true])(
    "renders camera state %s with matching pressed and off styles",
    (cameraEnabled) => {
      const html = render({
        view: "active",
        videoActive: true,
        cameraEnabled,
      });
      const cameraButton = html.match(
        /<button\b[^>]*data-testid="call-camera"[^>]*>/u,
      )?.[0];
      expect(cameraButton).toContain(`aria-pressed="${!cameraEnabled}"`);
      expect(cameraButton).toContain(
        `class="call-round call-round-camera${cameraEnabled ? "" : " is-off"}"`,
      );
      expect(html.includes('d="M3 3l18 18"')).toBe(!cameraEnabled);
    },
  );

  it("shows the remote camera placeholder and hides local video when off", () => {
    const html = render({
      view: "active",
      videoActive: true,
      remoteVideoActive: false,
      cameraEnabled: false,
    });
    expect(html).toContain('data-testid="call-video-placeholder"');
    expect(html).toContain(strings.ru.callRemoteVideoOff);
    expect(html).not.toContain('data-testid="call-remote-video"');
    expect(html).not.toContain('data-testid="call-local-video"');
  });

  it("shows video declined and camera errors without ending the active call", () => {
    for (const text of [
      strings.ru.callVideoDeclined,
      strings.ru.callErr_cameraDenied,
      strings.ru.callErr_cameraUnavailable,
    ]) {
      const html = render({ view: "active", text, videoActive: false });
      expect(html).toContain(`data-testid="call-notice">${text}</div>`);
      expect(html).toContain('data-testid="call-hangup"');
      expect(html).not.toContain('data-testid="call-video-stage"');
    }
  });

  it("shows incoming camera errors beside accepting controls", () => {
    const html = render({
      view: "incoming",
      incomingHasVideo: true,
      text: strings.ru.callErr_cameraDenied,
      accepting: false,
    });
    expect(html).toContain(
      `data-testid="call-notice">${strings.ru.callErr_cameraDenied}</div>`,
    );
    expect(html).not.toMatch(/data-testid="call-accept-video"[^>]*disabled/u);
    expect(html).not.toMatch(/data-testid="call-accept-audio"[^>]*disabled/u);
  });

  it("disables incoming acceptance while a choice is pending", () => {
    const html = render({
      view: "incoming",
      incomingHasVideo: true,
      accepting: true,
    });
    expect(html).toMatch(
      /data-testid="call-accept-video"[^>]*disabled=""[^>]*>/u,
    );
    expect(html).toMatch(
      /data-testid="call-accept-audio"[^>]*disabled=""[^>]*>/u,
    );
  });

  it("omits video in strips and non-active phases", () => {
    expect(
      render({
        view: "active",
        mode: "strip",
        videoActive: true,
        remoteVideoActive: true,
        cameraEnabled: true,
      }),
    ).not.toContain("call-remote-video");
    for (const view of ["incoming", "outgoing", "connecting"] as const)
      expect(
        render({
          view,
          videoActive: true,
          remoteVideoActive: true,
          cameraEnabled: true,
        }),
      ).not.toContain("call-remote-video");
  });

  it("renders outgoing and connecting status, hint, minimize and controls", () => {
    const outgoing = render({ view: "outgoing" });
    expect(outgoing).toContain(
      `data-testid="call-outgoing">${strings.ru.callStatusOutgoing}</div>`,
    );
    expect(outgoing).toContain('data-testid="call-ip-hint"');
    expect(outgoing).toContain('data-testid="call-minimize"');
    expect(outgoing).toMatch(
      /class="call-round call-round-end" data-testid="call-cancel"/u,
    );
    expect(outgoing).not.toContain('data-testid="call-accept"');

    const connecting = render({ view: "connecting" });
    expect(connecting).toContain(
      `data-testid="call-connecting">${strings.ru.callStatusConnecting}</div>`,
    );
    expect(connecting).toContain('data-testid="call-ip-hint"');
    expect(connecting).toContain('data-testid="call-minimize"');
    expect(connecting).toContain('data-testid="call-mute"');
    expect(connecting).toMatch(
      /class="call-round call-round-end" data-testid="call-hangup"/u,
    );
  });

  it("shows the local preview in outgoing but not incoming", () => {
    const outgoing = render({
      view: "outgoing",
      videoActive: true,
      cameraEnabled: true,
    });
    expect(outgoing).toContain('data-testid="call-local-video"');
    expect(outgoing).not.toContain('data-testid="call-remote-video"');

    const incoming = render({
      view: "incoming",
      videoActive: true,
      cameraEnabled: true,
    });
    expect(incoming).not.toContain('data-testid="call-local-video"');
  });

  it.each([false, true])(
    "renders active mute state %s and timer without IP hint",
    (muted) => {
      const html = render({ view: "active", durationText: "1:05", muted });
      expect(html).toContain('data-testid="call-active"');
      expect(html).toContain('data-testid="call-timer">1:05</span>');
      expect(html).not.toContain('data-testid="call-ip-hint"');
      expect(html).toContain(`aria-pressed="${muted}"`);
      const muteButton = html.match(
        /<button\b[^>]*data-testid="call-mute"[^>]*>/u,
      )?.[0];
      expect(muteButton).toContain(
        `class="call-round call-round-mute${muted ? " is-muted" : ""}"`,
      );
      expect(html).toContain(
        muted ? strings.ru.callUnmute : strings.ru.callMute,
      );
      expect(html).toContain('data-testid="call-hangup"');
    },
  );

  it("shows complete ended and notice text, and omits an empty notice identity", () => {
    for (const language of ["en", "uk"] as const) {
      const t = strings[language];
      const longest = CALL_END_REASONS.map(
        (reason) => t[`callEnd_${reason}`],
      ).sort((a, b) => b.length - a.length)[0];
      for (const view of ["ended", "notice"] as const) {
        const html = render({
          view,
          t,
          text: longest,
          label: view === "notice" ? "" : "Name",
        });
        expect(html).toContain(`data-testid="call-${view}">${longest}</div>`);
        expect(html).toContain('data-testid="call-close"');
        expect(html).not.toContain('data-testid="call-ip-hint"');
        expect(html).not.toContain("ellipsis");
        expect(html).not.toContain("call-panel-title");
        if (view === "notice") {
          expect(html).not.toContain('data-testid="call-avatar"');
          expect(html).not.toContain('data-testid="call-name"');
        }
      }
    }
  });

  it("renders minimized active and outgoing strips with expand and actions", () => {
    const active = render({ view: "active", mode: "strip" });
    expect(active).toContain('data-mode="strip"');
    expect(active).toContain('role="status"');
    expect(active).toContain(
      `data-testid="call-expand" aria-label="${strings.ru.callExpand}"`,
    );
    expect(active).toContain(strings.ru.callActive("Имя"));
    expect(active).toContain('data-testid="call-timer"');
    expect(active).toContain('data-testid="call-mute"');
    expect(active).toContain('data-testid="call-hangup"');
    expect(active).not.toContain('data-testid="call-minimize"');
    expect(active).not.toContain('data-testid="call-ip-hint"');
    expect(active).not.toContain('data-testid="call-avatar"');
    const outgoing = render({ view: "outgoing", mode: "strip" });
    expect(outgoing).toContain(strings.ru.callOutgoing("Имя"));
    expect(outgoing).toContain('data-testid="call-cancel"');
    expect(outgoing).not.toContain('data-testid="call-hangup"');
  });

  it("uses dialog roles for all window views and status for strips", () => {
    for (const view of [
      "incoming",
      "outgoing",
      "connecting",
      "active",
      "ended",
      "notice",
    ] as const) {
      const html = render({ view });
      expect(html).toContain(
        view === "incoming" ? 'role="alertdialog"' : 'role="dialog"',
      );
      expect(html.match(/role="alertdialog"/gu) ?? []).toHaveLength(
        view === "incoming" ? 1 : 0,
      );
    }
    expect(render({ view: "active", mode: "strip" })).toContain(
      'role="status"',
    );
  });

  it("names the mute button by its state in window and strip modes", () => {
    for (const mode of ["window", "strip"] as const) {
      for (const muted of [true, false]) {
        const html = render({ view: "active", mode, muted, t: strings.en });
        const muteButton = html.match(
          /<button\b[^>]*data-testid="call-mute"[^>]*>/u,
        )?.[0];
        expect(muteButton).toContain(
          `aria-label="${muted ? strings.en.callUnmute : strings.en.callMute}"`,
        );
      }
    }
  });

  it("draws the end buttons with the lowered handset and the accept button with the raised handset", () => {
    const button = (html: string, testId: string) =>
      html.match(
        new RegExp(
          `<button\\b(?=[^>]*data-testid="${testId}")[\\s\\S]*?<\\/button>`,
          "u",
        ),
      )?.[0];
    for (const [view, testId] of [
      ["incoming", "call-decline"],
      ["outgoing", "call-cancel"],
      ["connecting", "call-hangup"],
    ] as const) {
      expect(button(render({ view }), testId)).toContain(
        'transform="rotate(135 12 12)"',
      );
    }
    expect(button(render({ view: "incoming" }), "call-accept")).not.toContain(
      'transform="rotate(135 12 12)"',
    );
  });

  it("keeps the microphone out of the outgoing strip", () => {
    const outgoing = render({ view: "outgoing", mode: "strip" });
    expect(outgoing).not.toContain('data-testid="call-mute"');
    expect(outgoing).toContain('data-testid="call-cancel"');
    expect(outgoing).toContain('data-testid="call-expand"');
    for (const view of ["connecting", "active"] as const)
      expect(render({ view, mode: "strip" })).toContain(
        'data-testid="call-mute"',
      );
  });
  it("keeps the new keys translated and removes the old IP dialog keys", () => {
    for (const language of ["ru", "en", "uk"] as const) {
      const t = strings[language];
      for (const key of [
        "callStatusIncoming",
        "callStatusOutgoing",
        "callStatusConnecting",
        "callMinimize",
        "callExpand",
        "callIpHint",
      ] as const)
        expect(t[key]).toBeTruthy();
      expect(t.callIpHint).toContain(
        language === "en" ? "IP address" : "IP-адрес",
      );
      for (const key of [
        "callIpTitle",
        "callIpBody",
        "callIpContinue",
        "callIpHintIncoming",
      ])
        expect(Object.keys(t)).not.toContain(key);
    }
  });

  it("does not autofocus any button in any view or mode", () => {
    for (const language of [
      "ru",
      "en",
      "uk",
    ] as const satisfies readonly Language[]) {
      for (const view of [
        "incoming",
        "outgoing",
        "connecting",
        "active",
        "ended",
        "notice",
      ] as const) {
        expect(render({ view, t: strings[language] })).not.toMatch(
          /\sautofocus(?:\s|=|>)/iu,
        );
        if (["outgoing", "connecting", "active"].includes(view))
          expect(
            render({ view, mode: "strip", t: strings[language] }),
          ).not.toMatch(/\sautofocus(?:\s|=|>)/iu);
      }
    }
  });
});

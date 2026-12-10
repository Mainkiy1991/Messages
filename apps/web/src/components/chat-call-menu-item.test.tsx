import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { canStartCall } from "../lib/call-view.js";
import {
  ChatCallMenuItem,
  type ChatCallMenuItemProps,
} from "./chat-call-menu-item.js";

function render(overrides: Partial<ChatCallMenuItemProps> = {}) {
  const props: ChatCallMenuItemProps = {
    label: "Видеозвонок",
    offlineLabel: "Звонок недоступен",
    disabled: false,
    onStartVideo() {},
    onClose() {},
    ...overrides,
  };
  const element = ChatCallMenuItem(props);
  if (!isValidElement(element)) throw new Error("Missing menu item");
  return element as ReactElement<{
    disabled?: boolean;
    "aria-label"?: string;
    onClick?: () => void;
  }>;
}

describe("ChatCallMenuItem", () => {
  it("starts a video call and closes the menu", () => {
    const onStartVideo = vi.fn();
    const onClose = vi.fn();
    const item = render({ onStartVideo, onClose });

    item.props.onClick?.();

    expect(onStartVideo).toHaveBeenCalledWith(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    { isSavedChat: true, connectionState: "connected", phase: "idle" },
    { isSavedChat: false, connectionState: "offline", phase: "idle" },
    { isSavedChat: false, connectionState: "connected", phase: "active" },
  ] as const)("uses the shared call availability", (input) => {
    const item = render({
      disabled: !canStartCall(input),
      offlineLabel: "Звонок недоступен",
    });
    expect(item.props.disabled).toBe(true);
    expect(item.props["aria-label"]).toBe("Звонок недоступен");
  });
});

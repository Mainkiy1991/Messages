import { describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  useRef: (value: unknown) => ({ current: value }),
}));

import { closeNewChatIntoChat } from "./new-chat-history.js";
import { useHistoryWindow } from "./window-history.js";

type Listener = (event: PopStateEvent) => void;

const PEER = "a".repeat(64);

/* History traversal is asynchronous in a browser: back() only queues popstate. */
class FakeHistory {
  entries: Array<{ state: unknown }> = [{ state: null }];
  index = 0;
  calls: string[] = [];
  private listeners: Listener[] = [];
  private queue: Array<() => void> = [];

  get state() {
    return this.entries[this.index].state;
  }

  get pendingSteps() {
    return this.queue.length;
  }

  pushState(state: unknown) {
    this.calls.push("pushState");
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push({ state });
    this.index = this.entries.length - 1;
  }

  replaceState(state: unknown) {
    this.calls.push("replaceState");
    this.entries[this.index] = { state };
  }

  back() {
    this.calls.push("back");
    this.queue.push(() => this.traverse(-1));
  }

  forward() {
    this.calls.push("forward");
    this.queue.push(() => this.traverse(1));
  }

  listen(listener: Listener) {
    this.listeners.push(listener);
  }

  unlisten(listener: Listener) {
    const at = this.listeners.indexOf(listener);
    if (at >= 0) this.listeners.splice(at, 1);
  }

  flush() {
    while (this.queue.length) {
      const step = this.queue.shift()!;
      step();
    }
  }

  private traverse(delta: number) {
    const next = this.index + delta;
    if (next < 0 || next >= this.entries.length) return;
    this.index = next;
    for (const listener of [...this.listeners])
      listener({ state: this.entries[this.index].state } as PopStateEvent);
  }
}

function mountNewChat() {
  const history = new FakeHistory();
  vi.stubGlobal("window", {
    location: { href: "https://messages.test/" },
    history,
    addEventListener: (type: string, listener: Listener) => {
      if (type === "popstate") history.listen(listener);
    },
    removeEventListener: (type: string, listener: Listener) => {
      if (type === "popstate") history.unlisten(listener);
    },
  });
  const onClosed = vi.fn();
  const newChatWindow = useHistoryWindow({
    key: "newChat",
    stepBack: () => false,
    onClosed,
  });
  window.addEventListener("popstate", (event: PopStateEvent) => {
    newChatWindow.handlePopState(event);
  });
  /* The main.tsx effect that hands the window entry over to the chat. */
  function replaceEntryFromEffect(peerId: string) {
    const state = window.history.state as { newChat?: unknown } | null;
    if (newChatWindow.isOpen() && state?.newChat) {
      window.history.replaceState({ chat: peerId }, "", window.location.href);
      newChatWindow.entryReplacedByChat();
    }
  }
  return { history, newChatWindow, onClosed, replaceEntryFromEffect };
}

describe("closeNewChatIntoChat", () => {
  it("keeps the chat entry and one Back step to the chat list", () => {
    const { history, newChatWindow, onClosed } = mountNewChat();
    newChatWindow.open();
    closeNewChatIntoChat({
      history,
      href: window.location.href,
      peerId: PEER,
      newChatWindow,
    });
    expect(history.calls).toEqual(["pushState", "replaceState"]);
    expect(history.state).toEqual({ chat: PEER });
    expect(history.pendingSteps).toBe(0);
    expect(newChatWindow.isOpen()).toBe(false);
    expect(onClosed).toHaveBeenCalledTimes(1);
    history.back();
    history.flush();
    expect(history.index).toBe(0);
    expect(history.state).toBeNull();
  });

  it("keeps the chat entry when the effect replaced it before the window closes", () => {
    const { history, newChatWindow, onClosed, replaceEntryFromEffect } =
      mountNewChat();
    newChatWindow.open();
    replaceEntryFromEffect(PEER);
    closeNewChatIntoChat({
      history,
      href: window.location.href,
      peerId: PEER,
      newChatWindow,
    });
    expect(history.calls).toEqual(["pushState", "replaceState"]);
    expect(history.state).toEqual({ chat: PEER });
    expect(history.pendingSteps).toBe(0);
    expect(newChatWindow.isOpen()).toBe(false);
    expect(onClosed).toHaveBeenCalledTimes(1);
    history.back();
    history.flush();
    expect(history.index).toBe(0);
  });

  it("loses the chat entry when Back is queued before replaceState lands", () => {
    const { history, newChatWindow, replaceEntryFromEffect } = mountNewChat();
    newChatWindow.open();
    newChatWindow.close();
    replaceEntryFromEffect(PEER);
    history.flush();
    expect(history.index).toBe(0);
    expect(history.state).toBeNull();
    expect(history.entries[1]?.state).toEqual({ chat: PEER });
    history.back();
    history.flush();
    expect(history.index).toBe(0);
  });

  it("leaves history alone when the window is not open", () => {
    const { history, newChatWindow } = mountNewChat();
    newChatWindow.open();
    newChatWindow.reset();
    closeNewChatIntoChat({
      history,
      href: window.location.href,
      peerId: PEER,
      newChatWindow,
    });
    expect(history.calls).toEqual(["pushState"]);
    expect(history.state).toEqual({ newChat: true });
  });
});

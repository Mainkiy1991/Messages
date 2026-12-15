import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForwardDialog, type ForwardTarget } from "./forward-dialog.js";

const reactHooks = vi.hoisted(() => ({
  effects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useEffect: (effect: () => void | (() => void)) => {
      reactHooks.effects.push(effect);
    },
  };
});

type ForwardDialogProps = {
  title: string;
  closeLabel: string;
  targets: readonly ForwardTarget[];
  onPick: (peerId: string) => void;
  onClose: () => void;
};

type ElementWithProps = ReactElement<{
  "data-testid"?: string;
  "data-peer-id"?: string;
  onClick?: () => void;
  children?: ReactNode;
}>;

const targets: readonly ForwardTarget[] = [
  { peerId: "self-id", label: "Избранное" },
  { peerId: "peer-id", label: "Bob" },
];

function props(
  overrides: Partial<ForwardDialogProps> = {},
): ForwardDialogProps {
  return {
    title: "Переслать в…",
    closeLabel: "Закрыть",
    targets,
    onPick: () => undefined,
    onClose: () => undefined,
    ...overrides,
  };
}

function collectElements(
  node: ReactNode,
  result: ElementWithProps[] = [],
): ElementWithProps[] {
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, result);
    return result;
  }
  if (!isValidElement(node)) return result;
  const element = node as ElementWithProps;
  result.push(element);
  Children.forEach(element.props.children, (child) =>
    collectElements(child, result),
  );
  return result;
}

function findElement(
  tree: ReactNode,
  predicate: (element: ElementWithProps) => boolean,
): ElementWithProps {
  const found = collectElements(tree).find(predicate);
  if (!found) throw new Error("Missing element");
  return found;
}

beforeEach(() => {
  reactHooks.effects.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ForwardDialog", () => {
  it("renders a full-screen contacts window with a close button and no autofocus", () => {
    const html = renderToStaticMarkup(<ForwardDialog {...props()} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Переслать в…"');
    expect(html).toContain('class="contacts-overlay"');
    expect(html).toContain('class="contacts-header"');
    expect(html).toContain('class="contacts-body forward-list"');
    expect(html).not.toContain("forward-backdrop");
    expect(html).not.toContain('class="forward-window"');
    expect(html).toContain("Переслать в…");
    expect(html).toContain('aria-label="Закрыть"');
    expect(html).toContain("Избранное");
    expect(html).toContain("Bob");
    expect(html.match(/data-testid="forward-target"/gu)?.length).toBe(2);
    expect(html.toLowerCase()).not.toContain("autofocus");
    expect(html.toLowerCase()).not.toContain("data-autofocus");
  });

  it("closes from the header button without picking a target", () => {
    const onClose = vi.fn();
    const onPick = vi.fn();
    const tree = ForwardDialog(props({ onClose, onPick }));

    findElement(
      tree,
      (element) => element.props["data-testid"] === "forward-close",
    ).props.onClick?.();

    expect(onClose).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("closes on Escape without picking a target", () => {
    const onClose = vi.fn();
    const onPick = vi.fn();
    const listeners = new Map<string, (event: KeyboardEvent) => void>();
    const documentStub = {
      addEventListener: vi.fn(
        (type: string, listener: (event: KeyboardEvent) => void) => {
          listeners.set(type, listener);
        },
      ),
      removeEventListener: vi.fn(
        (type: string, listener: (event: KeyboardEvent) => void) => {
          if (listeners.get(type) === listener) listeners.delete(type);
        },
      ),
    };
    vi.stubGlobal("document", documentStub);

    ForwardDialog(props({ onClose, onPick }));
    const effect = reactHooks.effects.pop();
    if (!effect) throw new Error("Missing effect");
    const cleanup = effect();
    const handleKeyDown = listeners.get("keydown");
    if (!handleKeyDown) throw new Error("Missing keydown listener");

    const preventDefault = vi.fn();
    handleKeyDown({
      key: "Enter",
      preventDefault,
    } as unknown as KeyboardEvent);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    handleKeyDown({
      key: "Escape",
      preventDefault,
    } as unknown as KeyboardEvent);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onPick).not.toHaveBeenCalled();

    if (typeof cleanup === "function") cleanup();
    expect(documentStub.removeEventListener).toHaveBeenCalledWith(
      "keydown",
      handleKeyDown,
    );
  });

  it("picks a target and passes its peer id", () => {
    const onPick = vi.fn();
    const onClose = vi.fn();
    const tree = ForwardDialog(props({ onPick, onClose }));

    findElement(
      tree,
      (element) =>
        element.props["data-testid"] === "forward-target" &&
        element.props["data-peer-id"] === "peer-id",
    ).props.onClick?.();

    expect(onPick).toHaveBeenCalledWith("peer-id");
    expect(onClose).not.toHaveBeenCalled();
  });
});

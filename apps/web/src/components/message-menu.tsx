import type { CSSProperties } from "react";
import type { MessageMenuItem, MessageMenuPosition } from "../message-menu.js";

export function MessageMenu({
  position,
  items,
  labels,
  onAction,
}: {
  position: MessageMenuPosition;
  items: MessageMenuItem[];
  labels: {
    reply: string;
    forward: string;
    copy: string;
    edit: string;
    delete: string;
    select: string;
  };
  onAction: (item: MessageMenuItem) => void;
  onBackdrop?: () => void;
}) {
  const style: CSSProperties = {
    left: position.left,
    top: position.top,
    width: position.width,
  };
  return (
    <div className="message-menu-backdrop">
      <div
        className="message-menu"
        role="menu"
        data-testid="message-menu"
        style={style}
      >
        {items.map((item) => (
          <button
            type="button"
            role="menuitem"
            className={`message-menu-item message-menu-${item}`}
            data-testid={`message-menu-${item}`}
            key={item}
            onClick={() => onAction(item)}
          >
            {item === "reply" && (
              <svg
                className="message-menu-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M6 3 2 6.5 6 10V7.5h3.5a3 3 0 0 1 3 3v2h1.5v-2a4.5 4.5 0 0 0-4.5-4.5H6V3Z"
                  fill="currentColor"
                />
              </svg>
            )}
            {item === "forward" && (
              <svg
                className="message-menu-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M10 3 14 6.5 10 10V7.5H6.5a3 3 0 0 0-3 3v2H2v-2a4.5 4.5 0 0 1 4.5-4.5H10V3Z"
                  fill="currentColor"
                />
              </svg>
            )}
            {item === "copy" && (
              <svg
                className="message-menu-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path d="M5 2h7v9H5zM3 4h1v9h7v1H3z" fill="currentColor" />
              </svg>
            )}
            {item === "edit" && (
              <svg
                className="message-menu-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M11.6 1.4a1.9 1.9 0 0 1 2.7 2.7l-.8.8-2.7-2.7.8-.8ZM9.6 3.4l2.7 2.7-6.7 6.7-3.4.7.7-3.4 6.7-6.7Z"
                  fill="currentColor"
                />
              </svg>
            )}
            {item === "delete" && (
              <svg
                className="message-menu-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M6.2 1h3.6l.5 1H13v1.5H3V2h2.7l.5-1ZM4.1 4.5h7.8l-.6 9.3a1.2 1.2 0 0 1-1.2 1.1H5.9a1.2 1.2 0 0 1-1.2-1.1l-.6-9.3Z"
                  fill="currentColor"
                />
              </svg>
            )}
            {item === "select" && (
              <svg
                className="message-menu-icon"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path
                  d="M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm0 1.5a5 5 0 1 1 0 10A5 5 0 0 1 8 3Zm2.7 3.2-3.5 3.5-1.7-1.7-1 1 2.7 2.7 4.5-4.5-1-1Z"
                  fill="currentColor"
                />
              </svg>
            )}
            <span>{labels[item]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

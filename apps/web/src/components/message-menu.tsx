import type { CSSProperties } from "react";
import type { MessageMenuItem, MessageMenuPosition } from "../message-menu.js";

export function MessageMenu({
  position,
  items,
  labels,
  onAction,
  onBackdrop,
}: {
  position: MessageMenuPosition;
  items: MessageMenuItem[];
  labels: { copy: string; edit: string; delete: string };
  onAction: (item: MessageMenuItem) => void;
  onBackdrop: () => void;
}) {
  const style: CSSProperties = {
    left: position.left,
    top: position.top,
    width: position.width,
  };
  return (
    <div className="message-menu-backdrop" onPointerDown={onBackdrop}>
      <div
        className="message-menu"
        role="menu"
        data-testid="message-menu"
        style={style}
        onPointerDown={(event) => event.stopPropagation()}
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
            <span>{labels[item]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

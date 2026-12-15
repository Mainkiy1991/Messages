import { useEffect } from "react";

export type ForwardTarget = { peerId: string; label: string };

/** Modal chat picker for forwarding one message. Never focuses anything. */
export function ForwardDialog({
  title,
  closeLabel,
  targets,
  onPick,
  onClose,
}: {
  title: string;
  closeLabel: string;
  targets: readonly ForwardTarget[];
  onPick: (peerId: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onClose]);

  return (
    <div
      className="forward-backdrop"
      data-testid="forward-window"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="forward-window"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header className="contacts-header">
          <h2>{title}</h2>
          <button
            type="button"
            className="text-button forward-close"
            data-testid="forward-close"
            aria-label={closeLabel}
            title={closeLabel}
            onClick={onClose}
          >
            ✕
          </button>
        </header>
        <main className="contacts-body forward-list">
          {targets.map((target) => (
            <button
              type="button"
              className="contact-row forward-target"
              data-testid="forward-target"
              data-peer-id={target.peerId}
              key={target.peerId}
              onClick={() => onPick(target.peerId)}
            >
              <strong>{target.label}</strong>
            </button>
          ))}
        </main>
      </div>
    </div>
  );
}

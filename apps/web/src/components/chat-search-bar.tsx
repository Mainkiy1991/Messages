import { SingleLineField } from "./single-line-field.js";

export type ChatSearchBarProps = {
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  count: string;
  status?: string;
  statusIsError?: boolean;
  canEarlier: boolean;
  canLater: boolean;
  onEarlier: () => void;
  onLater: () => void;
  onClose: () => void;
  labels: {
    query: string;
    earlier: string;
    later: string;
    close: string;
  };
};

export function ChatSearchBar({
  value,
  onChange,
  onEnter,
  count,
  status,
  statusIsError = false,
  canEarlier,
  canLater,
  onEarlier,
  onLater,
  onClose,
  labels,
}: ChatSearchBarProps) {
  return (
    <div className="chat-search-bar" data-testid="chat-search-bar">
      <div className="chat-search-controls">
        <SingleLineField
          aria-label={labels.query}
          data-testid="chat-search-input"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          onEnter={onEnter}
        />
        <span className="chat-search-count" data-testid="chat-search-count">
          {count}
        </span>
        <button
          type="button"
          className="secondary"
          aria-label={labels.earlier}
          title={labels.earlier}
          disabled={!canEarlier}
          onClick={onEarlier}
        >
          ↑
        </button>
        <button
          type="button"
          className="secondary"
          aria-label={labels.later}
          title={labels.later}
          disabled={!canLater}
          onClick={onLater}
        >
          ↓
        </button>
        <button
          type="button"
          className="secondary chat-search-close"
          aria-label={labels.close}
          title={labels.close}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {status && (
        <p
          className={`chat-search-status${statusIsError ? " error" : ""}`}
          data-testid="chat-search-status"
          role="status"
        >
          {status}
        </p>
      )}
    </div>
  );
}

import type { GlobalSearchResult } from "../lib/global-search.js";

export type GlobalSearchPanelProps = {
  open: boolean;
  placeholder: string;
  closeLabel: string;
  earlierLabel: string;
  value: string;
  status: string;
  canContinue: boolean;
  results: readonly GlobalSearchResult[];
  getTitle: (peerId: string) => string;
  formatDate: (createdAt: string) => string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  onContinue: () => void;
  onPick: (result: GlobalSearchResult) => void;
};

export function GlobalSearchPanel(props: GlobalSearchPanelProps) {
  return (
    <div className="global-search-panel" data-testid="global-search-panel">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          props.onSubmit();
        }}
      >
        <input
          aria-label={props.placeholder}
          placeholder={props.placeholder}
          value={props.value}
          onChange={(event) => props.onChange(event.target.value)}
        />
        {props.open && (
          <button
            type="button"
            aria-label={props.closeLabel}
            onClick={props.onClose}
          >
            ×
          </button>
        )}
      </form>
      {props.open && props.status && <p role="status">{props.status}</p>}
      {props.open &&
        props.results.map((item) => {
          const text = item.message.text;
          const start = Math.max(0, item.match.start - 38);
          const end = Math.min(text.length, item.match.end + 58);
          return (
            <button
              type="button"
              className="global-search-result"
              data-testid="global-search-result"
              key={`${item.peerId}:${item.message.id}:${item.match.start}`}
              onClick={() => props.onPick(item)}
            >
              <strong>{props.getTitle(item.peerId)}</strong>
              <span>
                {start ? "…" : ""}
                {text.slice(start, item.match.start)}
                <mark>{text.slice(item.match.start, item.match.end)}</mark>
                {text.slice(item.match.end, end)}
                {end < text.length ? "…" : ""}
              </span>
              <small>{props.formatDate(item.message.createdAt)}</small>
            </button>
          );
        })}
      {props.open && props.canContinue && (
        <button type="button" className="secondary" onClick={props.onContinue}>
          {props.earlierLabel}
        </button>
      )}
    </div>
  );
}

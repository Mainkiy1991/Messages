/** Row above the composer that asks for the final confirmation. */
export function DeleteConfirmBar({
  text,
  note,
  sendLabel,
  cancelLabel,
  busy = false,
  cancelDisabled = busy,
  onSend,
  onCancel,
}: {
  text: string;
  note?: string;
  sendLabel: string;
  cancelLabel: string;
  busy?: boolean;
  cancelDisabled?: boolean;
  onSend: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="edit-banner delete-confirm" data-testid="delete-confirm">
      <span className="edit-banner-label">
        {text}
        {note && (
          <>
            <br />
            <span className="delete-confirm-note">{note}</span>
          </>
        )}
      </span>
      <span className="delete-confirm-actions">
        <button
          type="button"
          className="text-button delete-confirm-send"
          data-testid="confirm-delete-message"
          disabled={busy}
          onClick={onSend}
        >
          {sendLabel}
        </button>
        <button
          type="button"
          className="text-button edit-banner-cancel"
          data-testid="cancel-delete-message"
          disabled={cancelDisabled}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      </span>
    </div>
  );
}

/** Stub that replaces the text of an erased message. */
export function DeletedMessageText({ label }: { label: string }) {
  return (
    <span className="message-deleted" data-testid="message-deleted">
      {label}
    </span>
  );
}

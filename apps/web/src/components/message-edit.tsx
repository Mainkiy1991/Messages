/** Row above the composer that shows what is being edited and how to stop. */
export function EditBanner({
  label,
  cancelLabel,
  onCancel,
}: {
  label: string;
  cancelLabel: string;
  onCancel: () => void;
}) {
  return (
    <div className="edit-banner" data-testid="edit-banner">
      <span className="edit-banner-label">{label}</span>
      <button
        type="button"
        className="text-button edit-banner-cancel"
        data-testid="cancel-edit"
        onClick={onCancel}
      >
        {cancelLabel}
      </button>
    </div>
  );
}

/** Muted "edited" note that sits on its own line under the status line. */
export function EditedMark({ label }: { label: string }) {
  return (
    <span className="edited-mark" data-testid="edited-mark">
      {label}
    </span>
  );
}

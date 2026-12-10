export type ChatCallMenuItemProps = {
  label: string;
  offlineLabel: string;
  disabled: boolean;
  onStartVideo(video: true): void;
  onClose(): void;
};

export function ChatCallMenuItem({
  label,
  offlineLabel,
  disabled,
  onStartVideo,
  onClose,
}: ChatCallMenuItemProps) {
  return (
    <button
      type="button"
      className="secondary"
      data-testid="chat-menu-video-call"
      aria-label={disabled ? offlineLabel : label}
      disabled={disabled}
      onClick={() => {
        onStartVideo(true);
        onClose();
      }}
    >
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M15 10l4.5-3v10l-4.5-3z" />
        <rect x="3" y="6" width="12" height="12" rx="2" />
      </svg>
      <span>{label}</span>
    </button>
  );
}

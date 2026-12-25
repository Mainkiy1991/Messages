import type { CallRecord } from "@messages/crypto";
import type { Language } from "../i18n.js";
import {
  callRecordIsMissed,
  callRecordMetaParts,
  callRecordTitle,
  type CallRecordDirection,
} from "../lib/call-view.js";

export type CallRecordViewProps = {
  record: CallRecord;
  direction: CallRecordDirection;
  createdAt: string;
  language: Language;
  canStartCall: boolean;
};

function PhoneIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.33 1.78.62 2.63a2 2 0 0 1-.45 2.11L8 9.66a16 16 0 0 0 6.34 6.34l1.2-1.28a2 2 0 0 1 2.11-.45c.85.29 1.73.5 2.63.62A2 2 0 0 1 22 16.92Z" />
    </svg>
  );
}

function VideoIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M15 10l4.5-3v10l-4.5-3z" />
      <rect x="3" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

/**
 * Inner view of a call record in the chat feed: a bold title, the direction
 * arrow with the time and talk length, and the handset or camera on the right.
 */
export function CallRecordView({
  record,
  direction,
  createdAt,
  language,
  canStartCall,
}: CallRecordViewProps) {
  const meta = callRecordMetaParts(record, direction, createdAt, language);
  const missed = callRecordIsMissed(record, direction);
  return (
    <div
      className={`call-record${missed ? " call-record-missed" : ""}`}
      data-testid="call-record"
      data-kind={record.kind}
      data-outcome={record.outcome}
    >
      <div className="call-record-body">
        <span className="call-record-title" data-testid="call-record-title">
          {callRecordTitle(record, direction, language)}
        </span>
        <span className="call-record-meta" data-testid="call-record-meta">
          <span className="call-record-arrow" data-testid="call-record-arrow">
            {meta.arrow}
          </span>{" "}
          {meta.text}
        </span>
      </div>
      <span
        className={`call-record-icon${canStartCall ? "" : " disabled"}`}
        data-testid="call-record-icon"
        data-kind={record.kind}
        data-disabled={canStartCall ? "false" : "true"}
        aria-hidden="true"
      >
        {record.kind === "video" ? <VideoIcon /> : <PhoneIcon />}
      </span>
    </div>
  );
}

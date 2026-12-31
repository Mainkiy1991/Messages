import { useState } from "react";
import type { Strings } from "../i18n.js";
import type { FileReason, FileState } from "../lib/file-machine.js";

export type WaitingFile = { name: string; size: number };

export function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function downloadReceivedFile(
  file: Blob,
  name: string,
  deps: {
    createObjectURL(blob: Blob): string;
    revokeObjectURL(url: string): void;
    createAnchor(): HTMLAnchorElement;
    appendAnchor(anchor: HTMLAnchorElement): void;
    schedule(callback: () => void): unknown;
  } = {
    createObjectURL: (blob) => URL.createObjectURL(blob),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    createAnchor: () => document.createElement("a"),
    appendAnchor: (anchor) => document.body.append(anchor),
    schedule: (callback) => window.setTimeout(callback, 1_000),
  },
) {
  const url = deps.createObjectURL(
    new Blob([file], { type: "application/octet-stream" }),
  );
  const anchor = deps.createAnchor();
  anchor.href = url;
  anchor.download = name;
  anchor.style.position = "fixed";
  anchor.style.left = "-10000px";
  anchor.style.top = "0";
  deps.appendAnchor(anchor);
  anchor.click();
  deps.schedule(() => {
    anchor.remove();
    deps.revokeObjectURL(url);
  });
}

export function FilePanel(props: {
  state: FileState;
  waiting: WaitingFile | null;
  label: string;
  receivedFile: Blob | null;
  t: Strings;
  onCancelWaiting(): void;
  onCancel(): void;
  onAccept(): void;
  onReject(): void;
  onDismiss(): void;
}) {
  const [savedTransfer, setSavedTransfer] = useState<string | null>(null);
  const state = props.state;
  if (state.phase === "idle" && !props.waiting) return null;
  const waiting = state.phase === "idle" ? props.waiting : null;
  const name = waiting?.name ?? (state.phase === "idle" ? "" : state.name);
  const size = waiting?.size ?? (state.phase === "idle" ? 0 : state.size);
  const receiverHasFile =
    state.phase === "ended" &&
    state.reason === "completed" &&
    Boolean(props.receivedFile);
  const saved = state.phase === "ended" && savedTransfer === state.transferId;
  const reason: FileReason = state.phase === "ended" ? state.reason : "failed";

  function saveFile() {
    if (!receiverHasFile || !props.receivedFile || state.phase !== "ended")
      return;
    downloadReceivedFile(props.receivedFile, state.name);
    setSavedTransfer(state.transferId);
  }

  return (
    <aside className="file-panel" data-testid="file-panel" aria-live="polite">
      <strong className="file-panel-peer">{props.label}</strong>
      <div className="file-panel-meta">
        <span className="file-panel-name">{name}</span>
        <span>{formatFileSize(size)}</span>
      </div>
      {waiting ? (
        <div className="file-panel-actions">
          <span>{props.t.fileWaiting}</span>
          <button className="secondary" onClick={props.onCancelWaiting}>
            {props.t.callCancel}
          </button>
        </div>
      ) : state.phase === "offering" ? (
        <div className="file-panel-actions">
          <span>{props.t.fileWaitingForAnswer}</span>
          <button className="secondary" onClick={props.onCancel}>
            {props.t.callCancel}
          </button>
        </div>
      ) : state.phase === "incoming" ? (
        <>
          <p className="file-ip-hint">{props.t.fileIpHint}</p>
          <div className="file-panel-actions">
            <button className="primary" onClick={props.onAccept}>
              {props.t.fileAccept}
            </button>
            <button className="secondary" onClick={props.onReject}>
              {props.t.fileReject}
            </button>
          </div>
        </>
      ) : state.phase === "accepted" ? (
        <div className="file-panel-actions">
          <span>{props.t.fileConnecting}</span>
          <button className="secondary" onClick={props.onCancel}>
            {props.t.callCancel}
          </button>
        </div>
      ) : state.phase === "transferring" ? (
        <div className="file-progress-wrap">
          <div className="file-progress-label">
            <span>{Math.floor((state.bytes / state.size) * 100)}%</span>
            <button className="secondary" onClick={props.onCancel}>
              {props.t.callCancel}
            </button>
          </div>
          <progress
            className="file-progress"
            max={state.size}
            value={state.bytes}
            aria-label={`${Math.floor((state.bytes / state.size) * 100)}%`}
          />
        </div>
      ) : receiverHasFile ? (
        <div className="file-panel-actions">
          {saved ? (
            <button className="secondary" onClick={props.onDismiss}>
              {props.t.fileClose}
            </button>
          ) : (
            <>
              <button className="primary" onClick={saveFile}>
                {props.t.fileSave}
              </button>
              <button className="secondary" onClick={props.onDismiss}>
                {props.t.fileCloseWithoutSave}
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="file-panel-actions">
          <span>{props.t[`fileEnd_${reason}`]}</span>
          <button className="secondary" onClick={props.onDismiss}>
            {props.t.fileClose}
          </button>
        </div>
      )}
    </aside>
  );
}

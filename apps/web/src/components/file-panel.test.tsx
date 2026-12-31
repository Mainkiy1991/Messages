import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { strings, type Language } from "../i18n.js";
import type { FileReason, FileState } from "../lib/file-machine.js";
import { downloadReceivedFile, FilePanel } from "./file-panel.js";

const peerId = "a".repeat(64);
const base = {
  label: "Alice",
  receivedFile: null,
  t: strings.en,
  onCancelWaiting: vi.fn(),
  onCancel: vi.fn(),
  onAccept: vi.fn(),
  onReject: vi.fn(),
  onDismiss: vi.fn(),
};
function markup(
  state: FileState,
  language: Language = "en",
  receivedFile: Blob | null = null,
) {
  return renderToStaticMarkup(
    <FilePanel
      {...base}
      state={state}
      waiting={null}
      t={strings[language]}
      receivedFile={receivedFile}
    />,
  );
}
describe("FilePanel", () => {
  it("renders the waiting, offering, incoming, accepted, and progress states", () => {
    expect(
      renderToStaticMarkup(
        <FilePanel
          {...base}
          state={{ phase: "idle" }}
          waiting={{ name: "notes.txt", size: 1024 }}
        />,
      ),
    ).toContain(strings.en.fileWaiting);
    expect(
      markup({
        phase: "offering",
        transferId: "1",
        peerId,
        name: "a.txt",
        size: 10,
      }),
    ).toContain(strings.en.fileWaitingForAnswer);
    const incoming = markup({
      phase: "incoming",
      transferId: "1",
      peerId,
      name: "a.txt",
      size: 10,
    });
    expect(incoming).toContain(strings.en.fileIpHint);
    expect(incoming).toContain(strings.en.fileAccept);
    expect(incoming).toContain(strings.en.fileReject);
    expect(
      markup({
        phase: "accepted",
        transferId: "1",
        peerId,
        name: "a.txt",
        size: 10,
      }),
    ).toContain(strings.en.fileConnecting);
    expect(
      markup({
        phase: "transferring",
        transferId: "1",
        peerId,
        name: "a.txt",
        size: 10,
        bytes: 5,
      }),
    ).toContain('aria-label="50%"');
  });

  it("shows a localized message and close action for every ended reason", () => {
    const reasons: FileReason[] = [
      "rejected",
      "cancelled",
      "no_answer",
      "answered_elsewhere",
      "disconnected",
      "offline",
      "busy",
      "not_allowed",
      "rate_limited",
      "failed",
      "completed",
      "no_connection",
    ];
    for (const language of ["ru", "en", "uk"] as const) {
      for (const reason of reasons) {
        const html = markup(
          {
            phase: "ended",
            transferId: "1",
            peerId,
            name: "a.txt",
            size: 10,
            reason,
          },
          language,
        );
        expect(html).toContain(strings[language][`fileEnd_${reason}`]);
        expect(html).toContain(strings[language].fileClose);
      }
    }
  });

  it("offers save and close-without-saving only for a received completed file", () => {
    const state: FileState = {
      phase: "ended",
      transferId: "1",
      peerId,
      name: "a.txt",
      size: 3,
      reason: "completed",
    };
    expect(markup(state, "en", new Blob(["abc"]))).toContain(
      strings.en.fileSave,
    );
    expect(markup(state, "en", new Blob(["abc"]))).toContain(
      strings.en.fileCloseWithoutSave,
    );
    expect(markup(state)).toContain(strings.en.fileEnd_completed);
  });

  it("downloads as an octet stream and releases the object URL", () => {
    const anchor = {
      href: "",
      download: "",
      hidden: false,
      style: { position: "", left: "", top: "" },
      click: vi.fn(),
      remove: vi.fn(),
    } as unknown as HTMLAnchorElement;
    let downloaded: Blob | undefined;
    let cleanup: (() => void) | undefined;
    const revoke = vi.fn();
    downloadReceivedFile(new Blob(["abc"], { type: "text/plain" }), "a.txt", {
      createObjectURL: (blob) => {
        downloaded = blob;
        return "blob:test";
      },
      revokeObjectURL: revoke,
      createAnchor: () => anchor,
      appendAnchor: vi.fn(),
      schedule: (callback) => {
        cleanup = callback;
      },
    });
    expect(downloaded?.type).toBe("application/octet-stream");
    expect(anchor.download).toBe("a.txt");
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(anchor.remove).not.toHaveBeenCalled();
    cleanup?.();
    expect(revoke).toHaveBeenCalledWith("blob:test");
    expect(anchor.remove).toHaveBeenCalledOnce();
  });
});

import { describe, expect, it } from "vitest";
import { FILE_MAX_BYTES } from "./file-envelope.js";
import {
  canAttachFile,
  canShowFilePanel,
  fileSelectionError,
} from "./file-compose.js";

describe("file composer rules", () => {
  it("shows attachment only in a direct chat and not in saved messages or edit mode", () => {
    expect(
      canAttachFile({
        screen: "home",
        activePeer: "peer",
        selfId: "me",
        editing: false,
      }),
    ).toBe(true);
    expect(
      canAttachFile({
        screen: "home",
        activePeer: "me",
        selfId: "me",
        editing: false,
      }),
    ).toBe(false);
    expect(
      canAttachFile({
        screen: "home",
        activePeer: "peer",
        selfId: "me",
        editing: true,
      }),
    ).toBe(false);
    expect(
      canAttachFile({
        screen: "locked",
        activePeer: "peer",
        selfId: "me",
        editing: false,
      }),
    ).toBe(false);
  });

  it("rejects empty and oversized files, calls, and concurrent transfers", () => {
    expect(
      fileSelectionError({ size: 0, callActive: false, transferBusy: false }),
    ).toBe("empty");
    expect(
      fileSelectionError({
        size: FILE_MAX_BYTES + 1,
        callActive: false,
        transferBusy: false,
      }),
    ).toBe("too_large");
    expect(
      fileSelectionError({
        size: FILE_MAX_BYTES,
        callActive: false,
        transferBusy: false,
      }),
    ).toBeNull();
    expect(
      fileSelectionError({ size: 1, callActive: true, transferBusy: false }),
    ).toBe("call_busy");
    expect(
      fileSelectionError({ size: 1, callActive: false, transferBusy: true }),
    ).toBe("busy");
  });

  it("keeps the transfer panel global while the PIN screen stays private", () => {
    expect(canShowFilePanel("home", true)).toBe(true);
    expect(canShowFilePanel("profile", true)).toBe(true);
    expect(canShowFilePanel("locked", true)).toBe(false);
    expect(canShowFilePanel("home", false)).toBe(false);
  });
});

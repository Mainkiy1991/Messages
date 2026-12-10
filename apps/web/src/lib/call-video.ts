export function applyVideoCodecPreferences(
  transceiver: RTCRtpTransceiver,
): void {
  try {
    if (
      typeof RTCRtpReceiver === "undefined" ||
      typeof RTCRtpReceiver.getCapabilities !== "function" ||
      typeof transceiver.setCodecPreferences !== "function"
    )
      return;
    const capabilities = RTCRtpReceiver.getCapabilities("video");
    if (!capabilities) return;
    const preferred = capabilities.codecs
      .filter((codec) => {
        const mime = codec.mimeType.toLowerCase();
        return (
          mime === "video/vp8" || mime === "video/h264" || mime === "video/rtx"
        );
      })
      .sort((left, right) => {
        const rank = (codec: RTCRtpCodec) => {
          const mime = codec.mimeType.toLowerCase();
          if (mime === "video/vp8") return 0;
          if (mime === "video/h264") return 1;
          return 2;
        };
        return rank(left) - rank(right);
      });
    if (preferred.length > 0) transceiver.setCodecPreferences(preferred);
  } catch {
    // Codec preference support varies by browser.
  }
}

export const CALL_STUN_URLS = ["stun:stun.cloudflare.com:3478"];
export const CALL_RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: CALL_STUN_URLS }],
  bundlePolicy: "max-bundle",
};
export const CALL_MAX_LOCAL_CANDIDATES = 25;
export const CALL_MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
  video: false,
};

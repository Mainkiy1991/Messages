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
export const CALL_VIDEO_CONSTRAINTS: MediaStreamConstraints = {
  video: {
    facingMode: "user",
    width: { ideal: 1280, max: 1280 },
    height: { ideal: 720, max: 720 },
    frameRate: { ideal: 30, max: 30 },
  },
};
export const CALL_VIDEO_MAX_BITRATE = 1_200_000;
export const CALL_VIDEO_MAX_FRAMERATE = 30;

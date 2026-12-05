// These allowlists protect the server from SSRF through forged push endpoints.
const exactPushHosts = [
  "fcm.googleapis.com",
  "web.push.apple.com",
  "updates.push.services.mozilla.com",
] as const;
const pushHostSuffixes = [
  ".push.services.mozilla.com",
  ".notify.windows.com",
] as const;

export function isAllowedPushEndpoint(value: string): boolean {
  if (value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  return (
    exactPushHosts.includes(hostname as (typeof exactPushHosts)[number]) ||
    pushHostSuffixes.some((suffix) => hostname.endsWith(suffix))
  );
}

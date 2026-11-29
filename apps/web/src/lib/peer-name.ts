import { contactLabel } from "./chat-controller.js";

export type PeerProfileName = { name: string; about: string };
export type PeerNameSource = "contact" | "profile" | "id";

export function peerDisplay(
  peerId: string,
  contacts: Record<string, string>,
  peerProfiles: Record<string, PeerProfileName>,
): { label: string; tail: string; source: PeerNameSource } {
  const tail = peerId.slice(-10);
  const contactName = contacts[peerId];
  if (contactName) return { label: contactName, tail, source: "contact" };
  const profileName = peerProfiles[peerId]?.name;
  if (profileName) return { label: profileName, tail, source: "profile" };
  return { label: contactLabel(peerId, {}), tail, source: "id" };
}

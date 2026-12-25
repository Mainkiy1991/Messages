import type { ChatControllerState, ChatMessage } from "./chat-controller.js";
import { canForward } from "./reply.js";

/** Narrow controller surface needed to forward messages. */
export type ForwardController = {
  getSnapshot(): Pick<ChatControllerState, "activePeer"> & {
    error?: string | undefined;
  };
  openChat(peerId: string): Promise<void>;
  sendText(
    text: string,
    replyTo?: undefined,
    forwarded?: boolean,
  ): Promise<void>;
};

export type ForwardableMessage = Pick<
  ChatMessage,
  "text" | "deleted" | "decryptFailed" | "replyTo" | "call"
>;

export type ForwardManyResult = { sent: number; total: number };

/** The server allows 60 sends per minute, so one forward batch stops at 30. */
export const FORWARD_MAX_MESSAGES = 30;

async function forwardOne(
  controller: ForwardController,
  targetPeerId: string,
  message: ForwardableMessage,
): Promise<boolean> {
  if (!canForward(message)) return false;
  if (controller.getSnapshot().activePeer !== targetPeerId) {
    try {
      await controller.openChat(targetPeerId);
    } catch {
      return false;
    }
  }
  if (controller.getSnapshot().activePeer !== targetPeerId) return false;
  try {
    await controller.sendText(message.text, undefined, true);
  } catch {
    return false;
  }
  return !controller.getSnapshot().error;
}

export async function forwardMessage(
  controller: ForwardController,
  targetPeerId: string,
  message: ForwardableMessage,
): Promise<void> {
  await forwardOne(controller, targetPeerId, message);
}

export async function forwardMessages(
  controller: ForwardController,
  targetPeerId: string,
  messages: readonly ForwardableMessage[],
): Promise<ForwardManyResult> {
  const total = messages.length;
  if (total === 0) return { sent: 0, total };
  let sent = 0;
  for (const message of messages.slice(0, FORWARD_MAX_MESSAGES)) {
    if (!(await forwardOne(controller, targetPeerId, message))) break;
    sent += 1;
  }
  return { sent, total };
}

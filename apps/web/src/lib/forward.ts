import type { ChatControllerState, ChatMessage } from "./chat-controller.js";
import { canForward } from "./reply.js";

/** Narrow controller surface needed to forward one message. */
export type ForwardController = {
  getSnapshot(): Pick<ChatControllerState, "activePeer">;
  openChat(peerId: string): Promise<void>;
  sendText(
    text: string,
    replyTo?: undefined,
    forwarded?: boolean,
  ): Promise<void>;
};

export type ForwardableMessage = Pick<
  ChatMessage,
  "text" | "deleted" | "decryptFailed" | "replyTo"
>;

export async function forwardMessage(
  controller: ForwardController,
  targetPeerId: string,
  message: ForwardableMessage,
): Promise<void> {
  if (!canForward(message)) return;
  if (controller.getSnapshot().activePeer !== targetPeerId) {
    await controller.openChat(targetPeerId);
  }
  await controller.sendText(message.text, undefined, true);
}

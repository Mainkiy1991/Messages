import {
  base64ToBytes,
  decryptContactBookFull,
  decryptHistoryEntry,
  decryptTextMessage,
  encryptContactBook,
  encryptHistoryEntry,
  encryptTextMessage,
  deriveProfileKey,
  decryptProfile,
  encryptProfile,
  unwrapProfileKey,
  wrapProfileKey,
  PROFILE_NAME_MAX_CHARS,
  PROFILE_ABOUT_MAX_CHARS,
  MAX_EDIT_REV,
  newClientMsgId,
  newReplayMessageId,
  type DecryptedMessage,
  type ReplyRef,
  type CallRecord,
  validateForwarded,
  validateReplyTo,
} from "@messages/crypto";
import { MAX_CONVERSATIONS } from "@messages/shared";
import {
  getContacts,
  getProfile,
  getProfiles,
  getPeerProfile,
  getConversations,
  getHistory,
  getHistoryAfter,
  getHistoryChangedAfter,
  updateMessage,
  deleteConversation,
  eraseConversation as eraseConversationRequest,
  deleteMessage as deleteMessageRow,
  hideMessageRows,
  putContacts,
  putProfile,
  putProfileShare,
  getDevices,
  revokeDevice as revokeDeviceRequest,
  revokeOtherDevices as revokeOtherDevicesRequest,
  type ContactBookResponse,
  type ConversationClear,
  type ConversationSummary,
  type HistoryMessage,
  type DevicesResponse,
  type RevokeOthersResponse,
  type ProfileResponse,
  type PeerProfileItem,
  type ProfilesPage,
} from "./api.js";
import { decryptDevices, type DeviceInfo } from "./devices.js";
import { indexedDbOutbox, type OutboxStore } from "./outbox.js";
import { type AccountKeys, type ServerSession } from "../session.js";
import {
  ApiError,
  DeviceRevokedError,
  type LogoutReason,
  getUserKeys,
  loginWithKeys,
  logoutFromServer,
  verifyUserKeys,
  type FetchLike,
  type UserKeys,
} from "./api.js";
import {
  ChatConnection,
  type IncomingFrame,
  type OutgoingFrame,
  type SocketState,
} from "./websocket.js";
import { CallMachine, type CallState } from "./call-machine.js";
import { FileMachine, type FileState } from "./file-machine.js";
import { CALL_RTC_CONFIG } from "./call-config.js";
import { CallMedia, type CallMediaDeps } from "./call-media.js";
import { CallRecorder } from "./call-recorder.js";
import { recordLoadFailure } from "./load-log.js";
import type { LoadFailureWhat } from "./load-log.js";

export type SendStatus = "sending" | "sent" | "delivered" | "read" | "error";
export type ChatMessage = {
  id: string;
  clientMsgId?: string;
  text: string;
  createdAt: string;
  direction: "in" | "out";
  status?: SendStatus;
  error?: string;
  decryptFailed?: boolean;
  frame?: OutgoingFrame;
  arrivalOrder: number;
  seq?: string;
  replayId?: string;
  replayAuthor?: string;
  countedUnread?: boolean;
  edited?: boolean;
  /** The row was erased on the server: the text is gone and stays gone. */
  deleted?: boolean;
  /** Edit revision of the row; absent or zero means the original text. */
  rev?: number;
  /** Decrypted send time, which stays the same after an edit. */
  sentAt?: number;
  replyTo?: ReplyRef;
  forwarded?: boolean;
  call?: CallRecord;
};
export type Chat = {
  peerId: string;
  messages: ChatMessage[];
  unreadCount: number;
  cleared?: boolean;
  hasMore?: boolean;
  loadingHistory?: boolean;
  historyLoadFailed?: boolean;
  historyLoaded?: boolean;
  historyStale?: boolean;
  historyAfterMore?: boolean;
  lastCreatedAt?: string;
};
export type ChatControllerState = {
  chats: Chat[];
  activePeer: string;
  connectionState: SocketState;
  error: string;
  contacts: Record<string, string>;
  contactNotes: Record<string, string>;
  contactsError: boolean;
  contactsReady: boolean;
  waking: boolean;
  presence: Record<string, { online: boolean; lastSeenAt: string | null }>;
  ownProfile: { name: string; about: string } | null;
  ownProfileReady: boolean;
  peerProfiles: Record<string, { name: string; about: string }>;
};
export type ProfileError =
  | "name_required"
  | "name_too_long"
  | "about_too_long"
  | "invalid_chars"
  | "profile_not_loaded"
  | "server_unavailable"
  | "save_failed";
export type ProfileResult = { ok: true } | { ok: false; error: ProfileError };
export type ContactError =
  | "invalid_id"
  | "own_id"
  | "contacts_not_loaded"
  | "name_required"
  | "name_too_long"
  | "name_invalid"
  | "note_too_long"
  | "note_invalid"
  | "not_a_contact"
  | "already_contact"
  | "limit_reached"
  | "book_too_large"
  | "user_not_found"
  | "bad_peer_key"
  | "server_unavailable"
  | "save_failed";
export type ContactResult = { ok: true } | { ok: false; error: ContactError };
const CONTACT_LIMIT = 1000;
export type ChatError =
  | "invalid_id"
  | "user_not_found"
  | "bad_peer_key"
  | "server_unavailable"
  | "invalid_text"
  | "send_failed";
/** Why an edit was rejected; the UI of the edit action is a separate task. */
export type SendEditError =
  | ChatError
  | "unknown_message"
  | "not_editable"
  | "edit_pending"
  | "edit_limit"
  | "message_deleted";
export type SendEditResult = { ok: true } | { ok: false; error: SendEditError };
/** Why deleting a message of your own was rejected; the basket hides these. */
export type SendDeleteError =
  ChatError | "unknown_message" | "not_deletable" | "delete_pending";
export type SendDeleteResult =
  { ok: true } | { ok: false; error: SendDeleteError };
/** Why hiding incoming messages was rejected; the confirmation shows one text. */
export type SendHideError =
  ChatError | "unknown_message" | "not_hideable" | "hide_pending";
export type SendHideResult = { ok: true } | { ok: false; error: SendHideError };
export type DevicesError =
  "network" | "rate_limited" | "not_found" | "failed" | "revoked" | "busy";
export type ListDevicesResult =
  { ok: true; devices: DeviceInfo[] } | { ok: false; error: DevicesError };
export type RevokeDeviceResult =
  { ok: true } | { ok: false; error: DevicesError };
export type RevokeOtherDevicesResult =
  { ok: true; revoked: number } | { ok: false; error: DevicesError };

export type ChatControllerDependencies = {
  fetcher?: FetchLike;
  login?: (keys: AccountKeys, fetcher?: FetchLike) => Promise<ServerSession>;
  onDeviceRevoked?: (reason: LogoutReason) => void | Promise<void>;
  fetchPeerKeys?: (
    peerId: string,
    token: string,
    fetcher?: FetchLike,
  ) => Promise<UserKeys>;
  logout?: (token: string, fetcher?: FetchLike) => Promise<void>;
  socketFactory?: (
    url: string,
  ) => Pick<WebSocket, "send" | "close" | "addEventListener">;
  random?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  sendTimeoutMs?: number;
  wakingTimeoutMs?: number;
  isVisible?: () => boolean;
  deferOutgoingUntilConversations?: boolean;
  now?: () => number;
  recordLoadFailure?: typeof recordLoadFailure;
  callMedia?: Partial<Omit<CallMediaDeps, "calls">>;
  pageWindow?: Pick<Window, "addEventListener" | "removeEventListener">;
  makeClientMsgId?: () => string;
  onChange?: (state: ChatControllerState) => void;
  getConversations?: (token: string) => Promise<{
    conversations: ConversationSummary[];
    cleared?: ConversationClear[];
  }>;
  deleteConversation?: (
    peerId: string,
    token: string,
  ) => Promise<{ clearedBeforeSeq: string }>;
  eraseConversation?: (
    peerId: string,
    token: string,
  ) => Promise<{ erased: number; clearedBeforeSeq: string }>;
  getHistory?: (
    peerId: string,
    token: string,
    before?: string,
  ) => Promise<{
    messages: HistoryMessage[];
    hasMore: boolean;
    peerReadUpToSeq?: string | null;
  }>;
  /** Rows changed after a change number, for catching up after a reconnect. */
  getHistoryChangedAfter?: (
    peerId: string,
    token: string,
    changedAfter: string,
  ) => Promise<{
    messages: HistoryMessage[];
    hasMore: boolean;
    peerReadUpToSeq?: string | null;
  }>;
  /** Replaces the content of your own row; the answer is an empty 204. */
  updateMessage?: (
    id: string,
    ciphertext: string,
    senderCopy: string,
    token: string,
  ) => Promise<void>;
  /** Erases the content of your own row; the answer is an empty 204. */
  deleteMessage?: (id: string, token: string) => Promise<void>;
  /** Hides incoming rows of the recipient; the answer names the new change. */
  hideMessages?: (
    ids: string[],
    token: string,
  ) => Promise<{ hidden: number; changeSeq: string | null }>;
  getContacts?: (token: string) => Promise<ContactBookResponse>;
  getProfile?: (token: string) => Promise<ProfileResponse>;
  putProfile?: (
    token: string,
    baseVersion: string,
    blob: string,
  ) => Promise<{ version: string }>;
  putProfileShare?: (
    token: string,
    peerId: string,
    wrap: string,
  ) => Promise<{ created: boolean }>;
  getPeerProfile?: (token: string, ownerId: string) => Promise<PeerProfileItem>;
  getProfiles?: (
    token: string,
    after: string | null,
    limit: number,
  ) => Promise<ProfilesPage>;
  getHistoryAfter?: (
    peerId: string,
    token: string,
    after: string,
  ) => Promise<{
    messages: HistoryMessage[];
    hasMore: boolean;
    peerReadUpToSeq?: string | null;
  }>;
  putContacts?: (
    token: string,
    version: string,
    blob: string,
  ) => Promise<{ version: string }>;
  getDevices?: (token: string) => Promise<DevicesResponse>;
  revokeDevice?: (deviceId: string, token: string) => Promise<void>;
  revokeOtherDevices?: (token: string) => Promise<RevokeOthersResponse>;
  outbox?: OutboxStore;
};

export class ChatController {
  private readonly connection: ChatConnection;
  readonly calls: CallMachine;
  readonly files: FileMachine;
  readonly callMedia: CallMedia;
  private readonly pageWindow?: Pick<
    Window,
    "addEventListener" | "removeEventListener"
  >;
  private readonly onPageHide = (): void => this.calls.pageHide();
  private readonly callListeners = new Set<(state: CallState) => void>();
  private readonly fileListeners = new Set<(state: FileState) => void>();
  private readonly callRecorder = new CallRecorder();
  private readonly peerKeys = new Map<string, Uint8Array>();
  private readonly peerKeyRequests = new Map<string, Promise<Uint8Array>>();
  private arrivalOrder = 0;
  private contactsVersion = "0";
  private conversationsLoaded = false;
  private contactsLoaded = false;
  private contactsWriting = 0;
  private contactsRefreshing = false;
  private contactsRefreshAgain = false;
  private contactsPendingVersion: bigint | null = null;
  private contactsPendingForce = false;
  private ownProfileVersion = "0";
  private profileWriting = 0;
  private profileRefreshing = false;
  private profileRefreshAgain = false;
  private profilePendingVersion: bigint | null = null;
  private profilePendingForce = false;
  private profileLoadPromise: Promise<void> | null = null;
  private peerProfileVersions = new Map<string, string>();
  private peerProfileRequests = new Map<string, Promise<void>>();
  private peerProfileAgain = new Set<string>();
  private profileShared = new Set<string>();
  private profileSharing = new Set<string>();
  private outboxLoaded = false;
  private accountDataLoading: Promise<void> | null = null;
  private accountDataLoadingStartedAt = 0;
  private accountDataWatchdog: ReturnType<typeof setTimeout> | null = null;
  private accountDataWatchdogAttempt = 0;
  private readonly accountDataRetryTimers = new Map<
    "conversations" | "contacts",
    ReturnType<typeof setTimeout>
  >();
  private readonly accountDataRetryAttempts = new Map<
    "conversations" | "contacts",
    number
  >();
  private readonly accountDataFailuresAfterResponse = new Map<
    "conversations" | "contacts",
    number
  >();
  private retryAccountDataAfterLoad = false;
  private stopped = false;
  private serverResponded = false;
  private wakingExpired = false;
  private wakingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sentReadMarkers = new Map<string, string>();
  private readonly peerReadMarkers = new Map<string, string>();
  /** Row IDs whose edit request is still on its way to the server. */
  private readonly pendingEdits = new Set<string>();
  /** Row IDs whose delete request is still on its way to the server. */
  private readonly pendingDeletes = new Set<string>();
  /** Row IDs whose hide request is still on its way to the server. */
  private readonly pendingHides = new Set<string>();
  private devicesOperationBusy = false;
  /** Highest change number of a chat whose rows are already applied here. */
  private readonly knownChangeSeqs = new Map<string, string>();
  /** Last change number the conversation list reported per chat. */
  private readonly serverChangeSeqs = new Map<string, string>();
  private readonly clearedBeforeSeqs = new Map<string, string>();
  private readonly conversationLastSeqs = new Map<string, bigint>();
  private readonly sessionLocalPeers = new Set<string>();
  private serverConversationPeers = new Set<string>();
  private readTimer: ReturnType<typeof setTimeout> | null = null;
  private historyRequests = new Map<string, Promise<boolean>>();
  private historyCatchupRequests = new Map<string, Promise<void>>();
  private changeCatchupRequests = new Map<string, Promise<void>>();
  private presencePeerSignature = "";
  private hasConnected = false;
  private readonly deferOutgoingUntilConversations: boolean;
  private state: ChatControllerState = {
    chats: [],
    activePeer: "",
    connectionState: "offline",
    error: "",
    contacts: {},
    contactNotes: {},
    contactsError: false,
    contactsReady: false,
    waking: false,
    presence: {},
    ownProfile: null,
    ownProfileReady: false,
    peerProfiles: {},
  };

  constructor(
    private readonly keys: AccountKeys,
    private readonly userId: string,
    session: ServerSession | null = null,
    private readonly deps: ChatControllerDependencies = {},
  ) {
    this.deferOutgoingUntilConversations =
      deps.deferOutgoingUntilConversations ?? false;
    this.connection = new ChatConnection(
      keys,
      session,
      {
        onState: (connectionState) => {
          this.calls?.socketState(connectionState === "connected");
          this.files?.socketState(connectionState === "connected");
          if (connectionState === "connected") this.markServerResponded();
          if (connectionState === "connected")
            this.scheduleAccountDataWatchdog();
          else if (connectionState === "offline") this.beginWaking();
          if (connectionState !== "connected" && this.hasConnected)
            this.connection.setSendingPaused(true);
          this.update({
            connectionState,
            ...(connectionState === "connected" ? {} : { presence: {} }),
          });
          if (
            connectionState === "connected" &&
            typeof window !== "undefined"
          ) {
            void this.loadAccountData();
            if (this.hasConnected) {
              void this.refreshHistoryHeads();
              void this.refreshContacts();
              void this.refreshProfiles();
            }
            this.hasConnected = true;
          }
        },
        onFrame: (frame) => this.handleFrame(frame),
        onSend: (clientMsgId) =>
          this.updateMessage(clientMsgId, (message) => ({
            ...message,
            status: mergeStatus(message.status, "sending"),
            error: undefined,
          })),
        onSendTimeout: (clientMsgId) =>
          this.updateMessage(clientMsgId, (message) => ({
            ...message,
            status: mergeStatus(message.status, "error"),
            error:
              message.status === "delivered" ||
              message.status === "read" ||
              message.status === "sent"
                ? undefined
                : "send_failed",
          })),
        onRevoked: deps.onDeviceRevoked,
      },
      {
        fetcher: deps.fetcher,
        login: async (...args) => {
          const session = await (deps.login ?? loginWithKeys)(...args);
          this.markServerResponded();
          return session;
        },
        socketFactory: deps.socketFactory,
        random: deps.random,
        setTimer: deps.setTimer,
        clearTimer: deps.clearTimer,
        sendTimeoutMs: deps.sendTimeoutMs,
      },
    );
    this.calls = new CallMachine({
      selfId: userId,
      encryptionPrivateKey: keys.encryption.privateKey,
      getPeerKey: (id) => this.getVerifiedPeerKey(id),
      sendFrame: (frame) => this.connection.sendCallSignal(frame),
      sendControl: (frame) => this.connection.sendCallControl(frame),
      ping: () => this.connection.ping(),
      reconnectServer: () => this.connection.reconnectNow(),
      onCallResumed: () => this.callMedia?.restartAfterResume(),
      now: deps.now,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
      onSignal: (signal) => {
        void this.callMedia.handleSignal(signal);
      },
      onChange: (state) => {
        const recorded = this.callRecorder.transition(
          state,
          (deps.now ?? Date.now)(),
        );
        if (recorded && !this.stopped)
          void this.sendMessage(
            recorded.peerId,
            recorded.call.kind === "video" ? "\u{1F4F9}" : "\u{1F4DE}",
            undefined,
            undefined,
            recorded.call,
            true,
          );
        this.callMedia.handleStateChange(state);
        for (const listener of this.callListeners) {
          try {
            listener(state);
          } catch {
            // A UI listener must not interrupt call state processing.
          }
        }
      },
    });
    this.files = new FileMachine({
      selfId: userId,
      encryptionPrivateKey: keys.encryption.privateKey,
      getPeerKey: (id) => this.getVerifiedPeerKey(id),
      sendFrame: (frame) => this.connection.sendFileSignal(frame),
      isCallActive: () =>
        this.calls.getState().phase !== "idle" &&
        this.calls.getState().phase !== "ended",
      now: deps.now,
      setTimer: deps.setTimer,
      clearTimer: deps.clearTimer,
      createPeerConnection:
        typeof RTCPeerConnection === "undefined"
          ? undefined
          : () => new RTCPeerConnection(CALL_RTC_CONFIG),
      onChange: (state) => {
        for (const listener of this.fileListeners) {
          try {
            listener(state);
          } catch {
            // A UI listener must not interrupt file state processing.
          }
        }
      },
    });
    this.callMedia = new CallMedia({ calls: this.calls, ...deps.callMedia });
    this.pageWindow =
      deps.pageWindow ?? (typeof window === "undefined" ? undefined : window);
    if (typeof this.pageWindow?.addEventListener === "function")
      this.pageWindow.addEventListener("pagehide", this.onPageHide);
    this.connection.setSendingPaused(this.deferOutgoingUntilConversations);
  }

  getSnapshot(): ChatControllerState {
    return this.state;
  }
  subscribeCalls(listener: (state: CallState) => void): () => void {
    this.callListeners.add(listener);
    return () => this.callListeners.delete(listener);
  }
  subscribeFiles(listener: (state: FileState) => void): () => void {
    this.fileListeners.add(listener);
    return () => this.fileListeners.delete(listener);
  }
  currentToken(): string | null {
    return this.connection.currentToken();
  }
  start(): void {
    this.stopped = false;
    if (typeof window !== "undefined") void this.loadAccountData();
    this.connection.start();
  }

  private async loadAccountData(): Promise<void> {
    if (this.accountDataLoading) return this.accountDataLoading;
    this.accountDataLoadingStartedAt = Date.now();
    const loading = (async () => {
      if (!this.outboxLoaded) {
        let loaded: boolean | undefined;
        try {
          loaded = await this.withTimeout(this.loadOutbox(), 4_000);
        } catch {
          loaded = false;
        }
        if (loaded) this.outboxLoaded = true;
      }
      if (this.conversationsLoaded && this.contactsLoaded && this.outboxLoaded)
        return;
      let session: ServerSession;
      const sessionStartedAt = (this.deps.now ?? Date.now)();
      try {
        session = await this.connection.ensureSession();
      } catch (error) {
        if (!(error instanceof DeviceRevokedError) && !this.stopped)
          this.recordLoadFailure("session", error, sessionStartedAt);
        if (
          !(error instanceof DeviceRevokedError) &&
          !this.isRetryableAccountError(error)
        )
          this.scheduleAccountRetry("conversations");
        if (this.isRetryableAccountError(error)) {
          if (!this.conversationsLoaded)
            this.scheduleAccountRetry("conversations");
          if (!this.contactsLoaded) this.scheduleAccountRetry("contacts");
        }
        return;
      }
      if (!this.conversationsLoaded)
        await this.loadConversations(session.token);
      if (!this.contactsLoaded) await this.loadContacts(session.token);
      if (this.conversationsLoaded && this.contactsLoaded) {
        this.clearAccountDataWatchdog();
        void this.loadProfiles();
      }
      if (this.conversationsLoaded) {
        await this.flushOutbox();
      }
    })().finally(() => {
      if (this.accountDataLoading === loading) this.accountDataLoading = null;
      if (this.retryAccountDataAfterLoad && !this.stopped) {
        this.retryAccountDataAfterLoad = false;
        void this.loadAccountData();
      }
    });
    this.accountDataLoading = loading;
    return loading;
  }

  private recordLoadFailure(
    what: LoadFailureWhat,
    error: unknown,
    startedAt: number,
  ): void {
    const navigatorOnline =
      typeof navigator === "undefined" || navigator.onLine !== false;
    const visible =
      typeof document === "undefined" || document.visibilityState === "visible";
    try {
      (this.deps.recordLoadFailure ?? recordLoadFailure)({
        what,
        error,
        durationMs: Math.max(0, (this.deps.now ?? Date.now)() - startedAt),
        online: navigatorOnline,
        visible,
        ws: this.state.connectionState,
      });
    } catch {
      // An injected logger must not interfere with loading either.
    }
  }

  private async loadOutbox(): Promise<boolean> {
    try {
      const queued = await (this.deps.outbox ?? indexedDbOutbox).list(
        this.userId,
      );
      for (const frame of queued) {
        let text = "";
        let replayId: string | undefined;
        let rev: number | undefined;
        let sentAt: number | undefined;
        let replyTo: ReplyRef | undefined;
        let forwarded: boolean | undefined;
        let call: CallRecord | undefined;
        let createdAt = new Date().toISOString();
        let decryptFailed = false;
        /* Rows of the old mechanisms leave the queue instead of sending. */
        let dropFrame = false;
        try {
          const decrypted = decryptHistoryEntry({
            historyKey: this.keys.historyKey,
            clientMsgId: frame.clientMsgId,
            peerId: frame.to,
            senderId: this.userId,
            entry: frame.senderCopy,
          });
          /* Only a text row of the current protocol is worth sending again. */
          if (decrypted.type && decrypted.type !== "text") {
            dropFrame = true;
          } else {
            text = decrypted.text ?? "";
            replayId = decrypted.id;
            rev = decrypted.rev ?? 0;
            sentAt = decrypted.sentAt;
            replyTo = decrypted.replyTo;
            forwarded = decrypted.forwarded;
            call = decrypted.call;
            if (decrypted.sentAt !== undefined)
              createdAt = new Date(decrypted.sentAt).toISOString();
          }
        } catch {
          decryptFailed = true;
        }
        if (dropFrame) {
          try {
            await (this.deps.outbox ?? indexedDbOutbox).remove(
              this.userId,
              frame.clientMsgId,
            );
          } catch {
            console.warn("Could not remove a queued row of an old mechanism");
          }
          continue;
        }
        this.upsertMessage(frame.to, {
          id: frame.clientMsgId,
          clientMsgId: frame.clientMsgId,
          ...(replayId ? { replayId, replayAuthor: this.userId } : {}),
          text,
          createdAt,
          direction: "out",
          status: "sending",
          frame,
          ...(rev ? { rev, edited: true } : {}),
          ...(sentAt !== undefined ? { sentAt } : {}),
          ...(replyTo === undefined ? {} : { replyTo }),
          ...(forwarded === true ? { forwarded: true } : {}),
          ...(call === undefined ? {} : { call }),
          ...(decryptFailed ? { decryptFailed: true } : {}),
          arrivalOrder: this.arrivalOrder++,
        });
      }
      return true;
    } catch {
      this.update({ error: "server_unavailable" });
      throw new Error("Outbox load failed");
    }
  }

  private async flushOutbox(): Promise<void> {
    try {
      const queued = await this.withTimeout(
        (this.deps.outbox ?? indexedDbOutbox).list(this.userId),
        4_000,
      );
      if (queued) for (const frame of queued) this.connection.send(frame);
    } catch {
      this.update({ error: "server_unavailable" });
    } finally {
      this.connection.setSendingPaused(false);
    }
  }

  private withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
  ): Promise<T | undefined> {
    const setTimer = this.deps.setTimer ?? globalThis.setTimeout;
    const clearTimer = this.deps.clearTimer ?? globalThis.clearTimeout;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimer(() => resolve(undefined), timeoutMs);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimer(timer);
    });
  }

  private reconcileConversations(summaries: Chat[]): Chat[] {
    const serverPeers = new Set(summaries.map((chat) => chat.peerId));
    const previousServerPeers = this.serverConversationPeers;
    const existingChats = this.state.chats.filter(
      (chat) =>
        chat.peerId === this.userId ||
        serverPeers.has(chat.peerId) ||
        chat.messages.some((message) => !message.seq) ||
        (this.sessionLocalPeers.has(chat.peerId) &&
          !this.serverConversationPeers.has(chat.peerId)),
    );
    for (const peerId of previousServerPeers)
      if (!serverPeers.has(peerId) && peerId !== this.userId)
        this.forgetConversationState(peerId);
    this.serverConversationPeers = serverPeers;
    return sortChats(mergeChats(existingChats, summaries));
  }

  private async loadConversations(token: string): Promise<void> {
    const get =
      this.deps.getConversations ??
      ((value: string) => getConversations(value, this.deps.fetcher));
    const startedAt = (this.deps.now ?? Date.now)();
    try {
      const result = await this.withFreshSession(token, get);
      if (this.stopped) return;
      for (const cleared of result.cleared ?? []) {
        await this.applyConversationClear(
          cleared.peerId,
          cleared.clearedBeforeSeq,
          cleared.hidden === true,
          true,
        );
      }
      for (const item of result.conversations)
        this.serverChangeSeqs.set(item.peerId, item.lastChangeSeq ?? "0");
      for (const item of result.conversations) {
        if (typeof item.lastSeq === "string" && /^\d+$/u.test(item.lastSeq))
          this.conversationLastSeqs.set(item.peerId, BigInt(item.lastSeq));
        else this.conversationLastSeqs.delete(item.peerId);
      }
      const chats = result.conversations.map((item) => ({
        peerId: item.peerId,
        messages: [],
        unreadCount:
          item.peerId === this.userId || item.peerId === this.state.activePeer
            ? 0
            : Number.isInteger(item.unreadCount) &&
                item.unreadCount! >= 0 &&
                item.unreadCount! <= 999
              ? item.unreadCount!
              : 0,
        hasMore: true,
        lastCreatedAt: item.lastCreatedAt,
        cleared: item.cleared === true,
      }));
      const reconciled = this.reconcileConversations(chats);
      this.update({
        chats: reconciled,
        ...(this.state.activePeer &&
        this.state.activePeer !== this.userId &&
        !reconciled.some((chat) => chat.peerId === this.state.activePeer)
          ? { activePeer: "" }
          : {}),
      });
      this.conversationsLoaded = true;
      this.accountDataFailuresAfterResponse.delete("conversations");
      this.resetAccountRetry("conversations");
      void this.loadRecentPreviews(chats.map((chat) => chat.peerId));
      const activePeer = this.state.activePeer;
      const activeChat = this.state.chats.find(
        (chat) => chat.peerId === activePeer,
      );
      if (activeChat && !activeChat.historyLoaded && !isClearedChat(activeChat))
        void this.loadHistory(activePeer, { silent: true });
    } catch (error) {
      this.recordAccountFailure("conversations");
      if (error instanceof DeviceRevokedError) return;
      if (!this.stopped)
        this.recordLoadFailure("conversations", error, startedAt);
      if (this.isRetryableAccountError(error))
        this.scheduleAccountRetry("conversations");
      else this.update({ error: "server_unavailable" });
    }
  }

  private async loadRecentPreviews(peerIds: string[]): Promise<void> {
    const candidates = peerIds
      .slice(0, 20)
      .filter((peerId) =>
        this.state.chats.some(
          (chat) =>
            chat.peerId === peerId &&
            chat.messages.length === 0 &&
            !isClearedChat(chat) &&
            chat.hasMore !== false &&
            peerId !== this.state.activePeer,
        ),
      );
    let next = 0;
    const workers = Array.from(
      { length: Math.min(3, candidates.length) },
      async () => {
        while (next < candidates.length && !this.stopped) {
          const peerId = candidates[next++];
          if (peerId) await this.loadHistory(peerId, { silent: true });
        }
      },
    );
    await Promise.all(workers);
  }

  private async loadContacts(token: string): Promise<void> {
    const get =
      this.deps.getContacts ??
      ((value: string) => getContacts(value, this.deps.fetcher));
    const startedAt = (this.deps.now ?? Date.now)();
    try {
      const book = await this.withFreshSession(token, get);
      if (this.stopped) return;
      let contacts: Record<string, string> = {};
      let contactNotes: Record<string, string> = {};
      if (book.blob) {
        ({ contacts, notes: contactNotes } = decryptContactBookFull({
          historyKey: this.keys.historyKey,
          blob: book.blob,
        }));
      }
      this.contactsVersion = book.version;
      this.update({
        contacts,
        contactNotes,
        contactsError: false,
        contactsReady: true,
      });
      this.contactsLoaded = true;
      this.accountDataFailuresAfterResponse.delete("contacts");
      this.resetAccountRetry("contacts");
    } catch (error) {
      if (this.stopped) return;
      this.recordAccountFailure("contacts");
      if (error instanceof DeviceRevokedError) return;
      this.recordLoadFailure("contacts", error, startedAt);
      if (this.isRetryableAccountError(error))
        this.scheduleAccountRetry("contacts");
      else this.contactsLoaded = true;
    }
  }

  private async withFreshSession<T>(
    token: string,
    request: (token: string) => Promise<T>,
  ): Promise<T> {
    try {
      const result = await request(token);
      this.markServerResponded();
      return result;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      const session = await this.connection.refreshSession();
      const result = await request(session.token);
      this.markServerResponded();
      return result;
    }
  }

  private async refreshContacts(): Promise<void> {
    if (this.stopped) return;
    if (this.contactsWriting > 0) {
      this.contactsPendingForce = true;
      return;
    }
    if (!this.contactsLoaded) return;
    if (this.contactsRefreshing) {
      this.contactsRefreshAgain = true;
      return;
    }
    this.contactsRefreshing = true;
    try {
      const session = await this.connection.ensureSession();
      const get =
        this.deps.getContacts ??
        ((token: string) => getContacts(token, this.deps.fetcher));
      const book = await get(session.token);
      if (
        this.stopped ||
        typeof book.version !== "string" ||
        !/^\d{1,19}$/u.test(book.version)
      )
        return;
      const version = BigInt(book.version);
      if (this.contactsWriting > 0) {
        if (
          this.contactsPendingVersion === null ||
          version > this.contactsPendingVersion
        )
          this.contactsPendingVersion = version;
        return;
      }
      if (
        typeof book.blob !== "string" ||
        version <= BigInt(this.contactsVersion)
      )
        return;
      const { contacts, notes: contactNotes } = decryptContactBookFull({
        historyKey: this.keys.historyKey,
        blob: book.blob,
      });
      if (this.stopped) return;
      if (this.contactsWriting > 0) {
        if (
          this.contactsPendingVersion === null ||
          version > this.contactsPendingVersion
        )
          this.contactsPendingVersion = version;
        return;
      }
      if (version <= BigInt(this.contactsVersion)) return;
      this.contactsVersion = book.version;
      this.update({ contacts, contactNotes });
    } catch {
      // Background refreshes are retried on the next frame or reconnect.
    } finally {
      this.contactsRefreshing = false;
      if (this.contactsRefreshAgain) {
        this.contactsRefreshAgain = false;
        void this.refreshContacts();
      }
    }
  }

  private loadProfiles(): Promise<void> {
    if (this.profileLoadPromise) return this.profileLoadPromise;
    this.profileLoadPromise = (async () => {
      await this.refreshOwnProfile();
      let after: string | null = null;
      for (let pageNumber = 0; pageNumber < 20 && !this.stopped; pageNumber++) {
        const session = await this.connection.ensureSession();
        const get =
          this.deps.getProfiles ??
          ((token, cursor, limit) =>
            getProfiles(token, cursor, limit, this.deps.fetcher));
        const page = await this.withFreshSession(session.token, (token) =>
          get(token, after, 100),
        );
        await this.applyPeerProfilePage(page);
        if (!page.nextAfter || page.nextAfter === after) break;
        after = page.nextAfter;
      }
    })()
      .catch(() => {})
      .finally(() => {
        this.profileLoadPromise = null;
      });
    return this.profileLoadPromise;
  }

  async reloadProfiles(): Promise<void> {
    await this.loadProfiles();
  }

  private async refreshProfiles(): Promise<void> {
    await this.loadProfiles();
  }

  private async applyPeerProfilePage(page: ProfilesPage): Promise<void> {
    for (let start = 0; start < page.items.length; start += 4) {
      const accepted: Array<{
        ownerId: string;
        version: string;
        profile: { name: string; about: string };
      }> = [];
      await Promise.all(
        page.items.slice(start, start + 4).map(async (item) => {
          try {
            const version = this.validProfileVersion(item.version);
            if (
              !version ||
              item.ownerId === this.userId ||
              version <=
                BigInt(this.peerProfileVersions.get(item.ownerId) ?? "0")
            )
              return;
            const key = await this.getVerifiedPeerKey(item.ownerId);
            const profileKey = unwrapProfileKey({
              recipientEncryptionPrivateKey: this.keys.encryption.privateKey,
              ownerEncryptionPublicKey: key,
              ownerId: item.ownerId,
              recipientId: this.userId,
              wrap: item.wrap,
            });
            const profile = decryptProfile({
              profileKey,
              ownerId: item.ownerId,
              blob: item.blob,
            });
            accepted.push({
              ownerId: item.ownerId,
              version: item.version,
              profile,
            });
          } catch {
            /* Invalid or inaccessible profiles are skipped. */
          }
        }),
      );
      if (!accepted.length || this.stopped) continue;
      const peerProfiles = { ...this.state.peerProfiles };
      for (const item of accepted) {
        if (
          BigInt(item.version) <=
          BigInt(this.peerProfileVersions.get(item.ownerId) ?? "0")
        )
          continue;
        peerProfiles[item.ownerId] = item.profile;
        this.peerProfileVersions.set(item.ownerId, item.version);
      }
      this.update({ peerProfiles });
    }
  }

  private validProfileVersion(value: unknown): bigint | null {
    return typeof value === "string" && /^\d{1,19}$/u.test(value)
      ? BigInt(value)
      : null;
  }

  private async refreshOwnProfile(): Promise<void> {
    if (this.stopped) return;
    if (this.profileWriting > 0) {
      this.profilePendingForce = true;
      return;
    }
    if (this.profileRefreshing) {
      this.profileRefreshAgain = true;
      return;
    }
    this.profileRefreshing = true;
    try {
      const session = await this.connection.ensureSession();
      const get =
        this.deps.getProfile ??
        ((token) => getProfile(token, this.deps.fetcher));
      const response = await this.withFreshSession(session.token, get);
      const version = this.validProfileVersion(response.version);
      if (version === null || this.stopped) return;
      if (this.profileWriting > 0) {
        if (
          this.profilePendingVersion === null ||
          version > this.profilePendingVersion
        )
          this.profilePendingVersion = version;
        return;
      }
      if (response.blob === null && response.version === "0") {
        if (version < BigInt(this.ownProfileVersion)) return;
        if (version > BigInt(this.ownProfileVersion))
          this.ownProfileVersion = response.version;
        if (!this.state.ownProfileReady || this.state.ownProfile !== null)
          this.update({ ownProfile: null, ownProfileReady: true });
        return;
      }
      if (
        typeof response.blob !== "string" ||
        version <= BigInt(this.ownProfileVersion)
      )
        return;
      const ownProfile = decryptProfile({
        profileKey: deriveProfileKey(this.keys.historyKey),
        ownerId: this.userId,
        blob: response.blob,
      });
      if (
        this.stopped ||
        this.profileWriting > 0 ||
        version <= BigInt(this.ownProfileVersion)
      )
        return;
      this.ownProfileVersion = response.version;
      this.update({ ownProfile, ownProfileReady: true });
    } catch {
      /* Background profile reads fail silently. */
    } finally {
      this.profileRefreshing = false;
      if (this.profileRefreshAgain) {
        this.profileRefreshAgain = false;
        void this.refreshOwnProfile();
      }
    }
  }

  private async refreshPeerProfile(ownerId: string): Promise<void> {
    if (this.stopped) return;
    const running = this.peerProfileRequests.get(ownerId);
    if (running) {
      this.peerProfileAgain.add(ownerId);
      return running;
    }
    const request = (async () => {
      try {
        const session = await this.connection.ensureSession();
        const get =
          this.deps.getPeerProfile ??
          ((token, id) => getPeerProfile(token, id, this.deps.fetcher));
        const item = await this.withFreshSession(session.token, (token) =>
          get(token, ownerId),
        );
        const version = this.validProfileVersion(item.version);
        if (
          !version ||
          item.ownerId !== ownerId ||
          version <= BigInt(this.peerProfileVersions.get(ownerId) ?? "0") ||
          this.stopped
        )
          return;
        const key = await this.getVerifiedPeerKey(ownerId);
        const profileKey = unwrapProfileKey({
          recipientEncryptionPrivateKey: this.keys.encryption.privateKey,
          ownerEncryptionPublicKey: key,
          ownerId,
          recipientId: this.userId,
          wrap: item.wrap,
        });
        const profile = decryptProfile({
          profileKey,
          ownerId,
          blob: item.blob,
        });
        if (
          this.stopped ||
          version <= BigInt(this.peerProfileVersions.get(ownerId) ?? "0")
        )
          return;
        this.peerProfileVersions.set(ownerId, item.version);
        this.update({
          peerProfiles: { ...this.state.peerProfiles, [ownerId]: profile },
        });
      } catch {
        /* Missing or inaccessible profiles fail silently. */
      }
    })();
    this.peerProfileRequests.set(ownerId, request);
    try {
      await request;
    } finally {
      this.peerProfileRequests.delete(ownerId);
      if (this.peerProfileAgain.delete(ownerId))
        void this.refreshPeerProfile(ownerId);
    }
  }

  async saveOwnProfile(
    nameInput: string,
    aboutInput = "",
  ): Promise<ProfileResult> {
    if (!this.state.ownProfileReady)
      return { ok: false, error: "profile_not_loaded" };
    const name = nameInput.trim();
    const about = aboutInput.trim();
    if (!name) return { ok: false, error: "name_required" };
    if (Array.from(name).length > PROFILE_NAME_MAX_CHARS)
      return { ok: false, error: "name_too_long" };
    if (Array.from(about).length > PROFILE_ABOUT_MAX_CHARS)
      return { ok: false, error: "about_too_long" };
    let blob: string;
    try {
      blob = encryptProfile({
        profileKey: deriveProfileKey(this.keys.historyKey),
        ownerId: this.userId,
        name,
        about,
      });
    } catch (error) {
      if (error instanceof TypeError)
        return { ok: false, error: "invalid_chars" };
      return { ok: false, error: "save_failed" };
    }
    this.profileWriting++;
    try {
      const session = await this.connection.ensureSession();
      const put =
        this.deps.putProfile ??
        ((token, base, value) =>
          putProfile(token, base, value, this.deps.fetcher));
      let baseVersion = this.ownProfileVersion;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const result = await this.withFreshSession(session.token, (token) =>
            put(token, baseVersion, blob),
          );
          this.ownProfileVersion = result.version;
          this.update({ ownProfile: { name, about }, ownProfileReady: true });
          return { ok: true };
        } catch (error) {
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            error.code === "version_conflict"
          ) {
            const version = this.validProfileVersion(error.data?.version);
            if (version === null) return { ok: false, error: "save_failed" };
            baseVersion = String(version);
            continue;
          }
          if (
            error instanceof TypeError ||
            (error instanceof ApiError &&
              (error.status === 0 || error.code === "network_timeout"))
          )
            return { ok: false, error: "server_unavailable" };
          return { ok: false, error: "save_failed" };
        }
      }
      return { ok: false, error: "save_failed" };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof TypeError ||
          (error instanceof ApiError && error.status === 0)
            ? "server_unavailable"
            : "save_failed",
      };
    } finally {
      this.profileWriting--;
      if (this.profileWriting === 0) {
        const shouldRefresh =
          this.profilePendingForce ||
          (this.profilePendingVersion !== null &&
            this.profilePendingVersion > BigInt(this.ownProfileVersion));
        this.profilePendingForce = false;
        this.profilePendingVersion = null;
        if (shouldRefresh) void this.refreshOwnProfile();
      }
    }
  }

  private async shareProfileWith(peerId: string): Promise<void> {
    if (
      peerId === this.userId ||
      this.stopped ||
      this.profileShared.has(peerId) ||
      this.profileSharing.has(peerId)
    )
      return;
    this.profileSharing.add(peerId);
    try {
      const key = await this.getVerifiedPeerKey(peerId);
      const wrap = wrapProfileKey({
        ownerEncryptionPrivateKey: this.keys.encryption.privateKey,
        recipientEncryptionPublicKey: key,
        ownerId: this.userId,
        recipientId: peerId,
        profileKey: deriveProfileKey(this.keys.historyKey),
      });
      const session = await this.connection.ensureSession();
      const put =
        this.deps.putProfileShare ??
        ((token, id, value) =>
          putProfileShare(token, id, value, this.deps.fetcher));
      await this.withFreshSession(session.token, (token) =>
        put(token, peerId, wrap),
      );
      this.profileShared.add(peerId);
    } catch {
      /* Sharing is best effort and retried on the next action. */
    } finally {
      this.profileSharing.delete(peerId);
    }
  }

  private beginWaking(): void {
    if (
      this.stopped ||
      this.serverResponded ||
      this.wakingExpired ||
      this.state.waking
    )
      return;
    this.update({ waking: true });
    const setTimer = this.deps.setTimer ?? globalThis.setTimeout;
    this.wakingTimer = setTimer(() => {
      this.wakingTimer = null;
      if (!this.stopped && !this.serverResponded) {
        this.wakingExpired = true;
        this.update({ waking: false });
      }
    }, this.deps.wakingTimeoutMs ?? WAKING_TIMEOUT_MS);
  }

  private markServerResponded(): void {
    const firstResponse = !this.serverResponded;
    this.serverResponded = true;
    this.wakingExpired = false;
    if (this.wakingTimer)
      (this.deps.clearTimer ?? globalThis.clearTimeout)(this.wakingTimer);
    this.wakingTimer = null;
    if (this.state.waking) this.update({ waking: false });
    if (!firstResponse) return;
    const hadRetries = this.accountDataRetryTimers.size > 0;
    for (const resource of ["conversations", "contacts"] as const) {
      const timer = this.accountDataRetryTimers.get(resource);
      if (timer) (this.deps.clearTimer ?? globalThis.clearTimeout)(timer);
      this.accountDataRetryTimers.delete(resource);
    }
    if (hadRetries) {
      if (this.accountDataLoading) this.retryAccountDataAfterLoad = true;
      else void this.loadAccountData();
    }
  }

  private recordAccountFailure(resource: "conversations" | "contacts"): void {
    if (!this.serverResponded) return;
    const failures =
      (this.accountDataFailuresAfterResponse.get(resource) ?? 0) + 1;
    this.accountDataFailuresAfterResponse.set(resource, failures);
    if (resource === "contacts") this.update({ contactsError: failures >= 2 });
  }

  private isRetryableAccountError(error: unknown): boolean {
    if (error instanceof DeviceRevokedError) return false;
    if (
      error instanceof DOMException &&
      (error.name === "AbortError" || error.name === "TimeoutError")
    )
      return true;
    if (error instanceof ApiError)
      return error.status === 0 || error.status === 401 || error.status >= 500;
    return error instanceof TypeError;
  }

  private scheduleAccountRetry(resource: "conversations" | "contacts"): void {
    if (this.stopped || this.accountDataRetryTimers.has(resource)) return;
    this.beginWaking();
    const attempt = this.accountDataRetryAttempts.get(resource) ?? 0;
    const delay = Math.min(60_000, 2_000 * 2 ** attempt);
    this.accountDataRetryAttempts.set(resource, attempt + 1);
    const setTimer = this.deps.setTimer ?? globalThis.setTimeout;
    const timer = setTimer(() => {
      this.accountDataRetryTimers.delete(resource);
      if (this.stopped) return;
      if (resource === "conversations" && this.conversationsLoaded)
        void this.refreshHistoryHeads();
      else if (this.accountDataLoading) this.retryAccountDataAfterLoad = true;
      else void this.loadAccountData();
    }, delay);
    this.accountDataRetryTimers.set(resource, timer);
  }

  private scheduleAccountDataWatchdog(): void {
    if (this.accountDataWatchdog !== null || this.stopped) return;
    const delays = [20_000, 40_000, 60_000];
    const delay = delays[Math.min(this.accountDataWatchdogAttempt, 2)]!;
    this.accountDataWatchdogAttempt++;
    const setTimer = this.deps.setTimer ?? globalThis.setTimeout;
    this.accountDataWatchdog = setTimer(() => {
      this.accountDataWatchdog = null;
      if (this.stopped) return;
      if (this.conversationsLoaded && this.contactsLoaded) {
        this.accountDataWatchdogAttempt = 0;
        return;
      }
      if (
        !this.accountDataLoading ||
        Date.now() - this.accountDataLoadingStartedAt >= 20_000
      ) {
        this.accountDataLoading = null;
        void this.loadAccountData();
      }
      this.scheduleAccountDataWatchdog();
    }, delay);
  }

  private clearAccountDataWatchdog(): void {
    if (this.accountDataWatchdog !== null)
      (this.deps.clearTimer ?? globalThis.clearTimeout)(
        this.accountDataWatchdog,
      );
    this.accountDataWatchdog = null;
    this.accountDataWatchdogAttempt = 0;
  }

  private resetAccountRetry(resource: "conversations" | "contacts"): void {
    const timer = this.accountDataRetryTimers.get(resource);
    if (timer) (this.deps.clearTimer ?? globalThis.clearTimeout)(timer);
    this.accountDataRetryTimers.delete(resource);
    this.accountDataRetryAttempts.delete(resource);
  }

  async loadHistory(
    peerId = this.state.activePeer,
    options: { silent?: boolean } = {},
  ): Promise<void> {
    const pending = this.historyRequests.get(peerId);
    if (pending) {
      const succeeded = await pending;
      if (!options.silent && !succeeded) return this.loadHistory(peerId);
      return;
    }
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (
      !chat ||
      isClearedChat(chat) ||
      chat.loadingHistory ||
      chat.hasMore === false ||
      this.historyRequests.has(peerId)
    )
      return;
    const request = this.fetchHistory(peerId, chat, options.silent ?? false);
    this.historyRequests.set(peerId, request);
    await request;
  }

  async loadHistoryForSearch(peerId: string): Promise<boolean> {
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (!chat || isClearedChat(chat)) return false;
    if (chat.historyStale) {
      await this.loadMissedHistory(peerId);
      const caughtUp = this.state.chats.find((item) => item.peerId === peerId);
      if (!caughtUp || caughtUp.historyLoadFailed) return false;
    }
    const updated = this.state.chats.find((item) => item.peerId === peerId);
    if (updated && updated.hasMore !== false)
      await this.loadHistory(peerId, { silent: true });
    const loaded = this.state.chats.find((item) => item.peerId === peerId);
    return Boolean(
      loaded && !isClearedChat(loaded) && !loaded.historyLoadFailed,
    );
  }

  private loadMissedHistory(peerId: string): Promise<void> {
    const pending = this.historyCatchupRequests.get(peerId);
    if (pending) return pending;
    const request = this.fetchMissedHistory(peerId).finally(() => {
      this.historyCatchupRequests.delete(peerId);
    });
    this.historyCatchupRequests.set(peerId, request);
    return request;
  }

  /** Change numbers are decimal strings; a missing value means zero. */
  private knownChangeSeq(peerId: string): string {
    return this.knownChangeSeqs.get(peerId) ?? "0";
  }

  private raiseKnownChangeSeq(peerId: string, value?: string | null): void {
    if (typeof value !== "string" || !/^\d+$/u.test(value)) return;
    if (BigInt(value) > BigInt(this.knownChangeSeq(peerId)))
      this.knownChangeSeqs.set(peerId, value);
  }

  private hasPendingChanges(peerId: string): boolean {
    const server = this.serverChangeSeqs.get(peerId) ?? "0";
    return BigInt(server) > BigInt(this.knownChangeSeq(peerId));
  }

  /**
   * Edits and erasures of a loaded chat are picked up after a reconnect: the
   * conversation list only reports the newest change number, so the rows above
   * the known one are read through `changedAfter`. The first request keeps a
   * reserve of one hundred numbers because a number is handed out before its
   * transaction commits, so an older row may appear behind the cursor.
   */
  private loadChangedHistory(peerId: string): Promise<void> {
    const pending = this.changeCatchupRequests.get(peerId);
    if (pending) return pending;
    const request = this.fetchChangedHistory(peerId).finally(() => {
      this.changeCatchupRequests.delete(peerId);
    });
    this.changeCatchupRequests.set(peerId, request);
    return request;
  }

  private async fetchChangedHistory(peerId: string): Promise<void> {
    if (!this.hasPendingChanges(peerId)) return;
    const target = this.serverChangeSeqs.get(peerId);
    const known = BigInt(this.knownChangeSeq(peerId));
    let cursor =
      known > CHANGE_CATCHUP_RESERVE
        ? (known - CHANGE_CATCHUP_RESERVE).toString()
        : "0";
    while (!this.stopped) {
      let page: {
        messages: HistoryMessage[];
        hasMore: boolean;
      };
      try {
        const session = await this.connection.ensureSession();
        const get =
          this.deps.getHistoryChangedAfter ??
          ((id: string, token: string, after: string) =>
            getHistoryChangedAfter(id, token, after, this.deps.fetcher));
        page = await this.withFreshSession(session.token, (token) =>
          get(peerId, token, cursor),
        );
        this.markServerResponded();
      } catch {
        /* The known number stays, so the next connection repeats the request. */
        return;
      }
      let next = cursor;
      for (const entry of page.messages) {
        const changeSeq = entry.changeSeq;
        if (typeof changeSeq !== "string" || !/^\d+$/u.test(changeSeq))
          continue;
        if (BigInt(changeSeq) > BigInt(next)) next = changeSeq;
        if (!/^\d+$/u.test(entry.seq)) continue;
        const threshold = this.clearedBeforeSeqs.get(peerId);
        if (threshold && BigInt(entry.seq) <= BigInt(threshold)) continue;
        /* A hidden row leaves the feed entirely: no stub is kept for it. */
        if (entry.hidden === true) {
          this.removeHidden([entry.id]);
          continue;
        }
        /* An erased row has no payload left: it only leaves a stub behind. */
        if (entry.deleted) {
          this.applyDeleted(peerId, entry.id, entry.direction);
          continue;
        }
        await this.acceptUpdatedRow({
          peerId,
          direction: entry.direction,
          rowId: entry.id,
          clientMsgId: entry.clientMsgId,
          payload: entry.payload,
        });
      }
      this.raiseKnownChangeSeq(peerId, next);
      if (!page.hasMore || next === cursor) break;
      cursor = next;
    }
    if (this.stopped) return;
    this.raiseKnownChangeSeq(peerId, target);
    if (this.hasPendingChanges(peerId)) await this.fetchChangedHistory(peerId);
  }

  private async refreshHistoryHeads(): Promise<void> {
    try {
      const session = await this.connection.ensureSession();
      const result = await this.withFreshSession(
        session.token,
        this.deps.getConversations ??
          ((token) => getConversations(token, this.deps.fetcher)),
      );
      this.resetAccountRetry("conversations");
      for (const cleared of result.cleared ?? []) {
        await this.applyConversationClear(
          cleared.peerId,
          cleared.clearedBeforeSeq,
          cleared.hidden === true,
          true,
        );
      }
      const summaries = result.conversations.map((conversation) => ({
        peerId: conversation.peerId,
        messages: [],
        unreadCount: 0,
        hasMore: true,
        lastCreatedAt: conversation.lastCreatedAt,
        cleared: conversation.cleared === true,
      }));
      const mergedChats = this.reconcileConversations(summaries);
      const lastSeq = new Map(
        result.conversations.map((conversation) => [
          conversation.peerId,
          conversation.lastSeq,
        ]),
      );
      for (const conversation of result.conversations)
        this.serverChangeSeqs.set(
          conversation.peerId,
          conversation.lastChangeSeq ?? "0",
        );
      this.update({
        chats: mergedChats.map((chat) => {
          if (!chat.historyLoaded) return chat;
          const known = chat.messages
            .map((message) => message.seq)
            .filter((seq): seq is string => !!seq)
            .reduce((max, seq) => (BigInt(seq) > BigInt(max) ? seq : max), "0");
          const server = lastSeq.get(chat.peerId) ?? "0";
          return { ...chat, historyStale: BigInt(server) > BigInt(known) };
        }),
        ...(this.state.activePeer &&
        this.state.activePeer !== this.userId &&
        !mergedChats.some((chat) => chat.peerId === this.state.activePeer)
          ? { activePeer: "" }
          : {}),
      });
      this.connection.setSendingPaused(false);
      for (const chat of this.state.chats)
        if (chat.historyLoaded && this.hasPendingChanges(chat.peerId))
          void this.loadChangedHistory(chat.peerId);
      void this.loadRecentPreviews(summaries.map((chat) => chat.peerId));
      const activePeer = this.state.activePeer;
      const activeChat = this.state.chats.find(
        (chat) => chat.peerId === activePeer,
      );
      if (activeChat?.historyStale && !isClearedChat(activeChat))
        void this.loadMissedHistory(activePeer);
      else if (
        activeChat &&
        !activeChat.historyLoaded &&
        !isClearedChat(activeChat)
      )
        void this.loadHistory(activePeer, { silent: true });
    } catch {
      this.scheduleAccountRetry("conversations");
    }
  }

  private async fetchMissedHistory(peerId: string): Promise<void> {
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (!chat?.historyLoaded || !chat.historyStale) return;
    let after = chat.messages
      .map((message) => message.seq)
      .filter((seq): seq is string => !!seq)
      .reduce((max, seq) => (BigInt(seq) > BigInt(max) ? seq : max), "0");
    while (!this.stopped) {
      const current = this.state.chats.find((item) => item.peerId === peerId);
      if (!current) return;
      const loaded = await this.fetchHistory(peerId, current, true, after);
      if (!loaded) return;
      const latest = this.state.chats
        .find((item) => item.peerId === peerId)
        ?.messages.map((message) => message.seq)
        .filter((seq): seq is string => !!seq)
        .reduce((max, seq) => (BigInt(seq) > BigInt(max) ? seq : max), after);
      const updated = this.state.chats.find((item) => item.peerId === peerId);
      if (!updated?.historyAfterMore || !latest || latest === after) {
        if (updated)
          this.update({
            chats: this.state.chats.map((item) =>
              item.peerId === peerId
                ? { ...item, historyStale: false, historyAfterMore: false }
                : item,
            ),
          });
        return;
      }
      after = latest;
    }
  }

  private async fetchHistory(
    peerId: string,
    chat: Chat,
    silent: boolean,
    after?: string,
  ): Promise<boolean> {
    this.update({
      chats: this.state.chats.map((item) =>
        item.peerId === peerId ? { ...item, loadingHistory: true } : item,
      ),
    });
    try {
      const oldest = chat.messages
        .map((message) => message.seq)
        .filter((seq): seq is string => !!seq)
        .sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))[0];
      const firstPageChangeSeq =
        !after && !oldest ? this.serverChangeSeqs.get(peerId) : undefined;
      const session = await this.connection.ensureSession();
      const page = after
        ? await (
            this.deps.getHistoryAfter ??
            ((id, token, cursor) =>
              getHistoryAfter(id, token, cursor, this.deps.fetcher))
          )(peerId, session.token, after)
        : await (
            this.deps.getHistory ??
            ((id, token, before) =>
              getHistory(id, token, before, this.deps.fetcher))
          )(peerId, session.token, oldest);
      this.markServerResponded();
      if (page.peerReadUpToSeq) {
        const marker = page.peerReadUpToSeq;
        this.peerReadMarkers.set(peerId, marker);
        this.update({
          chats: this.state.chats.map((item) =>
            item.peerId === peerId
              ? {
                  ...item,
                  messages: item.messages.map((message) =>
                    message.direction === "out" &&
                    message.seq &&
                    BigInt(message.seq) <= BigInt(marker)
                      ? {
                          ...message,
                          status: mergeStatus(message.status, "read"),
                        }
                      : message,
                  ),
                }
              : item,
          ),
        });
      }
      const threshold = this.clearedBeforeSeqs.get(peerId);
      const hasHiddenOlderRows =
        !after &&
        threshold !== undefined &&
        page.messages.some((entry) => BigInt(entry.seq) <= BigInt(threshold));
      const visibleMessages = page.messages.filter(
        (entry) =>
          entry.hidden !== true &&
          (!threshold || BigInt(entry.seq) > BigInt(threshold)),
      );
      const messages = await Promise.all(
        visibleMessages.map(async (entry) => {
          /* An erased row keeps its place as a stub: no text, no payload. */
          if (entry.deleted)
            return {
              id: entry.id,
              clientMsgId: entry.clientMsgId,
              seq: entry.seq,
              text: "",
              createdAt: entry.createdAt,
              direction: entry.direction,
              ...(entry.direction === "out"
                ? {
                    status:
                      page.peerReadUpToSeq &&
                      BigInt(entry.seq) <= BigInt(page.peerReadUpToSeq)
                        ? "read"
                        : entry.deliveredAt
                          ? "delivered"
                          : "sent",
                  }
                : {}),
              deleted: true,
              arrivalOrder: this.arrivalOrder++,
            } as ChatMessage;
          try {
            const decrypted =
              entry.direction === "out"
                ? decryptHistoryEntry({
                    historyKey: this.keys.historyKey,
                    clientMsgId: entry.clientMsgId,
                    peerId,
                    senderId: this.userId,
                    entry: entry.payload,
                  })
                : decryptTextMessage({
                    recipientEncryptionPrivateKey:
                      this.keys.encryption.privateKey,
                    senderEncryptionPublicKey:
                      await this.getVerifiedPeerKey(peerId),
                    senderId: peerId,
                    recipientId: this.userId,
                    ciphertext: entry.payload,
                  });
            if (decrypted.type && decrypted.type !== "text") return null;
            return {
              id: entry.id,
              clientMsgId: entry.clientMsgId,
              seq: entry.seq,
              text: decrypted.text ?? "",
              ...(decrypted.id
                ? {
                    replayId: decrypted.id,
                    replayAuthor:
                      entry.direction === "out" ? this.userId : peerId,
                  }
                : {}),
              createdAt:
                decrypted.sentAt !== undefined
                  ? new Date(decrypted.sentAt).toISOString()
                  : entry.createdAt,
              direction: entry.direction,
              ...plainEditFields(decrypted),
              ...(entry.direction === "out"
                ? {
                    status:
                      page.peerReadUpToSeq &&
                      BigInt(entry.seq) <= BigInt(page.peerReadUpToSeq)
                        ? "read"
                        : entry.deliveredAt
                          ? "delivered"
                          : "sent",
                  }
                : {}),
              arrivalOrder: this.arrivalOrder++,
            } as ChatMessage;
          } catch {
            if (isV2Envelope(entry.payload)) return null;
            return {
              id: entry.id,
              clientMsgId: entry.clientMsgId,
              seq: entry.seq,
              text: "",
              createdAt: entry.createdAt,
              direction: entry.direction,
              ...(entry.direction === "out"
                ? {
                    status:
                      page.peerReadUpToSeq &&
                      BigInt(entry.seq) <= BigInt(page.peerReadUpToSeq)
                        ? "read"
                        : entry.deliveredAt
                          ? "delivered"
                          : "sent",
                  }
                : {}),
              decryptFailed: true,
              arrivalOrder: this.arrivalOrder++,
            } as ChatMessage;
          }
        }),
      ).then((items) =>
        items.filter((item): item is ChatMessage => item !== null),
      );
      this.update({
        chats: sortChats(
          this.state.chats.map((item) =>
            item.peerId === peerId
              ? (() => {
                  return {
                    ...item,
                    ...(() => {
                      const reconciled = unreadAfterHistoryMerge(
                        item,
                        messages,
                      );
                      const mergedMessages = mergeMessages(
                        reconciled.messages,
                        messages,
                      );
                      return {
                        unreadCount: reconciled.unreadCount,
                        messages: mergedMessages,
                        ...(mergedMessages.length ? { cleared: false } : {}),
                      };
                    })(),
                    hasMore: after
                      ? item.hasMore
                      : hasHiddenOlderRows
                        ? false
                        : page.hasMore,
                    historyLoaded: true,
                    ...(after ? { historyAfterMore: page.hasMore } : {}),
                    loadingHistory: false,
                    historyLoadFailed: false,
                  };
                })()
              : item,
          ),
        ),
      });
      await Promise.all(
        page.messages
          .filter((entry) => entry.direction === "out")
          .map(async (entry) => {
            try {
              await (this.deps.outbox ?? indexedDbOutbox).remove(
                this.userId,
                entry.clientMsgId,
              );
            } catch {
              console.warn("Could not remove acknowledged outbox item");
            }
          }),
      );
      if (this.state.activePeer === peerId) this.scheduleRead(peerId);
      /* The first page accepts only the list number captured before its request. */
      this.raiseKnownChangeSeq(peerId, firstPageChangeSeq);
      if (!after && this.hasPendingChanges(peerId))
        void this.loadChangedHistory(peerId);
      return true;
    } catch {
      this.update({
        chats: this.state.chats.map((item) =>
          item.peerId === peerId
            ? { ...item, loadingHistory: false, historyLoadFailed: true }
            : item,
        ),
        ...(silent ? {} : { error: "server_unavailable" }),
      });
      return false;
    } finally {
      this.historyRequests.delete(peerId);
    }
  }

  private async mutateContactBook(
    apply: (book: {
      contacts: Record<string, string>;
      notes: Record<string, string>;
    }) =>
      | { contacts: Record<string, string>; notes: Record<string, string> }
      | ContactError,
  ): Promise<ContactResult> {
    this.contactsWriting++;
    try {
      const initial = {
        contacts: { ...this.state.contacts },
        notes: { ...this.state.contactNotes },
      };
      let book = apply(initial);
      if (typeof book === "string") return { ok: false, error: book };
      const save =
        this.deps.putContacts ??
        ((token, version, blob) =>
          putContacts(token, version, blob, this.deps.fetcher));
      const fetchBook =
        this.deps.getContacts ??
        ((token) => getContacts(token, this.deps.fetcher));
      try {
        const session = await this.connection.ensureSession();
        let version = this.contactsVersion;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            let encrypted: string;
            try {
              encrypted = encryptContactBook({
                historyKey: this.keys.historyKey,
                contacts: book.contacts,
                notes: book.notes,
              });
            } catch (error) {
              if (error instanceof RangeError)
                return { ok: false, error: "book_too_large" };
              return { ok: false, error: "save_failed" };
            }
            const result = await save(session.token, version, encrypted);
            this.contactsVersion = result.version;
            this.update({
              contacts: book.contacts,
              contactNotes: book.notes,
              contactsError: false,
            });
            return { ok: true };
          } catch (error) {
            if (
              !(error instanceof ApiError) ||
              error.status !== 409 ||
              error.code !== "version_conflict" ||
              attempt === 2
            )
              throw error;
            const conflict = error.data;
            const latest: ContactBookResponse =
              conflict &&
              typeof conflict.version === "string" &&
              (typeof conflict.blob === "string" || conflict.blob === null)
                ? { version: conflict.version, blob: conflict.blob }
                : await fetchBook(session.token);
            let remote: {
              contacts: Record<string, string>;
              notes: Record<string, string>;
            };
            try {
              remote = latest.blob
                ? decryptContactBookFull({
                    historyKey: this.keys.historyKey,
                    blob: latest.blob,
                  })
                : { contacts: {}, notes: {} };
            } catch {
              return { ok: false, error: "save_failed" };
            }
            book = apply(remote);
            if (typeof book === "string") {
              this.contactsVersion = latest.version;
              this.update({
                contacts: remote.contacts,
                contactNotes: remote.notes,
              });
              return { ok: false, error: book };
            }
            version = latest.version;
          }
        }
      } catch (error) {
        /* localized UI error is displayed by the caller */
        if (error instanceof RangeError)
          return { ok: false, error: "book_too_large" };
        if (
          error instanceof TypeError ||
          (error instanceof ApiError &&
            (error.status === 0 || error.code === "network_timeout"))
        )
          return { ok: false, error: "server_unavailable" };
      }
      return { ok: false, error: "save_failed" };
    } finally {
      this.contactsWriting--;
      if (this.contactsWriting === 0) {
        const refreshPending =
          this.contactsPendingForce ||
          (this.contactsPendingVersion !== null &&
            this.contactsPendingVersion > BigInt(this.contactsVersion));
        this.contactsPendingVersion = null;
        this.contactsPendingForce = false;
        if (refreshPending) void this.refreshContacts();
      }
    }
  }

  async saveContactName(peerId: string, value: string): Promise<boolean> {
    /* The saved chat is named by the translation and never enters the contact book. */
    if (peerId === this.userId) return true;
    const name = value.trim();
    if (Array.from(name).length > 64) return false;
    return (
      await this.mutateContactBook((book) => {
        const contacts = { ...book.contacts };
        const notes = { ...book.notes };
        if (name) contacts[peerId] = name;
        else {
          delete contacts[peerId];
          delete notes[peerId];
        }
        return { contacts, notes };
      })
    ).ok;
  }

  private validateContactName(value: string): { value: string } | ContactError {
    const name = value.trim();
    if (!name) return "name_required";
    if (Array.from(name).length > 64) return "name_too_long";
    if (/\p{Cc}/u.test(name)) return "name_invalid";
    return { value: name };
  }

  private validateContactNote(value: string): { value: string } | ContactError {
    const note = value.trim();
    if (Array.from(note).length > 200) return "note_too_long";
    if (/\p{Cc}/u.test(note)) return "note_invalid";
    return { value: note };
  }

  private validateContactId(value: string): string | ContactError {
    const id = value.trim();
    return /^[0-9a-f]{64}$/u.test(id) ? id : "invalid_id";
  }

  private canEditContacts(): boolean {
    return this.state.contactsReady && !this.state.contactsError;
  }

  async addContact(
    peerIdInput: string,
    nameInput: string,
    noteInput = "",
  ): Promise<ContactResult> {
    const peerId = this.validateContactId(peerIdInput);
    if (peerId === "invalid_id") return { ok: false, error: peerId };
    if (peerId === this.userId) return { ok: false, error: "own_id" };
    if (!this.canEditContacts())
      return { ok: false, error: "contacts_not_loaded" };
    const name = this.validateContactName(nameInput);
    if (typeof name === "string") return { ok: false, error: name };
    const note = this.validateContactNote(noteInput);
    if (typeof note === "string") return { ok: false, error: note };
    if (peerId in this.state.contacts)
      return { ok: false, error: "already_contact" };
    if (Object.keys(this.state.contacts).length >= CONTACT_LIMIT)
      return { ok: false, error: "limit_reached" };
    try {
      await this.getVerifiedPeerKey(peerId);
    } catch (error) {
      return { ok: false, error: this.peerKeyError(error) as ContactError };
    }
    const result = await this.mutateContactBook((book) => {
      if (peerId in book.contacts) return "already_contact";
      if (Object.keys(book.contacts).length >= CONTACT_LIMIT)
        return "limit_reached";
      const contacts = { ...book.contacts, [peerId]: name.value };
      const notes = { ...book.notes };
      if (note.value) notes[peerId] = note.value;
      return { contacts, notes };
    });
    if (result.ok) void this.shareProfileWith(peerId);
    return result;
  }

  async renameContact(
    peerIdInput: string,
    nameInput: string,
  ): Promise<ContactResult> {
    const peerId = this.validateContactId(peerIdInput);
    if (peerId === "invalid_id") return { ok: false, error: peerId };
    if (!this.canEditContacts())
      return { ok: false, error: "contacts_not_loaded" };
    const name = this.validateContactName(nameInput);
    if (typeof name === "string") return { ok: false, error: name };
    return this.mutateContactBook((book) => {
      if (!(peerId in book.contacts)) return "not_a_contact";
      return {
        contacts: { ...book.contacts, [peerId]: name.value },
        notes: { ...book.notes },
      };
    });
  }

  async saveContactNote(
    peerIdInput: string,
    noteInput: string,
  ): Promise<ContactResult> {
    const peerId = this.validateContactId(peerIdInput);
    if (peerId === "invalid_id") return { ok: false, error: peerId };
    if (!this.canEditContacts())
      return { ok: false, error: "contacts_not_loaded" };
    const note = this.validateContactNote(noteInput);
    if (typeof note === "string") return { ok: false, error: note };
    return this.mutateContactBook((book) => {
      if (!(peerId in book.contacts)) return "not_a_contact";
      const notes = { ...book.notes };
      if (note.value) notes[peerId] = note.value;
      else delete notes[peerId];
      return { contacts: { ...book.contacts }, notes };
    });
  }

  async removeContact(peerIdInput: string): Promise<ContactResult> {
    const peerId = this.validateContactId(peerIdInput);
    if (peerId === "invalid_id") return { ok: false, error: peerId };
    if (!this.canEditContacts())
      return { ok: false, error: "contacts_not_loaded" };
    if (!(peerId in this.state.contacts))
      return { ok: false, error: "not_a_contact" };
    return this.mutateContactBook((book) => {
      const contacts = { ...book.contacts };
      const notes = { ...book.notes };
      delete contacts[peerId];
      delete notes[peerId];
      return { contacts, notes };
    });
  }

  stop(): void {
    this.stopped = true;
    this.calls.leave();
    if (typeof this.pageWindow?.removeEventListener === "function")
      this.pageWindow.removeEventListener("pagehide", this.onPageHide);
    this.calls.dispose();
    this.files.dispose();
    this.callMedia.dispose();
    this.callListeners.clear();
    this.fileListeners.clear();
    if (this.wakingTimer)
      (this.deps.clearTimer ?? globalThis.clearTimeout)(this.wakingTimer);
    this.wakingTimer = null;
    this.clearAccountDataWatchdog();
    for (const timer of this.accountDataRetryTimers.values())
      (this.deps.clearTimer ?? globalThis.clearTimeout)(timer);
    this.accountDataRetryTimers.clear();
    this.connection.stop();
  }

  async logout(): Promise<void> {
    const token = this.connection.currentToken();
    this.stop();
    if (!token) return;
    const logout = this.deps.logout ?? logoutFromServer;
    try {
      await logout(token, this.deps.fetcher);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) return;
      try {
        const session = await this.connection.refreshSession();
        await logout(session.token, this.deps.fetcher);
      } catch {
        /* Logout is best effort. */
      }
    }
  }

  async openChat(input: string): Promise<void> {
    const peerId = input.trim();
    if (!/^[0-9a-f]{64}$/u.test(peerId)) {
      this.setError("invalid_id");
      return;
    }
    if (peerId === this.userId) {
      this.openSavedChat();
      return;
    }
    try {
      await this.getVerifiedPeerKey(peerId);
    } catch (error) {
      const peerKeyError = this.peerKeyError(error);
      const existingChat =
        this.serverConversationPeers.has(peerId) ||
        this.state.chats.some((chat) => chat.peerId === peerId);
      if (peerKeyError !== "server_unavailable" || !existingChat) {
        this.setError(peerKeyError);
        return;
      }
    }
    const isNewChat =
      !this.serverConversationPeers.has(peerId) &&
      !this.state.chats.some((chat) => chat.peerId === peerId);
    if (isNewChat) {
      this.sessionLocalPeers.add(peerId);
      void this.shareProfileWith(peerId);
    }
    try {
      const now = new Date((this.deps.now ?? Date.now)()).toISOString();
      const chats = this.state.chats.some((chat) => chat.peerId === peerId)
        ? this.state.chats
        : [
            ...this.state.chats,
            {
              peerId,
              messages: [],
              unreadCount: 0,
              hasMore: true,
              lastCreatedAt: now,
            },
          ];
      this.update({ chats: sortChats(chats), activePeer: peerId, error: "" });
      this.resetUnread(peerId);
      const chat = this.state.chats.find((item) => item.peerId === peerId);
      if (chat?.historyStale) void this.loadMissedHistory(peerId);
      else if (!chat?.historyLoaded) void this.loadHistory(peerId);
      this.scheduleRead(peerId);
    } catch {
      this.setError("server_unavailable");
    }
  }

  selectChat(peerId: string): void {
    if (peerId === this.userId) {
      this.openSavedChat();
      return;
    }
    if (!this.state.chats.some((chat) => chat.peerId === peerId)) return;
    void this.getVerifiedPeerKey(peerId).catch(() => {});
    this.update({ activePeer: peerId, error: "" });
    this.resetUnread(peerId);
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (chat?.historyStale) void this.loadMissedHistory(peerId);
    else if (!chat?.historyLoaded) void this.loadHistory(peerId);
    this.scheduleRead(peerId);
  }

  /**
   * Saved messages: a chat with your own ID. Notes are encrypted and stored
   * like any other message, so they sync between your devices.
   */
  private openSavedChat(): void {
    const peerId = this.userId;
    if (
      !this.serverConversationPeers.has(peerId) &&
      !this.state.chats.some((chat) => chat.peerId === peerId)
    )
      this.sessionLocalPeers.add(peerId);
    const now = new Date((this.deps.now ?? Date.now)()).toISOString();
    const chats = this.state.chats.some((chat) => chat.peerId === peerId)
      ? this.state.chats
      : [
          ...this.state.chats,
          {
            peerId,
            messages: [],
            unreadCount: 0,
            hasMore: true,
            lastCreatedAt: now,
          },
        ];
    this.update({ chats: sortChats(chats), activePeer: peerId, error: "" });
    this.resetUnread(peerId);
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (chat?.historyStale) void this.loadMissedHistory(peerId);
    else if (!chat?.historyLoaded) void this.loadHistory(peerId);
  }

  visibilityChanged(): void {
    if (this.isVisible() && this.state.activePeer)
      this.scheduleRead(this.state.activePeer);
  }

  private isVisible(): boolean {
    return (
      this.deps.isVisible?.() ??
      (typeof document !== "undefined" &&
        document.visibilityState === "visible")
    );
  }

  private forgetConversationState(peerId: string): void {
    this.serverConversationPeers.delete(peerId);
    this.conversationLastSeqs.delete(peerId);
    this.knownChangeSeqs.delete(peerId);
    this.serverChangeSeqs.delete(peerId);
    this.sentReadMarkers.delete(peerId);
    this.peerReadMarkers.delete(peerId);
  }

  closeActiveChat(): void {
    this.update({ activePeer: "" });
  }

  async clearChat(peerId: string): Promise<boolean> {
    return this.applyConversationAction(peerId, false, (id, token) => {
      const clear =
        this.deps.deleteConversation ??
        ((peerIdToClear: string, sessionToken: string) =>
          deleteConversation(peerIdToClear, sessionToken, this.deps.fetcher));
      return clear(id, token);
    });
  }

  async deleteChat(peerId: string): Promise<boolean> {
    return this.applyConversationAction(peerId, true, (id, token) => {
      const erase =
        this.deps.eraseConversation ??
        ((peerIdToErase: string, sessionToken: string) =>
          eraseConversationRequest(
            peerIdToErase,
            sessionToken,
            this.deps.fetcher,
          ));
      return erase(id, token);
    });
  }

  private async applyConversationAction(
    peerId: string,
    hidden: boolean,
    request: (
      peerId: string,
      token: string,
    ) => Promise<{ clearedBeforeSeq: string }>,
  ): Promise<boolean> {
    let result: { clearedBeforeSeq: string };
    try {
      const session = await this.connection.ensureSession();
      result = await this.withFreshSession(session.token, (token) =>
        request(peerId, token),
      );
    } catch {
      this.update({ error: "delete_failed" });
      return false;
    }
    if (!/^\d{1,19}$/u.test(result.clearedBeforeSeq)) {
      this.update({ error: "delete_failed" });
      return false;
    }
    try {
      await this.applyConversationClear(
        peerId,
        result.clearedBeforeSeq,
        hidden,
      );
      this.update({ error: "" });
      return true;
    } catch {
      this.update({ error: "outbox_clear_failed" });
      return false;
    }
  }

  private async applyConversationClear(
    peerId: string,
    clearedBeforeSeq: string,
    hidden = false,
    fromList = false,
  ): Promise<void> {
    if (!/^\d{1,19}$/u.test(clearedBeforeSeq)) return;
    const previous = this.clearedBeforeSeqs.get(peerId) ?? "0";
    const threshold =
      BigInt(clearedBeforeSeq) > BigInt(previous) ? clearedBeforeSeq : previous;
    this.clearedBeforeSeqs.set(peerId, threshold);
    this.sessionLocalPeers.delete(peerId);
    if (!fromList) this.connection.clearPeer(peerId);
    const selfChat = peerId === this.userId;
    let found = false;
    const chats = this.state.chats
      .map((chat) => {
        if (chat.peerId !== peerId) return chat;
        found = true;
        const messages = chat.messages.filter(
          (message) =>
            (fromList && !message.seq) ||
            (!!message.seq && BigInt(message.seq) > BigInt(threshold)),
        );
        if (!fromList && hidden && !selfChat) return null;
        return {
          ...chat,
          unreadCount: 0,
          messages,
          ...(!fromList && messages.length === 0
            ? {
                cleared: true,
                lastCreatedAt: new Date(
                  (this.deps.now ?? Date.now)(),
                ).toISOString(),
              }
            : {}),
        };
      })
      .filter((chat): chat is Chat => chat !== null);
    if (!fromList && (!hidden || selfChat) && !found) {
      chats.push({
        peerId,
        messages: [],
        unreadCount: 0,
        hasMore: true,
        cleared: true,
        lastCreatedAt: new Date((this.deps.now ?? Date.now)()).toISOString(),
      });
    }
    if (!fromList && hidden && !selfChat) {
      this.forgetConversationState(peerId);
      this.update({
        chats,
        ...(this.state.activePeer === peerId ? { activePeer: "" } : {}),
      });
    } else {
      this.update({ chats });
    }
    if (fromList) return;
    const outbox = this.deps.outbox ?? indexedDbOutbox;
    try {
      if (outbox.removeForPeer) {
        await outbox.removeForPeer(this.userId, peerId);
      } else {
        const queued = await outbox.list(this.userId);
        await Promise.all(
          queued
            .filter((frame) => frame.to === peerId)
            .map((frame) => outbox.remove(this.userId, frame.clientMsgId)),
        );
      }
    } catch (error) {
      this.update({ error: "outbox_clear_failed" });
      throw error;
    }
  }

  async sendText(
    text: string,
    replyTo?: ReplyRef,
    forwarded?: boolean,
  ): Promise<void> {
    await this.sendMessage(this.state.activePeer, text, replyTo, forwarded);
  }

  private async sendMessage(
    peerId: string,
    text: string,
    replyTo?: ReplyRef,
    forwarded?: boolean,
    call?: CallRecord,
    silent = false,
  ): Promise<void> {
    if (
      !peerId ||
      !text.trim() ||
      Array.from(text).length > MAX_MESSAGE_CHARS
    ) {
      if (!silent) this.setError("invalid_text");
      return;
    }
    let normalizedReplyTo: ReplyRef | undefined;
    let normalizedForwarded: true | undefined;
    try {
      normalizedForwarded =
        forwarded === undefined ? undefined : validateForwarded(forwarded);
      if (normalizedForwarded === true && replyTo !== undefined)
        throw new TypeError("Forwarded message cannot have a reply reference");
      normalizedReplyTo =
        replyTo === undefined ? undefined : validateReplyTo(replyTo);
    } catch {
      if (!silent) this.setError("invalid_text");
      return;
    }
    let recipientEncryptionPublicKey: Uint8Array;
    try {
      recipientEncryptionPublicKey =
        peerId === this.userId
          ? this.keys.encryption.publicKey
          : await this.getVerifiedPeerKey(peerId);
    } catch (error) {
      if (!silent) this.setError(this.peerKeyError(error));
      return;
    }
    if (silent && this.stopped) return;
    try {
      const sentAt = (this.deps.now ?? Date.now)();
      const clientMsgId = (this.deps.makeClientMsgId ?? newClientMsgId)();
      const replayId = newReplayMessageId();
      const frame: OutgoingFrame = {
        type: "send",
        clientMsgId,
        to: peerId,
        ciphertext: encryptTextMessage({
          senderEncryptionPrivateKey: this.keys.encryption.privateKey,
          recipientEncryptionPublicKey,
          senderId: this.userId,
          recipientId: peerId,
          text,
          sentAt,
          messageId: replayId,
          ...(normalizedReplyTo === undefined
            ? {}
            : { replyTo: normalizedReplyTo }),
          ...(normalizedForwarded === true ? { forwarded: true } : {}),
          ...(call === undefined ? {} : { call }),
        }),
        senderCopy: encryptHistoryEntry({
          historyKey: this.keys.historyKey,
          clientMsgId,
          peerId,
          senderId: this.userId,
          messageId: replayId,
          text,
          sentAt,
          ...(normalizedReplyTo === undefined
            ? {}
            : { replyTo: normalizedReplyTo }),
          ...(normalizedForwarded === true ? { forwarded: true } : {}),
          ...(call === undefined ? {} : { call }),
        }),
      };
      const message: ChatMessage = {
        id: clientMsgId,
        clientMsgId,
        replayId,
        replayAuthor: this.userId,
        text,
        createdAt: new Date(sentAt).toISOString(),
        direction: "out",
        status: "sending",
        frame,
        rev: 0,
        sentAt,
        ...(normalizedReplyTo === undefined
          ? {}
          : { replyTo: normalizedReplyTo }),
        ...(normalizedForwarded === true ? { forwarded: true } : {}),
        ...(call === undefined ? {} : { call }),
        arrivalOrder: this.arrivalOrder++,
      };
      await (this.deps.outbox ?? indexedDbOutbox).put(this.userId, frame);
      this.upsertMessage(peerId, message);
      this.update({ error: "" });
      this.connection.send(frame);
      if (peerId !== this.userId) void this.shareProfileWith(peerId);
    } catch {
      if (!silent) this.setError("server_unavailable");
    }
  }

  /**
   * Replaces the text of your own sent message in place: PUT /messages/:id with
   * the same envelope as the original row (same message ID, same sentAt, a new
   * revision). There is no queue and no retry: without a connection the edit
   * fails and the text stays in the composer.
   */
  async sendEdit(
    peerId: string,
    targetId: string,
    text: string,
  ): Promise<SendEditResult> {
    const original = this.state.chats
      .find((chat) => chat.peerId === peerId)
      ?.messages.find((message) => message.replayId === targetId);
    if (!original) return { ok: false, error: "unknown_message" };
    if (
      original.decryptFailed ||
      original.deleted ||
      original.call !== undefined ||
      original.direction !== "out" ||
      original.replayAuthor !== this.userId
    )
      return { ok: false, error: "not_editable" };
    if (original.status === "sending" || this.pendingEdits.has(original.id))
      return { ok: false, error: "edit_pending" };
    if (!original.clientMsgId || !original.seq || original.status === "error")
      return { ok: false, error: "not_editable" };
    if (!text.trim() || Array.from(text).length > MAX_MESSAGE_CHARS)
      return { ok: false, error: "invalid_text" };
    const rev = (original.rev ?? 0) + 1;
    if (rev > MAX_EDIT_REV) return { ok: false, error: "edit_limit" };
    /*
     * The row is taken before the first await, so a second tap while the peer
     * key is still being fetched cannot start a parallel edit of the same row.
     */
    this.pendingEdits.add(original.id);
    try {
      let recipientEncryptionPublicKey: Uint8Array;
      try {
        recipientEncryptionPublicKey =
          peerId === this.userId
            ? this.keys.encryption.publicKey
            : await this.getVerifiedPeerKey(peerId);
      } catch (error) {
        return { ok: false, error: this.peerKeyError(error) };
      }
      /* The row keeps the sent time of the original, so its place is stable. */
      const sentAt = original.sentAt ?? Date.parse(original.createdAt);
      let ciphertext: string;
      let senderCopy: string;
      try {
        ciphertext = encryptTextMessage({
          senderEncryptionPrivateKey: this.keys.encryption.privateKey,
          recipientEncryptionPublicKey,
          senderId: this.userId,
          recipientId: peerId,
          text,
          sentAt,
          messageId: targetId,
          rev,
          ...(original.replyTo === undefined
            ? {}
            : { replyTo: original.replyTo }),
          ...(original.forwarded === true ? { forwarded: true } : {}),
        });
        senderCopy = encryptHistoryEntry({
          historyKey: this.keys.historyKey,
          clientMsgId: original.clientMsgId,
          peerId,
          senderId: this.userId,
          messageId: targetId,
          text,
          sentAt,
          rev,
          ...(original.replyTo === undefined
            ? {}
            : { replyTo: original.replyTo }),
          ...(original.forwarded === true ? { forwarded: true } : {}),
        });
      } catch {
        return { ok: false, error: "send_failed" };
      }
      try {
        const session = await this.connection.ensureSession();
        const put =
          this.deps.updateMessage ??
          ((id: string, cipher: string, copy: string, token: string) =>
            updateMessage(id, cipher, copy, token, this.deps.fetcher));
        await this.withFreshSession(session.token, (token) =>
          put(original.id, ciphertext, senderCopy, token),
        );
      } catch (error) {
        const failure = editRequestError(error);
        /* The row was erased elsewhere: leave the stub, keep the error text. */
        if (failure === "message_deleted")
          this.applyDeleted(peerId, original.id, "out");
        return { ok: false, error: failure };
      }
    } finally {
      this.pendingEdits.delete(original.id);
    }
    this.applyInPlaceText(
      peerId,
      original.id,
      "out",
      text,
      rev,
      original.replyTo,
      original.forwarded,
    );
    this.update({ error: "" });
    return { ok: true };
  }

  /**
   * Erases your own message on the server: DELETE /messages/:id by the ID of the
   * server row, so it works for v1 rows and for saved messages too. There is no
   * queue and no retry: without a connection the call fails and the message
   * stays as it was. The row itself becomes a stub with an empty text.
   */
  async deleteMessage(
    peerId: string,
    rowId: string,
  ): Promise<SendDeleteResult> {
    const message = this.state.chats
      .find((chat) => chat.peerId === peerId)
      ?.messages.find((item) => item.id === rowId);
    if (!message) return { ok: false, error: "unknown_message" };
    /* Only your own row that the server already knows can be erased. */
    if (
      message.direction !== "out" ||
      message.deleted ||
      !message.seq ||
      message.status === "sending" ||
      message.status === "error"
    )
      return { ok: false, error: "not_deletable" };
    /*
     * The row is taken before the first await, so a second tap while the
     * session is still being ensured cannot start a parallel deletion.
     */
    if (this.pendingDeletes.has(message.id))
      return { ok: false, error: "delete_pending" };
    this.pendingDeletes.add(message.id);
    try {
      const session = await this.connection.ensureSession();
      const remove =
        this.deps.deleteMessage ??
        ((id: string, token: string) =>
          deleteMessageRow(id, token, this.deps.fetcher));
      await this.withFreshSession(session.token, (token) =>
        remove(message.id, token),
      );
    } catch (error) {
      return { ok: false, error: deleteRequestError(error) };
    } finally {
      this.pendingDeletes.delete(message.id);
    }
    this.applyDeleted(peerId, message.id, "out");
    this.update({ error: "" });
    return { ok: true };
  }

  /**
   * Hides incoming rows of one chat for your eyes only: POST /messages/hide by
   * the server IDs of the rows. The rows leave the feed entirely (no stub) and
   * lose their unread mark; the peer keeps them. The whole list is validated
   * before the request, and a repeat while the first one is in flight is
   * rejected, so no parallel hides of the same row are sent.
   */
  async hideMessages(
    peerId: string,
    rowIds: readonly string[],
  ): Promise<SendHideResult> {
    /* Saved messages are yours alone: there is no other side to hide from. */
    if (peerId === this.userId) return { ok: false, error: "not_hideable" };
    if (rowIds.length === 0 || rowIds.length > HIDE_MESSAGES_MAX)
      return { ok: false, error: "not_hideable" };
    if (new Set(rowIds).size !== rowIds.length)
      return { ok: false, error: "not_hideable" };
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (!chat) return { ok: false, error: "unknown_message" };
    const rows: ChatMessage[] = [];
    for (const id of rowIds) {
      const message = chat.messages.find((item) => item.id === id);
      if (!message) return { ok: false, error: "unknown_message" };
      if (message.direction !== "in" || message.deleted || !message.seq)
        return { ok: false, error: "not_hideable" };
      rows.push(message);
    }
    if (rows.some((row) => this.pendingHides.has(row.id)))
      return { ok: false, error: "hide_pending" };
    for (const row of rows) this.pendingHides.add(row.id);
    try {
      const session = await this.connection.ensureSession();
      const hide =
        this.deps.hideMessages ??
        ((ids: string[], token: string) =>
          hideMessageRows(ids, token, this.deps.fetcher));
      await this.withFreshSession(session.token, (token) =>
        hide([...rowIds], token),
      );
    } catch (error) {
      return { ok: false, error: hideRequestError(error) };
    } finally {
      for (const row of rows) this.pendingHides.delete(row.id);
    }
    this.removeHidden(rowIds);
    this.update({ error: "" });
    return { ok: true };
  }

  /**
   * Drops hidden incoming rows from every chat that holds them, without a
   * stub, and releases their unread marks. Returns the chats that lost a row,
   * so an unknown id changes nothing.
   */
  private removeHidden(ids: readonly string[]): string[] {
    const target = new Set(ids);
    if (target.size === 0) return [];
    const affected: string[] = [];
    let changed = false;
    const chats = this.state.chats.map((chat) => {
      let removed = 0;
      let wasUnread = 0;
      const messages = chat.messages.filter((message) => {
        if (target.has(message.id) && message.direction === "in") {
          removed += 1;
          if (message.countedUnread === true) wasUnread += 1;
          return false;
        }
        return true;
      });
      if (removed === 0) return chat;
      changed = true;
      affected.push(chat.peerId);
      return {
        ...chat,
        messages,
        unreadCount: Math.max(0, chat.unreadCount - wasUnread),
      };
    });
    if (changed) this.update({ chats });
    return affected;
  }

  async runAuthorized<T>(fn: (token: string) => Promise<T>): Promise<T> {
    const session = await this.connection.ensureSession();
    return this.withFreshSession(session.token, fn);
  }

  async listDevices(): Promise<ListDevicesResult> {
    if (this.devicesOperationBusy) return { ok: false, error: "busy" };
    this.devicesOperationBusy = true;
    try {
      const session = await this.connection.ensureSession();
      const get =
        this.deps.getDevices ??
        ((token: string) => getDevices(token, this.deps.fetcher));
      const response = await this.withFreshSession(session.token, get);
      return {
        ok: true,
        devices: decryptDevices(response.devices, this.keys.historyKey),
      };
    } catch (error) {
      return { ok: false, error: this.deviceRequestError(error) };
    } finally {
      this.devicesOperationBusy = false;
    }
  }

  async revokeDevice(deviceId: string): Promise<RevokeDeviceResult> {
    if (this.devicesOperationBusy) return { ok: false, error: "busy" };
    this.devicesOperationBusy = true;
    try {
      const session = await this.connection.ensureSession();
      const revoke =
        this.deps.revokeDevice ??
        ((id: string, token: string) =>
          revokeDeviceRequest(id, token, this.deps.fetcher));
      await this.withFreshSession(session.token, (token) =>
        revoke(deviceId, token),
      );
      return { ok: true };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        return { ok: true };
      return { ok: false, error: this.deviceRequestError(error) };
    } finally {
      this.devicesOperationBusy = false;
    }
  }

  async revokeOtherDevices(): Promise<RevokeOtherDevicesResult> {
    if (this.devicesOperationBusy) return { ok: false, error: "busy" };
    this.devicesOperationBusy = true;
    try {
      const session = await this.connection.ensureSession();
      const revoke =
        this.deps.revokeOtherDevices ??
        ((token: string) =>
          revokeOtherDevicesRequest(token, this.deps.fetcher));
      const result = await this.withFreshSession(session.token, revoke);
      return {
        ok: true,
        revoked: result.revoked,
      };
    } catch (error) {
      return { ok: false, error: this.deviceRequestError(error) };
    } finally {
      this.devicesOperationBusy = false;
    }
  }

  private deviceRequestError(error: unknown): DevicesError {
    if (error instanceof DeviceRevokedError) return "revoked";
    if (error instanceof ApiError) {
      if (error.status === 429) return "rate_limited";
      if (
        error.status === 0 ||
        error.status >= 500 ||
        error.code === "network_timeout"
      )
        return "network";
      if (error.status === 404) return "not_found";
    }
    if (error instanceof TypeError) return "network";
    return "failed";
  }

  /**
   * Replaces one row with the stub of an erased message: the text, the frame,
   * the revision, the edit note, the send time and the failure marks are gone,
   * while the ID, the sequence, the time and the place stay. An incoming row
   * that was counted as unread stops counting. Returns false when the chat does
   * not hold that row, so a frame about an unknown row changes nothing.
   */
  private applyDeleted(
    peerId: string,
    rowId: string,
    direction: "in" | "out",
  ): boolean {
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (!chat) return false;
    const index = chat.messages.findIndex(
      (message) => message.id === rowId && message.direction === direction,
    );
    if (index < 0) return false;
    const previous = chat.messages[index]!;
    if (previous.deleted) return false;
    const messages = chat.messages.slice();
    const stub: ChatMessage = {
      id: previous.id,
      ...(previous.clientMsgId ? { clientMsgId: previous.clientMsgId } : {}),
      ...(previous.replayId ? { replayId: previous.replayId } : {}),
      ...(previous.replayAuthor ? { replayAuthor: previous.replayAuthor } : {}),
      ...(previous.seq ? { seq: previous.seq } : {}),
      ...(previous.status ? { status: previous.status } : {}),
      createdAt: previous.createdAt,
      direction: previous.direction,
      arrivalOrder: previous.arrivalOrder,
      text: "",
      deleted: true,
    };
    messages[index] = stub;
    const wasUnread =
      previous.direction === "in" && previous.countedUnread === true;
    this.update({
      chats: this.state.chats.map((item) =>
        item.peerId === peerId
          ? {
              ...item,
              messages,
              unreadCount: wasUnread
                ? Math.max(0, item.unreadCount - 1)
                : item.unreadCount,
            }
          : item,
      ),
    });
    return true;
  }

  /**
   * The new content of a row is encrypted exactly like its history copy: the
   * author's devices open the sender copy with the history key, the recipient
   * opens the ciphertext with the key of the peer.
   */
  private async decryptUpdatedRow(input: {
    peerId: string;
    direction: "in" | "out";
    clientMsgId: string;
    payload: string;
  }): Promise<DecryptedMessage> {
    if (input.direction === "out")
      return decryptHistoryEntry({
        historyKey: this.keys.historyKey,
        clientMsgId: input.clientMsgId,
        peerId: input.peerId,
        senderId: this.userId,
        entry: input.payload,
      });
    const senderEncryptionPublicKey =
      input.peerId === this.userId
        ? this.keys.encryption.publicKey
        : await this.getVerifiedPeerKey(input.peerId);
    return decryptTextMessage({
      recipientEncryptionPrivateKey: this.keys.encryption.privateKey,
      senderEncryptionPublicKey,
      senderId: input.peerId,
      recipientId: this.userId,
      ciphertext: input.payload,
    });
  }

  /**
   * Applies a changed row when it really belongs to the message that is already
   * in memory: the same row ID and direction, a text payload whose inner ID is
   * the known one and a revision that is not older. Returns true when the row
   * was found and the payload was authentic, so the caller may trust the change
   * number of the frame or of the page.
   */
  private async acceptUpdatedRow(input: {
    peerId: string;
    direction: "in" | "out";
    rowId: string;
    clientMsgId?: string;
    payload: string;
  }): Promise<boolean> {
    const chat = this.state.chats.find((item) => item.peerId === input.peerId);
    const message = chat?.messages.find(
      (item) => item.id === input.rowId && item.direction === input.direction,
    );
    if (!message || message.deleted) return false;
    /* The sender copy needs the client message ID of the row itself. */
    const clientMsgId = input.clientMsgId || message.clientMsgId;
    if (input.direction === "out" && !clientMsgId) return false;
    let decrypted: DecryptedMessage;
    try {
      decrypted = await this.decryptUpdatedRow({
        peerId: input.peerId,
        direction: input.direction,
        clientMsgId: clientMsgId ?? "",
        payload: input.payload,
      });
    } catch {
      return false;
    }
    if (decrypted.type !== "text") return false;
    if (!message.replayId || decrypted.id !== message.replayId) return false;
    const rev = decrypted.rev ?? 0;
    const current = message.rev ?? 0;
    if (rev < current) return false;
    if (rev > current)
      this.applyInPlaceText(
        input.peerId,
        message.id,
        input.direction,
        decrypted.text ?? "",
        rev,
        decrypted.replyTo,
        decrypted.forwarded,
      );
    return true;
  }

  /**
   * Replaces the text of one row in place. Its time, server sequence, status and
   * position stay, so the chat is neither reordered nor counted as unread.
   */
  private applyInPlaceText(
    peerId: string,
    rowId: string,
    direction: "in" | "out",
    text: string,
    rev: number,
    replyTo: ReplyRef | undefined,
    forwarded: boolean | undefined,
  ): void {
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    if (!chat) return;
    const index = chat.messages.findIndex(
      (message) => message.id === rowId && message.direction === direction,
    );
    if (index < 0) return;
    const messages = chat.messages.slice();
    const updated = { ...chat.messages[index]!, text, rev, edited: true };
    if (replyTo === undefined) delete updated.replyTo;
    else updated.replyTo = replyTo;
    if (forwarded === true) updated.forwarded = true;
    else delete updated.forwarded;
    delete updated.call;
    messages[index] = updated;
    this.update({
      chats: this.state.chats.map((item) =>
        item.peerId === peerId ? { ...item, messages } : item,
      ),
    });
  }

  retryMessage(peerId: string, clientMsgId: string): void {
    const message = this.state.chats
      .find((chat) => chat.peerId === peerId)
      ?.messages.find((item) => item.clientMsgId === clientMsgId);
    if (!message?.frame) return;
    this.updateMessage(clientMsgId, (current) => ({
      ...current,
      status: "sending",
      error: undefined,
    }));
    this.connection.retryMessage(message.frame);
  }

  private async getVerifiedPeerKey(peerId: string): Promise<Uint8Array> {
    const cached = this.peerKeys.get(peerId);
    if (cached) return cached;
    const pending = this.peerKeyRequests.get(peerId);
    if (pending) return pending;
    const request = this.fetchAndVerifyPeerKey(peerId)
      .then((key) => {
        this.peerKeys.set(peerId, key);
        return key;
      })
      .finally(() => this.peerKeyRequests.delete(peerId));
    this.peerKeyRequests.set(peerId, request);
    return request;
  }

  private peerKeyError(error: unknown): ChatError {
    if (error instanceof ApiError && error.status === 404)
      return "user_not_found";
    if (
      error instanceof ApiError &&
      (error.status === 0 || error.code === "network_timeout")
    )
      return "server_unavailable";
    if (error instanceof TypeError) return "server_unavailable";
    return "bad_peer_key";
  }

  private async fetchAndVerifyPeerKey(peerId: string): Promise<Uint8Array> {
    const fetchKeys = this.deps.fetchPeerKeys ?? getUserKeys;
    let session = await this.connection.ensureSession();
    try {
      const value = await fetchKeys(peerId, session.token, this.deps.fetcher);
      this.markServerResponded();
      return verifyUserKeys(peerId, value);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      session = await this.connection.refreshSession();
      const value = await fetchKeys(peerId, session.token, this.deps.fetcher);
      this.markServerResponded();
      return verifyUserKeys(peerId, value);
    }
  }

  private async handleFrame(frame: IncomingFrame): Promise<void> {
    if (
      [
        "call_signal",
        "call_failed",
        "call_taken",
        "call_ended",
        "call_resumed",
        "call_peer_resumed",
      ].includes(frame.type)
    ) {
      if (!this.stopped) await this.calls.handleFrame(frame);
      return;
    }
    if (["file_signal", "file_closed", "file_failed"].includes(frame.type)) {
      if (!this.stopped) await this.files.handleFrame(frame);
      return;
    }
    if (frame.type === "profile_updated") {
      if (this.stopped) return;
      if (
        typeof frame.owner !== "string" ||
        !/^[0-9a-f]{64}$/u.test(frame.owner) ||
        typeof frame.version !== "string" ||
        !/^\d{1,19}$/u.test(frame.version)
      )
        return;
      const version = BigInt(frame.version);
      if (frame.owner === this.userId) {
        if (version > BigInt(this.ownProfileVersion)) {
          if (this.profileWriting > 0) {
            if (
              this.profilePendingVersion === null ||
              version > this.profilePendingVersion
            )
              this.profilePendingVersion = version;
          } else void this.refreshOwnProfile();
        }
      } else if (
        version > BigInt(this.peerProfileVersions.get(frame.owner) ?? "0")
      )
        void this.refreshPeerProfile(frame.owner);
      return;
    }
    if (
      frame.type === "contacts_updated" &&
      typeof frame.version === "string" &&
      /^\d{1,19}$/u.test(frame.version)
    ) {
      if (
        this.contactsLoaded &&
        BigInt(frame.version) > BigInt(this.contactsVersion)
      )
        if (this.contactsWriting > 0) {
          const version = BigInt(frame.version);
          if (
            this.contactsPendingVersion === null ||
            version > this.contactsPendingVersion
          )
            this.contactsPendingVersion = version;
        } else void this.refreshContacts();
      return;
    }
    if (
      frame.type === "messages_hidden" &&
      Array.isArray(frame.ids) &&
      frame.ids.length > 0 &&
      frame.ids.length <= HIDE_MESSAGES_MAX &&
      frame.ids.every((id) => typeof id === "string") &&
      typeof frame.changeSeq === "string" &&
      /^\d+$/u.test(frame.changeSeq)
    ) {
      this.removeHidden(frame.ids as string[]);
      return;
    }
    if (
      frame.type === "messages_erased" &&
      typeof frame.from === "string" &&
      typeof frame.to === "string" &&
      frame.to === this.userId &&
      frame.from !== this.userId &&
      typeof frame.upToSeq === "string" &&
      /^\d{1,19}$/u.test(frame.upToSeq) &&
      typeof frame.changeSeq === "string" &&
      /^\d{1,19}$/u.test(frame.changeSeq)
    ) {
      const peerId = frame.from;
      const chat = this.state.chats.find((item) => item.peerId === peerId);
      if (!chat) return;
      const threshold = BigInt(frame.upToSeq);
      for (const message of chat.messages) {
        if (
          message.direction === "in" &&
          !message.deleted &&
          message.seq &&
          /^\d{1,19}$/u.test(message.seq) &&
          BigInt(message.seq) <= threshold
        ) {
          this.applyDeleted(peerId, message.id, "in");
        }
      }
      return;
    }
    if (
      frame.type === "conversation_cleared" &&
      typeof frame.peerId === "string" &&
      typeof frame.clearedBeforeSeq === "string"
    ) {
      await this.applyConversationClear(
        frame.peerId,
        frame.clearedBeforeSeq,
        frame.hidden === true,
      );
      return;
    }
    if (frame.type === "presence" && Array.isArray(frame.presences)) {
      const presence = { ...this.state.presence };
      for (const item of frame.presences) {
        if (!item || typeof item !== "object") continue;
        const value = item as Record<string, unknown>;
        if (
          typeof value.peerId !== "string" ||
          typeof value.online !== "boolean"
        )
          continue;
        presence[value.peerId] = {
          online: value.online,
          lastSeenAt:
            typeof value.lastSeenAt === "string" ? value.lastSeenAt : null,
        };
      }
      this.update({ presence });
      return;
    }
    if (
      frame.type === "message_updated" &&
      typeof frame.id === "string" &&
      typeof frame.from === "string" &&
      typeof frame.to === "string" &&
      typeof frame.seq === "string" &&
      typeof frame.changeSeq === "string" &&
      typeof frame.payload === "string"
    ) {
      /* The payload is either the ciphertext for the peer or the sender copy. */
      const fromAuthor = frame.from === this.userId;
      const peerId = fromAuthor
        ? frame.to
        : frame.to === this.userId
          ? frame.from
          : "";
      if (!peerId) return;
      const direction = fromAuthor ? "out" : "in";
      const clearedBeforeSeq = this.clearedBeforeSeqs.get(peerId);
      if (
        /^\d+$/u.test(frame.seq) &&
        clearedBeforeSeq &&
        BigInt(frame.seq) <= BigInt(clearedBeforeSeq)
      )
        return;
      await this.acceptUpdatedRow({
        peerId,
        direction,
        rowId: frame.id,
        payload: frame.payload,
      });
      return;
    }
    if (
      frame.type === "message_deleted" &&
      typeof frame.id === "string" &&
      typeof frame.from === "string" &&
      typeof frame.to === "string" &&
      typeof frame.seq === "string" &&
      typeof frame.changeSeq === "string"
    ) {
      const fromAuthor = frame.from === this.userId;
      const peerId = fromAuthor
        ? frame.to
        : frame.to === this.userId
          ? frame.from
          : "";
      if (!peerId) return;
      const direction = fromAuthor ? "out" : "in";
      const clearedBeforeSeq = this.clearedBeforeSeqs.get(peerId);
      if (
        /^\d+$/u.test(frame.seq) &&
        clearedBeforeSeq &&
        BigInt(frame.seq) <= BigInt(clearedBeforeSeq)
      )
        return;
      /* An unknown row, a repeat and a foreign direction change nothing. */
      this.applyDeleted(peerId, frame.id, direction);
      return;
    }
    if (
      frame.type === "message" &&
      typeof frame.id === "string" &&
      typeof frame.from === "string" &&
      typeof frame.ciphertext === "string" &&
      typeof frame.createdAt === "string"
    ) {
      const clearedBeforeSeq = this.clearedBeforeSeqs.get(frame.from);
      if (
        typeof frame.seq === "string" &&
        /^\d+$/u.test(frame.seq) &&
        clearedBeforeSeq &&
        BigInt(frame.seq) <= BigInt(clearedBeforeSeq)
      )
        return;
      /* An erased row that was never delivered keeps its place as a stub. */
      if (frame.deleted === true) {
        this.upsertMessage(frame.from, {
          id: frame.id,
          direction: frame.from === this.userId ? "out" : "in",
          ...(typeof frame.seq === "string" && /^\d+$/u.test(frame.seq)
            ? { seq: frame.seq }
            : {}),
          createdAt: frame.createdAt,
          text: "",
          deleted: true,
          arrivalOrder: this.arrivalOrder++,
        });
        return;
      }
      let text = "";
      let replayId: string | undefined;
      let sentAt: number | undefined;
      let rev: number | undefined;
      let replyTo: ReplyRef | undefined;
      let forwarded: true | undefined;
      let call: CallRecord | undefined;
      let decryptFailed = false;
      /* A note to yourself is encrypted with your own public key. */
      const isSavedMessage = frame.from === this.userId;
      try {
        const senderEncryptionPublicKey = isSavedMessage
          ? this.keys.encryption.publicKey
          : await this.getVerifiedPeerKey(frame.from);
        const decrypted = decryptTextMessage({
          recipientEncryptionPrivateKey: this.keys.encryption.privateKey,
          senderEncryptionPublicKey,
          senderId: frame.from,
          recipientId: this.userId,
          ciphertext: frame.ciphertext,
        });
        if (decrypted.type && decrypted.type !== "text") return;
        text = decrypted.text ?? "";
        replayId = decrypted.id;
        sentAt = decrypted.sentAt;
        rev = decrypted.rev;
        replyTo = decrypted.replyTo;
        forwarded = decrypted.forwarded;
        call = decrypted.call;
      } catch {
        if (isV2Envelope(frame.ciphertext)) return;
        /* Render a safe placeholder; WebSocket still acks this frame. */
        decryptFailed = true;
      }
      const message: ChatMessage = {
        id: frame.id,
        ...(replayId ? { replayId, replayAuthor: frame.from } : {}),
        text,
        createdAt:
          sentAt !== undefined
            ? new Date(sentAt).toISOString()
            : frame.createdAt,
        direction: isSavedMessage ? "out" : "in",
        ...(typeof frame.seq === "string" && /^\d+$/u.test(frame.seq)
          ? { seq: frame.seq }
          : {}),
        ...plainEditFields({ rev, sentAt, forwarded, call }),
        ...(replyTo === undefined ? {} : { replyTo }),
        ...(decryptFailed ? { decryptFailed: true } : {}),
        arrivalOrder: this.arrivalOrder++,
      };
      const existing = this.state.chats.find(
        (chat) => chat.peerId === frame.from,
      );
      const chat: Chat = existing ?? {
        peerId: frame.from,
        messages: [],
        unreadCount: 0,
      };
      const duplicate = replayId
        ? chat.messages.find(
            (item) =>
              item.direction === message.direction &&
              item.replayId === replayId &&
              item.replayAuthor === frame.from,
          )
        : undefined;
      if (duplicate) {
        this.upsertMessage(frame.from, {
          ...message,
          countedUnread: duplicate.countedUnread,
        });
        return;
      }
      const countedUnread =
        !isSavedMessage && this.state.activePeer !== frame.from;
      const alreadyCountedByServer =
        countedUnread &&
        typeof frame.seq === "string" &&
        /^\d+$/u.test(frame.seq) &&
        this.conversationLastSeqs.has(frame.from) &&
        BigInt(frame.seq) <= this.conversationLastSeqs.get(frame.from)!;
      const unreadCount = alreadyCountedByServer
        ? chat.unreadCount
        : countedUnread
          ? chat.unreadCount + 1
          : 0;
      this.upsertMessage(
        frame.from,
        countedUnread && !alreadyCountedByServer
          ? { ...message, countedUnread: true }
          : message,
        unreadCount,
      );
      if (!isSavedMessage && this.state.activePeer === frame.from)
        this.scheduleRead(frame.from);
      return;
    }
    if (
      frame.type === "own_message" &&
      frame.to !== this.userId &&
      typeof frame.to === "string" &&
      typeof frame.id === "string" &&
      typeof frame.clientMsgId === "string" &&
      typeof frame.senderCopy === "string" &&
      typeof frame.createdAt === "string" &&
      typeof frame.seq === "string" &&
      /^\d+$/u.test(frame.seq)
    ) {
      const peerId = frame.to;
      const clearedBeforeSeq = this.clearedBeforeSeqs.get(peerId);
      if (clearedBeforeSeq && BigInt(frame.seq) <= BigInt(clearedBeforeSeq))
        return;
      const existing = this.state.chats
        .find((chat) => chat.peerId === peerId)
        ?.messages.find(
          (message) =>
            message.clientMsgId === frame.clientMsgId ||
            message.id === frame.id,
        );
      if (existing) {
        this.upsertMessage(peerId, {
          ...existing,
          id: frame.id,
          clientMsgId: frame.clientMsgId,
          seq: frame.seq,
          status: mergeStatus(existing.status, "sent"),
        });
        return;
      }
      let text = "";
      let replayId: string | undefined;
      let sentAt: number | undefined;
      let rev: number | undefined;
      let replyTo: ReplyRef | undefined;
      let forwarded: true | undefined;
      let call: CallRecord | undefined;
      let decryptFailed = false;
      try {
        const decrypted = decryptHistoryEntry({
          historyKey: this.keys.historyKey,
          clientMsgId: frame.clientMsgId,
          peerId,
          senderId: this.userId,
          entry: frame.senderCopy,
        });
        if (decrypted.type && decrypted.type !== "text") return;
        text = decrypted.text ?? "";
        replayId = decrypted.id;
        sentAt = decrypted.sentAt;
        rev = decrypted.rev;
        replyTo = decrypted.replyTo;
        forwarded = decrypted.forwarded;
        call = decrypted.call;
      } catch {
        if (isV2Envelope(frame.senderCopy)) return;
        decryptFailed = true;
      }
      this.upsertMessage(peerId, {
        id: frame.id,
        clientMsgId: frame.clientMsgId,
        seq: frame.seq,
        ...(replayId ? { replayId, replayAuthor: this.userId } : {}),
        text,
        createdAt:
          sentAt !== undefined
            ? new Date(sentAt).toISOString()
            : frame.createdAt,
        direction: "out",
        status: "sent",
        ...plainEditFields({ rev, sentAt, forwarded, call }),
        ...(replyTo === undefined ? {} : { replyTo }),
        ...(decryptFailed ? { decryptFailed: true } : {}),
        arrivalOrder: this.arrivalOrder++,
      });
      return;
    }
    if (frame.type === "sent" && typeof frame.clientMsgId === "string") {
      this.updateMessage(frame.clientMsgId, (message) => ({
        ...message,
        id: typeof frame.id === "string" ? frame.id : message.id,
        createdAt:
          typeof frame.createdAt === "string"
            ? frame.createdAt
            : message.createdAt,
        seq:
          typeof frame.seq === "string" && /^\d+$/u.test(frame.seq)
            ? frame.seq
            : message.seq,
        status: mergeStatus(message.status, "sent"),
        error: undefined,
      }));
      await (this.deps.outbox ?? indexedDbOutbox).remove(
        this.userId,
        frame.clientMsgId,
      );
      return;
    }
    if (frame.type === "delivered" && typeof frame.clientMsgId === "string") {
      this.updateMessage(frame.clientMsgId, (message) => ({
        ...message,
        status: "delivered",
        error: undefined,
      }));
      return;
    }
    if (
      frame.type === "read" &&
      typeof frame.from === "string" &&
      typeof frame.upToSeq === "string" &&
      /^\d+$/u.test(frame.upToSeq)
    ) {
      const marker = frame.upToSeq;
      this.peerReadMarkers.set(frame.from, marker);
      this.update({
        chats: this.state.chats.map((chat) =>
          chat.peerId === frame.from
            ? {
                ...chat,
                messages: chat.messages.map((message) =>
                  message.direction === "out" &&
                  message.seq &&
                  BigInt(message.seq) <= BigInt(marker)
                    ? {
                        ...message,
                        status: mergeStatus(message.status, "read"),
                        error: undefined,
                      }
                    : message,
                ),
              }
            : chat,
        ),
      });
      return;
    }
    if (frame.type === "error") {
      const messageError =
        frame.code === "recipient_not_found" ? "user_not_found" : "send_failed";
      if (typeof frame.clientMsgId === "string")
        this.updateMessage(frame.clientMsgId, (message) => ({
          ...message,
          status:
            message.status === "read" || message.status === "delivered"
              ? message.status
              : "error",
          error:
            message.status === "read" || message.status === "delivered"
              ? undefined
              : messageError,
        }));
      else
        for (const chat of this.state.chats)
          for (const message of chat.messages)
            if (message.status === "sending" && message.clientMsgId)
              this.updateMessage(message.clientMsgId, (current) => ({
                ...current,
                status:
                  current.status === "read" || current.status === "delivered"
                    ? current.status
                    : "error",
                error: messageError,
              }));
    }
  }

  private scheduleRead(peerId: string): void {
    /* Your own notes never need a read marker. */
    if (peerId === this.userId) return;
    if (this.stopped || this.state.activePeer !== peerId || !this.isVisible())
      return;
    const incoming =
      this.state.chats
        .find((chat) => chat.peerId === peerId)
        ?.messages.filter(
          (message) => message.direction === "in" && message.seq,
        )
        .map((message) => message.seq!) ?? [];
    if (!incoming.length) return;
    const target = incoming.reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b));
    const previous = this.sentReadMarkers.get(peerId);
    if (previous && BigInt(target) <= BigInt(previous)) return;
    if (this.readTimer)
      (this.deps.clearTimer ?? globalThis.clearTimeout)(this.readTimer);
    this.readTimer = (this.deps.setTimer ?? globalThis.setTimeout)(() => {
      this.readTimer = null;
      if (this.state.activePeer === peerId && this.isVisible()) {
        const prior = this.sentReadMarkers.get(peerId);
        if (!prior || BigInt(target) > BigInt(prior)) {
          this.sentReadMarkers.set(peerId, target);
          this.connection.sendRead(peerId, target);
        }
      }
    }, 300);
  }

  private updateMessage(
    clientMsgId: string,
    update: (message: ChatMessage) => ChatMessage,
  ): void {
    const chats = this.state.chats.map((chat) => ({
      ...chat,
      messages: chat.messages
        .map((message) =>
          message.clientMsgId === clientMsgId ? update(message) : message,
        )
        .sort(compareMessages),
    }));
    this.update({ chats: sortChats(chats) });
  }

  private upsertMessage(
    peerId: string,
    message: ChatMessage,
    unreadCount?: number,
  ): void {
    const chat = this.state.chats.find((item) => item.peerId === peerId);
    const nextChat: Chat = chat
      ? {
          ...chat,
          unreadCount: unreadCount ?? chat.unreadCount,
          cleared: false,
          messages: mergeMessages(chat.messages, [message]),
        }
      : {
          peerId,
          unreadCount: unreadCount ?? 0,
          messages: [message],
        };
    const chats = chat
      ? this.state.chats.map((item) =>
          item.peerId === peerId ? nextChat : item,
        )
      : [...this.state.chats, nextChat];
    this.update({ chats: sortChats(chats) });
  }

  private resetUnread(peerId: string): void {
    this.update({
      chats: this.state.chats.map((chat) =>
        chat.peerId === peerId ? { ...chat, unreadCount: 0 } : chat,
      ),
    });
  }

  private setError(error: ChatError): void {
    this.update({ error });
  }

  private update(patch: Partial<ChatControllerState>): void {
    this.state = { ...this.state, ...patch };
    if (patch.chats) {
      const ids = this.state.chats
        .map((chat) => chat.peerId)
        .filter((peerId) => peerId !== this.userId)
        .slice(0, MAX_CONVERSATIONS);
      const signature = ids.join(",");
      if (signature !== this.presencePeerSignature) {
        this.presencePeerSignature = signature;
        this.connection.setPresencePeers(ids);
      }
    }
    this.deps.onChange?.(this.getSnapshot());
  }
}

export const WAKING_TIMEOUT_MS = 90_000;
export const MAX_MESSAGE_CHARS = 4000;
/** Reserve of change numbers read again on the first catch-up request. */
const CHANGE_CATCHUP_RESERVE = 100n;
/** Most rows one POST /messages/hide request may carry. */
const HIDE_MESSAGES_MAX = 100;

export function unreadAfterHistoryMerge(
  chat: Chat,
  historyMessages: ChatMessage[],
): { unreadCount: number; messages: ChatMessage[] } {
  const compensated = new Set<string>();
  const messages = chat.messages.map((existing) => {
    if (
      existing.direction !== "in" ||
      !existing.countedUnread ||
      !existing.replayId ||
      !historyMessages.some(
        (message) =>
          message.id !== existing.id &&
          message.direction === "in" &&
          message.replayId === existing.replayId &&
          message.replayAuthor === existing.replayAuthor,
      )
    )
      return existing;
    compensated.add(`${existing.replayAuthor}\n${existing.replayId}`);
    return { ...existing, countedUnread: false };
  });
  return {
    unreadCount: Math.max(0, chat.unreadCount - compensated.size),
    messages,
  };
}

/** Revision fields a decrypted text row adds to its chat message. */
function plainEditFields(
  decrypted: Pick<
    DecryptedMessage,
    "rev" | "sentAt" | "replyTo" | "forwarded" | "call"
  >,
): {
  rev: number;
  sentAt?: number;
  edited?: boolean;
  replyTo?: ReplyRef;
  forwarded?: boolean;
  call?: CallRecord;
} {
  const rev = decrypted.rev ?? 0;
  return {
    rev,
    ...(rev > 0 ? { edited: true } : {}),
    ...(decrypted.sentAt !== undefined ? { sentAt: decrypted.sentAt } : {}),
    ...(decrypted.replyTo === undefined ? {} : { replyTo: decrypted.replyTo }),
    ...(decrypted.forwarded === true ? { forwarded: true } : {}),
    ...(decrypted.call === undefined ? {} : { call: decrypted.call }),
  };
}

/** Why PUT /messages/:id failed: a deleted row, a foreign row, no connection. */
function editRequestError(error: unknown): SendEditError {
  if (error instanceof ApiError) {
    if (error.status === 409) return "message_deleted";
    if (error.status === 404) return "unknown_message";
    if (error.status === 0 || error.code === "network_timeout")
      return "server_unavailable";
    if (error.status >= 500) return "server_unavailable";
    return "send_failed";
  }
  if (error instanceof TypeError) return "server_unavailable";
  return "send_failed";
}

/** Why DELETE /messages/:id failed: a foreign or missing row, no connection. */
function deleteRequestError(error: unknown): SendDeleteError {
  if (error instanceof ApiError) {
    if (error.status === 404) return "unknown_message";
    if (error.status === 0 || error.code === "network_timeout")
      return "server_unavailable";
    if (error.status >= 500) return "server_unavailable";
    return "send_failed";
  }
  if (error instanceof TypeError) return "server_unavailable";
  return "send_failed";
}

/** Why POST /messages/hide failed; the kinds match the delete request. */
function hideRequestError(error: unknown): SendHideError {
  if (error instanceof ApiError) {
    if (error.status === 404) return "unknown_message";
    if (error.status === 0 || error.code === "network_timeout")
      return "server_unavailable";
    if (error.status >= 500) return "server_unavailable";
    return "send_failed";
  }
  if (error instanceof TypeError) return "server_unavailable";
  return "send_failed";
}

function isV2Envelope(value: string): boolean {
  try {
    return base64ToBytes(value)[0] === 2;
  } catch {
    return false;
  }
}

function compareMessages(a: ChatMessage, b: ChatMessage): number {
  if (a.seq && b.seq && a.seq !== b.seq)
    return BigInt(a.seq) < BigInt(b.seq) ? -1 : 1;
  const time = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  return (
    (Number.isFinite(time) ? time : a.createdAt.localeCompare(b.createdAt)) ||
    a.arrivalOrder - b.arrivalOrder
  );
}

/**
 * A message that was erased on one side stays erased: an older page, a late
 * frame or a cached row cannot bring its text, its revision or its bubble back.
 */
export function mergeMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  const result = [...existing];
  for (const message of incoming) {
    const index = result.findIndex(
      (item) =>
        (item.id === message.id &&
          (!(item.replayId && message.replayId) ||
            item.replayAuthor === message.replayAuthor)) ||
        (!!item.replayId &&
          item.replayId === message.replayId &&
          item.replayAuthor === message.replayAuthor) ||
        (!!item.clientMsgId && item.clientMsgId === message.clientMsgId),
    );
    if (index < 0) result.push(message);
    else {
      const previous = result[index]!;
      if (previous.deleted || message.deleted) {
        const erased = previous.deleted ? previous : message;
        const other = previous.deleted ? message : previous;
        const merged: ChatMessage = {
          ...other,
          ...erased,
          text: "",
          deleted: true,
          status: mergeStatus(previous.status, message.status),
        };
        /* The stub of an erased row has neither a bubble nor an edit state. */
        delete merged.frame;
        delete merged.rev;
        delete merged.edited;
        delete merged.sentAt;
        delete merged.error;
        delete merged.decryptFailed;
        delete merged.countedUnread;
        result[index] = merged;
        continue;
      }
      /* A newer revision always wins, so reloading a page cannot roll an edit back. */
      const previousRev = previous.rev ?? 0;
      const incomingRev = message.rev ?? 0;
      const keepPrevious =
        previousRev !== incomingRev
          ? previousRev > incomingRev
          : !!previous.seq &&
            !!message.seq &&
            BigInt(previous.seq) <= BigInt(message.seq);
      const first = keepPrevious ? message : previous;
      const chosen = keepPrevious ? previous : message;
      result[index] = {
        ...first,
        ...chosen,
        status: mergeStatus(previous.status, message.status),
        frame: message.frame ?? previous.frame,
        countedUnread: previous.countedUnread || message.countedUnread,
      };
    }
  }
  return result.sort(compareMessages);
}

export function chatPreview(
  chat: Chat,
  labels: {
    loading: string;
    decryptFailed: string;
    noMessages: string;
    cleared: string;
    you: string;
  },
): string {
  if (isClearedChat(chat)) return labels.cleared;
  if (chat.loadingHistory) return labels.loading;
  const latest = chat.messages.at(-1);
  if (latest)
    return latest.decryptFailed
      ? labels.decryptFailed
      : `${latest.direction === "out" ? `${labels.you}: ` : ""}${latest.text}`;
  return chat.hasMore === false ? labels.noMessages : "";
}

export function isClearedChat(chat: Chat | undefined): boolean {
  return chat?.cleared === true && chat.messages.length === 0;
}

function sortChats(chats: Chat[]): Chat[] {
  return chats.slice().sort((a, b) => {
    const aTime = a.messages.at(-1)?.createdAt ?? a.lastCreatedAt ?? "";
    const bTime = b.messages.at(-1)?.createdAt ?? b.lastCreatedAt ?? "";
    return bTime.localeCompare(aTime);
  });
}

function mergeStatus(
  current: SendStatus | undefined,
  incoming: SendStatus | undefined,
): SendStatus | undefined {
  if (!incoming) return current;
  if (!current) return incoming;
  if (incoming === "error")
    return current === "sent" || current === "delivered" || current === "read"
      ? current
      : "error";
  if (current === "error") return incoming;
  const rank: Record<Exclude<SendStatus, "error">, number> = {
    sending: 0,
    sent: 1,
    delivered: 2,
    read: 3,
  };
  return rank[incoming] > rank[current] ? incoming : current;
}

export function contactLabel(
  peerId: string,
  contacts: Record<string, string>,
): string {
  return contacts[peerId] || peerId.slice(-10);
}

function mergeChats(existing: Chat[], incoming: Chat[]): Chat[] {
  const result = [...existing];
  for (const chat of incoming) {
    const index = result.findIndex((item) => item.peerId === chat.peerId);
    if (index < 0) result.push(chat);
    else
      result[index] = {
        ...chat,
        ...result[index]!,
        cleared: chat.cleared,
        hasMore: result[index]!.hasMore ?? chat.hasMore,
        lastCreatedAt: chat.cleared
          ? chat.lastCreatedAt
          : (result[index]!.lastCreatedAt ?? chat.lastCreatedAt),
        unreadCount: chat.unreadCount,
        messages: mergeMessages(chat.messages, result[index]!.messages),
      };
  }
  return result;
}

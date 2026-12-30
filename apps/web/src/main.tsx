import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  deriveKeys,
  generateMnemonic,
  normalizeMnemonic,
  validateMnemonic,
} from "@messages/crypto";
import {
  chooseCheckPositions,
  getLanguageLocale,
  getInitialLanguage,
  saveLanguagePreference,
  strings,
  supportedLanguages,
  type Language,
} from "./i18n.js";
import {
  clearSession,
  restoreSession,
  restoreServerSession,
  getPinState,
  unlockWithPin,
  enablePin,
  changePin,
  disablePin,
  accountUserId,
  saveDeviceAccount,
  type AccountKeys,
} from "./session.js";
import { indexedDbOutbox } from "./lib/outbox.js";
import { nextFabState } from "./lib/fab-visibility.js";
import { closeNewChatIntoChat as closeNewChatEntryIntoChat } from "./lib/new-chat-history.js";
import { useHistoryWindow } from "./lib/window-history.js";
import { copyText } from "./lib/clipboard.js";
import { LoadLog } from "./components/load-log.js";
import { canForward, canReplyTo, makeReplyPreview } from "./lib/reply.js";
import {
  FORWARD_MAX_MESSAGES,
  forwardMessages,
  type ForwardableMessage,
} from "./lib/forward.js";
import {
  canHideSelection,
  HIDE_MAX_MESSAGES,
  isSelectable,
  joinSelectedTexts,
  pruneSelection,
  selectionActions,
  toggleSelected,
} from "./lib/message-selection.js";
import { deleteManyInOrder } from "./lib/delete-many.js";
import { phraseMatchesAccount } from "./lib/seed-check.js";
import { shouldSubmitOnEnter } from "./composer-keys.js";
import { computeStickScrollTop } from "./stick-to-bottom.js";
import {
  ChatController,
  chatPreview,
  isClearedChat,
  type Chat,
  type ChatControllerState,
} from "./lib/chat-controller.js";
import { peerDisplay } from "./lib/peer-name.js";
import { canStartCall, errorKey, isCallRecord } from "./lib/call-view.js";
import {
  callRecordClickAction,
  callRecordStatusText,
} from "./lib/call-view.js";
import { CallRecordView } from "./components/call-record.js";
import { CallLayer } from "./components/call-layer.js";
import { FilePanel, type WaitingFile } from "./components/file-panel.js";
import { ChatCallMenuItem } from "./components/chat-call-menu-item.js";
import type { CallState } from "./lib/call-machine.js";
import type { FileState } from "./lib/file-machine.js";
import {
  canAttachFile,
  canShowFilePanel,
  fileSelectionError,
  FILE_CONNECTION_WAIT_MS,
} from "./lib/file-compose.js";
import { ringback } from "./lib/ringback.js";
import type { ChatMessage } from "./lib/chat-controller.js";
import {
  PresenceDot,
  PresenceLabel,
} from "./components/presence-indicators.js";
import { EditBanner, EditedMark } from "./components/message-edit.js";
import {
  DeleteConfirmBar,
  DeletedMessageText,
} from "./components/message-delete.js";
import { MessageMenu, MessageMenuIcon } from "./components/message-menu.js";
import { MessageQuote } from "./components/message-quote.js";
import { ForwardedMark } from "./components/message-forwarded.js";
import { ForwardDialog } from "./components/forward-dialog.js";
import {
  getMessageMenuItems,
  computeMenuPosition,
  shouldSuppressMenuOpen,
  type MessageMenuPosition,
} from "./message-menu.js";
import { splitTextWithLinks } from "./linkify.js";
import { DevicesPanel } from "./components/devices-panel.js";
import { MyProfileView } from "./components/my-profile-screen.js";
import { SingleLineField } from "./components/single-line-field.js";
import { ChatSearchBar } from "./components/chat-search-bar.js";
import { GlobalSearchPanel } from "./components/global-search-panel.js";
import {
  ContactsScreen,
  type ContactsInitialView,
} from "./components/contacts-screen.js";
import {
  NewChatScreen,
  type NewChatView,
} from "./components/new-chat-screen.js";
import {
  canEditMessage,
  canSubmitEdit,
  draftAfterEdit,
  isEditingMessage,
  startMessageEdit,
  submitMessageEdit,
  type MessageEditState,
} from "./lib/message-edit.js";
import {
  canDeleteMessage,
  chatPreviewAfterDeletion,
  collapseDeletedMessages,
  deletedMessageLabel,
} from "./lib/message-delete.js";
import {
  createLongPressHandlers,
  type LongPressHandlers,
} from "./lib/long-press.js";
import {
  messageRowBlocksContextMenu,
  messageRowClickAction,
  messageRowPointerDownPlan,
  messageRowTargetsEmptyArea,
} from "./lib/message-row.js";
import {
  SELECTION_TEXT_READY_FALLBACK_MS,
  selectionTextLocked,
  selectionTextReadyOnEnter,
} from "./lib/selection-text.js";
import {
  findChatMatches,
  normalizeSearchText,
  nextSearchIndex,
  repeatSearchEnter,
  runChatSearchLoad,
  shouldShowSearchContinue,
  splitTextWithSearchMatches,
  type SearchMatch,
} from "./lib/chat-search.js";
import {
  runGlobalSearch,
  type GlobalSearchResult,
} from "./lib/global-search.js";
import "./style.css";
import { registerDeviceWithRetry, type SignInError } from "./lib/sign-in.js";
import type { LogoutReason } from "./lib/api.js";
import { registerServiceWorker } from "./lib/service-worker.js";
import {
  clearPushSubscriptionLocal,
  refreshPushLanguage,
} from "./lib/push-browser.js";
import { NotificationsView } from "./components/notifications-screen.js";
import { formatDayLabel, needsDaySeparator } from "./day-label.js";
import {
  computeFloatingDay,
  createFloatingDayHideTimer,
  shouldShowFloatingDay,
} from "./floating-day.js";
import {
  createAppLockChannel,
  isCallBusy,
  lockDecision,
} from "./lib/app-lock.js";
import {
  AUTO_LOCK_MINUTES,
  AUTO_LOCK_KEY,
  createAutoLock,
  readAutoLockMinutes,
} from "./lib/auto-lock.js";

type Screen =
  "loading" | "locked" | "welcome" | "create" | "verify" | "login" | "home";
type ChatConfirmation = {
  action: "clear" | "erase";
  peerId: string;
  origin: "menu" | "list";
};

const lastLogoutReasonKey = "messages.lastLogoutReason";
const logoutReasons = [
  "revoked_403",
  "login_401_x5",
  "legacy_keys",
  "forgot_pin",
];
const CHAT_ROW_DELETE_HOVER_DELAY_MS = 1000;
type DeleteConfirmState =
  | { kind: "message"; id: string }
  | { kind: "hide"; peerId: string; ids: string[] }
  | { kind: "messages"; peerId: string; ids: string[] };
function App({ onLock }: { onLock: () => void }) {
  const [language, setLanguage] = useState<Language>(() =>
    getInitialLanguage(
      typeof navigator === "undefined" ? [] : navigator.languages,
    ),
  );
  const languageRef = useRef(language);
  languageRef.current = language;
  const t = strings[language];
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const [screen, setScreen] = useState<Screen>("loading");
  const [keys, setKeys] = useState<AccountKeys | null>(null);
  const [callController, setCallController] = useState<ChatController | null>(
    null,
  );
  const [callPhase, setCallPhase] = useState<CallState["phase"]>("idle");
  const [fileState, setFileState] = useState<FileState>({ phase: "idle" });
  const [waitingFile, setWaitingFile] = useState<WaitingFile | null>(null);
  const [fileError, setFileError] = useState("");
  const waitingFileRef = useRef<{ peerId: string; file: File } | null>(null);
  const waitingFileTimerRef = useRef<number | null>(null);
  const [callStartError, setCallStartError] = useState<string | null>(null);
  const [count, setCount] = useState<12 | 24>(12);
  const [phrase, setPhrase] = useState("");
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [oldPin, setOldPin] = useState("");
  const [pinButtonError, setPinButtonError] = useState<
    "incorrect" | "tooShort" | "mismatch" | "verification" | "operation" | null
  >(null);
  const [pinInputIncorrect, setPinInputIncorrect] = useState(false);
  const [pinOperation, setPinOperation] = useState<
    "enable" | "change" | "disable" | "unlock" | null
  >(null);
  const [pinEnabled, setPinEnabled] = useState(false);
  const [autoLockMinutes, setAutoLockMinutes] = useState(() => {
    try {
      return readAutoLockMinutes(window.localStorage);
    } catch {
      return 5;
    }
  });
  const screenRef = useRef<Screen>("loading");
  screenRef.current = screen;
  const callPhaseRef = useRef<CallState["phase"]>("idle");
  callPhaseRef.current = callPhase;
  const autoLockRef = useRef<ReturnType<typeof createAutoLock> | null>(null);
  const deferredLockRef = useRef(false);
  const lockChannelRef = useRef<ReturnType<typeof createAppLockChannel> | null>(
    null,
  );
  const [pinNextAttemptAt, setPinNextAttemptAt] = useState(0);
  const [pinCountdown, setPinCountdown] = useState(0);
  const [positions, setPositions] = useState<number[]>([]);
  const [answers, setAnswers] = useState<string[]>(["", "", ""]);
  const [hasError, setHasError] = useState(false);
  const [registrationBusy, setRegistrationBusy] = useState(false);
  const [registrationError, setRegistrationError] = useState<
    "network" | "other" | null
  >(null);
  const [registrationWaking, setRegistrationWaking] = useState(false);
  const [deviceRevokedNotice, setDeviceRevokedNotice] = useState(false);
  const [deviceRevokedReason, setDeviceRevokedReason] =
    useState<LogoutReason>("revoked_403");
  const [previousLogoutReason] = useState(() => {
    const reason = window.localStorage.getItem(lastLogoutReasonKey);
    return logoutReasons.includes(reason as LogoutReason) ? reason : null;
  });
  const [copied, setCopied] = useState(false);
  const [profileCopyFailed, setProfileCopyFailed] = useState(false);
  const [idCopyStatus, setIdCopyStatus] = useState<"" | "copied" | "failed">(
    "",
  );
  const [idCopyPeer, setIdCopyPeer] = useState("");
  const [showLogoutConfirmation, setShowLogoutConfirmation] = useState(false);
  const [showLogoutSkipWarning, setShowLogoutSkipWarning] = useState(false);
  const logoutConfirmOpenRef = useRef(showLogoutConfirmation);
  const logoutSkipRef = useRef(showLogoutSkipWarning);
  logoutConfirmOpenRef.current = showLogoutConfirmation;
  logoutSkipRef.current = showLogoutSkipWarning;
  const [logoutPhrase, setLogoutPhrase] = useState("");
  const [logoutError, setLogoutError] = useState(false);
  const [chatConfirmation, setChatConfirmation] =
    useState<ChatConfirmation | null>(null);
  const [revealedPeerId, setRevealedPeerId] = useState("");
  const [hoverRevealPeerId, setHoverRevealPeerId] = useState("");
  const [showForgotPinConfirmation, setShowForgotPinConfirmation] =
    useState(false);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchValue, setChatSearchValue] = useState("");
  const [chatSearchTerm, setChatSearchTerm] = useState("");
  const [chatSearchMatches, setChatSearchMatches] = useState<SearchMatch[]>([]);
  const [chatSearchIndex, setChatSearchIndex] = useState(0);
  const [chatSearchStatus, setChatSearchStatus] = useState("");
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [globalSearchValue, setGlobalSearchValue] = useState("");
  const [globalSearchResults, setGlobalSearchResults] = useState<
    GlobalSearchResult[]
  >([]);
  const [globalSearchStatus, setGlobalSearchStatus] = useState("");
  const [globalSearchCanContinue, setGlobalSearchCanContinue] = useState(false);
  const [newChatFabHidden, setNewChatFabHidden] = useState(false);
  const newChatFabAnchorRef = useRef(0);
  const [chatState, setChatState] = useState<ChatControllerState>({
    chats: [],
    activePeer: "",
    connectionState: "offline",
    error: "",
    contacts: {},
    contactNotes: {},
    contactsError: false,
    contactsReady: false,
    ownProfile: null,
    ownProfileReady: false,
    peerProfiles: {},
    waking: false,
    presence: {},
  });
  const chatStateRef = useRef(chatState);
  chatStateRef.current = chatState;
  const [draft, setDraft] = useState("");
  const [editState, setEditState] = useState<MessageEditState | null>(null);
  const [replyDraft, setReplyDraft] = useState<{
    messageKey: string;
    authorOfOriginal: "me" | "peer";
    preview: string;
    label: string;
  } | null>(null);
  const [activeEditId, setActiveEditId] = useState<string | null>(null);
  const [messageMenu, setMessageMenu] = useState<{
    message: ChatMessage;
    position: MessageMenuPosition;
  } | null>(null);
  const [forwardSource, setForwardSource] = useState<
    ForwardableMessage[] | null
  >(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectionTextReady, setSelectionTextReady] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(
    null,
  );
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  /* The hide confirmation sits on top of the selection mode; a single message
     confirmation owns the composer bar instead. */
  const hideConfirmOpen = deleteConfirm?.kind === "hide";
  const messageDeleteConfirm = deleteConfirm?.kind === "message";
  const manyDeleteConfirm = deleteConfirm?.kind === "messages";
  const selectionConfirmOpen = hideConfirmOpen || manyDeleteConfirm;
  const [composerError, setComposerError] = useState("");
  const [chatError, setChatError] = useState("");
  const [floatingDayLabel, setFloatingDayLabel] = useState("");
  const [floatingDayOffset, setFloatingDayOffset] = useState(0);
  const [floatingDayVisible, setFloatingDayVisible] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileChatOpened, setProfileChatOpened] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [profileView, setProfileViewState] = useState<
    | "root"
    | "contacts"
    | "devices"
    | "pin"
    | "language"
    | "notifications"
    | "me"
  >("root");
  const profileViewRef = useRef(profileView);
  const changeProfileView = (view: typeof profileView) => {
    profileViewRef.current = view;
    setProfileViewState(view);
  };
  const [pinForm, setPinForm] = useState<
    "enable" | "change" | "disable" | null
  >(null);
  const [newChatView, setNewChatView] = useState<NewChatView | null>(null);
  const [contactsOptions, setContactsOptions] = useState<{
    initialView?: ContactsInitialView;
    chatPeerId?: string;
  }>({});
  const [presenceClock, setPresenceClock] = useState(Date.now());
  const pinErrorTimerRef = useRef<number | null>(null);
  const profileCopyTimerRef = useRef<number | null>(null);
  const idCopyTimerRef = useRef<number | null>(null);
  const idCopyRequestRef = useRef(0);
  const idCopyPendingRef = useRef(false);
  const hoverRevealTimerRef = useRef<number | null>(null);
  const controllerRef = useRef<ChatController | null>(null);
  const registrationBusyRef = useRef(false);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const chatSearchOpenRef = useRef(false);
  const globalSearchOpenChatSearchRef = useRef(false);
  const globalSearchSessionRef = useRef(0);
  const globalSearchOpenRef = useRef(false);
  const globalSearchCursorRef = useRef({ value: 0 });
  const globalSearchResultsRef = useRef<GlobalSearchResult[]>([]);
  const globalSearchTargetRef = useRef<string | null>(null);
  const chatSearchLoadingRef = useRef(false);
  const chatSearchLoadingSessionRef = useRef(0);
  const chatSearchSessionRef = useRef(0);
  const chatSearchQueryRef = useRef("");
  const chatSearchMatchesRef = useRef<SearchMatch[]>([]);
  const chatSearchMatchesTermRef = useRef("");
  const chatSearchNavigatedTermsRef = useRef(new Set<string>());
  const chatSearchIndexRef = useRef(0);
  const chatSearchPendingLoadRef = useRef<{
    session: number;
    peerId: string;
    mode: "automatic" | "continue";
  } | null>(null);
  const chatSearchSeenMessageIdsRef = useRef(new Set<string>());
  const chatSearchEnterRef = useRef<() => void>(() => undefined);
  const chatSearchLoadOlderRef = useRef<
    (mode?: "automatic" | "continue") => Promise<void>
  >(async () => undefined);
  const chatSearchPeerRef = useRef(chatState.activePeer);
  const highlightedMessageRef = useRef<HTMLElement | null>(null);
  const messageHighlightTimerRef = useRef<number | null>(null);
  const suppressMessageMenuOpenUntilRef = useRef(0);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const filePickerPeerRef = useRef("");
  const wasNearBottomRef = useRef(true);
  const distanceFromBottomRef = useRef(0);
  const observedClientHeightRef = useRef(0);
  const floatingDayProgrammaticScrollRef = useRef<{
    top: number;
    expiresAt: number;
  } | null>(null);
  function highlightQuotedMessage(replayId: string) {
    const list = messageListRef.current;
    const target = Array.from(
      list?.querySelectorAll<HTMLElement>("[data-replay-id]") ?? [],
    ).find((element) => element.dataset.replayId === replayId);
    if (!target) return;

    if (messageHighlightTimerRef.current !== null) {
      window.clearTimeout(messageHighlightTimerRef.current);
      messageHighlightTimerRef.current = null;
    }
    highlightedMessageRef.current?.classList.remove("message-highlight");
    target.scrollIntoView({ block: "center" });
    target.classList.add("message-highlight");
    highlightedMessageRef.current = target;
    messageHighlightTimerRef.current = window.setTimeout(() => {
      target.classList.remove("message-highlight");
      if (highlightedMessageRef.current === target)
        highlightedMessageRef.current = null;
      messageHighlightTimerRef.current = null;
    }, 1500);
  }
  useLayoutEffect(() => {
    resizeComposer();
    const list = messageListRef.current;
    if (!list || distanceFromBottomRef.current > 80) return;
    const nextTop = computeStickScrollTop({
      distanceFromBottom: distanceFromBottomRef.current,
      scrollHeight: list.scrollHeight,
      clientHeight: list.clientHeight,
    });
    if (list.scrollTop !== nextTop) {
      floatingDayProgrammaticScrollRef.current = {
        top: nextTop,
        expiresAt: Date.now() + 100,
      };
      list.scrollTop = nextTop;
    }
    distanceFromBottomRef.current =
      list.scrollHeight - list.scrollTop - list.clientHeight;
  }, [draft]);
  const previousPeerRef = useRef("");
  const preserveScrollRef = useRef(false);
  const chatHistoryRef = useRef(false);
  const newChatViewRef = useRef<NewChatView | null>(null);
  const contactsStepBackRef = useRef<(() => boolean) | null>(null);
  const longPressHandlersRef = useRef(new Map<string, LongPressHandlers>());
  const chatPointerTypesRef = useRef(new Map<string, string>());
  const pendingForwardRef = useRef<ForwardableMessage[] | null>(null);
  const forwardClosingRef = useRef(false);
  const forwardBusyRef = useRef(false);
  const pendingSelectRef = useRef<ChatMessage | null>(null);
  const pendingBarRef = useRef(false);
  const pendingChatSearchTransitionRef = useRef<(() => void) | null>(null);
  const deleteRequestRef = useRef(0);
  const messageLongPressHandlersRef = useRef(
    new Map<string, LongPressHandlers>(),
  );
  const messagePointerTypesRef = useRef(new Map<string, string>());
  const startSelectionFromLongPressRef = useRef<(messageId: string) => void>(
    () => undefined,
  );

  const contactsWindow = useHistoryWindow({
    key: "contacts",
    stepBack: () => contactsStepBackRef.current?.() ?? false,
    onClosed: () => setContactsOpen(false),
  });
  const newChatWindow = useHistoryWindow({
    key: "newChat",
    stepBack: () => {
      if (newChatViewRef.current === "menu") return false;
      newChatViewRef.current = "menu";
      setNewChatView("menu");
      return true;
    },
    onClosed: () => {
      newChatViewRef.current = null;
      setNewChatView(null);
    },
  });
  const profileWindow = useHistoryWindow({
    key: "profile",
    stepBack: stepBackProfile,
    onClosed: () => {
      setProfileOpen(false);
      setProfileChatOpened(false);
      changeProfileView("root");
      setPinForm(null);
      cancelLogout();
      if (profileCopyTimerRef.current !== null) {
        window.clearTimeout(profileCopyTimerRef.current);
        profileCopyTimerRef.current = null;
      }
      setCopied(false);
      setProfileCopyFailed(false);
    },
  });
  const forwardWindow = useHistoryWindow({
    key: "forward",
    stepBack: () => false,
    onClosed: () => {
      forwardClosingRef.current = false;
      setForwardSource(null);
      syncChatEntryAfterForward();
    },
  });
  const composerBarWindow = useHistoryWindow({
    key: "composerBar",
    stepBack: () => false,
    onClosed: () => {
      setReplyDraft(null);
      cancelEdit();
      cancelDeleteMessage();
    },
  });
  const selectionWindow = useHistoryWindow({
    key: "selection",
    stepBack: () => false,
    onClosed: () => {
      setSelectionMode(false);
      setSelectedIds([]);
      const pending = pendingForwardRef.current;
      pendingForwardRef.current = null;
      if (pending) {
        if (!forwardBusyRef.current) {
          forwardWindow.open();
          setForwardSource(pending);
        }
        return;
      }
      if (!pendingBarRef.current) return;
      pendingBarRef.current = false;
      composerBarWindow.open();
    },
  });
  const messageMenuWindow = useHistoryWindow({
    key: "messageMenu",
    stepBack: () => false,
    onClosed: () => {
      setMessageMenu(null);
      setActiveEditId(null);
      /* The Forward and Select items wait for the menu entry to leave. */
      const pending = pendingForwardRef.current;
      pendingForwardRef.current = null;
      if (pending) {
        dismissSelectionForWindow();
        if (!forwardBusyRef.current) {
          forwardWindow.open();
          setForwardSource(pending);
        }
        return;
      }
      const pendingSelect = pendingSelectRef.current;
      pendingSelectRef.current = null;
      if (pendingSelect) {
        const enterSelection = () => {
          selectionWindow.open();
          setSelectionMode(true);
          setSelectionTextReady(selectionTextReadyOnEnter("menu"));
          setSelectedIds([pendingSelect.id]);
        };
        if (chatSearchWindow.isOpen()) {
          pendingChatSearchTransitionRef.current = enterSelection;
          closeChatSearch();
        } else enterSelection();
        return;
      }
      if (!pendingBarRef.current) return;
      pendingBarRef.current = false;
      if (chatSearchWindow.isOpen()) {
        pendingChatSearchTransitionRef.current = () => composerBarWindow.open();
        closeChatSearch();
      } else composerBarWindow.open();
    },
  });
  const chatSearchWindow = useHistoryWindow({
    key: "chatSearch",
    stepBack: () => false,
    onClosed: () => {
      chatSearchSessionRef.current += 1;
      chatSearchPendingLoadRef.current = null;
      chatSearchOpenRef.current = false;
      globalSearchTargetRef.current = null;
      chatSearchQueryRef.current = "";
      chatSearchMatchesRef.current = [];
      chatSearchMatchesTermRef.current = "";
      chatSearchNavigatedTermsRef.current.clear();
      chatSearchIndexRef.current = 0;
      setChatSearchOpen(false);
      setChatSearchValue("");
      setChatSearchTerm("");
      setChatSearchMatches([]);
      setChatSearchIndex(0);
      setChatSearchStatus("");
      const pendingTransition = pendingChatSearchTransitionRef.current;
      pendingChatSearchTransitionRef.current = null;
      pendingTransition?.();
    },
  });
  const globalSearchWindow = useHistoryWindow({
    key: "globalSearch",
    stepBack: () => false,
    onClosed: () => {
      globalSearchSessionRef.current += 1;
      globalSearchOpenRef.current = false;
      setGlobalSearchOpen(false);
      setGlobalSearchValue("");
      setGlobalSearchResults([]);
      globalSearchResultsRef.current = [];
      setGlobalSearchStatus("");
      setGlobalSearchCanContinue(false);
    },
  });

  function closeGlobalSearch() {
    if (!globalSearchWindow.isOpen() || globalSearchWindow.isClosing()) return;
    globalSearchSessionRef.current += 1;
    globalSearchWindow.close();
  }

  async function runGlobalSearchQuery(continueSearch = false) {
    const query = globalSearchValue.trim();
    if (Array.from(query).length < 2) {
      setGlobalSearchStatus(t.searchMinimum);
      return;
    }
    const session = ++globalSearchSessionRef.current;
    globalSearchOpenRef.current = true;
    if (!continueSearch) globalSearchResultsRef.current = [];
    setGlobalSearchResults(globalSearchResultsRef.current);
    setGlobalSearchStatus(t.searching);
    const cursor = continueSearch
      ? globalSearchCursorRef.current
      : { value: 0 };
    globalSearchCursorRef.current = cursor;
    const result = await runGlobalSearch({
      query,
      getChats: () => chatStateRef.current.chats,
      loadPage: (peerId) =>
        controllerRef.current?.loadHistoryForSearch(peerId) ??
        Promise.resolve(),
      isCurrent: () =>
        session === globalSearchSessionRef.current &&
        globalSearchOpenRef.current,
      onResults: (results) => {
        globalSearchResultsRef.current = results;
        setGlobalSearchResults(results);
      },
      cursor,
    });
    if (session !== globalSearchSessionRef.current) return;
    setGlobalSearchCanContinue(result.canContinue);
    setGlobalSearchStatus(
      result.failed || result.canContinue
        ? t.globalSearchPartial
        : globalSearchResultsRef.current.length
          ? ""
          : t.searchEmpty,
    );
  }

  function openGlobalSearch() {
    globalSearchWindow.open();
    globalSearchOpenRef.current = true;
    setGlobalSearchOpen(true);
  }

  function changeGlobalSearchValue(value: string) {
    globalSearchSessionRef.current += 1;
    globalSearchResultsRef.current = [];
    setGlobalSearchResults([]);
    setGlobalSearchStatus("");
    setGlobalSearchCanContinue(false);
    setGlobalSearchValue(value);
  }

  function submitGlobalSearch() {
    if (Array.from(globalSearchValue.trim()).length < 2) {
      void runGlobalSearchQuery();
      return;
    }
    if (!globalSearchWindow.isOpen()) openGlobalSearch();
    void runGlobalSearchQuery();
  }

  function openGlobalSearchResult(result: GlobalSearchResult) {
    const term = globalSearchValue.trim();
    globalSearchTargetRef.current = result.message.id;
    chatSearchOpenRef.current = true;
    chatSearchPeerRef.current = result.peerId;
    chatSearchQueryRef.current = term;
    chatSearchNavigatedTermsRef.current.clear();
    globalSearchOpenChatSearchRef.current = activePeer !== result.peerId;
    controllerRef.current?.selectChat(result.peerId);
    if (!globalSearchOpenChatSearchRef.current) chatSearchWindow.open();
    setChatSearchOpen(true);
    setChatSearchValue(term);
    setChatSearchTerm(term);
    setChatSearchMatches([result.match]);
    setChatSearchIndex(0);
    setChatSearchStatus("");
  }

  function closeChatSearch() {
    if (!chatSearchWindow.isOpen() || chatSearchWindow.isClosing()) return;
    chatSearchOpenRef.current = false;
    chatSearchSessionRef.current += 1;
    chatSearchPendingLoadRef.current = null;
    chatSearchWindow.close();
  }

  useEffect(() => {
    newChatViewRef.current = newChatView;
  }, [newChatView]);

  function clearChatHistoryEntry() {
    window.history.replaceState(null, "", window.location.href);
    chatHistoryRef.current = false;
  }

  function dismissSelectionForWindow() {
    if (!selectionWindow.isOpen()) {
      setSelectionMode(false);
      setSelectedIds((current) => (current.length ? [] : current));
      return;
    }
    const state = window.history.state as Record<string, unknown> | null;
    if (state?.selection) {
      const next = { ...state };
      delete next.selection;
      window.history.replaceState(next, "", window.location.href);
    }
    selectionWindow.entryReplacedByChat();
    selectionWindow.close();
  }

  function closeSelection() {
    if (!selectionWindow.isOpen()) {
      setSelectionMode(false);
      setSelectedIds((current) => (current.length ? [] : current));
      return;
    }
    selectionWindow.close();
  }

  function openComposerBar() {
    if (composerBarWindow.isOpen()) return;
    if (chatSearchWindow.isOpen()) {
      pendingChatSearchTransitionRef.current = () => openComposerBar();
      closeChatSearch();
      return;
    }
    if (messageMenuWindow.isClosing() || selectionWindow.isClosing()) {
      pendingBarRef.current = true;
      return;
    }
    composerBarWindow.open();
  }

  function toggleMessageSelection(message: ChatMessage) {
    if (selectionConfirmOpen) return;
    if (!isSelectable(message)) return;
    setSelectedIds((current) => toggleSelected(current, message.id));
  }

  async function copySelection() {
    const copied = await copyText(
      joinSelectedTexts(activeMessages, selectedIds),
    );
    if (copied) closeSelection();
  }

  function beginForwardSelection() {
    if (!selectionActionState.forward) return;
    const selected = new Set(selectedIds);
    const sources = activeMessages
      .filter(
        (message) =>
          selected.has(message.id) &&
          isSelectable(message) &&
          !isCallRecord(message),
      )
      .map((message) => ({
        text: message.text,
        deleted: message.deleted,
        decryptFailed: message.decryptFailed,
        call: message.call,
      }));
    if (sources.length === 0) return;
    pendingForwardRef.current = sources;
    closeSelection();
  }

  /* Picking a target switches the chat before the window entry is popped. */
  function syncChatEntryAfterForward() {
    if (screen !== "home" || !activePeer) return;
    const entry = window.history.state as {
      chat?: unknown;
      forward?: unknown;
    } | null;
    if (!entry?.forward && entry?.chat === activePeer) return;
    if (entry?.forward)
      window.history.replaceState(
        { chat: activePeer },
        "",
        window.location.href,
      );
    else
      window.history.pushState({ chat: activePeer }, "", window.location.href);
    chatHistoryRef.current = true;
  }

  function openContacts(options?: {
    initialView?: ContactsInitialView;
    chatPeerId?: string;
  }) {
    if (
      contactsWindow.isOpen() ||
      newChatWindow.isOpen() ||
      profileWindow.isOpen()
    )
      return;
    dismissSelectionForWindow();
    setContactsOptions(options ?? {});
    contactsWindow.open();
    setContactsOpen(true);
  }

  function openActivePeerContactCard() {
    const peerId = activePeer;
    openContacts({
      initialView: Object.hasOwn(chatState.contacts, peerId)
        ? { view: "card", peerId }
        : { view: "peer", peerId },
      chatPeerId: peerId,
    });
  }

  function closeContacts() {
    contactsWindow.close();
  }

  function openProfile() {
    if (
      contactsWindow.isOpen() ||
      newChatWindow.isOpen() ||
      profileWindow.isOpen()
    )
      return;
    dismissSelectionForWindow();
    profileWindow.open();
    setProfileOpen(true);
  }

  function stepBackProfile(): boolean {
    if (logoutConfirmOpenRef.current) {
      if (logoutSkipRef.current) backToLogoutCheck();
      else cancelLogout();
      return true;
    }
    const view = profileViewRef.current;
    if (view === "root") return false;
    if (view === "contacts") {
      if (contactsStepBackRef.current?.()) return true;
      changeProfileView("root");
      return true;
    }
    changeProfileView("root");
    if (view === "pin") setPinForm(null);
    return true;
  }

  function onBackProfile() {
    if (!stepBackProfile()) profileWindow.close();
  }

  function openNewChat() {
    if (
      contactsWindow.isOpen() ||
      newChatWindow.isOpen() ||
      profileWindow.isOpen()
    )
      return;
    dismissSelectionForWindow();
    newChatWindow.open();
    newChatViewRef.current = "menu";
    setNewChatView("menu");
    setChatError("");
  }

  function closeNewChat() {
    newChatWindow.close();
  }

  function closeNewChatIntoChat(peerId: string) {
    closeNewChatEntryIntoChat({
      history: window.history,
      href: window.location.href,
      peerId,
      newChatWindow,
    });
  }

  function onBackNewChat() {
    if (newChatViewRef.current !== "menu") {
      newChatViewRef.current = "menu";
      setNewChatView("menu");
    } else closeNewChat();
  }

  async function startChatById(id: string, name: string): Promise<string> {
    const controller = controllerRef.current;
    if (!controller) return t.serverUnavailable;
    try {
      await controller.openChat(id);
      const next = controller.getSnapshot();
      if (next.activePeer !== id.trim() || next.error)
        return errorText(next.error || "invalid_id");
      if (name.trim() && next.activePeer !== userId) {
        let saved = false;
        try {
          saved = await controller.saveContactName(
            next.activePeer,
            name.trim(),
          );
        } catch {
          return t.contactSaveFailed;
        }
        if (!saved) return t.contactSaveFailed;
      }
      closeNewChatIntoChat(next.activePeer);
      return "";
    } catch {
      return errorText("server_unavailable");
    }
  }

  async function startChatWithContact(peerId: string): Promise<string> {
    const controller = controllerRef.current;
    if (!controller) return t.serverUnavailable;
    try {
      await controller.openChat(peerId);
      const next = controller.getSnapshot();
      if (next.activePeer === peerId && !next.error) {
        closeNewChatIntoChat(peerId);
        return "";
      }
      return next.error ? errorText(next.error) : t.badPeerKey;
    } catch {
      return errorText("server_unavailable");
    }
  }

  useEffect(() => {
    const timer = window.setInterval(
      () => setPresenceClock(Date.now()),
      60_000,
    );
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const updateCountdown = () =>
      setPinCountdown(
        Math.max(0, Math.ceil((pinNextAttemptAt - Date.now()) / 1000)),
      );
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [pinNextAttemptAt]);
  useEffect(
    () => () => {
      if (pinErrorTimerRef.current !== null)
        window.clearTimeout(pinErrorTimerRef.current);
      if (profileCopyTimerRef.current !== null)
        window.clearTimeout(profileCopyTimerRef.current);
      if (idCopyTimerRef.current !== null)
        window.clearTimeout(idCopyTimerRef.current);
      if (hoverRevealTimerRef.current !== null)
        window.clearTimeout(hoverRevealTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!profileOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !showForgotPinConfirmation) {
        if (profileViewRef.current !== "contacts") onBackProfile();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [profileOpen, showForgotPinConfirmation]);

  useEffect(() => {
    const updateVisibility = () => controllerRef.current?.visibilityChanged();
    document.addEventListener("visibilitychange", updateVisibility);
    return () =>
      document.removeEventListener("visibilitychange", updateVisibility);
  }, []);

  useEffect(() => {
    void getPinState()
      .then(async (pinState) => {
        setPinEnabled(Boolean(pinState));
        setPinNextAttemptAt(pinState?.nextAttemptAt ?? 0);
        if (pinState) {
          setScreen("locked");
          return false;
        }
        return restoreSession();
      })
      .then((saved) => {
        if (saved) {
          setKeys(saved);
          setScreen("home");
        } else if (saved !== false) showAuthScreen("welcome");
      })
      .catch(() => showAuthScreen("welcome"));
  }, []);
  useEffect(() => {
    const channel = createAppLockChannel(() => {
      void getPinState().then((pinState) => {
        const decision = lockDecision({
          screen: screenRef.current,
          pinEnabled: Boolean(pinState),
          callPhase: callPhaseRef.current,
        });
        if (decision === "lock") onLock();
        else if (decision === "defer") deferredLockRef.current = true;
      });
    });
    lockChannelRef.current = channel;
    return () => {
      channel.close();
      lockChannelRef.current = null;
    };
  }, [onLock]);
  useEffect(() => {
    if (!deferredLockRef.current || isCallBusy(callPhase)) return;
    deferredLockRef.current = false;
    void getPinState().then((pinState) => {
      if (
        lockDecision({
          screen: screenRef.current,
          pinEnabled: Boolean(pinState),
          callPhase: "idle",
        }) === "lock"
      )
        onLock();
    });
  }, [callPhase, onLock]);
  const lockLocally = async () => {
    const pinState = await getPinState();
    const decision = lockDecision({
      screen: screenRef.current,
      pinEnabled: Boolean(pinState),
      callPhase: callPhaseRef.current,
    });
    if (decision === "lock") onLock();
    if (decision !== "ignore") lockChannelRef.current?.broadcast();
    if (decision === "defer") deferredLockRef.current = true;
  };
  const lockLocallyRef = useRef(lockLocally);
  lockLocallyRef.current = lockLocally;
  useEffect(() => {
    if (screen !== "home" || !pinEnabled) {
      autoLockRef.current?.stop();
      autoLockRef.current = null;
      return;
    }
    let autoLockStorage: Storage | { getItem(): null; setItem(): void };
    try {
      autoLockStorage = window.localStorage;
    } catch {
      autoLockStorage = { getItem: () => null, setItem: () => {} };
    }
    const autoLock = createAutoLock({
      now: Date.now,
      storage: autoLockStorage,
      events: window,
      setInterval: window.setInterval.bind(window),
      clearInterval: (handle) => window.clearInterval(handle as number),
      isCallBusy: () => isCallBusy(callPhaseRef.current),
      onExpire: () => void lockLocallyRef.current(),
    });
    autoLockRef.current = autoLock;
    autoLock.start();
    return () => {
      autoLock.stop();
      if (autoLockRef.current === autoLock) autoLockRef.current = null;
    };
  }, [screen, pinEnabled]);
  function changeLanguage(next: Language) {
    setLanguage(next);
    saveLanguagePreference(next);
    if (controllerRef.current)
      void refreshPushLanguage(controllerRef.current, next);
  }
  function showAuthScreen(next: "welcome" | "create" | "verify" | "login") {
    setRegistrationError(null);
    setRegistrationWaking(false);
    setScreen(next);
  }

  async function enter(mnemonic: string) {
    if (registrationBusyRef.current) return;
    void clearPushSubscriptionLocal();
    registrationBusyRef.current = true;
    setRegistrationBusy(true);
    setRegistrationError(null);
    setRegistrationWaking(false);
    const wakeTimer = window.setTimeout(() => {
      setRegistrationWaking(true);
    }, 5_000);
    const derived = deriveKeys(normalizeMnemonic(mnemonic));
    try {
      const { session, deviceKeys } = await registerDeviceWithRetry(derived);
      await saveDeviceAccount(deviceKeys, session);
      window.localStorage.removeItem(lastLogoutReasonKey);
      derived.identity.privateKey.fill(0);
      setKeys(deviceKeys);
    } catch (error) {
      setRegistrationError(
        (error as SignInError).kind === "network" ? "network" : "other",
      );
      throw error;
    } finally {
      window.clearTimeout(wakeTimer);
      registrationBusyRef.current = false;
      setRegistrationBusy(false);
      setRegistrationWaking(false);
    }
    setChatState({
      chats: [],
      activePeer: "",
      connectionState: "offline",
      error: "",
      contacts: {},
      contactNotes: {},
      contactsError: false,
      contactsReady: false,
      ownProfile: null,
      ownProfileReady: false,
      peerProfiles: {},
      waking: false,
      presence: {},
    });
    contactsWindow.reset();
    setContactsOpen(false);
    newChatWindow.reset();
    profileWindow.reset();
    setProfileOpen(false);
    setProfileChatOpened(false);
    changeProfileView("root");
    setPinForm(null);
    newChatViewRef.current = null;
    setNewChatView(null);
    forwardWindow.reset();
    forwardClosingRef.current = false;
    forwardBusyRef.current = false;
    pendingForwardRef.current = null;
    setForwardSource(null);
    selectionWindow.reset();
    pendingSelectRef.current = null;
    setSelectionMode(false);
    setSelectedIds([]);
    composerBarWindow.reset();
    pendingBarRef.current = false;
    setPhrase("");
    clearChatHistoryEntry();
    setScreen("home");
    setHasError(false);
  }

  function showPinButtonError(
    error: "incorrect" | "tooShort" | "mismatch" | "verification" | "operation",
  ) {
    if (pinErrorTimerRef.current !== null)
      window.clearTimeout(pinErrorTimerRef.current);
    setPinButtonError(error);
    pinErrorTimerRef.current = window.setTimeout(() => {
      setPinButtonError(null);
      setPinInputIncorrect(false);
    }, 2000);
    if (error === "incorrect") {
      setPinInputIncorrect(true);
      setPin("");
      setOldPin("");
    }
  }
  async function refreshPinCooldown(): Promise<boolean> {
    const state = await getPinState();
    const nextAttemptAt = state?.nextAttemptAt ?? 0;
    setPinNextAttemptAt(nextAttemptAt);
    setPinCountdown(
      Math.max(0, Math.ceil((nextAttemptAt - Date.now()) / 1000)),
    );
    return Date.now() >= nextAttemptAt;
  }
  async function waitForPaint() {
    await new Promise<void>((resolve) =>
      window.requestAnimationFrame(() => window.setTimeout(resolve, 0)),
    );
  }
  function formatPinCountdown(seconds: number): string {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  }
  async function submitPin() {
    if (pinOperation) return;
    if (Array.from(pin).length < 6) {
      showPinButtonError("tooShort");
      return;
    }
    try {
      if (!(await refreshPinCooldown())) return;
    } catch {
      showPinButtonError("operation");
      return;
    }
    setPinButtonError(null);
    setPinOperation("unlock");
    await waitForPaint();
    try {
      const restored = await unlockWithPin(pin);
      setKeys(restored);
      setPin("");
      setScreen("home");
    } catch (error) {
      try {
        await refreshPinCooldown();
      } catch {
        showPinButtonError("operation");
        return;
      }
      if (error instanceof Error && error.message === "PIN_INVALID")
        showPinButtonError("incorrect");
      else if (error instanceof Error && error.message === "PIN_KDF_FAILED")
        showPinButtonError("verification");
      else if (!(
        error instanceof Error && error.message === "PIN_ATTEMPT_DELAY"
      ))
        showPinButtonError("operation");
    } finally {
      setPinOperation(null);
    }
  }
  async function managePin(action: "enable" | "change" | "disable") {
    if (pinOperation) return;
    if (action !== "enable") {
      try {
        if (!(await refreshPinCooldown())) return;
      } catch {
        showPinButtonError("operation");
        return;
      }
    }
    setPinButtonError(null);
    if (action !== "disable") {
      if (Array.from(pin).length < 6) {
        showPinButtonError("tooShort");
        return;
      }
      if (pin.normalize("NFKC") !== pinConfirm.normalize("NFKC")) {
        showPinButtonError("mismatch");
        return;
      }
    }
    if (action === "enable") {
      let queuedCount: number;
      try {
        queuedCount = (await indexedDbOutbox.list(userId)).length;
      } catch {
        showPinButtonError("operation");
        return;
      }
      if (queuedCount && !window.confirm(t.pinQueueConfirm(queuedCount)))
        return;
    }
    setPinOperation(action);
    await waitForPaint();
    try {
      if (!keys) return;
      if (action === "enable") {
        await enablePin(keys, pin);
        setPinEnabled(true);
        setPinNextAttemptAt(0);
      } else if (action === "change") {
        await changePin(keys, oldPin, pin);
      } else {
        await disablePin(oldPin);
        setPinEnabled(false);
      }
      setPin("");
      setPinConfirm("");
      setOldPin("");
      setPinForm(null);
    } catch (error) {
      try {
        await refreshPinCooldown();
      } catch {
        showPinButtonError("operation");
        return;
      }
      if (error instanceof Error && error.message === "PIN_INVALID")
        showPinButtonError("incorrect");
      else if (error instanceof Error && error.message === "PIN_TOO_SHORT")
        showPinButtonError("tooShort");
      else if (error instanceof Error && error.message === "PIN_KDF_FAILED")
        showPinButtonError("verification");
      else showPinButtonError("operation");
    } finally {
      setPinOperation(null);
    }
  }
  function togglePinForm(form: "enable" | "change" | "disable") {
    setPinButtonError(null);
    if (pinForm === form) {
      setPinForm(null);
      return;
    }
    setPin("");
    setPinConfirm("");
    setOldPin("");
    setPinForm(form);
  }
  async function forgotPin() {
    setShowForgotPinConfirmation(true);
  }
  async function finishForgotPin() {
    window.localStorage.setItem(lastLogoutReasonKey, "forgot_pin");
    await clearSession();
    setKeys(null);
    setPinEnabled(false);
    setPin("");
    setShowForgotPinConfirmation(false);
    showAuthScreen("welcome");
  }

  function beginCreate() {
    const words = generateMnemonic(count);
    setPhrase(words);
    setPositions(chooseCheckPositions(count));
    setAnswers(["", "", ""]);
    setHasError(false);
    setDeviceRevokedNotice(false);
    showAuthScreen("verify");
  }

  async function handleLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setHasError(false);
    const clean = normalizeMnemonic(phrase);
    if (!validateMnemonic(clean)) {
      setHasError(true);
      return;
    }
    try {
      await enter(clean);
    } catch {
      /* Registration error is shown separately. */
    }
  }

  async function finishCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const words = phrase.split(" ");
    if (
      !answers.every(
        (answer, i) => normalizeMnemonic(answer) === words[positions[i]],
      )
    ) {
      setHasError(true);
      return;
    }
    try {
      await enter(phrase);
    } catch {
      /* Registration error is shown separately. */
    }
  }

  function openLogoutCheck() {
    setLogoutPhrase("");
    setLogoutError(false);
    setShowLogoutSkipWarning(false);
    setShowLogoutConfirmation(true);
    logoutSkipRef.current = false;
    logoutConfirmOpenRef.current = true;
  }

  function cancelLogout() {
    setLogoutPhrase("");
    setLogoutError(false);
    setShowLogoutSkipWarning(false);
    setShowLogoutConfirmation(false);
    logoutSkipRef.current = false;
    logoutConfirmOpenRef.current = false;
  }

  function backToLogoutCheck() {
    setLogoutPhrase("");
    setLogoutError(false);
    setShowLogoutSkipWarning(false);
    logoutSkipRef.current = false;
  }

  function verifyAndLogout() {
    if (!phraseMatchesAccount(logoutPhrase, userId)) {
      setLogoutError(true);
      return;
    }
    void confirmLogout();
  }

  async function confirmLogout() {
    window.localStorage.removeItem(lastLogoutReasonKey);
    await clearPushSubscriptionLocal();
    await controllerRef.current?.logout();
    controllerRef.current = null;
    await clearSession();
    clearChatHistoryEntry();
    setKeys(null);
    setChatState({
      chats: [],
      activePeer: "",
      connectionState: "offline",
      error: "",
      contacts: {},
      contactNotes: {},
      contactsError: false,
      contactsReady: false,
      ownProfile: null,
      ownProfileReady: false,
      peerProfiles: {},
      waking: false,
      presence: {},
    });
    contactsWindow.reset();
    setContactsOpen(false);
    newChatWindow.reset();
    profileWindow.reset();
    setProfileOpen(false);
    setProfileChatOpened(false);
    changeProfileView("root");
    setPinForm(null);
    newChatViewRef.current = null;
    setNewChatView(null);
    forwardWindow.reset();
    forwardClosingRef.current = false;
    forwardBusyRef.current = false;
    pendingForwardRef.current = null;
    setForwardSource(null);
    selectionWindow.reset();
    pendingSelectRef.current = null;
    setSelectionMode(false);
    setSelectedIds([]);
    composerBarWindow.reset();
    pendingBarRef.current = false;
    setPhrase("");
    setLogoutPhrase("");
    setLogoutError(false);
    setShowLogoutSkipWarning(false);
    setShowLogoutConfirmation(false);
    logoutSkipRef.current = false;
    logoutConfirmOpenRef.current = false;
    showAuthScreen("welcome");
  }

  const userId = keys ? accountUserId(keys) : "";
  const pinErrorText = pinButtonError
    ? pinButtonError === "incorrect"
      ? t.pinIncorrect
      : pinButtonError === "tooShort"
        ? t.pinTooShort
        : pinButtonError === "mismatch"
          ? t.pinMismatch
          : pinButtonError === "verification"
            ? t.pinCheckFailed
            : t.pinOperationFailed
    : "";
  function pinActionText(
    label: string,
    operation: "enable" | "change" | "disable" | "unlock",
  ) {
    if (pinOperation === operation) {
      return operation === "enable"
        ? t.pinInstalling
        : operation === "change"
          ? t.pinChanging
          : operation === "disable"
            ? t.pinDisabling
            : t.pinUnlocking;
    }
    if (operation !== "enable" && pinCountdown > 0)
      return t.pinCountdown(formatPinCountdown(pinCountdown));
    return pinButtonError ? pinErrorText : label;
  }
  const pinActionDisabled = (operation: "enable" | "change" | "disable") =>
    Boolean(pinOperation || (operation !== "enable" && pinCountdown > 0));
  const chats = withSavedChat(chatState.chats, userId);
  const chatListPeerIds = chats.map((chat) => chat.peerId).join(",");
  const activePeer = chatState.activePeer;
  useEffect(() => {
    newChatFabAnchorRef.current = 0;
    setNewChatFabHidden(false);
  }, [activePeer]);
  const socketState = chatState.connectionState;
  const isSavedChat = activePeer !== "" && activePeer === userId;
  const recordCallAvailable = canStartCall({
    isSavedChat,
    connectionState: socketState,
    phase: callPhase,
  });
  const chatTitle = (peerId: string) =>
    peerId === userId
      ? null
      : peerDisplay(peerId, chatState.contacts, chatState.peerProfiles);
  const forwardTargets = chats.map((chat) => ({
    peerId: chat.peerId,
    label:
      chat.peerId === userId
        ? t.savedMessages
        : (chatTitle(chat.peerId)?.label ?? chat.peerId),
  }));
  const activeChat = chats.find((chat) => chat.peerId === activePeer);
  const activeMessages = activeChat?.messages ?? [];
  const displayMessages = collapseDeletedMessages(activeMessages);
  const chatSearchResultState =
    chatSearchStatus === t.searchEmpty
      ? "empty"
      : chatSearchStatus === t.searchLoadFailed
        ? "failed"
        : chatSearchMatches.length
          ? "found"
          : "pending";
  const showChatSearchContinue = shouldShowSearchContinue({
    hasMore: activeChat?.hasMore === true,
    loading: chatSearchLoadingRef.current || chatSearchStatus === t.searching,
    cleared: isClearedChat(activeChat),
    validQuery:
      Array.from(chatSearchTerm.trim()).length >= 2 &&
      chatSearchStatus !== t.searchMinimum,
    result: chatSearchResultState,
  });
  function scrollToChatSearchMatch(index: number, matches = chatSearchMatches) {
    const match = matches[index];
    if (!match) return;
    const normalizedQuery = normalizeSearchText(
      chatSearchQueryRef.current.trim(),
    );
    if (normalizedQuery)
      chatSearchNavigatedTermsRef.current.add(normalizedQuery);
    chatSearchIndexRef.current = index;
    setChatSearchIndex(index);
    requestAnimationFrame(() => {
      const marks = messageListRef.current?.querySelectorAll<HTMLElement>(
        '[data-testid="search-match"]',
      );
      const target = Array.from(marks ?? []).find(
        (mark) =>
          mark.dataset.messageId === match.messageId &&
          mark.dataset.matchStart === String(match.start),
      );
      if (target) {
        target.scrollIntoView({ block: "center" });
        const list = messageListRef.current;
        if (list) {
          distanceFromBottomRef.current =
            list.scrollHeight - list.scrollTop - list.clientHeight;
          wasNearBottomRef.current = distanceFromBottomRef.current <= 80;
        }
      }
    });
  }
  function applyChatSearchMatches(
    query: string,
    matches: SearchMatch[],
    goToFirst: boolean,
  ) {
    const normalizedQuery = normalizeSearchText(query.trim());
    const previous =
      chatSearchMatchesTermRef.current === normalizedQuery
        ? chatSearchMatchesRef.current
        : [];
    const current = previous[chatSearchIndexRef.current];
    const preservedIndex = current
      ? matches.findIndex(
          (match) =>
            match.messageId === current.messageId &&
            match.start === current.start,
        )
      : -1;
    const nextIndex = goToFirst ? 0 : preservedIndex >= 0 ? preservedIndex : 0;
    chatSearchMatchesRef.current = matches;
    chatSearchMatchesTermRef.current = normalizedQuery;
    chatSearchIndexRef.current = nextIndex;
    setChatSearchMatches(matches);
    setChatSearchIndex(nextIndex);
    if (goToFirst && matches.length) scrollToChatSearchMatch(0, matches);
  }
  async function preserveMessageListPosition(load: () => Promise<void>) {
    const list = messageListRef.current;
    if (!list) return;
    const oldHeight = list.scrollHeight;
    const oldTop = list.scrollTop;
    const anchor = Array.from(
      list.querySelectorAll<HTMLElement>(".message-row"),
    ).find(
      (row) =>
        row.getBoundingClientRect().bottom > list.getBoundingClientRect().top,
    );
    const oldAnchorTop = anchor?.getBoundingClientRect().top;
    preserveScrollRef.current = true;
    try {
      await load();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const updated = messageListRef.current;
      if (updated) {
        const anchorDelta =
          anchor?.isConnected && oldAnchorTop !== undefined
            ? anchor.getBoundingClientRect().top - oldAnchorTop
            : updated.scrollHeight - oldHeight;
        const nextTop = oldTop + anchorDelta;
        if (updated.scrollTop !== nextTop)
          floatingDayProgrammaticScrollRef.current = {
            top: nextTop,
            expiresAt: Date.now() + 100,
          };
        updated.scrollTop = nextTop;
        distanceFromBottomRef.current =
          updated.scrollHeight - updated.scrollTop - updated.clientHeight;
      }
    } finally {
      preserveScrollRef.current = false;
      wasNearBottomRef.current = false;
    }
  }
  async function loadOlderForSearch(
    mode: "automatic" | "continue" = "automatic",
  ) {
    if (!chatSearchOpenRef.current || !chatSearchQueryRef.current) return;
    const peerId = activePeer;
    const session = chatSearchSessionRef.current;
    if (!peerId || isClearedChat(activeChat)) return;
    if (chatSearchLoadingRef.current) {
      if (session !== chatSearchLoadingSessionRef.current)
        chatSearchPendingLoadRef.current = { session, peerId, mode };
      return;
    }
    chatSearchLoadingRef.current = true;
    chatSearchLoadingSessionRef.current = session;
    setChatSearchStatus(t.searching);
    try {
      const result = await runChatSearchLoad({
        getChat: () => {
          const chat = chatStateRef.current.chats.find(
            (item) => item.peerId === peerId,
          );
          return chat
            ? {
                messages: chat.messages,
                hasMore: chat.hasMore,
                cleared: isClearedChat(chat),
                historyLoadFailed: chat.historyLoadFailed,
              }
            : undefined;
        },
        loadPage: () =>
          preserveMessageListPosition(async () => {
            await controllerRef.current?.loadHistory(peerId);
          }),
        isCurrent: () =>
          chatSearchOpenRef.current &&
          session === chatSearchSessionRef.current &&
          peerId === chatSearchPeerRef.current &&
          peerId === chatStateRef.current.activePeer,
        getQuery: () => chatSearchQueryRef.current,
        hasNavigatedToFirst: (query) =>
          chatSearchNavigatedTermsRef.current.has(
            normalizeSearchText(query.trim()),
          ),
        applyMatches: (query, matches, goToFirst) =>
          applyChatSearchMatches(query, matches, goToFirst),
        mode,
      });
      if (
        session !== chatSearchSessionRef.current ||
        !chatSearchOpenRef.current
      )
        return;
      const hasMatches =
        chatSearchMatchesTermRef.current ===
          normalizeSearchText(chatSearchQueryRef.current.trim()) &&
        chatSearchMatchesRef.current.length > 0;
      setChatSearchStatus(
        result.failed ? t.searchLoadFailed : hasMatches ? "" : t.searchEmpty,
      );
    } finally {
      chatSearchLoadingRef.current = false;
      const pending = chatSearchPendingLoadRef.current;
      chatSearchPendingLoadRef.current = null;
      if (
        pending &&
        pending.session === chatSearchSessionRef.current &&
        pending.peerId === chatStateRef.current.activePeer &&
        chatSearchOpenRef.current
      )
        void chatSearchLoadOlderRef.current(pending.mode);
    }
  }
  chatSearchLoadOlderRef.current = loadOlderForSearch;
  function runChatSearch() {
    if (!chatSearchOpenRef.current) return;
    const term = chatSearchValue.trim();
    if (Array.from(term).length < 2) {
      setChatSearchStatus(t.searchMinimum);
      return;
    }
    const repeated =
      normalizeSearchText(term) ===
      normalizeSearchText(chatSearchQueryRef.current);
    if (!repeated) {
      const matches = findChatMatches(activeMessages, term);
      chatSearchNavigatedTermsRef.current.clear();
      chatSearchQueryRef.current = term;
      applyChatSearchMatches(term, matches, false);
      setChatSearchTerm(term);
      setChatSearchStatus(
        chatSearchLoadingRef.current
          ? t.searching
          : matches.length
            ? ""
            : t.searchEmpty,
      );
      if (matches.length) scrollToChatSearchMatch(0, matches);
    } else if (chatSearchMatchesRef.current.length) {
      repeatSearchEnter(
        chatSearchIndexRef.current,
        chatSearchMatchesRef.current.length,
        (index) => scrollToChatSearchMatch(index),
      );
    }
    void loadOlderForSearch("automatic");
  }
  chatSearchEnterRef.current = runChatSearch;
  useEffect(() => {
    if (!chatSearchTerm || !chatSearchOpen) return;
    const next = findChatMatches(activeMessages, chatSearchTerm);
    applyChatSearchMatches(chatSearchTerm, next, false);
    if (next.length && chatSearchStatus === t.searchEmpty)
      setChatSearchStatus("");
    const target = globalSearchTargetRef.current;
    const targetIndex = target
      ? next.findIndex((match) => match.messageId === target)
      : -1;
    if (targetIndex >= 0) {
      globalSearchTargetRef.current = null;
      scrollToChatSearchMatch(targetIndex, next);
    }
  }, [activeMessages, chatSearchTerm, chatSearchOpen, chatSearchStatus, t]);
  useEffect(() => {
    if (chatSearchPeerRef.current === activePeer) return;
    chatSearchPeerRef.current = activePeer;
    if (chatSearchWindow.isOpen()) closeChatSearch();
  }, [activePeer]);
  const selectionActionState = selectionActions(activeMessages, selectedIds, {
    userId,
    peerId: activePeer,
    editState: Boolean(editState),
  });
  const selectionOverForwardLimit =
    activeMessages.filter(
      (message) =>
        selectedIds.includes(message.id) &&
        isSelectable(message) &&
        !isCallRecord(message),
    ).length > FORWARD_MAX_MESSAGES;
  const selectionOverHideLimit =
    selectedIds.length > HIDE_MAX_MESSAGES &&
    canHideSelection(activeMessages, selectedIds, {
      userId,
      peerId: activePeer,
    });
  const singleSelectedMessage =
    selectedIds.length === 1
      ? (activeMessages.find((message) => message.id === selectedIds[0]) ??
        null)
      : null;
  function runSelectionAction(action: (message: ChatMessage) => void) {
    if (!singleSelectedMessage) return;
    const message = singleSelectedMessage;
    closeSelection();
    action(message);
  }
  startSelectionFromLongPressRef.current = (messageId) => {
    if (selectionWindow.isOpen() || editState || isClearedChat(activeChat))
      return;
    const message = activeMessages.find((item) => item.id === messageId);
    if (!message || !isSelectable(message)) return;
    const enterSelection = () => {
      selectionWindow.open();
      setSelectionMode(true);
      setSelectionTextReady(selectionTextReadyOnEnter("long-press"));
      setSelectedIds([messageId]);
    };
    if (chatSearchWindow.isOpen()) {
      pendingChatSearchTransitionRef.current = enterSelection;
      closeChatSearch();
    } else enterSelection();
  };
  const confirmationIsSavedChat = chatConfirmation?.peerId === userId;
  function clearHoverReveal() {
    if (hoverRevealTimerRef.current !== null) {
      window.clearTimeout(hoverRevealTimerRef.current);
      hoverRevealTimerRef.current = null;
    }
    setHoverRevealPeerId("");
  }
  function longPressHandlersFor(peerId: string): LongPressHandlers {
    let handlers = longPressHandlersRef.current.get(peerId);
    if (!handlers) {
      handlers = createLongPressHandlers(() => {
        clearHoverReveal();
        setRevealedPeerId(peerId);
      });
      longPressHandlersRef.current.set(peerId, handlers);
    }
    return handlers;
  }
  function messageLongPressHandlersFor(messageId: string): LongPressHandlers {
    let handlers = messageLongPressHandlersRef.current.get(messageId);
    if (!handlers) {
      handlers = createLongPressHandlers(() =>
        startSelectionFromLongPressRef.current(messageId),
      );
      messageLongPressHandlersRef.current.set(messageId, handlers);
    }
    return handlers;
  }
  useEffect(() => {
    const peerIds = new Set(chats.map((chat) => chat.peerId));
    for (const [peerId, handlers] of longPressHandlersRef.current) {
      if (peerIds.has(peerId)) continue;
      handlers.dispose();
      longPressHandlersRef.current.delete(peerId);
      chatPointerTypesRef.current.delete(peerId);
    }
  }, [chatState.chats, userId]);
  useEffect(
    () => () => {
      for (const handlers of longPressHandlersRef.current.values())
        handlers.dispose();
      for (const handlers of messageLongPressHandlersRef.current.values())
        handlers.dispose();
    },
    [],
  );
  useEffect(() => {
    const messageIds = new Set(activeMessages.map((message) => message.id));
    for (const [messageId, handlers] of messageLongPressHandlersRef.current) {
      if (messageIds.has(messageId)) continue;
      handlers.dispose();
      messageLongPressHandlersRef.current.delete(messageId);
      messagePointerTypesRef.current.delete(messageId);
    }
  }, [activeMessages]);
  useEffect(() => {
    if (!revealedPeerId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      const row =
        target instanceof Element
          ? target.closest<HTMLElement>(".chat-row")
          : null;
      if (row?.dataset.peerId !== revealedPeerId) setRevealedPeerId("");
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [revealedPeerId]);
  useEffect(() => {
    if (screen !== "home") return;
    const onPopState = (event: PopStateEvent) => {
      if (forwardWindow.handlePopState(event)) return;
      if (selectionWindow.handlePopState(event)) return;
      if (messageMenuWindow.handlePopState(event)) return;
      if (
        (!chatStateRef.current.activePeer || globalSearchWindow.isClosing()) &&
        globalSearchWindow.handlePopState(event)
      )
        return;
      if (chatSearchWindow.handlePopState(event)) return;
      if (newChatWindow.handlePopState(event)) return;
      if (contactsWindow.handlePopState(event)) return;
      if (profileWindow.handlePopState(event)) return;
      if (composerBarWindow.handlePopState(event)) return;
      const peerId = (event.state as { chat?: unknown } | null)?.chat;
      chatHistoryRef.current = false;
      if (typeof peerId === "string" && /^[0-9a-f]{64}$/u.test(peerId))
        void controllerRef.current?.openChat(peerId);
      else controllerRef.current?.closeActiveChat();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [screen]);
  useEffect(() => {
    if (!chatSearchOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (forwardWindow.isOpen()) forwardWindow.close();
      else if (messageMenuWindow.isOpen()) messageMenuWindow.close();
      else closeChatSearch();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [chatSearchOpen]);
  useEffect(() => {
    if (screen !== "home") {
      if (chatSearchWindow.isOpen()) closeChatSearch();
      if (globalSearchWindow.isOpen()) {
        globalSearchSessionRef.current += 1;
        globalSearchWindow.reset();
        globalSearchOpenRef.current = false;
        globalSearchResultsRef.current = [];
        setGlobalSearchOpen(false);
        setGlobalSearchValue("");
        setGlobalSearchResults([]);
        setGlobalSearchStatus("");
        setGlobalSearchCanContinue(false);
      }
    }
  }, [screen]);
  useEffect(() => {
    const state = window.history.state as {
      contacts?: unknown;
      profile?: unknown;
      newChat?: unknown;
      forward?: unknown;
      selection?: unknown;
      composerBar?: unknown;
      chat?: unknown;
    } | null;
    const forwardEntry =
      forwardWindow.isOpen() &&
      Boolean(state?.forward) &&
      !forwardClosingRef.current;
    const selectionEntry =
      selectionWindow.isOpen() && Boolean(state?.selection);
    const composerBarEntry =
      composerBarWindow.isOpen() &&
      Boolean(state?.composerBar) &&
      !composerBarWindow.isClosing();
    if (
      activePeer &&
      ((contactsWindow.isOpen() && state?.contacts) ||
        (newChatWindow.isOpen() && state?.newChat) ||
        forwardEntry ||
        selectionEntry ||
        composerBarEntry ||
        (profileWindow.isOpen() &&
          state?.profile &&
          profileViewRef.current === "contacts" &&
          profileChatOpened))
    ) {
      window.history.replaceState(
        { chat: activePeer },
        "",
        window.location.href,
      );
      if (contactsWindow.isOpen()) contactsWindow.entryReplacedByChat();
      if (newChatWindow.isOpen()) newChatWindow.entryReplacedByChat();
      if (forwardEntry) {
        forwardWindow.entryReplacedByChat();
        forwardWindow.close();
      }
      if (selectionEntry) {
        selectionWindow.entryReplacedByChat();
        selectionWindow.close();
      }
      if (composerBarEntry) {
        composerBarWindow.entryReplacedByChat();
        composerBarWindow.close();
        pendingBarRef.current = false;
      }
      if (profileWindow.isOpen()) {
        profileWindow.entryReplacedByChat();
        profileWindow.close();
        setProfileChatOpened(false);
      }
      chatHistoryRef.current = true;
      return;
    }
    if (
      profileWindow.isOpen() &&
      profileViewRef.current === "contacts" &&
      !profileChatOpened
    )
      return;
    if (screen !== "home" || !activePeer) return;
    const currentState = window.history.state as { chat?: unknown } | null;
    if (currentState?.chat === activePeer) {
      chatHistoryRef.current = true;
      return;
    }
    window.history.pushState({ chat: activePeer }, "", window.location.href);
    chatHistoryRef.current = true;
  }, [activePeer, profileChatOpened, screen]);
  useEffect(() => {
    if (!globalSearchOpenChatSearchRef.current || !activePeer) return;
    globalSearchOpenChatSearchRef.current = false;
    chatSearchWindow.open();
  }, [activePeer]);
  useEffect(() => {
    if (!activePeer) {
      setChatMenuOpen(false);
      setChatConfirmation((confirmation) =>
        confirmation?.origin === "menu" ? null : confirmation,
      );
    }
  }, [activePeer]);
  useEffect(() => {
    idCopyRequestRef.current += 1;
    idCopyPendingRef.current = false;
    if (idCopyTimerRef.current !== null) {
      window.clearTimeout(idCopyTimerRef.current);
      idCopyTimerRef.current = null;
    }
    setIdCopyStatus("");
    setIdCopyPeer("");
  }, [activePeer]);
  useEffect(() => {
    if (
      chatConfirmation &&
      !chats.some((chat) => chat.peerId === chatConfirmation.peerId)
    )
      setChatConfirmation(null);
    if (revealedPeerId && !chats.some((chat) => chat.peerId === revealedPeerId))
      setRevealedPeerId("");
  }, [chatConfirmation, chatState.chats, revealedPeerId, userId]);
  useEffect(() => {
    if (hoverRevealTimerRef.current !== null) {
      window.clearTimeout(hoverRevealTimerRef.current);
      hoverRevealTimerRef.current = null;
    }
    setHoverRevealPeerId("");
  }, [chatListPeerIds]);
  useEffect(() => {
    setRevealedPeerId("");
  }, [activePeer]);
  useEffect(() => {
    if (!selectionMode) return;
    const pruned = pruneSelection(selectedIds, activeMessages);
    if (pruned.length !== selectedIds.length) setSelectedIds(pruned);
  }, [activeMessages, selectedIds, selectionMode]);
  useEffect(() => {
    if (selectedIds.length > 0) return;
    if (!selectionMode && !selectionWindow.isOpen()) return;
    closeSelection();
  }, [selectedIds, selectionMode]);
  useEffect(() => {
    if (!selectionMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      closeSelection();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () =>
      window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [selectionMode]);
  useEffect(() => {
    if (!selectionMode) {
      setSelectionTextReady(false);
      return;
    }
    if (!selectionTextLocked(selectionMode, selectionTextReady)) return;
    let active = true;
    const onSelectionChange = () => {
      window.getSelection()?.removeAllRanges();
    };
    const timer = window.setTimeout(
      markReady,
      SELECTION_TEXT_READY_FALLBACK_MS,
    );
    function cleanup() {
      window.removeEventListener("pointerup", markReady, true);
      window.removeEventListener("pointercancel", markReady, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.clearTimeout(timer);
    }
    function markReady() {
      if (!active) return;
      active = false;
      cleanup();
      setSelectionTextReady(true);
    }
    window.addEventListener("pointerup", markReady, true);
    window.addEventListener("pointercancel", markReady, true);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      active = false;
      cleanup();
    };
  }, [selectionMode, selectionTextReady]);
  useEffect(() => {
    if (!editState || !selectionWindow.isOpen()) return;
    closeSelection();
  }, [editState]);
  useEffect(() => {
    if (!selectionMode || !isClearedChat(activeChat)) return;
    closeSelection();
  }, [activeChat, selectionMode]);
  useEffect(() => {
    /* Leaving the selection mode takes its confirmation with it. */
    if (selectionMode || !selectionConfirmOpen) return;
    cancelDeleteMessage();
  }, [selectionConfirmOpen, selectionMode]);
  useEffect(() => {
    // The edit target belongs to one chat, so leaving the chat ends the mode.
    if (!editState || editState.peerId === activePeer) return;
    setDraft(draftAfterEdit(editState));
    setEditState(null);
  }, [activePeer, editState]);
  useEffect(() => {
    setReplyDraft(null);
  }, [activePeer]);
  useEffect(() => {
    if (replyDraft || editState || messageDeleteConfirm) return;
    if (!composerBarWindow.isOpen() || composerBarWindow.isClosing()) return;
    composerBarWindow.close();
  }, [replyDraft, editState, messageDeleteConfirm]);
  useEffect(() => {
    if (!replyDraft) return;
    const source = activeMessages.find(
      (message) => message.replayId === replyDraft.messageKey,
    );
    if (source?.deleted) setReplyDraft(null);
  }, [activeMessages, replyDraft]);
  useEffect(() => {
    if (!replyDraft || editState) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setReplyDraft(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editState, replyDraft]);
  useEffect(() => {
    return () => {
      if (messageHighlightTimerRef.current !== null) {
        window.clearTimeout(messageHighlightTimerRef.current);
        messageHighlightTimerRef.current = null;
      }
      highlightedMessageRef.current?.classList.remove("message-highlight");
      highlightedMessageRef.current = null;
    };
  }, [activePeer]);
  useEffect(() => {
    /* Another device or a frame erased the row that is being edited here. */
    if (!editState || editState.peerId !== activePeer) return;
    const target = activeChat?.messages.find(
      (message) =>
        message.replayId === editState.targetId && message.direction === "out",
    );
    if (!target?.deleted) return;
    setDraft(draftAfterEdit(editState));
    setEditState(null);
  }, [activeChat, activePeer, editState]);
  useEffect(() => {
    /* The rows waiting for the confirmation vanished on another device. */
    if (!deleteConfirm) return;
    if (deleteConfirm.kind === "message") {
      const target = activeChat?.messages.find(
        (message) => message.id === deleteConfirm.id,
      );
      if (target && !target.deleted) return;
      cancelDeleteMessage();
      return;
    }
    if (deleteConfirm.peerId !== activePeer) {
      cancelDeleteMessage();
      return;
    }
    if (deleteConfirm.kind === "messages") {
      /* The many-delete run trims the remaining rows itself. */
      if (deleteBusy) return;
      const remaining = deleteConfirm.ids.filter((id) => {
        const message = activeChat?.messages.find((item) => item.id === id);
        return message !== undefined && canDeleteMessage(message);
      });
      if (remaining.length === 0) cancelDeleteMessage();
      else if (remaining.length !== deleteConfirm.ids.length)
        setDeleteConfirm({ ...deleteConfirm, ids: remaining });
      return;
    }
    const remaining = deleteConfirm.ids.filter((id) =>
      activeChat?.messages.some(
        (message) =>
          message.id === id && message.direction === "in" && !message.deleted,
      ),
    );
    if (remaining.length === 0) cancelDeleteMessage();
    else if (remaining.length !== deleteConfirm.ids.length)
      setDeleteConfirm({ ...deleteConfirm, ids: remaining });
  }, [activeChat, activePeer, deleteConfirm, deleteBusy]);
  useEffect(() => {
    setActiveEditId(null);
    cancelDeleteMessage();
    setComposerError("");
  }, [activePeer]);
  useLayoutEffect(() => {
    const list = messageListRef.current;
    if (!list) return;
    if (previousPeerRef.current !== activePeer) {
      previousPeerRef.current = activePeer;
      chatSearchSeenMessageIdsRef.current = new Set(
        activeMessages.map((message) => message.id),
      );
      const nextTop = list.scrollHeight;
      if (list.scrollTop !== nextTop)
        floatingDayProgrammaticScrollRef.current = {
          top: nextTop,
          expiresAt: Date.now() + 100,
        };
      list.scrollTop = nextTop;
      wasNearBottomRef.current = true;
      distanceFromBottomRef.current =
        list.scrollHeight - list.scrollTop - list.clientHeight;
      return;
    }
    if (chatSearchOpenRef.current) {
      const addedMessages = activeMessages.filter(
        (message) => !chatSearchSeenMessageIdsRef.current.has(message.id),
      );
      chatSearchSeenMessageIdsRef.current = new Set(
        activeMessages.map((message) => message.id),
      );
      if (
        !preserveScrollRef.current &&
        addedMessages.some((message) => message.direction === "out")
      ) {
        const nextTop = list.scrollHeight;
        list.scrollTop = nextTop;
        wasNearBottomRef.current = true;
        distanceFromBottomRef.current =
          list.scrollHeight - list.scrollTop - list.clientHeight;
      }
      return;
    }
    chatSearchSeenMessageIdsRef.current = new Set(
      activeMessages.map((message) => message.id),
    );
    if (preserveScrollRef.current) return;
    if (wasNearBottomRef.current) {
      const nextTop = list.scrollHeight;
      if (list.scrollTop !== nextTop)
        floatingDayProgrammaticScrollRef.current = {
          top: nextTop,
          expiresAt: Date.now() + 100,
        };
      list.scrollTop = nextTop;
      distanceFromBottomRef.current =
        list.scrollHeight - list.scrollTop - list.clientHeight;
    }
  }, [activePeer, activeMessages]);
  useEffect(() => {
    const list = messageListRef.current;
    if (!list) return;

    let animationFrame: number | null = null;
    let previousScrollTop = list.scrollTop;
    let shouldUpdateFloatingDate = false;
    const clearCoveredSeparators = () => {
      list
        .querySelectorAll<HTMLElement>(
          '[data-testid="day-separator"][data-covered="true"]',
        )
        .forEach((separator) => separator.removeAttribute("data-covered"));
    };
    const hideTimer = createFloatingDayHideTimer(() => {
      setFloatingDayVisible(false);
      setFloatingDayOffset(0);
      clearCoveredSeparators();
    });
    const hideFloatingDate = () => {
      hideTimer.cancel();
      setFloatingDayVisible(false);
      setFloatingDayOffset(0);
      clearCoveredSeparators();
    };
    hideFloatingDate();
    setFloatingDayVisible(false);

    const updateFloatingDate = () => {
      animationFrame = null;
      if (list.scrollHeight <= list.clientHeight) {
        hideFloatingDate();
        return;
      }

      const separators = Array.from(
        list.querySelectorAll<HTMLElement>('[data-testid="day-separator"]'),
      );
      const floatingLabel = list.querySelector<HTMLElement>(
        ".floating-day-label",
      );
      const floatingText = list.querySelector<HTMLElement>(
        ".floating-day-label > span",
      );
      if (!floatingLabel || !floatingText) {
        hideFloatingDate();
        return;
      }
      const floatTop = floatingLabel.getBoundingClientRect().top;
      const floatHeight = floatingText.getBoundingClientRect().height;
      const result = computeFloatingDay(
        separators.map((separator) => ({
          top: separator.getBoundingClientRect().top,
          label: separator.textContent?.trim() ?? "",
        })),
        floatTop,
        floatHeight,
      );
      if (!result) {
        hideFloatingDate();
        return;
      }

      separators.forEach((separator, index) => {
        if (index === result.index) {
          separator.setAttribute("data-covered", "true");
        } else {
          separator.removeAttribute("data-covered");
        }
      });
      setFloatingDayLabel(result.label);
      setFloatingDayOffset(result.offset);
      setFloatingDayVisible(true);
      hideTimer.schedule();
    };
    const handleScroll = () => {
      const currentScrollTop = list.scrollTop;
      const previousTop = previousScrollTop;
      previousScrollTop = currentScrollTop;
      if (observedClientHeightRef.current === list.clientHeight) {
        distanceFromBottomRef.current =
          list.scrollHeight - list.scrollTop - list.clientHeight;
        wasNearBottomRef.current = distanceFromBottomRef.current <= 80;
      }
      const programmaticScroll = floatingDayProgrammaticScrollRef.current;
      if (
        programmaticScroll &&
        Date.now() < programmaticScroll.expiresAt &&
        currentScrollTop === programmaticScroll.top
      ) {
        floatingDayProgrammaticScrollRef.current = null;
        shouldUpdateFloatingDate = false;
        hideFloatingDate();
      } else if (shouldShowFloatingDay(previousTop, currentScrollTop)) {
        shouldUpdateFloatingDate = true;
      } else if (currentScrollTop > previousTop) {
        shouldUpdateFloatingDate = false;
        hideFloatingDate();
      }
      if (animationFrame !== null) return;
      animationFrame = requestAnimationFrame(() => {
        animationFrame = null;
        if (!shouldUpdateFloatingDate) return;
        shouldUpdateFloatingDate = false;
        updateFloatingDate();
      });
    };

    list.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      list.removeEventListener("scroll", handleScroll);
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      hideTimer.dispose();
      clearCoveredSeparators();
    };
  }, [activeMessages, activePeer, language]);
  useEffect(() => {
    const list = messageListRef.current;
    if (!list) return;

    observedClientHeightRef.current = list.clientHeight;
    let animationFrame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(() => {
        animationFrame = null;
        observedClientHeightRef.current = list.clientHeight;
        if (chatSearchOpenRef.current) return;
        if (distanceFromBottomRef.current > 80) return;
        const nextTop = computeStickScrollTop({
          distanceFromBottom: distanceFromBottomRef.current,
          scrollHeight: list.scrollHeight,
          clientHeight: list.clientHeight,
        });
        if (list.scrollTop !== nextTop) {
          floatingDayProgrammaticScrollRef.current = {
            top: nextTop,
            expiresAt: Date.now() + 100,
          };
          list.scrollTop = nextTop;
        }
        distanceFromBottomRef.current =
          list.scrollHeight - list.scrollTop - list.clientHeight;
      });
    });

    observer.observe(list);
    return () => {
      observer.disconnect();
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
    };
  }, [activePeer]);
  const errorText = (code: string) =>
    code === "invalid_id"
      ? t.invalidId
      : code === "user_not_found"
        ? t.userNotFound
        : code === "server_unavailable"
          ? t.serverUnavailable
          : code === "invalid_text"
            ? t.invalidText
            : code === "send_failed"
              ? t.sendFailed
              : code === "edit_limit"
                ? t.editLimit
                : code === "not_editable"
                  ? t.editNotEditable
                  : code === "edit_pending"
                    ? t.editPending
                    : code === "unknown_message"
                      ? t.editUnknownMessage
                      : code === "message_deleted"
                        ? t.editMessageDeleted
                        : code === "not_deletable"
                          ? t.deleteNotDeletable
                          : code === "delete_pending"
                            ? t.deletePending
                            : t.badPeerKey;
  async function copyPeerId() {
    if (idCopyPendingRef.current) return;
    const peerId = activePeer;
    idCopyPendingRef.current = true;
    const request = ++idCopyRequestRef.current;
    if (idCopyTimerRef.current !== null) {
      window.clearTimeout(idCopyTimerRef.current);
      idCopyTimerRef.current = null;
    }
    setIdCopyStatus("");
    setIdCopyPeer(peerId);
    const success = await copyText(peerId);
    if (request !== idCopyRequestRef.current) return;
    idCopyPendingRef.current = false;
    setIdCopyStatus(success ? "copied" : "failed");
    if (!success) {
      setChatMenuOpen(false);
      return;
    }
    idCopyTimerRef.current = window.setTimeout(() => {
      if (request === idCopyRequestRef.current) {
        setIdCopyStatus("");
        setChatMenuOpen(false);
      }
      idCopyTimerRef.current = null;
    }, 1600);
  }
  useEffect(() => {
    if (!keys || screen !== "home") return;
    let cancelled = false;
    void restoreServerSession(keys).then((session) => {
      if (cancelled) return;
      const controller = new ChatController(keys, userId, session, {
        onChange: setChatState,
        deferOutgoingUntilConversations: true,
        onDeviceRevoked: async (reason) => {
          window.localStorage.setItem(lastLogoutReasonKey, reason);
          setDeviceRevokedReason(reason);
          controllerRef.current?.stop();
          controllerRef.current = null;
          setCallController(null);
          setCallPhase("idle");
          await clearPushSubscriptionLocal();
          try {
            await clearSession();
          } finally {
            clearChatHistoryEntry();
            setKeys(null);
            setChatState({
              chats: [],
              activePeer: "",
              connectionState: "offline",
              error: "",
              contacts: {},
              contactNotes: {},
              contactsError: false,
              contactsReady: false,
              ownProfile: null,
              ownProfileReady: false,
              peerProfiles: {},
              waking: false,
              presence: {},
            });
            contactsWindow.reset();
            setContactsOpen(false);
            newChatWindow.reset();
            profileWindow.reset();
            setProfileOpen(false);
            setProfileChatOpened(false);
            changeProfileView("root");
            setPinForm(null);
            newChatViewRef.current = null;
            setNewChatView(null);
            forwardWindow.reset();
            forwardClosingRef.current = false;
            forwardBusyRef.current = false;
            pendingForwardRef.current = null;
            setForwardSource(null);
            selectionWindow.reset();
            pendingSelectRef.current = null;
            setSelectionMode(false);
            setSelectedIds([]);
            composerBarWindow.reset();
            pendingBarRef.current = false;
            showAuthScreen("welcome");
            setDeviceRevokedNotice(true);
          }
        },
      });
      controllerRef.current = controller;
      setCallController(controller);
      controller.start();
      void refreshPushLanguage(controller, languageRef.current);
      const historyPeer = (window.history.state as { chat?: unknown } | null)
        ?.chat;
      if (
        typeof historyPeer === "string" &&
        /^[0-9a-f]{64}$/u.test(historyPeer)
      ) {
        chatHistoryRef.current = true;
        void controller.openChat(historyPeer);
      }
    });
    return () => {
      cancelled = true;
      controllerRef.current?.stop();
      controllerRef.current = null;
      setCallController(null);
      setCallPhase("idle");
    };
  }, [keys, screen, userId]);

  useEffect(() => {
    setCallStartError(null);
  }, [keys]);

  useEffect(() => {
    if (!callController) {
      setCallPhase("idle");
      return;
    }
    setCallPhase(callController.calls.getState().phase);
    return callController.subscribeCalls((state) => setCallPhase(state.phase));
  }, [callController]);

  useEffect(() => {
    if (!callController) {
      setFileState({ phase: "idle" });
      return;
    }
    setFileState(callController.files.getState());
    return callController.subscribeFiles(setFileState);
  }, [callController]);

  useEffect(() => {
    if (!waitingFileRef.current || chatState.connectionState !== "connected")
      return;
    const pending = waitingFileRef.current;
    waitingFileRef.current = null;
    if (waitingFileTimerRef.current !== null)
      window.clearTimeout(waitingFileTimerRef.current);
    waitingFileTimerRef.current = null;
    setWaitingFile(null);
    void offerSelectedFile(pending.peerId, pending.file);
  }, [chatState.connectionState]);

  useEffect(
    () => () => {
      if (waitingFileTimerRef.current !== null)
        window.clearTimeout(waitingFileTimerRef.current);
    },
    [],
  );

  async function offerSelectedFile(peerId: string, file: File) {
    const controller = controllerRef.current;
    if (!controller) return;
    const offered = await controller.files.offer(peerId, file);
    if (controllerRef.current !== controller) return;
    if (!offered) {
      setFileError(t.fileOfferFailed);
      setFileState(controller.files.getState());
    } else setFileError("");
  }

  function selectFile(file: File | undefined, selectedPeerId: string) {
    if (!file) return;
    const peerId = selectedPeerId;
    setFileError("");
    const controller = controllerRef.current;
    const selectionError = fileSelectionError({
      size: file.size,
      callActive: isCallBusy(callPhase),
      transferBusy:
        Boolean(waitingFileRef.current) ||
        (fileState.phase !== "idle" && fileState.phase !== "ended") ||
        Boolean(controller?.files.getReceivedFile()),
    });
    if (selectionError)
      return setFileError(
        selectionError === "empty"
          ? t.fileEmpty
          : selectionError === "too_large"
            ? t.fileTooLarge
            : selectionError === "call_busy"
              ? t.fileCallBusy
              : t.fileBusy,
      );
    if (!controller) return setFileError(t.fileOfferFailed);
    if (chatState.connectionState === "connected") {
      void offerSelectedFile(peerId, file);
      return;
    }
    const pending = { peerId, file };
    waitingFileRef.current = pending;
    setWaitingFile({ name: file.name, size: file.size });
    waitingFileTimerRef.current = window.setTimeout(() => {
      if (waitingFileRef.current !== pending) return;
      waitingFileRef.current = null;
      waitingFileTimerRef.current = null;
      setWaitingFile(null);
      void offerSelectedFile(pending.peerId, pending.file);
    }, FILE_CONNECTION_WAIT_MS);
  }

  function cancelWaitingFile() {
    waitingFileRef.current = null;
    if (waitingFileTimerRef.current !== null)
      window.clearTimeout(waitingFileTimerRef.current);
    waitingFileTimerRef.current = null;
    setWaitingFile(null);
  }

  async function startCallTo(peerId: string, video = false) {
    ringback.prime();
    const controller = controllerRef.current;
    if (!controller) return;
    const result = await controller.callMedia.startCall(peerId, { video });
    if (controllerRef.current !== controller) return;
    if (!result.ok) {
      const key = errorKey(result.error);
      if (key) setCallStartError(key);
    }
  }

  async function sendMessage(event?: React.FormEvent) {
    event?.preventDefault();
    if (editState) {
      if (!canSubmitEdit(editState, draft)) return;
      const result = await submitMessageEdit({
        state: editState,
        draft,
        sendEdit: async (peerId, targetId, text) =>
          (await controllerRef.current?.sendEdit(peerId, targetId, text)) ?? {
            ok: false,
            error: "server_unavailable",
          },
      });
      if (!result.ok) {
        /* An erased message leaves the edit mode; the reason stays visible. */
        if (result.error === "message_deleted") {
          cancelEdit();
          setComposerError(errorText(result.error));
          return;
        }
        setComposerError(errorText(result.error));
        return;
      }
      setEditState(null);
      setDraft(draftAfterEdit(editState));
      setComposerError("");
      window.requestAnimationFrame(resizeComposer);
      return;
    }
    const text = draft;
    const replyTo: ChatMessage["replyTo"] = replyDraft
      ? {
          id: replyDraft.messageKey,
          author: replyDraft.authorOfOriginal === "me" ? "self" : "other",
          preview: replyDraft.preview,
        }
      : undefined;
    await controllerRef.current?.sendText(text, replyTo);
    setReplyDraft(null);
    setDraft((current) => (current === text ? "" : current));
    const error = controllerRef.current?.getSnapshot().error;
    setComposerError(error ? errorText(error) : "");
  }

  function resizeComposer() {
    const input = composerRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 130)}px`;
  }

  function beginEdit(message: ChatMessage) {
    if (!activePeer) return;
    if (selectionWindow.isOpen()) closeSelection();
    const next = startMessageEdit({
      peerId: activePeer,
      message,
      composerDraft: draft,
      userId,
    });
    if (!next) return;
    setEditState(next);
    setReplyDraft(null);
    setActiveEditId(null);
    cancelDeleteMessage();
    setDraft(message.text);
    setComposerError("");
    openComposerBar();
    window.requestAnimationFrame(() => {
      resizeComposer();
    });
  }

  function beginReply(message: ChatMessage) {
    const preview = makeReplyPreview(message.text);
    if (!message.replayId || !preview) return;
    const authorOfOriginal: "me" | "peer" =
      isSavedChat || message.direction === "out" ? "me" : "peer";
    setReplyDraft({
      messageKey: message.replayId,
      authorOfOriginal,
      preview,
      label:
        authorOfOriginal === "me"
          ? t.you
          : peerDisplay(activePeer, chatState.contacts, chatState.peerProfiles)
              .label,
    });
    openComposerBar();
  }

  async function forwardTo(peerId: string) {
    const sources = forwardSource;
    const controller = controllerRef.current;
    if (
      forwardBusyRef.current ||
      !sources ||
      sources.length === 0 ||
      !controller
    )
      return;
    forwardBusyRef.current = true;
    forwardClosingRef.current = true;
    forwardWindow.close();
    try {
      const result = await forwardMessages(controller, peerId, sources);
      if (result.sent < result.total) {
        setComposerError(t.forwardedPartial(result.sent, result.total));
      } else {
        const error = controller.getSnapshot().error;
        setComposerError(error ? errorText(error) : "");
      }
    } finally {
      forwardBusyRef.current = false;
    }
  }

  function closeMessageMenu() {
    setMessageMenu(null);
    setActiveEditId(null);
    messageMenuWindow.close();
  }

  function openMessageMenu(
    event: React.MouseEvent<HTMLElement>,
    message: ChatMessage,
    anchor?: Element | null,
  ) {
    if (
      shouldSuppressMenuOpen(
        performance.now(),
        suppressMessageMenuOpenUntilRef.current,
      )
    )
      return;
    const target = event.target;
    if (target instanceof Element && target.closest("a, button")) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim())
      return;

    const items = getMessageMenuItems({
      direction: message.direction,
      deleted: Boolean(message.deleted),
      hasText: Boolean(message.text.trim()),
      decryptFailed: Boolean(message.decryptFailed),
      canReply: canReplyTo(message),
      canForward: canForward(message),
      canEdit: canEditMessage(message, userId) && !editState,
      canDelete: canDeleteMessage(message) && !editState,
      canSelect: isSelectable(message) && !editState,
      cleared: Boolean(isClearedChat(activeChat)),
      isCall: isCallRecord(message),
    });
    if (items.length === 0) return;

    const rect = (anchor ?? event.currentTarget).getBoundingClientRect();
    const menuHeight = 44 * items.length;
    const position = computeMenuPosition({
      bubbleRect: rect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      menuWidth: 280,
      menuHeight,
    });
    setActiveEditId(message.id);
    setMessageMenu({ message, position });
    messageMenuWindow.open();
  }

  useEffect(() => {
    if (!messageMenu) return;
    const close = () => closeMessageMenu();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".message-menu")) return;

      const suppressUntil = performance.now() + 500;
      suppressMessageMenuOpenUntilRef.current = suppressUntil;
      window.setTimeout(() => {
        if (suppressMessageMenuOpenUntilRef.current === suppressUntil) {
          suppressMessageMenuOpenUntilRef.current = 0;
        }
      }, 500);
      close();
    };
    window.addEventListener("resize", close);
    window.addEventListener("orientationchange", close);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, { capture: true });
    const list = messageListRef.current;
    list?.addEventListener("scroll", close, { passive: true });
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("orientationchange", close);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, {
        capture: true,
      });
      list?.removeEventListener("scroll", close);
    };
  }, [messageMenu]);

  useEffect(() => {
    if (!messageMenu) return;
    closeMessageMenu();
  }, [activePeer]);

  function cancelEdit() {
    if (!editState) return;
    setDraft(draftAfterEdit(editState));
    setEditState(null);
    setComposerError("");
    window.requestAnimationFrame(resizeComposer);
  }

  /** Opens the confirmation row above the composer; one deletion at a time. */
  function beginDeleteMessage(message: ChatMessage) {
    if (!activePeer) return;
    if (!canDeleteMessage(message)) return;
    setActiveEditId(null);
    setDeleteError("");
    setDeleteConfirm({ kind: "message", id: message.id });
    openComposerBar();
  }

  /** Confirms hiding the selected incoming rows for this side only. */
  function beginHideSelection() {
    if (!activePeer || !selectionActionState.hide) return;
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setActiveEditId(null);
    setDeleteError("");
    setDeleteConfirm({ kind: "hide", peerId: activePeer, ids });
  }

  /** Opens one confirmation for every selected own row, in feed order. */
  function beginDeleteSelection() {
    if (!activePeer || !selectionActionState.deleteMany) return;
    const selected = new Set(selectedIds);
    const ids = activeMessages
      .filter(
        (message) => selected.has(message.id) && canDeleteMessage(message),
      )
      .map((message) => message.id);
    if (ids.length === 0) return;
    setActiveEditId(null);
    setDeleteError("");
    setDeleteConfirm({ kind: "messages", peerId: activePeer, ids });
  }

  function cancelDeleteMessage() {
    deleteRequestRef.current += 1;
    setDeleteConfirm(null);
    setDeleteBusy(false);
    setDeleteError("");
  }

  async function confirmDeleteMessage() {
    if (!deleteConfirm || deleteConfirm.kind !== "message" || !activePeer)
      return;
    if (deleteBusy) return;
    const request = ++deleteRequestRef.current;
    setDeleteBusy(true);
    setDeleteError("");
    const result = await controllerRef.current?.deleteMessage(
      activePeer,
      deleteConfirm.id,
    );
    if (request !== deleteRequestRef.current) return;
    setDeleteBusy(false);
    if (!result?.ok) {
      /* The confirmation stays open, so the attempt can be repeated. */
      setDeleteError(errorText(result?.error ?? "server_unavailable"));
      return;
    }
    setDeleteConfirm(null);
    setDeleteError("");
  }

  async function confirmDeleteMessages() {
    if (!deleteConfirm || deleteConfirm.kind !== "messages" || !activePeer)
      return;
    if (deleteBusy) return;
    if (deleteConfirm.peerId !== activePeer) return;
    const { peerId, ids } = deleteConfirm;
    const request = ++deleteRequestRef.current;
    setDeleteBusy(true);
    setDeleteError("");
    const result = await deleteManyInOrder(ids, {
      deleteMessage: (id) =>
        controllerRef.current?.deleteMessage(peerId, id) ??
        Promise.resolve({ ok: false, error: "server_unavailable" }),
      isCancelled: () => request !== deleteRequestRef.current,
    });
    if (request !== deleteRequestRef.current) return;
    setDeleteBusy(false);
    if (result.status === "cancelled") return;
    if (result.status === "failed") {
      setSelectedIds(result.remainingIds);
      setDeleteConfirm({ ...deleteConfirm, ids: result.remainingIds });
      setDeleteError(t.deleteManyFailed);
      return;
    }
    setDeleteConfirm(null);
    setDeleteError("");
    closeSelection();
  }

  async function confirmHideMessages() {
    if (!deleteConfirm || deleteConfirm.kind !== "hide") return;
    if (deleteBusy) return;
    const { peerId, ids } = deleteConfirm;
    const request = ++deleteRequestRef.current;
    setDeleteBusy(true);
    setDeleteError("");
    const result = await controllerRef.current?.hideMessages(peerId, ids);
    if (request !== deleteRequestRef.current) return;
    setDeleteBusy(false);
    if (!result?.ok) {
      /* The confirmation stays open, so the attempt can be repeated. */
      setDeleteError(t.hideFailed);
      return;
    }
    setDeleteConfirm(null);
    setDeleteError("");
    closeSelection();
  }

  function retryMessage(message: ChatMessage) {
    if (!message.clientMsgId || !activePeer) return;
    controllerRef.current?.retryMessage(activePeer, message.clientMsgId);
  }

  function statusText(message: ChatMessage): string {
    if (isCallRecord(message))
      return callRecordStatusText(message.status, t.failed);
    if (message.direction !== "out" || isSavedChat || message.deleted)
      return "";
    return message.status === "read"
      ? t.read
      : message.status === "delivered"
        ? t.delivered
        : message.status === "sent"
          ? t.sent
          : message.status === "error"
            ? t.failed
            : t.sending;
  }

  async function confirmChatAction() {
    if (!chatConfirmation) return;
    const { action, peerId, origin } = chatConfirmation;
    const succeeded =
      action === "clear"
        ? await controllerRef.current?.clearChat(peerId)
        : await controllerRef.current?.deleteChat(peerId);
    if (succeeded) {
      setChatConfirmation(null);
      setChatMenuOpen(false);
      if (origin === "menu" || peerId === activePeer) {
        setDraft("");
      }
      setChatError("");
      setRevealedPeerId("");
    } else {
      const isConfirmationSavedChat = peerId === userId;
      setChatError(
        action === "clear"
          ? isConfirmationSavedChat
            ? t.savedClearChatFailed
            : t.clearChatFailed
          : isConfirmationSavedChat
            ? t.savedEraseChatFailed
            : t.eraseChatFailed,
      );
    }
  }
  if (screen === "loading") return <main className="session-loading" />;
  return (
    <main className="shell">
      <header className={screen === "home" ? "app-header" : undefined}>
        <a
          className="brand"
          onClick={() => screen === "welcome" && showAuthScreen("welcome")}
        >
          {t.title}
        </a>
        {screen === "home" && (
          <span
            className={`connection-dot ${socketState}`}
            data-testid="connection-status"
            data-state={socketState}
            aria-label={
              socketState === "connected"
                ? t.connected
                : socketState === "connecting"
                  ? t.connecting
                  : t.offline
            }
            title={
              socketState === "connected"
                ? t.connected
                : socketState === "connecting"
                  ? t.connecting
                  : t.offline
            }
            tabIndex={0}
          />
        )}
        <div className="header-actions">
          {screen === "home" && pinEnabled && !isCallBusy(callPhase) && (
            <button
              data-testid="lock"
              className="profile-button lock-button"
              aria-label={t.lockNow}
              title={t.lockNow}
              onClick={() => void lockLocally()}
            >
              <svg
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="4" y="10" width="16" height="11" rx="2" />
                <path d="M8 10V7a4 4 0 1 1 8 0v3" />
              </svg>
            </button>
          )}
          {screen === "home" && (
            <div className="profile-wrap">
              <button
                data-testid="profile"
                className="profile-button"
                aria-label={t.profile}
                title={t.profile}
                aria-expanded={profileOpen}
                onClick={() => {
                  if (profileOpen) profileWindow.close();
                  else openProfile();
                }}
              >
                <svg
                  aria-hidden="true"
                  focusable="false"
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="8" r="4" />
                  <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
                </svg>
              </button>
            </div>
          )}
        </div>
      </header>
      <section
        className={`card${["welcome", "create", "verify", "login"].includes(screen) ? " auth-card" : ""}${screen === "welcome" ? " welcome-card" : ""}`}
      >
        {screen === "locked" && (
          <div className="pin-lock-screen" aria-label={t.pinUnlock}>
            <h1>{t.pinUnlockTitle}</h1>
            <label>
              <SingleLineField
                aria-label={t.pinTitle}
                className={`pin-input${pinInputIncorrect ? " pin-input-incorrect" : ""}`}
                inputMode="text"
                autoComplete="off"
                data-lpignore="true"
                data-1p-ignore="true"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                onEnter={() => void submitPin()}
              />
            </label>
            <button
              className={`primary pin-action${pinButtonError ? " pin-action-error" : ""}${pinButtonError === "incorrect" ? " pin-action-incorrect" : ""}`}
              aria-live="polite"
              disabled={Boolean(pinOperation) || pinCountdown > 0}
              onClick={() => void submitPin()}
            >
              {pinActionText(t.pinUnlock, "unlock")}
            </button>
            <button className="text-button" onClick={() => void forgotPin()}>
              {t.forgotPin}
            </button>
          </div>
        )}
        {showForgotPinConfirmation && (
          <div
            className="confirm-panel confirm-stack"
            role="alertdialog"
            aria-labelledby="forgot-pin-message"
          >
            <div id="forgot-pin-message" className="forgot-pin-message">
              {t.forgotConfirm.split("\n\n").map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
            <button className="danger" onClick={() => void finishForgotPin()}>
              {t.forgotFinish}
            </button>
            <button
              className="secondary"
              onClick={() => setShowForgotPinConfirmation(false)}
            >
              {t.cancel}
            </button>
          </div>
        )}
        {screen === "welcome" && (
          <>
            <h1>{t.welcome}</h1>
            {!(screen === "welcome" && deviceRevokedNotice) &&
              previousLogoutReason && (
                <small className="muted">
                  {t.previousLogoutReason(previousLogoutReason)}
                </small>
              )}
            {deviceRevokedNotice && (
              <p
                className="error"
                role="alert"
                data-testid="device-revoked-notice"
              >
                {deviceRevokedReason === "revoked_403"
                  ? t.deviceRevokedNotice
                  : t.loginNotConfirmedNotice}{" "}
                {t.logoutReasonSuffix(deviceRevokedReason)}
              </p>
            )}
            <button
              data-testid="create-account"
              className="primary"
              onClick={() => {
                setDeviceRevokedNotice(false);
                showAuthScreen("create");
              }}
            >
              {t.create}
            </button>
            <button
              data-testid="open-login"
              className="secondary"
              onClick={() => {
                setPhrase("");
                setHasError(false);
                setDeviceRevokedNotice(false);
                showAuthScreen("login");
              }}
            >
              {t.login}
            </button>
            <select
              className="welcome-language-select"
              aria-label={t.language}
              value={language}
              onChange={(event) =>
                changeLanguage(event.target.value as Language)
              }
            >
              {supportedLanguages.map((entry) => (
                <option key={entry.code} value={entry.code}>
                  {entry.name}
                </option>
              ))}
            </select>
          </>
        )}
        {screen === "create" && (
          <>
            <h1>{t.createTitle}</h1>
            <label>
              {t.words}
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value) as 12 | 24)}
              >
                <option value={12}>{t.twelve}</option>
                <option value={24}>{t.twentyFour}</option>
              </select>
            </label>
            <button className="primary" onClick={beginCreate}>
              {t.next}
            </button>
          </>
        )}
        {screen === "verify" && (
          <form
            onSubmit={finishCreate}
            aria-busy={registrationBusy || registrationWaking}
          >
            <h1>{t.verify}</h1>
            <p className="warning">{t.warning}</p>
            <ol className="seed-list" data-testid="seed-phrase">
              {phrase.split(" ").map((word, i) => (
                <li key={i}>
                  <span className="seed-index" aria-hidden="true">
                    {i + 1}.
                  </span>
                  <span>{word}</span>
                </li>
              ))}
            </ol>
            <label className="checkbox">
              <input type="checkbox" required />
              {t.saved}
            </label>
            {positions.map((position, i) => (
              <label key={position}>
                {t.enterWord(position + 1)}
                <SingleLineField
                  data-testid={`seed-answer-${i}`}
                  value={answers[i]}
                  onChange={(e) =>
                    setAnswers(
                      answers.map((v, j) => (j === i ? e.target.value : v)),
                    )
                  }
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  required
                />
              </label>
            ))}
            {hasError && (
              <p className="error" role="alert">
                {t.invalid}
              </p>
            )}
            {registrationError === "network" && (
              <p className="error" role="alert">
                {t.registrationNetworkError}
              </p>
            )}
            {registrationError === "other" && (
              <p className="error" role="alert">
                {t.registrationError}
              </p>
            )}
            {registrationBusy && (
              <p className="muted" role="status">
                {t.loggingIn}
              </p>
            )}
            <button className="primary" disabled={registrationBusy}>
              {t.finish}
            </button>
          </form>
        )}
        {screen === "login" && (
          <form
            onSubmit={handleLogin}
            aria-busy={registrationBusy || registrationWaking}
          >
            <h1>{t.loginTitle}</h1>
            {previousLogoutReason && (
              <small className="muted">
                {t.previousLogoutReason(previousLogoutReason)}
              </small>
            )}
            <label>
              {t.phrase}
              <textarea
                rows={4}
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                required
              />
            </label>
            {hasError && (
              <p className="error" role="alert">
                {t.invalid}
              </p>
            )}
            {registrationError === "network" && (
              <p className="error" role="alert">
                {t.registrationNetworkError}
              </p>
            )}
            {registrationError === "other" && (
              <p className="error" role="alert">
                {t.registrationError}
              </p>
            )}
            {registrationBusy && (
              <p className="muted" role="status">
                {t.loggingIn}
              </p>
            )}
            <button className="primary" disabled={registrationBusy}>
              {t.signIn}
            </button>
          </form>
        )}
        {screen === "home" && (
          <>
            {profileOpen && (
              <div
                className="contacts-overlay profile-window"
                role="dialog"
                aria-modal="true"
                aria-label={t.profile}
                data-testid="profile-window"
              >
                <header className="contacts-header">
                  <button
                    className="text-button"
                    data-testid="profile-back"
                    onClick={onBackProfile}
                    aria-label={t.back}
                    title={t.back}
                  >
                    <svg
                      aria-hidden="true"
                      focusable="false"
                      viewBox="0 0 24 24"
                      width="24"
                      height="24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M19 12H5M12 19l-7-7 7-7" />
                    </svg>
                  </button>
                  <h2>
                    {profileView === "root"
                      ? t.profile
                      : profileView === "me"
                        ? t.profileMe
                        : profileView === "devices"
                          ? t.devicesTitle
                          : profileView === "notifications"
                            ? t.notificationsTitle
                            : profileView === "pin"
                              ? t.pinTitle
                              : profileView === "language"
                                ? t.language
                                : t.contactsTitle}
                  </h2>
                </header>
                <div className="profile-window-body">
                  <div className="profile-panel">
                    {profileView === "root" && (
                      <>
                        <button
                          className="secondary profile-item"
                          data-testid="profile-me"
                          onClick={() => changeProfileView("me")}
                        >
                          {t.profileMe}
                        </button>
                        <button
                          className="secondary profile-item"
                          data-testid="profile-contacts"
                          onClick={() => changeProfileView("contacts")}
                        >
                          {t.contactsTitle}
                        </button>
                        <button
                          className="secondary profile-item"
                          data-testid="profile-devices"
                          onClick={() => changeProfileView("devices")}
                        >
                          {t.devicesTitle}
                        </button>
                        <button
                          className="secondary profile-item"
                          data-testid="profile-pin"
                          onClick={() => {
                            setPinForm(null);
                            changeProfileView("pin");
                          }}
                        >
                          {t.pinTitle}
                        </button>
                        <button
                          className="secondary profile-item"
                          data-testid="profile-notifications"
                          onClick={() => changeProfileView("notifications")}
                        >
                          {t.notificationsTitle}
                        </button>
                        <button
                          className="secondary profile-item"
                          data-testid="profile-language"
                          onClick={() => changeProfileView("language")}
                        >
                          {t.language}
                        </button>
                        <button
                          data-testid="logout"
                          className="danger profile-item profile-logout"
                          onClick={openLogoutCheck}
                        >
                          {t.logout}
                        </button>
                        <LoadLog t={t} />
                      </>
                    )}
                    {profileView === "language" && (
                      <label className="profile-language">
                        {t.language}
                        <select
                          aria-label={t.language}
                          value={language}
                          onChange={(event) =>
                            changeLanguage(event.target.value as Language)
                          }
                        >
                          {supportedLanguages.map((entry) => (
                            <option key={entry.code} value={entry.code}>
                              {entry.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {profileView === "pin" && (
                      <div className="profile-section local-pin">
                        {!pinEnabled ? (
                          <>
                            <button
                              className="secondary profile-item"
                              aria-expanded={pinForm === "enable"}
                              disabled={Boolean(pinOperation)}
                              onClick={() => togglePinForm("enable")}
                            >
                              {t.pinEnable}
                            </button>
                            {pinForm === "enable" && (
                              <>
                                <SingleLineField
                                  aria-label={t.pinNew}
                                  className="pin-input"
                                  inputMode="text"
                                  autoComplete="off"
                                  data-lpignore="true"
                                  data-1p-ignore="true"
                                  value={pin}
                                  onChange={(e) => setPin(e.target.value)}
                                  placeholder={t.pinNew}
                                />
                                <SingleLineField
                                  aria-label={t.pinConfirm}
                                  className="pin-input"
                                  inputMode="text"
                                  autoComplete="off"
                                  data-lpignore="true"
                                  data-1p-ignore="true"
                                  value={pinConfirm}
                                  onChange={(e) =>
                                    setPinConfirm(e.target.value)
                                  }
                                  placeholder={t.pinConfirm}
                                />
                                <small>{t.pinHint}</small>
                                <button
                                  className={`secondary pin-action${pinButtonError ? " pin-action-error" : ""}`}
                                  aria-live="polite"
                                  disabled={pinActionDisabled("enable")}
                                  onClick={() => void managePin("enable")}
                                >
                                  {pinActionText(t.pinInstallSubmit, "enable")}
                                </button>
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <label className="auto-lock-setting">
                              <span>{t.autoLock}</span>
                              <select
                                data-testid="auto-lock"
                                aria-label={t.autoLock}
                                value={String(autoLockMinutes)}
                                onChange={(event) => {
                                  const value = Number(event.target.value);
                                  setAutoLockMinutes(value);
                                  try {
                                    window.localStorage.setItem(
                                      AUTO_LOCK_KEY,
                                      String(value),
                                    );
                                  } catch {
                                    /* Auto-lock uses its fallback. */
                                  }
                                }}
                              >
                                {AUTO_LOCK_MINUTES.map((minutes) => (
                                  <option key={minutes} value={minutes}>
                                    {minutes === 0
                                      ? t.autoLockOff
                                      : minutes < 60
                                        ? t.autoLockMinutes(minutes)
                                        : t.autoLockHours(minutes / 60)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <button
                              className="secondary profile-item"
                              aria-expanded={pinForm === "change"}
                              disabled={Boolean(pinOperation)}
                              onClick={() => togglePinForm("change")}
                            >
                              {t.pinChange}
                            </button>
                            {pinForm === "change" && (
                              <>
                                <SingleLineField
                                  aria-label={t.pinCurrent}
                                  className={`pin-input${pinInputIncorrect ? " pin-input-incorrect" : ""}`}
                                  inputMode="text"
                                  autoComplete="off"
                                  data-lpignore="true"
                                  data-1p-ignore="true"
                                  value={oldPin}
                                  onChange={(e) => setOldPin(e.target.value)}
                                  placeholder={t.pinCurrent}
                                />
                                <SingleLineField
                                  aria-label={t.pinNew}
                                  className="pin-input"
                                  inputMode="text"
                                  autoComplete="off"
                                  data-lpignore="true"
                                  data-1p-ignore="true"
                                  value={pin}
                                  onChange={(e) => setPin(e.target.value)}
                                  placeholder={t.pinNew}
                                />
                                <SingleLineField
                                  aria-label={t.pinConfirm}
                                  className="pin-input"
                                  inputMode="text"
                                  autoComplete="off"
                                  data-lpignore="true"
                                  data-1p-ignore="true"
                                  value={pinConfirm}
                                  onChange={(e) =>
                                    setPinConfirm(e.target.value)
                                  }
                                  placeholder={t.pinConfirm}
                                />
                                <small>{t.pinHint}</small>
                                <button
                                  className={`secondary pin-action${pinButtonError ? " pin-action-error" : ""}`}
                                  aria-live="polite"
                                  disabled={pinActionDisabled("change")}
                                  onClick={() => void managePin("change")}
                                >
                                  {pinActionText(t.pinChangeSubmit, "change")}
                                </button>
                              </>
                            )}
                            <button
                              className="secondary profile-item"
                              aria-expanded={pinForm === "disable"}
                              disabled={Boolean(pinOperation)}
                              onClick={() => togglePinForm("disable")}
                            >
                              {t.pinDisable}
                            </button>
                            {pinForm === "disable" && (
                              <>
                                <SingleLineField
                                  aria-label={t.pinCurrent}
                                  className={`pin-input${pinInputIncorrect ? " pin-input-incorrect" : ""}`}
                                  inputMode="text"
                                  autoComplete="off"
                                  data-lpignore="true"
                                  data-1p-ignore="true"
                                  value={oldPin}
                                  onChange={(e) => setOldPin(e.target.value)}
                                  placeholder={t.pinCurrent}
                                />
                                <button
                                  className={`secondary pin-action${pinButtonError ? " pin-action-error" : ""}`}
                                  aria-live="polite"
                                  disabled={pinActionDisabled("disable")}
                                  onClick={() => void managePin("disable")}
                                >
                                  {pinActionText(t.pinDisableSubmit, "disable")}
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    )}
                    {profileView === "notifications" &&
                      controllerRef.current && (
                        <NotificationsView
                          controller={controllerRef.current}
                          strings={t}
                          language={language}
                        />
                      )}
                    {profileView === "devices" && controllerRef.current && (
                      <DevicesPanel
                        controller={controllerRef.current}
                        language={language}
                        strings={t}
                      />
                    )}
                    {profileView === "me" && controllerRef.current && (
                      <MyProfileView
                        controller={controllerRef.current}
                        ownProfile={chatState.ownProfile}
                        ready={chatState.ownProfileReady}
                        strings={t}
                        userId={userId}
                        copied={copied}
                        copyFailed={profileCopyFailed}
                        onCopy={async () => {
                          if (profileCopyTimerRef.current !== null) {
                            window.clearTimeout(profileCopyTimerRef.current);
                            profileCopyTimerRef.current = null;
                          }
                          setCopied(false);
                          setProfileCopyFailed(false);
                          if (await copyText(userId)) {
                            setCopied(true);
                            profileCopyTimerRef.current = window.setTimeout(
                              () => {
                                setCopied(false);
                                profileCopyTimerRef.current = null;
                              },
                              1600,
                            );
                          } else setProfileCopyFailed(true);
                        }}
                      />
                    )}
                  </div>
                </div>
              </div>
            )}
            {(contactsOpen || (profileOpen && profileView === "contacts")) &&
              controllerRef.current && (
                <ContactsScreen
                  controller={controllerRef.current}
                  contacts={chatState.contacts}
                  notes={chatState.contactNotes}
                  peerProfiles={chatState.peerProfiles}
                  ready={chatState.contactsReady}
                  loadFailed={chatState.contactsError}
                  language={language}
                  strings={t}
                  chatErrorText={errorText}
                  onClose={() =>
                    profileOpen && profileViewRef.current === "contacts"
                      ? changeProfileView("root")
                      : closeContacts()
                  }
                  stepBackRef={contactsStepBackRef}
                  initialView={
                    contactsOpen ? contactsOptions.initialView : undefined
                  }
                  chatPeerId={
                    contactsOpen ? contactsOptions.chatPeerId : undefined
                  }
                  onChatOpened={() => {
                    if (profileWindow.isOpen()) setProfileChatOpened(true);
                    else closeContacts();
                    setChatError("");
                  }}
                />
              )}
            {forwardSource && controllerRef.current && (
              <ForwardDialog
                title={t.forwardTitle}
                closeLabel={t.forwardClose}
                targets={forwardTargets}
                onPick={(peerId) => void forwardTo(peerId)}
                onClose={() => forwardWindow.close()}
              />
            )}
            {newChatView && (
              <NewChatScreen
                view={newChatView}
                strings={t}
                contacts={chatState.contacts}
                contactsReady={chatState.contactsReady}
                contactsLoadFailed={chatState.contactsError}
                language={language}
                onBack={onBackNewChat}
                onChooseView={(view) => {
                  newChatViewRef.current = view;
                  setNewChatView(view);
                  setChatError("");
                }}
                onPickContact={startChatWithContact}
                onSubmitId={startChatById}
              />
            )}
            <section className={`messenger ${activePeer ? "show-chat" : ""}`}>
              <aside
                className="chat-sidebar"
                onScroll={(event) => {
                  const next = nextFabState(
                    {
                      hidden: newChatFabHidden,
                      anchor: newChatFabAnchorRef.current,
                    },
                    event.currentTarget.scrollTop,
                  );
                  newChatFabAnchorRef.current = next.anchor;
                  if (next.hidden !== newChatFabHidden)
                    setNewChatFabHidden(next.hidden);
                }}
              >
                <div data-testid="chat-list">
                  <GlobalSearchPanel
                    open={globalSearchOpen}
                    placeholder={t.globalSearchPlaceholder}
                    closeLabel={t.cancel}
                    earlierLabel={t.globalSearchEarlier}
                    value={globalSearchValue}
                    status={globalSearchStatus}
                    canContinue={globalSearchCanContinue}
                    results={globalSearchResults}
                    getTitle={(peerId) =>
                      peerId === userId
                        ? t.savedMessages
                        : (chatTitle(peerId)?.label ?? peerId)
                    }
                    formatDate={(value) =>
                      new Date(value).toLocaleDateString(
                        getLanguageLocale(language),
                      )
                    }
                    onChange={changeGlobalSearchValue}
                    onSubmit={submitGlobalSearch}
                    onClose={closeGlobalSearch}
                    onContinue={() => void runGlobalSearchQuery(true)}
                    onPick={openGlobalSearchResult}
                  />
                  {!globalSearchOpen && (
                    <>
                      {chats.map((chat) => {
                        const longPress = longPressHandlersFor(chat.peerId);
                        return (
                          <div
                            className={`chat-row ${revealedPeerId === chat.peerId ? "reveal" : ""} ${hoverRevealPeerId === chat.peerId ? "hover-reveal" : ""}`}
                            data-peer-id={chat.peerId}
                            key={chat.peerId}
                            onPointerEnter={(event) => {
                              if (event.pointerType !== "mouse") return;
                              if (hoverRevealTimerRef.current !== null)
                                window.clearTimeout(
                                  hoverRevealTimerRef.current,
                                );
                              hoverRevealTimerRef.current = window.setTimeout(
                                () => {
                                  setHoverRevealPeerId(chat.peerId);
                                  hoverRevealTimerRef.current = null;
                                },
                                CHAT_ROW_DELETE_HOVER_DELAY_MS,
                              );
                            }}
                            onPointerLeave={() => {
                              if (hoverRevealTimerRef.current !== null) {
                                window.clearTimeout(
                                  hoverRevealTimerRef.current,
                                );
                                hoverRevealTimerRef.current = null;
                              }
                              setHoverRevealPeerId((current) =>
                                current === chat.peerId ? "" : current,
                              );
                            }}
                          >
                            <button
                              data-testid="chat-item"
                              data-peer-id={chat.peerId}
                              className={`chat-list-item ${chat.peerId === activePeer ? "selected" : ""}`}
                              onPointerDown={(event) => {
                                chatPointerTypesRef.current.set(
                                  chat.peerId,
                                  event.pointerType,
                                );
                                longPress.onPointerDown(event);
                              }}
                              onPointerMove={longPress.onPointerMove}
                              onPointerUp={longPress.onPointerUp}
                              onPointerCancel={longPress.onPointerCancel}
                              onContextMenu={(event) => {
                                const pointerType =
                                  chatPointerTypesRef.current.get(chat.peerId);
                                if (
                                  pointerType === "touch" ||
                                  pointerType === "pen"
                                )
                                  event.preventDefault();
                              }}
                              onClick={(event) => {
                                if (longPress.consumeSuppressedClick()) {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  return;
                                }
                                setRevealedPeerId("");
                                controllerRef.current?.selectChat(chat.peerId);
                              }}
                            >
                              <span className="chat-item-copy">
                                <strong>
                                  {chat.peerId === userId ? (
                                    t.savedMessages
                                  ) : (
                                    <>
                                      <span
                                        className="chat-title"
                                        data-testid="chat-title"
                                      >
                                        {chatTitle(chat.peerId)?.label}
                                      </span>
                                    </>
                                  )}
                                  {chat.peerId !== userId && (
                                    <PresenceDot
                                      connectionState={socketState}
                                      presence={chatState.presence[chat.peerId]}
                                      onlineLabel={t.presenceOnline}
                                    />
                                  )}
                                </strong>
                                <span>
                                  {chatPreviewAfterDeletion(
                                    chat,
                                    t.messageDeleted,
                                  ) ??
                                    chatPreview(chat, {
                                      ...t,
                                      cleared: t.clearedChat,
                                    })}
                                </span>
                              </span>
                              {chat.unreadCount > 0 && (
                                <b
                                  className="unread-count"
                                  data-testid="unread-count"
                                >
                                  {chat.unreadCount}
                                </b>
                              )}
                              {(chat.messages.at(-1)?.createdAt ??
                                chat.lastCreatedAt) && (
                                <small
                                  className="chat-item-time"
                                  data-testid="chat-item-time"
                                >
                                  {new Date(
                                    chat.messages.at(-1)?.createdAt ??
                                      chat.lastCreatedAt!,
                                  ).toLocaleTimeString(
                                    getLanguageLocale(language),
                                    {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    },
                                  )}
                                </small>
                              )}
                            </button>
                            <button
                              type="button"
                              className="chat-row-delete"
                              data-testid="chat-row-delete"
                              aria-label={t.deleteChatMenu}
                              title={t.deleteChatMenu}
                              onClick={() => {
                                setChatError("");
                                clearHoverReveal();
                                setChatConfirmation({
                                  action: "erase",
                                  peerId: chat.peerId,
                                  origin: "list",
                                });
                              }}
                            >
                              <svg
                                className="message-delete-icon"
                                viewBox="0 0 16 16"
                                aria-hidden="true"
                                focusable="false"
                              >
                                <path
                                  d="M6.2 1h3.6l.5 1H13v1.5H3V2h2.7l.5-1ZM4.1 4.5h7.8l-.6 9.3a1.2 1.2 0 0 1-1.2 1.1H5.9a1.2 1.2 0 0 1-1.2-1.1l-.6-9.3Zm2.4 1.8v6.4h1.1V6.3H6.5Zm2.2 0v6.4h1.1V6.3H8.7Z"
                                  fill="currentColor"
                                />
                              </svg>
                            </button>
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
                <button
                  className={`primary new-chat-toggle ${newChatFabHidden ? "new-chat-toggle-hidden" : ""}`}
                  data-testid="new-chat-toggle"
                  aria-label={t.newChat}
                  title={t.newChat}
                  onClick={openNewChat}
                >
                  <svg
                    aria-hidden="true"
                    focusable="false"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </aside>
              <section className="conversation">
                {activePeer ? (
                  <>
                    <div
                      className={`conversation-head${
                        selectionMode ? " selection-head" : ""
                      }`}
                    >
                      {selectionMode && (
                        <div
                          className="selection-bar"
                          data-testid="selection-bar"
                        >
                          <button
                            type="button"
                            className="text-button selection-close"
                            data-testid="selection-close"
                            aria-label={t.selectCancel}
                            title={t.selectCancel}
                            onClick={closeSelection}
                          >
                            ✕
                          </button>
                          <span
                            className="selection-count"
                            data-testid="selection-count"
                          >
                            {t.selectedCount(selectedIds.length)}
                          </span>
                          {selectionActionState.copy && (
                            <button
                              type="button"
                              className="text-button selection-action"
                              data-testid="selection-copy"
                              aria-label={t.copy}
                              title={t.copy}
                              disabled={selectionConfirmOpen}
                              onClick={() => void copySelection()}
                            >
                              <MessageMenuIcon item="copy" />
                            </button>
                          )}
                          {selectionActionState.reply && (
                            <button
                              type="button"
                              className="text-button selection-action"
                              data-testid="selection-reply"
                              aria-label={t.replyAction}
                              title={t.replyAction}
                              disabled={selectionConfirmOpen}
                              onClick={() => runSelectionAction(beginReply)}
                            >
                              <MessageMenuIcon item="reply" />
                            </button>
                          )}
                          {(selectionActionState.forward ||
                            selectionOverForwardLimit) && (
                            <button
                              type="button"
                              className="text-button selection-action"
                              data-testid="selection-forward"
                              aria-label={t.forwardAction}
                              title={
                                selectionActionState.forward
                                  ? t.forwardAction
                                  : t.forwardLimit
                              }
                              disabled={
                                !selectionActionState.forward ||
                                selectionConfirmOpen
                              }
                              onClick={beginForwardSelection}
                            >
                              <MessageMenuIcon item="forward" />
                            </button>
                          )}
                          {selectionActionState.edit && (
                            <button
                              type="button"
                              className="text-button selection-action"
                              data-testid="selection-edit"
                              aria-label={t.edit}
                              title={t.edit}
                              disabled={selectionConfirmOpen}
                              onClick={() => runSelectionAction(beginEdit)}
                            >
                              <MessageMenuIcon item="edit" />
                            </button>
                          )}
                          {(selectionActionState.delete ||
                            selectionActionState.deleteMany ||
                            selectionActionState.deleteOverLimit ||
                            selectionActionState.hide ||
                            selectionOverHideLimit) && (
                            <button
                              type="button"
                              className="text-button selection-action"
                              data-testid="selection-delete"
                              aria-label={t.delete}
                              title={
                                selectionActionState.deleteOverLimit
                                  ? t.deleteManyLimit
                                  : selectionActionState.delete ||
                                      selectionActionState.deleteMany ||
                                      selectionActionState.hide
                                    ? t.delete
                                    : t.hideLimit
                              }
                              disabled={
                                selectionConfirmOpen ||
                                !(
                                  selectionActionState.hide ||
                                  selectionActionState.delete ||
                                  selectionActionState.deleteMany
                                )
                              }
                              onClick={() => {
                                if (selectionActionState.hide)
                                  beginHideSelection();
                                else if (selectionActionState.deleteMany)
                                  beginDeleteSelection();
                                else runSelectionAction(beginDeleteMessage);
                              }}
                            >
                              <MessageMenuIcon item="delete" />
                            </button>
                          )}
                        </div>
                      )}
                      <button
                        className="text-button mobile-back"
                        aria-label={t.back}
                        title={t.back}
                        data-testid="mobile-back"
                        onClick={() => {
                          if (chatHistoryRef.current) window.history.back();
                          else controllerRef.current?.closeActiveChat();
                        }}
                      >
                        <svg
                          aria-hidden="true"
                          viewBox="0 0 24 24"
                          width="24"
                          height="24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M19 12H5M12 19l-7-7 7-7" />
                        </svg>
                      </button>
                      {isSavedChat ? (
                        <div
                          className="contact-name-trigger saved-title"
                          data-testid="saved-chat-title"
                        >
                          <strong>{t.savedMessages}</strong>
                        </div>
                      ) : (
                        <button
                          className="contact-name-trigger"
                          onClick={openActivePeerContactCard}
                        >
                          <strong data-testid="chat-header-name">
                            {
                              peerDisplay(
                                activePeer,
                                chatState.contacts,
                                chatState.peerProfiles,
                              ).label
                            }
                          </strong>
                          <small data-testid="chat-header-sub">
                            {peerDisplay(
                              activePeer,
                              chatState.contacts,
                              chatState.peerProfiles,
                            ).source === "profile"
                              ? `${t.peerNotInContacts} · ${activePeer.slice(-10)}`
                              : activePeer.slice(-10)}
                          </small>
                          <PresenceLabel
                            connectionState={socketState}
                            presence={chatState.presence[activePeer]}
                            language={language}
                            now={presenceClock}
                          />
                        </button>
                      )}
                      <div className="conversation-menu">
                        {!isSavedChat && (
                          <button
                            type="button"
                            className="secondary conversation-menu-toggle call-button"
                            data-testid="call-button"
                            aria-label={
                              socketState === "connected"
                                ? t.callButton
                                : t.callButtonOffline
                            }
                            title={
                              socketState === "connected"
                                ? t.callButton
                                : t.callButtonOffline
                            }
                            disabled={
                              !canStartCall({
                                isSavedChat,
                                connectionState: socketState,
                                phase: callPhase,
                              })
                            }
                            onClick={() => void startCallTo(activePeer)}
                          >
                            <svg
                              aria-hidden="true"
                              focusable="false"
                              viewBox="0 0 24 24"
                              width="20"
                              height="20"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.2 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.96.35 1.9.7 2.8a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.35 1.84.58 2.8.7A2 2 0 0 1 22 16.92z" />
                            </svg>
                          </button>
                        )}
                        <button
                          type="button"
                          className="secondary conversation-menu-toggle"
                          aria-label={t.chatActions}
                          aria-expanded={chatMenuOpen}
                          data-testid="chat-menu"
                          onClick={() => setChatMenuOpen(!chatMenuOpen)}
                        >
                          ⋯
                        </button>
                        {chatMenuOpen && (
                          <div className="conversation-menu-panel">
                            <button
                              type="button"
                              className="secondary"
                              data-testid="chat-menu-search"
                              onClick={() => {
                                setChatMenuOpen(false);
                                chatSearchWindow.open();
                                chatSearchSessionRef.current += 1;
                                chatSearchPeerRef.current = activePeer;
                                chatSearchOpenRef.current = true;
                                chatSearchQueryRef.current = "";
                                chatSearchMatchesRef.current = [];
                                chatSearchMatchesTermRef.current = "";
                                chatSearchNavigatedTermsRef.current.clear();
                                chatSearchIndexRef.current = 0;
                                chatSearchPendingLoadRef.current = null;
                                setChatSearchOpen(true);
                                setChatSearchValue("");
                                setChatSearchTerm("");
                                setChatSearchMatches([]);
                                setChatSearchIndex(0);
                                setChatSearchStatus("");
                              }}
                            >
                              {t.searchChat}
                            </button>
                            {!isSavedChat && (
                              <ChatCallMenuItem
                                label={t.callVideoButton}
                                offlineLabel={t.callButtonOffline}
                                disabled={
                                  !canStartCall({
                                    isSavedChat,
                                    connectionState: socketState,
                                    phase: callPhase,
                                  })
                                }
                                onStartVideo={(video) =>
                                  void startCallTo(activePeer, video)
                                }
                                onClose={() => setChatMenuOpen(false)}
                              />
                            )}
                            {!isSavedChat && (
                              <button
                                type="button"
                                className="secondary"
                                data-testid="chat-menu-contact"
                                onClick={() => {
                                  setChatMenuOpen(false);
                                  openActivePeerContactCard();
                                }}
                              >
                                {Object.hasOwn(chatState.contacts, activePeer)
                                  ? t.contactsOpenCard
                                  : t.contactsAddToContacts}
                              </button>
                            )}
                            {!isSavedChat && (
                              <button
                                type="button"
                                className="secondary"
                                data-testid="copy-peer-id"
                                onClick={() => void copyPeerId()}
                              >
                                {idCopyPeer === activePeer &&
                                idCopyStatus === "copied"
                                  ? t.idCopied
                                  : t.copyPeerId}
                              </button>
                            )}
                            <button
                              type="button"
                              className="secondary"
                              data-testid="clear-chat"
                              onClick={() => {
                                setChatMenuOpen(false);
                                setChatError("");
                                setChatConfirmation({
                                  action: "clear",
                                  peerId: activePeer,
                                  origin: "menu",
                                });
                              }}
                            >
                              {t.clearChatMenu}
                            </button>
                            <button
                              type="button"
                              className="danger"
                              data-testid="delete-chat"
                              onClick={() => {
                                setChatMenuOpen(false);
                                setChatError("");
                                setChatConfirmation({
                                  action: "erase",
                                  peerId: activePeer,
                                  origin: "menu",
                                });
                              }}
                            >
                              {t.deleteChatMenu}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                    {chatSearchOpen && (
                      <>
                        <ChatSearchBar
                          value={chatSearchValue}
                          onChange={setChatSearchValue}
                          onEnter={() => {
                            chatSearchEnterRef.current();
                            if (window.matchMedia("(pointer: coarse)").matches)
                              (
                                document.activeElement as HTMLElement | null
                              )?.blur();
                          }}
                          count={
                            chatSearchMatches.length
                              ? t.searchCount(
                                  chatSearchIndex + 1,
                                  chatSearchMatches.length,
                                )
                              : ""
                          }
                          status={chatSearchStatus}
                          statusIsError={
                            chatSearchStatus === t.searchMinimum ||
                            chatSearchStatus === t.searchEmpty ||
                            chatSearchStatus === t.searchLoadFailed
                          }
                          canEarlier={
                            chatSearchMatches.length > 0 &&
                            chatSearchIndex < chatSearchMatches.length - 1
                          }
                          canLater={chatSearchIndex > 0}
                          onEarlier={() =>
                            scrollToChatSearchMatch(
                              nextSearchIndex(
                                chatSearchIndex,
                                chatSearchMatches.length,
                                1,
                              ),
                            )
                          }
                          onLater={() =>
                            scrollToChatSearchMatch(
                              nextSearchIndex(
                                chatSearchIndex,
                                chatSearchMatches.length,
                                -1,
                              ),
                            )
                          }
                          onClose={closeChatSearch}
                          labels={{
                            query: t.searchPlaceholder,
                            earlier: t.searchEarlierLabel,
                            later: t.searchLater,
                            close: t.searchClose,
                          }}
                        />
                        {showChatSearchContinue && (
                          <button
                            className="secondary chat-search-continue"
                            data-testid="chat-search-continue"
                            onClick={() => void loadOlderForSearch("continue")}
                          >
                            {t.searchEarlier}
                          </button>
                        )}
                      </>
                    )}
                    {idCopyPeer === activePeer && idCopyStatus === "failed" && (
                      <p
                        className="error id-copy-failure"
                        role="alert"
                        data-testid="id-copy-failed"
                      >
                        {t.idCopyFailed}
                        <code data-testid="id-copy-fallback">{activePeer}</code>
                      </p>
                    )}
                    <div
                      className={`message-list${
                        selectionTextReady ? " text-ready" : ""
                      }`}
                      ref={messageListRef}
                    >
                      <div
                        className={`floating-day-label${
                          floatingDayVisible ? " visible" : ""
                        }`}
                        data-testid="floating-day-label"
                        aria-hidden={!floatingDayVisible}
                      >
                        <span
                          style={{
                            transform: `translate(-50%, ${floatingDayOffset}px)`,
                          }}
                        >
                          {floatingDayLabel}
                        </span>
                      </div>
                      {activeChat?.hasMore && !isClearedChat(activeChat) && (
                        <button
                          className="secondary load-more"
                          disabled={activeChat.loadingHistory}
                          onClick={() =>
                            void preserveMessageListPosition(async () => {
                              await controllerRef.current?.loadHistory(
                                activePeer,
                              );
                            })
                          }
                        >
                          {activeChat.loadingHistory ? t.loading : t.loadMore}
                        </button>
                      )}
                      {isSavedChat &&
                        !activeChat?.loadingHistory &&
                        activeMessages.length === 0 &&
                        activeChat?.hasMore === false && (
                          <p
                            className="muted saved-hint"
                            data-testid="saved-hint"
                          >
                            {t.savedHint}
                          </p>
                        )}
                      {isClearedChat(activeChat) && (
                        <p
                          className="muted chat-cleared-notice"
                          data-testid="chat-cleared-notice"
                        >
                          {t.clearedChatNotice}
                        </p>
                      )}
                      {displayMessages.flatMap(
                        ({ message, deletedCount }, index) => [
                          needsDaySeparator(
                            message.createdAt,
                            displayMessages[index - 1]?.message.createdAt,
                          ) && (
                            <div
                              className="day-separator"
                              data-testid="day-separator"
                              key={`${message.id}-day`}
                            >
                              {formatDayLabel(
                                message.createdAt,
                                language,
                                new Date(),
                              )}
                            </div>
                          ),
                          <div
                            className={`message-row ${message.direction}${
                              activeEditId === message.id ? " active" : ""
                            }${
                              selectedIds.includes(message.id)
                                ? " selected"
                                : ""
                            }${selectionMode ? " selecting" : ""}`}
                            data-testid="message-row"
                            data-created-at={message.createdAt}
                            data-replay-id={
                              message.replayId ||
                              (message.deleted
                                ? activeMessages.find(
                                    (original) => original.id === message.id,
                                  )?.replayId
                                : undefined) ||
                              undefined
                            }
                            onPointerDown={(event) => {
                              const plan = messageRowPointerDownPlan({
                                emptyArea: messageRowTargetsEmptyArea(
                                  event.target,
                                  event.currentTarget,
                                ),
                                selectable: isSelectable(message),
                                selectionMode,
                              });
                              if (!plan.trackPointer) return;
                              messagePointerTypesRef.current.set(
                                message.id,
                                event.pointerType,
                              );
                              if (plan.consumeSuppressedClick)
                                messageLongPressHandlersFor(
                                  message.id,
                                ).consumeSuppressedClick();
                              if (plan.startLongPress)
                                messageLongPressHandlersFor(
                                  message.id,
                                ).onPointerDown(event);
                            }}
                            onPointerMove={(event) => {
                              if (
                                !messageRowTargetsEmptyArea(
                                  event.target,
                                  event.currentTarget,
                                )
                              )
                                return;
                              if (!isSelectable(message)) return;
                              messageLongPressHandlersFor(
                                message.id,
                              ).onPointerMove(event);
                            }}
                            onPointerUp={(event) => {
                              if (
                                !messageRowTargetsEmptyArea(
                                  event.target,
                                  event.currentTarget,
                                )
                              )
                                return;
                              if (!isSelectable(message)) return;
                              messageLongPressHandlersFor(
                                message.id,
                              ).onPointerUp(event);
                            }}
                            onPointerCancel={(event) => {
                              if (
                                !messageRowTargetsEmptyArea(
                                  event.target,
                                  event.currentTarget,
                                )
                              )
                                return;
                              if (!isSelectable(message)) return;
                              messageLongPressHandlersFor(
                                message.id,
                              ).onPointerCancel(event);
                            }}
                            onContextMenu={(event) => {
                              if (
                                !messageRowTargetsEmptyArea(
                                  event.target,
                                  event.currentTarget,
                                )
                              )
                                return;
                              if (!isSelectable(message)) return;
                              if (
                                messageRowBlocksContextMenu({
                                  selectionMode,
                                  pointerType:
                                    messagePointerTypesRef.current.get(
                                      message.id,
                                    ),
                                })
                              )
                                event.preventDefault();
                            }}
                            onClick={(event) => {
                              if (
                                !messageRowTargetsEmptyArea(
                                  event.target,
                                  event.currentTarget,
                                )
                              )
                                return;
                              if (!isSelectable(message)) return;
                              const action = messageRowClickAction({
                                selectionMode,
                                pointerType: messagePointerTypesRef.current.get(
                                  message.id,
                                ),
                                suppressedClick: messageLongPressHandlersFor(
                                  message.id,
                                ).consumeSuppressedClick(),
                              });
                              if (action === "ignore") return;
                              if (action === "suppress") {
                                event.preventDefault();
                                event.stopPropagation();
                                return;
                              }
                              if (action === "toggle") {
                                event.preventDefault();
                                event.stopPropagation();
                                toggleMessageSelection(message);
                                return;
                              }
                              openMessageMenu(
                                event,
                                message,
                                event.currentTarget.querySelector<HTMLElement>(
                                  ".message",
                                ),
                              );
                            }}
                          >
                            {selectionMode && isSelectable(message) && (
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={selectedIds.includes(message.id)}
                                aria-label={t.selectAction}
                                className={`message-select-box${
                                  selectedIds.includes(message.id)
                                    ? " checked"
                                    : ""
                                }`}
                                data-testid="message-select-box"
                                onClick={() => toggleMessageSelection(message)}
                              />
                            )}
                            <article
                              data-testid="message"
                              data-status={message.status}
                              data-direction={message.direction}
                              className={`message ${message.direction}${
                                isEditingMessage(editState, message)
                                  ? " message-editing"
                                  : ""
                              }${isCallRecord(message) ? " message-call" : ""}`}
                              onPointerDown={(event) => {
                                messagePointerTypesRef.current.set(
                                  message.id,
                                  event.pointerType,
                                );
                                if (selectionMode) {
                                  messageLongPressHandlersFor(
                                    message.id,
                                  ).consumeSuppressedClick();
                                  return;
                                }
                                if (!isSelectable(message)) return;
                                messageLongPressHandlersFor(
                                  message.id,
                                ).onPointerDown(event);
                              }}
                              onPointerMove={
                                messageLongPressHandlersFor(message.id)
                                  .onPointerMove
                              }
                              onPointerUp={
                                messageLongPressHandlersFor(message.id)
                                  .onPointerUp
                              }
                              onPointerCancel={
                                messageLongPressHandlersFor(message.id)
                                  .onPointerCancel
                              }
                              onContextMenu={(event) => {
                                if (selectionMode) return;
                                const pointerType =
                                  messagePointerTypesRef.current.get(
                                    message.id,
                                  );
                                if (
                                  pointerType === "touch" ||
                                  pointerType === "pen"
                                ) {
                                  event.preventDefault();
                                  return;
                                }
                                if (!isCallRecord(message)) return;
                                event.preventDefault();
                                openMessageMenu(event, message);
                              }}
                              onClickCapture={(event) => {
                                if (!selectionMode) return;
                                if (!(event.target instanceof Element)) return;
                                if (!event.target.closest("a, button")) return;
                                event.preventDefault();
                                event.stopPropagation();
                                toggleMessageSelection(message);
                              }}
                              onClick={(event) => {
                                const suppressed = messageLongPressHandlersFor(
                                  message.id,
                                ).consumeSuppressedClick();
                                if (isCallRecord(message)) {
                                  const interactiveChild =
                                    event.target instanceof Element &&
                                    Boolean(event.target.closest("a, button"));
                                  const action = callRecordClickAction({
                                    selectionMode,
                                    suppressedClick: suppressed,
                                    menuClosing: shouldSuppressMenuOpen(
                                      performance.now(),
                                      suppressMessageMenuOpenUntilRef.current,
                                    ),
                                    canStartCall: recordCallAvailable,
                                    interactiveChild,
                                  });
                                  if (
                                    action === "suppress" ||
                                    action === "toggle"
                                  ) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    if (action === "toggle")
                                      toggleMessageSelection(message);
                                    return;
                                  }
                                  if (action === "call" && activePeer) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    void startCallTo(
                                      activePeer,
                                      message.call!.kind === "video",
                                    );
                                  }
                                  return;
                                }
                                if (suppressed) {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  return;
                                }
                                if (selectionMode) {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  toggleMessageSelection(message);
                                  return;
                                }
                                openMessageMenu(event, message);
                              }}
                            >
                              <ForwardedMark
                                message={message}
                                label={t.forwarded}
                              />
                              {message.replyTo &&
                                !message.deleted &&
                                !message.decryptFailed && (
                                  <MessageQuote
                                    replyRef={message.replyTo}
                                    replyDirection={message.direction}
                                    messages={activeMessages}
                                    myLabel={t.you}
                                    peerLabel={
                                      isSavedChat
                                        ? t.you
                                        : peerDisplay(
                                            activePeer,
                                            chatState.contacts,
                                            chatState.peerProfiles,
                                          ).label
                                    }
                                    isSavedChat={isSavedChat}
                                    missingLabel={t.replyMissing}
                                    deletedLabel={t.messageDeleted}
                                    onJump={highlightQuotedMessage}
                                  />
                                )}
                              <div className="message-text">
                                {message.deleted ? (
                                  <DeletedMessageText
                                    label={deletedMessageLabel(
                                      message.direction,
                                      deletedCount,
                                      isSavedChat,
                                      {
                                        own: t.deletedOwnMessage,
                                        ownPlural: t.deletedOwnMessages,
                                        peer: t.deletedPeerMessage,
                                        peerPlural: t.deletedPeerMessages,
                                        saved: t.savedDeletedMessage,
                                        savedPlural: t.savedDeletedMessages,
                                      },
                                    )}
                                  />
                                ) : message.decryptFailed ? (
                                  t.decryptFailed
                                ) : isCallRecord(message) ? (
                                  <CallRecordView
                                    record={message.call!}
                                    direction={message.direction}
                                    createdAt={message.createdAt}
                                    language={language}
                                    canStartCall={recordCallAvailable}
                                  />
                                ) : (
                                  (() => {
                                    const matches = chatSearchMatches.filter(
                                      (match) => match.messageId === message.id,
                                    );
                                    return splitTextWithSearchMatches(
                                      splitTextWithLinks(message.text),
                                      matches,
                                    ).map((segment, index) => {
                                      const matchIndex = segment.match
                                        ? chatSearchMatches.indexOf(
                                            segment.match,
                                          )
                                        : -1;
                                      const contents = segment.match ? (
                                        <mark
                                          data-testid="search-match"
                                          data-message-id={message.id}
                                          data-match-start={segment.match.start}
                                          className={
                                            matchIndex === chatSearchIndex
                                              ? "search-current"
                                              : undefined
                                          }
                                        >
                                          {segment.value}
                                        </mark>
                                      ) : (
                                        segment.value
                                      );
                                      return segment.href ? (
                                        <a
                                          key={index}
                                          href={segment.href}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          referrerPolicy="no-referrer"
                                          className="message-link"
                                        >
                                          {contents}
                                        </a>
                                      ) : (
                                        <React.Fragment key={index}>
                                          {contents}
                                        </React.Fragment>
                                      );
                                    });
                                  })()
                                )}
                              </div>
                              {(!isCallRecord(message) ||
                                statusText(message) !== "") && (
                                <small data-testid="message-status">
                                  {!isCallRecord(message) &&
                                    new Date(
                                      message.createdAt,
                                    ).toLocaleTimeString(
                                      getLanguageLocale(language),
                                      { hour: "2-digit", minute: "2-digit" },
                                    )}
                                  {!isCallRecord(message) &&
                                    statusText(message) &&
                                    " "}
                                  {statusText(message)}
                                </small>
                              )}
                              {message.edited && !message.deleted && (
                                <EditedMark label={t.edited} />
                              )}
                              {message.status === "error" &&
                                !message.deleted && (
                                  <>
                                    <span className="error">
                                      {errorText(
                                        message.error ?? "send_failed",
                                      )}
                                    </span>
                                    <button
                                      className="text-button"
                                      onClick={() => retryMessage(message)}
                                    >
                                      {t.retry}
                                    </button>
                                  </>
                                )}
                            </article>
                          </div>,
                        ],
                      )}
                    </div>
                    {deleteError && (
                      <p
                        className="error composer-error"
                        data-testid="delete-error"
                        role="alert"
                      >
                        {deleteError}
                      </p>
                    )}
                    {composerError && (
                      <p
                        className="error composer-error"
                        data-testid="composer-error"
                        role="alert"
                      >
                        {composerError}
                      </p>
                    )}
                    {editState && (
                      <EditBanner
                        label={t.editBanner}
                        cancelLabel={t.cancel}
                        onCancel={cancelEdit}
                      />
                    )}
                    {deleteConfirm && !editState && (
                      <DeleteConfirmBar
                        text={
                          deleteConfirm.kind === "hide"
                            ? t.hideConfirm
                            : deleteConfirm.kind === "messages"
                              ? isSavedChat
                                ? t.savedDeleteManyConfirm
                                : t.deleteManyConfirm
                              : isSavedChat
                                ? t.savedDeleteConfirm
                                : t.deleteConfirm
                        }
                        note={
                          deleteConfirm.kind === "hide"
                            ? t.hideConfirmNote
                            : undefined
                        }
                        sendLabel={t.delete}
                        cancelLabel={t.cancel}
                        busy={deleteBusy}
                        cancelDisabled={
                          deleteConfirm.kind === "messages" ? false : deleteBusy
                        }
                        onSend={() =>
                          void (deleteConfirm.kind === "hide"
                            ? confirmHideMessages()
                            : deleteConfirm.kind === "messages"
                              ? confirmDeleteMessages()
                              : confirmDeleteMessage())
                        }
                        onCancel={cancelDeleteMessage}
                      />
                    )}
                    <form
                      className="composer"
                      onSubmit={(event) => void sendMessage(event)}
                    >
                      {replyDraft && !editState && (
                        <div
                          className="reply-banner"
                          data-testid="reply-banner"
                        >
                          <div className="reply-banner-content">
                            <span className="reply-banner-author">
                              {replyDraft.label}
                            </span>
                            <span className="reply-banner-preview">
                              {replyDraft.preview}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="reply-banner-cancel"
                            data-testid="reply-cancel"
                            aria-label={t.replyCancel}
                            onClick={() => setReplyDraft(null)}
                          >
                            ✕
                          </button>
                        </div>
                      )}
                      <textarea
                        ref={composerRef}
                        value={draft}
                        data-testid="message-input"
                        rows={1}
                        maxLength={4000}
                        enterKeyHint={
                          typeof window !== "undefined" &&
                          window.matchMedia(
                            "(hover: none) and (pointer: coarse)",
                          ).matches
                            ? "enter"
                            : "send"
                        }
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape" && editState) {
                            event.preventDefault();
                            cancelEdit();
                            return;
                          }
                          const touchPrimary =
                            typeof window !== "undefined" &&
                            window.matchMedia(
                              "(hover: none) and (pointer: coarse)",
                            ).matches;
                          if (
                            shouldSubmitOnEnter({
                              key: event.key,
                              shiftKey: event.shiftKey,
                              isComposing: event.nativeEvent.isComposing,
                              touchPrimary,
                            })
                          ) {
                            event.preventDefault();
                            void sendMessage();
                          }
                        }}
                        placeholder={t.messagePlaceholder}
                      />
                      {canAttachFile({
                        screen,
                        activePeer,
                        selfId: userId,
                        editing: Boolean(editState),
                      }) && (
                        <>
                          <input
                            ref={filePickerRef}
                            className="file-picker"
                            data-testid="file-picker"
                            type="file"
                            onChange={(event) => {
                              selectFile(
                                event.currentTarget.files?.[0],
                                filePickerPeerRef.current,
                              );
                              event.currentTarget.value = "";
                            }}
                          />
                          <button
                            type="button"
                            className="secondary composer-attach"
                            data-testid="attach-file"
                            aria-label={t.fileAttach}
                            title={t.fileAttach}
                            onClick={() => {
                              filePickerPeerRef.current = activePeer;
                              filePickerRef.current?.click();
                            }}
                          >
                            <svg
                              aria-hidden="true"
                              focusable="false"
                              viewBox="0 0 24 24"
                              width="20"
                              height="20"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <path d="m20.5 11.5-8.9 8.9a5.5 5.5 0 0 1-7.8-7.8l9.2-9.2a3.7 3.7 0 0 1 5.2 5.2l-9.2 9.2a1.8 1.8 0 0 1-2.6-2.6l8.5-8.5" />
                            </svg>
                          </button>
                        </>
                      )}
                      <button
                        data-testid="send-message"
                        className="primary composer-send"
                        aria-label={t.send}
                        disabled={
                          editState
                            ? !canSubmitEdit(editState, draft)
                            : !draft.trim()
                        }
                      >
                        {editState ? (
                          <svg
                            aria-hidden="true"
                            focusable="false"
                            viewBox="0 0 24 24"
                          >
                            <path
                              d="m5 12 4 4L19 6"
                              fill="none"
                              stroke="currentColor"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2.5"
                            />
                          </svg>
                        ) : (
                          <svg
                            aria-hidden="true"
                            focusable="false"
                            viewBox="0 0 24 24"
                          >
                            <path
                              d="M2.5 21.5 22 12 2.5 2.5l2 8.1L16 12l-11.5 1.4-2 8.1Z"
                              fill="currentColor"
                            />
                          </svg>
                        )}
                      </button>
                    </form>
                    {fileError && (
                      <p className="error file-error" role="alert">
                        {fileError}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="muted empty-chat">{t.selectChat}</p>
                )}
              </section>
            </section>
            {chatState.contactsError && !chatState.waking && (
              <p className="error">{t.contactsDecryptError}</p>
            )}
            {chatState.error === "outbox_clear_failed" && (
              <p className="error">{t.outboxClearFailed}</p>
            )}
            {showLogoutConfirmation && !showLogoutSkipWarning && (
              <div
                className="contacts-overlay logout-window"
                role="dialog"
                aria-modal="true"
                aria-label={t.logout}
                data-testid="logout-window"
                aria-labelledby="logout-check-title"
                aria-describedby="logout-check-hint"
              >
                <header className="contacts-header">
                  <button
                    className="text-button"
                    data-testid="logout-back"
                    onClick={cancelLogout}
                    aria-label={t.back}
                    title={t.back}
                  >
                    <svg
                      aria-hidden="true"
                      focusable="false"
                      viewBox="0 0 24 24"
                      width="24"
                      height="24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M19 12H5M12 19l-7-7 7-7" />
                    </svg>
                  </button>
                  <h2>{t.logout}</h2>
                </header>
                <main className="contacts-body confirm-stack">
                  <h2 id="logout-check-title">{t.logoutCheckTitle}</h2>
                  <p id="logout-check-hint">{t.logoutCheckHint}</p>
                  <label>
                    {t.phrase}
                    <textarea
                      data-testid="logout-phrase"
                      rows={4}
                      value={logoutPhrase}
                      onChange={(e) => {
                        setLogoutPhrase(e.target.value);
                        setLogoutError(false);
                      }}
                      autoComplete="off"
                      autoCapitalize="off"
                      spellCheck={false}
                    />
                  </label>
                  {logoutError && (
                    <p
                      className="error"
                      data-testid="logout-error"
                      role="alert"
                    >
                      {t.logoutCheckWrong}
                    </p>
                  )}
                  <button
                    data-testid="logout-verify"
                    className="primary"
                    onClick={verifyAndLogout}
                  >
                    {t.logoutCheckSubmit}
                  </button>
                  <button
                    data-testid="logout-skip"
                    className="danger"
                    onClick={() => {
                      logoutSkipRef.current = true;
                      setShowLogoutSkipWarning(true);
                    }}
                  >
                    {t.logoutSkip}
                  </button>
                  <button className="secondary" onClick={cancelLogout}>
                    {t.cancel}
                  </button>
                </main>
              </div>
            )}
            {showLogoutConfirmation && showLogoutSkipWarning && (
              <div
                className="contacts-overlay logout-window"
                role="dialog"
                aria-modal="true"
                aria-label={t.logout}
                data-testid="logout-window"
                aria-labelledby="logout-skip-warning"
              >
                <header className="contacts-header">
                  <button
                    className="text-button"
                    data-testid="logout-back"
                    onClick={backToLogoutCheck}
                    aria-label={t.back}
                    title={t.back}
                  >
                    <svg
                      aria-hidden="true"
                      focusable="false"
                      viewBox="0 0 24 24"
                      width="24"
                      height="24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M19 12H5M12 19l-7-7 7-7" />
                    </svg>
                  </button>
                  <h2>{t.logout}</h2>
                </header>
                <main className="contacts-body confirm-stack">
                  <p id="logout-skip-warning" className="warning">
                    {t.logoutSkipWarning}
                  </p>
                  <button
                    data-testid="confirm-logout"
                    className="danger"
                    onClick={() => void confirmLogout()}
                  >
                    {t.logoutSkipConfirm}
                  </button>
                  <button className="secondary" onClick={backToLogoutCheck}>
                    {t.back}
                  </button>
                </main>
              </div>
            )}
            {messageMenu && (
              <MessageMenu
                position={messageMenu.position}
                items={getMessageMenuItems({
                  direction: messageMenu.message.direction,
                  deleted: Boolean(messageMenu.message.deleted),
                  hasText: Boolean(messageMenu.message.text.trim()),
                  decryptFailed: Boolean(messageMenu.message.decryptFailed),
                  canReply: canReplyTo(messageMenu.message),
                  canForward: canForward(messageMenu.message),
                  canEdit:
                    canEditMessage(messageMenu.message, userId) && !editState,
                  canDelete:
                    canDeleteMessage(messageMenu.message) && !editState,
                  canSelect: isSelectable(messageMenu.message) && !editState,
                  cleared: Boolean(isClearedChat(activeChat)),
                  isCall: isCallRecord(messageMenu.message),
                })}
                labels={{
                  reply: t.replyAction,
                  forward: t.forwardAction,
                  copy: t.copy,
                  edit: t.edit,
                  delete: t.delete,
                  select: t.selectAction,
                }}
                onAction={(item) => {
                  const message = messageMenu.message;
                  if (item === "forward") {
                    /* The window open waits for the menu entry to be popped. */
                    pendingForwardRef.current = [message];
                    closeMessageMenu();
                    return;
                  }
                  if (item === "select") {
                    pendingSelectRef.current = message;
                    closeMessageMenu();
                    return;
                  }
                  closeMessageMenu();
                  if (item === "reply") {
                    beginReply(message);
                  } else if (item === "copy") {
                    void copyText(message.text);
                  } else if (item === "edit") {
                    beginEdit(message);
                  } else if (item === "delete") {
                    beginDeleteMessage(message);
                  }
                }}
              />
            )}
            {chatConfirmation && (
              <div
                className="confirm-panel confirm-stack"
                role="alertdialog"
                aria-labelledby="delete-chat-message"
                aria-describedby="delete-chat-description"
              >
                <h2 id="delete-chat-message">
                  {chatConfirmation.action === "clear"
                    ? t.clearChatMenu
                    : t.deleteChatMenu}
                </h2>
                <p id="delete-chat-description">
                  {chatConfirmation.action === "clear"
                    ? confirmationIsSavedChat
                      ? t.savedClearChatConfirmation
                      : t.clearChatConfirmation
                    : confirmationIsSavedChat
                      ? t.savedEraseChatConfirmation
                      : t.eraseChatConfirmation}
                </p>
                {chatError && (
                  <p className="error" role="alert" data-testid="chat-error">
                    {chatError}
                  </p>
                )}
                <button
                  data-testid={
                    chatConfirmation.action === "clear"
                      ? "confirm-clear-chat"
                      : "confirm-delete-chat"
                  }
                  className={
                    chatConfirmation.action === "clear" ? "primary" : "danger"
                  }
                  onClick={() => void confirmChatAction()}
                >
                  {chatConfirmation.action === "clear" ? t.clear : t.delete}
                </button>
                <button
                  className="secondary"
                  onClick={() => {
                    setChatConfirmation(null);
                    setChatError("");
                  }}
                >
                  {t.cancel}
                </button>
              </div>
            )}
            <CallLayer
              controller={callController}
              t={t}
              label={(peerId) =>
                peerDisplay(peerId, chatState.contacts, chatState.peerProfiles)
                  .label
              }
              startError={callStartError}
              onClearStartError={() => setCallStartError(null)}
            />
          </>
        )}
        {canShowFilePanel(screen, Boolean(callController)) &&
          callController && (
            <FilePanel
              state={fileState}
              waiting={waitingFile}
              label={
                waitingFile && waitingFileRef.current
                  ? peerDisplay(
                      waitingFileRef.current.peerId,
                      chatState.contacts,
                      chatState.peerProfiles,
                    ).label
                  : fileState.phase === "idle"
                    ? ""
                    : peerDisplay(
                        fileState.peerId,
                        chatState.contacts,
                        chatState.peerProfiles,
                      ).label
              }
              receivedFile={callController.files.getReceivedFile()}
              t={t}
              onCancelWaiting={cancelWaitingFile}
              onCancel={() => callController.files.cancel()}
              onAccept={() => callController.files.accept()}
              onReject={() => callController.files.reject()}
              onDismiss={() => {
                setFileError("");
                callController.files.dismiss();
              }}
            />
          )}
        {(screen === "login" || screen === "create" || screen === "verify") && (
          <button
            className="text-button"
            onClick={() => {
              setHasError(false);
              setScreen(screen === "verify" ? "create" : "welcome");
            }}
          >
            {t.back}
          </button>
        )}
      </section>
    </main>
  );
}

/**
 * “Saved messages” is always the first row, even before any note exists.
 */
function withSavedChat(chats: Chat[], userId: string): Chat[] {
  const saved = chats.find((chat) => chat.peerId === userId);
  const row: Chat = saved ?? {
    peerId: userId,
    messages: [],
    unreadCount: 0,
    hasMore: true,
  };
  /* Your own notes never count as unread. */
  return [
    { ...row, peerId: userId, unreadCount: 0 },
    ...chats.filter((chat) => chat.peerId !== userId),
  ];
}

function Root() {
  const [generation, setGeneration] = useState(0);
  const onLock = React.useCallback(
    () => setGeneration((value) => value + 1),
    [],
  );
  return <App key={generation} onLock={onLock} />;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
registerServiceWorker();

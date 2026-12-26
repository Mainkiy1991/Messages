export type Language = "ru" | "en" | "uk";

export const supportedLanguages = [
  { code: "ru", name: "Русский", locale: "ru-RU" },
  { code: "en", name: "English", locale: "en-US" },
  { code: "uk", name: "Українська", locale: "uk-UA" },
] as const satisfies readonly {
  code: Language;
  name: string;
  locale: string;
}[];

export const languageStorageKey = "messages-lang";

export const strings = {
  ru: {
    notificationsTitle: "Уведомления",
    notificationsBrowserTitle: "В браузере",
    notificationsIntro:
      "Когда сайт закрыт или вкладка не на экране, на устройство могут прийти уведомления о новых сообщениях и входящих звонках. В них нет имени и текста сообщения.",
    notificationsLoading: "Проверяем…",
    notificationsStateOn: "Уведомления включены на этом устройстве.",
    notificationsStateOff: "Уведомления на этом устройстве выключены.",
    notificationsEnable: "Включить",
    notificationsDisable: "Отключить",
    notificationsUnsupported: "Этот браузер не поддерживает уведомления.",
    notificationsServerOff:
      "Уведомления сейчас недоступны: они выключены на сервере.",
    notificationsHomeScreen:
      "На iPhone и iPad уведомления работают только у сайта, добавленного на главный экран. Откройте сайт в Safari, нажмите «Поделиться», выберите «На экран “Домой”», затем откройте приложение с главного экрана и вернитесь сюда.",
    notificationsDenied:
      "Уведомления запрещены в настройках браузера. Разрешите их для этого сайта (значок рядом с адресом), затем вернитесь сюда.",
    notificationsDismissed:
      "Разрешение не получено. Нажмите «Включить» ещё раз и разрешите уведомления.",
    notificationsFailed:
      "Не удалось включить уведомления. Проверьте соединение и попробуйте ещё раз.",
    notificationsUnavailable:
      "Сейчас включить уведомления нельзя: они выключены на сервере.",
    notificationsNote:
      "Доставку гарантирует служба вашего браузера (Google, Mozilla, Apple или Microsoft): уведомления могут приходить с задержкой или не приходить. Эта служба видит, что уведомление отправлено, и когда, но не видит текст сообщений.",
    callStatusIncoming: "Входящий звонок",
    callStatusOutgoing: "Звоним…",
    callStatusConnecting: "Соединяем…",
    callStatusReconnecting: "Восстанавливаем связь…",
    callMinimize: "Свернуть",
    callExpand: "Развернуть",
    callIpHint:
      "Звонок идёт напрямую: собеседник увидит ваш IP-адрес (по нему примерно определяются сеть и город).",
    title: "Messages",
    callButton: "Позвонить",
    callButtonOffline: "Звонок недоступен",
    callVideoButton: "Видеозвонок",
    callIncoming: (name: string) => `Звонит ${name}`,
    callIncomingVideo: (name: string) => `Видеозвонок от ${name}`,
    callOutgoing: (name: string) => `Звоним: ${name}…`,
    callConnecting: (name: string) => `Соединяем с ${name}…`,
    callActive: (name: string) => `Разговор с ${name}`,
    callAccept: "Принять",
    callAcceptVideo: "Принять с видео",
    callAcceptAudio: "Только звук",
    callDecline: "Отклонить",
    callCancel: "Отменить",
    callHangUp: "Завершить",
    callMute: "Выключить микрофон",
    callUnmute: "Включить микрофон",
    callCameraOff: "Выключить камеру",
    callCameraOn: "Включить камеру",
    callRemoteVideoOff: "Нет видео от собеседника",
    callVideoDeclined: "Собеседник принял только звук",
    callLocalVideoLabel: "Ваша камера",
    callClose: "Закрыть",
    callEnd_completed: "Звонок завершён",
    callEnd_cancelled: "Звонивший отменил звонок",
    callEnd_rejected: "Собеседник отклонил звонок",
    callEnd_rejected_elsewhere: "Вы отклонили звонок на другом устройстве",
    callEnd_taken_elsewhere: "Звонок принят на другом устройстве",
    callEnd_missed: "Пропущенный звонок",
    callEnd_no_answer: "Нет ответа",
    callEnd_connect_timeout:
      "Не удалось соединиться. Возможно, сеть не поддерживает прямые звонки",
    callEnd_peer_offline: "Собеседник отключился",
    callEnd_connection_lost: "Связь потеряна",
    callEnd_offline: "Собеседник не в сети",
    callEnd_busy: "Собеседник занят другим звонком",
    callEnd_not_allowed:
      "Звонить можно только тем, с кем вы уже обменялись сообщениями",
    callEnd_rate_limited: "Слишком много звонков подряд. Подождите минуту",
    callEnd_clock:
      "Время на вашем устройстве сильно отличается от точного. Проверьте часы",
    callEnd_gone: "Звонок уже недоступен",
    callEnd_failed: "Не удалось выполнить звонок",
    callErr_micDenied:
      "Нет доступа к микрофону. Разрешите его в настройках браузера и повторите",
    callErr_micUnavailable: "Микрофон не найден или занят другим приложением",
    callErr_cameraDenied:
      "Нет доступа к камере. Разрешите камеру в настройках браузера",
    callErr_cameraUnavailable:
      "Камера не найдена или занята другим приложением",
    callErr_unsupported: "Этот браузер не поддерживает звонки",
    callRecordDoneOut: "Исходящий звонок",
    callRecordDoneIn: "Входящий звонок",
    callRecordMissedIn: "Пропущенный звонок",
    callRecordMissedOut: "Звонок без ответа",
    callRecordDeclined: "Отклонённый звонок",
    callRecordFailed: "Не удалось соединиться",
    create: "Создать аккаунт",
    login: "Войти по сид-фразе",
    welcome: "Добро пожаловать",
    createTitle: "Создание аккаунта",
    words: "Количество слов",
    twelve: "12 слов",
    twentyFour: "24 слова",
    warning:
      "Запишите фразу на бумаге и храните в безопасном месте. Никому её не показывайте. При потере восстановить аккаунт невозможно.",
    saved: "Я сохранил(а) фразу",
    next: "Продолжить",
    verify: "Проверка фразы",
    enterWord: (n: number) => `Введите слово №${n}`,
    finish: "Завершить создание",
    loginTitle: "Вход по сид-фразе",
    phrase: "Сид-фраза",
    signIn: "Войти",
    invalid: "Неверная сид-фраза. Проверьте слова и попробуйте снова.",
    loggingIn: "Входим…",
    registrationNetworkError:
      "Не удалось связаться с сервером. Проверьте интернет и попробуйте ещё раз. Данные не сохранены.",
    registrationError: "Не удалось войти. Попробуйте ещё раз.",
    deviceRevokedNotice:
      "Этот вход завершён на другом устройстве. Войдите снова по сид-фразе.",
    loginNotConfirmedNotice:
      "Не удалось подтвердить вход на этом устройстве. Войдите снова по сид-фразе.",
    previousLogoutReason: (code: string) => `Предыдущий выход: код ${code}`,
    logoutReasonSuffix: (code: string) => `(код: ${code})`,
    chats: "Чаты",
    profile: "Профиль",
    lockNow: "Заблокировать",
    profileMe: "Мой профиль",
    profileNameLabel: "Имя",
    profileAboutLabel: "О себе (необязательно)",
    profileSaved: "Сохранено",
    profileHint:
      "Имя и «О себе» увидят люди, которым вы пишете или которых добавили в контакты. Показанное человеку скрыть уже нельзя. Имя — просто подпись: оно не доказывает, кто вы.",
    profileNotLoaded: "Профиль ещё не загружен.",
    profileLoadFailed:
      "Не удалось загрузить профиль. Проверьте связь и повторите.",
    profileErrorNameRequired: "Введите имя.",
    profileErrorNameTooLong: "Имя не длиннее 64 символов.",
    profileErrorAboutTooLong: "«О себе» не длиннее 200 символов.",
    profileErrorInvalidChars:
      "Уберите из текста невидимые или управляющие символы.",
    profileErrorSaveFailed: "Не удалось сохранить профиль. Попробуйте ещё раз.",
    createChat: "Создать чат",
    connectionError: "Ошибка подключения",
    userId: "Мой ID",
    copy: "Копировать",
    copied: "Скопировано",
    copyPeerId: "Скопировать ID",
    idCopied: "ID скопирован",
    idCopyFailed:
      "Не удалось скопировать автоматически. Выделите и скопируйте ID вручную:",
    contactsTitle: "Контакты",
    contactsPickTitle: "Выбрать контакт",
    contactsPickEmpty: "Контактов пока нет. Создайте чат по ID.",
    newChatFromContacts: "Из контактов",
    newChatById: "По ID",
    contactsAddToContacts: "Добавить в контакты",
    contactsNotInContacts: "Нет в ваших контактах",
    contactsOpenCard: "Карточка контакта",
    contactsAdd: "Добавить контакт",
    contactsAdding: "Добавляем…",
    contactsId: "ID контакта",
    contactsName: "Имя",
    peerNotInContacts: "нет в контактах",
    peerProfileName: "Имя в профиле",
    peerProfileAbout: "О себе",
    contactsNoteLabel: "Описание (необязательно)",
    contactsNoteHint: "Кто это и зачем добавлен",
    contactsCopyId: "Копировать ID",
    contactsCount: (n: number) => `${n} из 200`,
    contactsNoNote: "Описания нет",
    contactsMyNote: "Моё описание",
    contactsWrite: "Написать",
    contactsEditName: "Изменить имя",
    contactsEditNote: "Изменить описание",
    contactsSave: "Сохранить",
    contactsRemove: "Убрать из контактов",
    contactsRemovePrompt:
      "Убрать контакт из списка? Чат и сообщения останутся, но имя в чате пропадёт: останется только конец ID.",
    contactsRemoveConfirm: "Убрать",
    contactsEmpty: "Контактов пока нет. Добавьте контакт по ID.",
    contactsLoading: "Загружаем контакты…",
    contactsLoadFailed:
      "Не удалось загрузить контакты. Проверьте соединение и откройте экран ещё раз.",
    contactsErrorInvalidId:
      "Неверный ID: нужно 64 символа (цифры 0–9 и буквы a–f).",
    contactsErrorOwnId:
      "Это ваш собственный ID. «Избранное» добавлять в контакты не нужно.",
    contactsErrorNotLoaded:
      "Контакты ещё не загрузились. Подождите или обновите страницу.",
    contactsErrorNameRequired: "Введите имя.",
    contactsErrorNameTooLong: "Имя длиннее 64 символов.",
    contactsErrorNameInvalid: "В имени есть недопустимые символы.",
    contactsErrorNoteTooLong: "Описание длиннее 200 символов.",
    contactsErrorNoteInvalid: "В описании есть недопустимые символы.",
    contactsErrorNotContact: "Этого контакта больше нет в списке.",
    contactsErrorAlreadyContact: "Этот контакт уже есть в списке.",
    contactsErrorLimit: "Достигнут предел: 1000 контактов.",
    contactsErrorBookLarge:
      "Список контактов заполнен, добавить больше нельзя. Уберите ненужные контакты.",
    contactsErrorUserNotFound: "Пользователь с таким ID не найден.",
    contactsErrorBadPeerKey:
      "Не удалось проверить ключи этого пользователя. Проверьте ID.",
    contactsErrorServer: "Сервер недоступен. Проверьте соединение и повторите.",
    contactsErrorSave: "Не удалось сохранить. Повторите попытку.",
    logout: "Выйти",
    logoutCheckTitle: "Перед выходом проверим сид-фразу",
    logoutCheckHint:
      "Введите всю сид-фразу этого аккаунта. После выхода войти можно только с ней, восстановить её нельзя.",
    logoutCheckSubmit: "Проверить и выйти",
    logoutCheckWrong:
      "Эта фраза не подходит к вашему аккаунту. Проверьте слова и порядок.",
    logoutSkip: "Выйти без проверки",
    logoutSkipWarning:
      "Если вы не помните сид-фразу, после выхода вы не сможете войти в этот аккаунт. Потеря фразы означает потерю аккаунта и переписки: восстановить доступ невозможно. Убедитесь, что фраза записана в надёжном месте.",
    logoutSkipConfirm: "Всё равно выйти",
    confirm: "Выйти",
    cancel: "Отмена",
    clearChatMenu: "Очистить чат",
    deleteChatMenu: "Удалить чат",
    chatActions: "Действия чата",
    clear: "Очистить",
    clearChatConfirmation:
      "Переписка очистится только у вас, на всех ваших устройствах, а пустой чат останется в списке. Сообщения останутся на сервере и у собеседника. Неотправленные сообщения этого чата тоже будут удалены.",
    savedClearChatConfirmation:
      "Заметки очистятся только у вас, на всех ваших устройствах, а «Избранное» останется в списке. Сообщения останутся на сервере. Неотправленные заметки тоже будут удалены.",
    eraseChatConfirmation:
      "Чат будет убран из вашего списка на всех устройствах, а на сервере будут стёрты все ваши сообщения. Сообщения собеседника не затрагиваются; у него останется строка «Собеседник удалил сообщения». Гарантий нет: собеседник мог прочитать, скопировать или сфотографировать сообщения раньше; хостинг может ограниченное время хранить резервные копии; изменённый клиент мог сохранить текст. Метаданные переписки останутся. Неотправленные сообщения этого чата тоже будут удалены.",
    savedEraseChatConfirmation:
      "Заметки очистятся на всех ваших устройствах, а все ваши сообщения будут стёрты на сервере. «Избранное» останется в списке. Гарантий нет: текст могли прочитать, скопировать или сфотографировать раньше; хостинг может ограниченное время хранить резервные копии; изменённый клиент мог сохранить текст. Метаданные останутся. Неотправленные заметки тоже будут удалены.",
    clearChatFailed:
      "Не удалось очистить чат. Проверьте соединение и попробуйте ещё раз.",
    savedClearChatFailed:
      "Не удалось очистить заметки. Проверьте соединение и попробуйте ещё раз.",
    eraseChatFailed:
      "Не удалось удалить чат. Проверьте соединение и попробуйте ещё раз.",
    savedEraseChatFailed:
      "Не удалось удалить заметки. Проверьте соединение и попробуйте ещё раз.",
    outboxClearFailed:
      "Чат скрыт, но не удалось очистить очередь сообщений. Перезагрузите страницу и попробуйте снова.",
    delete: "Удалить",
    back: "Назад",
    language: "Язык",
    serverUnavailable: "Сервер недоступен, попробуйте позже",
    connected: "подключено",
    connecting: "подключение…",
    offline: "нет связи",
    peerId: "ID собеседника",
    newChat: "Новый чат",
    invalidId: "Введите ID из 64 строчных hex-символов.",
    savedMessages: "Избранное",
    savedHint:
      "Заметки для себя. Они хранятся зашифрованными и доступны на всех ваших устройствах.",
    userNotFound: "Пользователь не найден — он должен хотя бы раз войти.",
    badPeerKey: "Не удалось проверить ключ пользователя.",
    decryptFailed: "Не удалось расшифровать сообщение",
    sendFailed: "Не удалось отправить сообщение.",
    invalidText: "Сообщение должно содержать от 1 до 4000 символов.",
    replyAction: "Ответить",
    replyCancel: "Отменить ответ",
    replyMissing: "Сообщение не загружено",
    forwardAction: "Переслать",
    forwardTitle: "Переслать в…",
    forwarded: "Переслано",
    forwardClose: "Закрыть",
    forwardLimit: "Не больше 30 сообщений за раз",
    forwardedPartial: (sent: number, total: number) =>
      `Переслано ${sent} из ${total}`,
    selectAction: "Выбрать",
    selectedCount: (count: number) => `Выбрано ${count}`,
    selectCancel: "Отменить выбор",
    edit: "Изменить",
    editBanner: "Правка сообщения",
    edited: "изменено",
    editLimit: "Это сообщение уже изменено максимальное число раз",
    editNotEditable: "Это сообщение нельзя изменить",
    editPending: "Дождитесь отправки сообщения",
    editMessageDeleted: "Сообщение уже удалено",
    editUnknownMessage:
      "Сообщение не найдено. Обновите страницу и попробуйте снова.",
    deleteMessage: "Удалить сообщение",
    deleteConfirm:
      "Удалить это сообщение? Его текст будет стёрт на сервере и у собеседника. Гарантий нет: собеседник мог уже прочитать или сохранить сообщение.",
    savedDeleteConfirm:
      "Удалить эту заметку? Её текст будет стёрт на сервере. Гарантий нет: текст могли прочитать, скопировать или сфотографировать раньше; хостинг может ограниченное время хранить резервные копии; изменённый клиент мог сохранить текст.",
    deleteManyConfirm:
      "Удалить выбранные сообщения? Их текст будет стёрт на сервере и у собеседника. Гарантий нет: он мог уже прочитать или сохранить их.",
    savedDeleteManyConfirm:
      "Удалить выбранные заметки? Их текст будет стёрт на сервере. Гарантий нет: их могли прочитать или скопировать раньше.",
    deleteManyLimit: "Не больше 30 своих сообщений за раз",
    deleteManyFailed: "Удалены не все сообщения. Попробуйте ещё раз.",
    hideConfirm: "Удалить выбранные сообщения только у вас?",
    hideConfirmNote: "У собеседника они останутся.",
    hideFailed: "Не удалось удалить сообщения. Попробуйте ещё раз.",
    hideLimit: "Не больше 100 сообщений за раз",
    deletePending: "Подождите: удаление уже идёт",
    deleteNotDeletable: "Это сообщение нельзя удалить",
    deletedOwnMessage: "Вы удалили сообщение",
    deletedOwnMessages: "Вы удалили сообщения",
    deletedPeerMessage: "Собеседник удалил сообщение",
    deletedPeerMessages: "Собеседник удалил сообщения",
    savedDeletedMessage: "Вы удалили сообщение",
    savedDeletedMessages: "Вы удалили сообщения",
    messageDeleted: "Сообщение удалено",
    sending: "отправляется",
    sent: "отправлено",
    delivered: "доставлено",
    read: "прочитано",
    failed: "ошибка",
    retry: "Повторить",
    send: "Отправить",
    messagePlaceholder: "Сообщение",
    noMessages: "Нет сообщений",
    clearedChat: "Чат очищен",
    clearedChatNotice: "Вы очистили чат",
    you: "Вы",
    selectChat: "Выберите чат или создайте новый.",
    contactName: "Имя (необязательно)",
    newChatNameHint: "Если указать имя, контакт сохранится в ваших контактах.",
    contactSaveFailed: "Не удалось сохранить имя",
    contactsDecryptError:
      "Не удалось загрузить контакты. Для чатов показаны ID.",
    loadMore: "Загрузить ещё",
    loading: "Загрузка…",
    presenceOnline: "в сети",
    pinTitle: "PIN",
    autoLock: "Автоблокировка",
    autoLockOff: "Выключено",
    autoLockMinutes: (count: number) =>
      `${count} ${count % 10 === 1 && count % 100 !== 11 ? "минута" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "минуты" : "минут"}`,
    autoLockHours: (count: number) =>
      `${count} ${count % 10 === 1 && count % 100 !== 11 ? "час" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "часа" : "часов"}`,
    devicesTitle: "Устройства",
    devicesHint:
      "Устройства, на которых выполнен вход в ваш аккаунт. Завершённое устройство больше не сможет входить: чтобы войти снова, нужна сид-фраза.",
    devicesLoading: "Загружаем список…",
    devicesCurrent: "Это устройство",
    devicesUnknown: "неизвестно",
    devicesUnknownLabel: "Неизвестное устройство",
    devicesLastSeen: "Последняя активность:",
    devicesCreated: "Добавлено:",
    devicesRevoke: "Завершить",
    devicesRevokeConfirmTitle: "Завершить вход на этом устройстве?",
    devicesRevokeOthers: "Завершить все остальные",
    devicesRevokeOthersConfirmTitle:
      "Завершить вход на всех остальных устройствах?",
    devicesNotice: "Вход на устройстве завершён.",
    devicesOthersNotice: "Вход на остальных устройствах завершён.",
    devicesLoadError:
      "Не удалось загрузить список устройств. Проверьте связь и попробуйте ещё раз.",
    devicesRevokeError: "Не удалось завершить вход. Попробуйте ещё раз.",
    devicesRateLimited: "Слишком много попыток, подождите минуту.",
    devicesRetry: "Повторить",
    pinNew: "Новый PIN",
    pinConfirm: "Повторите PIN",
    pinCurrent: "Текущий PIN",
    pinHint:
      "Рекомендуем 8 и больше символов, лучше с буквами. Короткий PIN можно подобрать. PIN защищает ключи только на этом устройстве: на других устройствах задайте свой. Он не защищает от того, кто знает сид-фразу. Не используйте PIN от банка и других сервисов.",
    pinEnable: "Включить PIN",
    pinInstallSubmit: "Установить",
    pinChange: "Сменить PIN",
    pinChangeSubmit: "Сменить",
    pinDisable: "Отключить PIN",
    pinDisableSubmit: "Отключить",
    pinUnlock: "Разблокировать",
    pinUnlockTitle: "Для разблокировки введите PIN",
    pinInstalling: "Установка…",
    pinChanging: "Смена…",
    pinDisabling: "Отключение…",
    pinUnlocking: "Разблокировка…",
    pinOperationFailed: "Не удалось выполнить операцию",
    pinCheckFailed: "Не удалось проверить PIN. Попробуйте ещё раз",
    pinIncorrect: "Неверный PIN",
    pinTooShort: "PIN короче 6 символов",
    pinMismatch: "PIN-коды не совпадают",
    pinCountdown: (time: string) => `Подождите ${time}`,
    pinQueueConfirm: (count: number) =>
      `${count} неотправленных сообщений будут удалены. Продолжить?`,
    forgotPin: "Забыли PIN?",
    forgotFinish: "Завершить сессию",
    forgotConfirm:
      "Без PIN продолжить текущую сессию невозможно. Чтобы снова получить доступ к чатам, необходимо войти в аккаунт с помощью сид-фразы (12 или 24 слова).\n\nУбедитесь, что у вас есть доступ к сид-фразе, прежде чем продолжить. Все сообщения останутся на сервере и будут восстановлены после повторного входа.\n\nЗавершить текущую сессию?",
  },
  en: {
    notificationsTitle: "Notifications",
    notificationsBrowserTitle: "In this browser",
    notificationsIntro:
      "When the site is closed or its tab is out of view, your device may show notifications for new messages and incoming calls. They contain no sender name or message text.",
    notificationsLoading: "Checking…",
    notificationsStateOn: "Notifications are on for this device.",
    notificationsStateOff: "Notifications are off for this device.",
    notificationsEnable: "Enable",
    notificationsDisable: "Turn off",
    notificationsUnsupported: "This browser does not support notifications.",
    notificationsServerOff:
      "Notifications are currently unavailable because they are turned off on the server.",
    notificationsHomeScreen:
      "On iPhone and iPad, notifications work only for a site added to the Home Screen. Open the site in Safari, tap Share, choose “Add to Home Screen”, then open it from the Home Screen and return here.",
    notificationsDenied:
      "Notifications are blocked in your browser settings. Allow them for this site using the icon next to the address, then return here.",
    notificationsDismissed:
      "Permission was not granted. Tap “Enable” again and allow notifications.",
    notificationsFailed:
      "Could not enable notifications. Check your connection and try again.",
    notificationsUnavailable:
      "Notifications cannot be enabled right now because they are turned off on the server.",
    notificationsNote:
      "Delivery depends on your browser service (Google, Mozilla, Apple, or Microsoft). Notifications may be delayed or may not arrive. The service can see that a notification was sent and when, but it cannot see message text.",
    callStatusIncoming: "Incoming call",
    callStatusOutgoing: "Calling…",
    callStatusConnecting: "Connecting…",
    callStatusReconnecting: "Reconnecting…",
    callMinimize: "Minimize",
    callExpand: "Expand",
    callIpHint:
      "The call connects directly: the other person will see your IP address, which roughly reveals your network and city.",
    title: "Messages",
    callButton: "Call",
    callButtonOffline: "Calling is unavailable",
    callVideoButton: "Video call",
    callIncoming: (name: string) => `${name} is calling`,
    callIncomingVideo: (name: string) => `Video call from ${name}`,
    callOutgoing: (name: string) => `Calling ${name}…`,
    callConnecting: (name: string) => `Connecting to ${name}…`,
    callActive: (name: string) => `In a call with ${name}`,
    callAccept: "Answer",
    callAcceptVideo: "Accept with video",
    callAcceptAudio: "Audio only",
    callDecline: "Decline",
    callCancel: "Cancel",
    callHangUp: "End call",
    callMute: "Mute microphone",
    callUnmute: "Unmute microphone",
    callCameraOff: "Turn camera off",
    callCameraOn: "Turn camera on",
    callRemoteVideoOff: "No video from the other person",
    callVideoDeclined: "The other person joined with audio only",
    callLocalVideoLabel: "Your camera",
    callClose: "Close",
    callEnd_completed: "Call ended",
    callEnd_cancelled: "The caller cancelled the call",
    callEnd_rejected: "The call was declined",
    callEnd_rejected_elsewhere: "You declined the call on another device",
    callEnd_taken_elsewhere: "Answered on another device",
    callEnd_missed: "Missed call",
    callEnd_no_answer: "No answer",
    callEnd_connect_timeout:
      "Could not connect. Your network may not allow direct calls",
    callEnd_peer_offline: "The other person went offline",
    callEnd_connection_lost: "Connection lost",
    callEnd_offline: "The other person is offline",
    callEnd_busy: "The other person is on another call",
    callEnd_not_allowed:
      "You can only call people you have exchanged messages with",
    callEnd_rate_limited: "Too many calls in a row. Wait a minute",
    callEnd_clock: "Your device clock is off. Check the time settings",
    callEnd_gone: "The call is no longer available",
    callEnd_failed: "The call failed",
    callErr_micDenied:
      "No microphone access. Allow it in your browser settings and try again",
    callErr_micUnavailable: "No microphone found, or it is used by another app",
    callErr_cameraDenied:
      "No camera access. Allow the camera in your browser settings",
    callErr_cameraUnavailable: "Camera not found or used by another app",
    callErr_unsupported: "This browser does not support calls",
    callRecordDoneOut: "Outgoing call",
    callRecordDoneIn: "Incoming call",
    callRecordMissedIn: "Missed call",
    callRecordMissedOut: "Unanswered call",
    callRecordDeclined: "Declined call",
    callRecordFailed: "Call failed",
    create: "Create account",
    login: "Sign in with seed phrase",
    welcome: "Welcome",
    createTitle: "Create account",
    words: "Number of words",
    twelve: "12 words",
    twentyFour: "24 words",
    warning:
      "Write the phrase on paper and keep it safe. Never show it to anyone. If it is lost, the account cannot be recovered.",
    saved: "I have saved the phrase",
    next: "Continue",
    verify: "Verify phrase",
    enterWord: (n: number) => `Enter word #${n}`,
    finish: "Finish account setup",
    loginTitle: "Sign in with seed phrase",
    phrase: "Seed phrase",
    signIn: "Sign in",
    invalid: "Invalid seed phrase. Check the words and try again.",
    loggingIn: "Signing in…",
    registrationNetworkError:
      "Could not reach the server. Check your internet connection and try again. No data was saved.",
    registrationError: "Could not sign in. Please try again.",
    deviceRevokedNotice:
      "This sign-in ended on another device. Sign in again with your seed phrase.",
    loginNotConfirmedNotice:
      "Could not confirm sign-in on this device. Sign in again with your seed phrase.",
    previousLogoutReason: (code: string) => `Previous sign-out: code ${code}`,
    logoutReasonSuffix: (code: string) => `(code: ${code})`,
    chats: "Chats",
    profile: "Profile",
    lockNow: "Lock",
    profileMe: "My profile",
    profileNameLabel: "Name",
    profileAboutLabel: "About me (optional)",
    profileSaved: "Saved",
    profileHint:
      "People you write to or add to your contacts will see your name and “About me”. Once someone has seen them, you can’t hide them again. A name is just a label: it doesn’t prove who you are.",
    profileNotLoaded: "Your profile hasn’t loaded yet.",
    profileLoadFailed:
      "Couldn’t load your profile. Check your connection and try again.",
    profileErrorNameRequired: "Enter a name.",
    profileErrorNameTooLong: "The name can be up to 64 characters.",
    profileErrorAboutTooLong: "“About me” can be up to 200 characters.",
    profileErrorInvalidChars:
      "Remove invisible or control characters from the text.",
    profileErrorSaveFailed: "Couldn’t save your profile. Please try again.",
    createChat: "Create chat",
    connectionError: "Connection error",
    userId: "My ID",
    copy: "Copy",
    copied: "Copied",
    copyPeerId: "Copy ID",
    idCopied: "ID copied",
    idCopyFailed:
      "Could not copy automatically. Select and copy the ID manually:",
    contactsTitle: "Contacts",
    contactsPickTitle: "Choose a contact",
    contactsPickEmpty: "No contacts yet. Start a chat by ID.",
    newChatFromContacts: "From contacts",
    newChatById: "By ID",
    contactsAddToContacts: "Add to contacts",
    contactsNotInContacts: "Not in your contacts",
    contactsOpenCard: "Contact card",
    contactsAdd: "Add contact",
    contactsAdding: "Adding…",
    contactsId: "Contact ID",
    contactsName: "Name",
    peerNotInContacts: "not in contacts",
    peerProfileName: "Profile name",
    peerProfileAbout: "About",
    contactsNoteLabel: "Description (optional)",
    contactsNoteHint: "Who they are and why you added them",
    contactsCopyId: "Copy ID",
    contactsCount: (n: number) => `${n} of 200`,
    contactsNoNote: "No description",
    contactsMyNote: "My description",
    contactsWrite: "Message",
    contactsEditName: "Edit name",
    contactsEditNote: "Edit description",
    contactsSave: "Save",
    contactsRemove: "Remove from contacts",
    contactsRemovePrompt:
      "Remove this contact? The chat and messages stay, but the name disappears from the chat: only the end of the ID remains.",
    contactsRemoveConfirm: "Remove",
    contactsEmpty: "No contacts yet. Add a contact by ID.",
    contactsLoading: "Loading contacts…",
    contactsLoadFailed:
      "Could not load contacts. Check your connection and reopen this screen.",
    contactsErrorInvalidId:
      "Invalid ID: it must be 64 characters (digits 0–9 and letters a–f).",
    contactsErrorOwnId:
      "This is your own ID. You don't need to add Favorites to contacts.",
    contactsErrorNotLoaded:
      "Contacts have not loaded yet. Wait or refresh the page.",
    contactsErrorNameRequired: "Enter a name.",
    contactsErrorNameTooLong: "Name is longer than 64 characters.",
    contactsErrorNameInvalid: "Name contains invalid characters.",
    contactsErrorNoteTooLong: "Description is longer than 200 characters.",
    contactsErrorNoteInvalid: "Description contains invalid characters.",
    contactsErrorNotContact: "This contact is no longer in the list.",
    contactsErrorAlreadyContact: "This contact is already in the list.",
    contactsErrorLimit: "Contact limit reached: 1,000 contacts.",
    contactsErrorBookLarge:
      "The contact list is full. Remove contacts you no longer need.",
    contactsErrorUserNotFound: "No user was found with this ID.",
    contactsErrorBadPeerKey: "Could not verify this user's keys. Check the ID.",
    contactsErrorServer:
      "Server unavailable. Check your connection and try again.",
    contactsErrorSave: "Could not save. Please try again.",
    logout: "Sign out",
    logoutCheckTitle: "Check your seed phrase before signing out",
    logoutCheckHint:
      "Enter the full seed phrase of this account. After signing out, it is the only way back in, and it cannot be recovered.",
    logoutCheckSubmit: "Verify and sign out",
    logoutCheckWrong:
      "This phrase does not match your account. Check the words and their order.",
    logoutSkip: "Sign out without checking",
    logoutSkipWarning:
      "If you do not remember your seed phrase, you will not be able to sign in to this account again. Losing the phrase means losing the account and its history: there is no recovery. Make sure the phrase is stored somewhere safe.",
    logoutSkipConfirm: "Sign out anyway",
    confirm: "Sign out",
    cancel: "Cancel",
    clearChatMenu: "Clear chat",
    deleteChatMenu: "Delete chat",
    chatActions: "Chat actions",
    clear: "Clear",
    clearChatConfirmation:
      "The conversation will be cleared only for you, on all your devices, and the empty chat will remain in your chat list. Messages will remain on the server and with the other person. Unsent messages in this chat will also be deleted.",
    savedClearChatConfirmation:
      "Your notes will be cleared only for you, on all your devices, and Saved messages will remain in your chat list. Messages will remain on the server. Unsent notes will also be deleted.",
    eraseChatConfirmation:
      "The chat will be removed from your chat list on all your devices, and all your messages in it will be erased from the server. The other person's messages are not affected; they will see “The other person deleted these messages” in their place. Nothing is guaranteed: they may have read, copied, or photographed messages earlier; the host may keep backups for a limited time; a modified client may have saved the text. Conversation metadata remains. Unsent messages in this chat will also be deleted.",
    savedEraseChatConfirmation:
      "Your notes will be cleared on all your devices, and all your messages in this chat will be erased from the server. Saved messages will remain in your chat list. Nothing is guaranteed: the text may have been read, copied, or photographed earlier; the host may keep backups for a limited time; a modified client may have saved the text. Metadata remains. Unsent notes will also be deleted.",
    clearChatFailed:
      "Could not clear the chat. Check your connection and try again.",
    savedClearChatFailed:
      "Could not clear your notes. Check your connection and try again.",
    eraseChatFailed:
      "Could not delete the chat. Check your connection and try again.",
    savedEraseChatFailed:
      "Could not delete your notes. Check your connection and try again.",
    outboxClearFailed:
      "The chat was hidden, but its queued messages could not be cleared. Reload the page and try again.",
    delete: "Delete",
    back: "Back",
    language: "Language",
    serverUnavailable: "Server unavailable, try again later",
    connected: "connected",
    connecting: "connecting…",
    offline: "offline",
    peerId: "Contact ID",
    newChat: "New chat",
    invalidId: "Enter a 64-character lowercase hex ID.",
    savedMessages: "Saved messages",
    savedHint:
      "Notes to yourself. They are stored encrypted and available on all your devices.",
    userNotFound: "User not found. They need to sign in at least once.",
    badPeerKey: "Could not verify this user's key.",
    decryptFailed: "Could not decrypt message",
    sendFailed: "Message could not be sent.",
    invalidText: "Message must contain 1 to 4000 characters.",
    replyAction: "Reply",
    replyCancel: "Cancel reply",
    replyMissing: "Message not loaded",
    forwardAction: "Forward",
    forwardTitle: "Forward to…",
    forwarded: "Forwarded",
    forwardClose: "Close",
    forwardLimit: "No more than 30 messages at a time",
    forwardedPartial: (sent: number, total: number) =>
      `Forwarded ${sent} of ${total}`,
    selectAction: "Select",
    selectedCount: (count: number) => `Selected ${count}`,
    selectCancel: "Cancel selection",
    edit: "Edit",
    editBanner: "Editing message",
    edited: "edited",
    editLimit:
      "This message has already been edited the maximum number of times",
    editNotEditable: "This message cannot be edited",
    editPending: "Wait until the message is sent",
    editMessageDeleted: "The message was already deleted",
    editUnknownMessage:
      "The message was not found. Reload the page and try again.",
    deleteMessage: "Delete message",
    deleteConfirm:
      "Delete this message? Its text will be erased on the server and for the other person. Nothing is guaranteed: they may have already read or saved the message.",
    savedDeleteConfirm:
      "Delete this note? Its text will be erased on the server. Nothing is guaranteed: the text may have been read, copied, or photographed earlier; the host may keep backups for a limited time; a modified client may have saved it.",
    deleteManyConfirm:
      "Delete the selected messages? Their text will be erased on the server and for the other person. No guarantees: they may already have read or saved them.",
    savedDeleteManyConfirm:
      "Delete the selected notes? Their text will be erased on the server. No guarantees: they may have been read or copied earlier.",
    deleteManyLimit: "No more than 30 of your messages at a time",
    deleteManyFailed: "Not all messages were deleted. Please try again.",
    hideConfirm: "Delete the selected messages only for you?",
    hideConfirmNote: "They will stay with the other person.",
    hideFailed: "Could not delete the messages. Please try again.",
    hideLimit: "No more than 100 messages at a time",
    deletePending: "Wait: the deletion is already in progress",
    deleteNotDeletable: "This message cannot be deleted",
    deletedOwnMessage: "You deleted this message",
    deletedOwnMessages: "You deleted these messages",
    deletedPeerMessage: "The other person deleted this message",
    deletedPeerMessages: "The other person deleted these messages",
    savedDeletedMessage: "You deleted this message",
    savedDeletedMessages: "You deleted these messages",
    messageDeleted: "Message deleted",
    sending: "sending",
    sent: "sent",
    delivered: "delivered",
    read: "read",
    failed: "failed",
    retry: "Retry",
    send: "Send",
    messagePlaceholder: "Message",
    noMessages: "No messages",
    clearedChat: "Chat cleared",
    clearedChatNotice: "You cleared this chat",
    you: "You",
    selectChat: "Select a chat or start a new one.",
    contactName: "Name (optional)",
    newChatNameHint:
      "If you add a name, the contact is saved to your contacts.",
    contactSaveFailed: "Could not save contact name",
    contactsDecryptError: "Could not load contacts. Chats are shown with IDs.",
    loadMore: "Load more",
    loading: "Loading…",
    presenceOnline: "online",
    pinTitle: "PIN",
    autoLock: "Auto-lock",
    autoLockOff: "Off",
    autoLockMinutes: (count: number) =>
      `${count} ${count === 1 ? "minute" : "minutes"}`,
    autoLockHours: (count: number) =>
      `${count} ${count === 1 ? "hour" : "hours"}`,
    devicesTitle: "Devices",
    devicesHint:
      "Devices where you are signed in to your account. A signed-out device will no longer be able to sign in; to sign in again, use the seed phrase.",
    devicesLoading: "Loading the device list…",
    devicesCurrent: "This device",
    devicesUnknown: "unknown",
    devicesUnknownLabel: "Unknown device",
    devicesLastSeen: "Last activity:",
    devicesCreated: "Added:",
    devicesRevoke: "Sign out",
    devicesRevokeConfirmTitle: "Sign out on this device?",
    devicesRevokeOthers: "Sign out all other devices",
    devicesRevokeOthersConfirmTitle: "Sign out on all other devices?",
    devicesNotice: "Sign-in on the device has ended.",
    devicesOthersNotice: "Sign-ins on other devices have ended.",
    devicesLoadError:
      "Could not load the device list. Check your connection and try again.",
    devicesRevokeError: "Could not end the sign-in. Please try again.",
    devicesRateLimited: "Too many attempts. Please wait a minute.",
    devicesRetry: "Retry",
    pinNew: "New PIN",
    pinConfirm: "Confirm PIN",
    pinCurrent: "Current PIN",
    pinHint:
      "We recommend 8 or more characters, preferably with letters. A short PIN can be guessed. The PIN protects the keys on this device only: set a separate one on your other devices. It does not protect against anyone who knows your seed phrase. Do not reuse a PIN from your bank or other services.",
    pinEnable: "Enable PIN",
    pinInstallSubmit: "Set PIN",
    pinChange: "Change PIN",
    pinChangeSubmit: "Change",
    pinDisable: "Disable PIN",
    pinDisableSubmit: "Disable",
    pinUnlock: "Unlock",
    pinUnlockTitle: "Enter your PIN to unlock",
    pinInstalling: "Setting…",
    pinChanging: "Changing…",
    pinDisabling: "Disabling…",
    pinUnlocking: "Unlocking…",
    pinOperationFailed: "The operation could not be completed",
    pinCheckFailed: "Could not verify PIN. Please try again",
    pinIncorrect: "Incorrect PIN",
    pinTooShort: "PIN is shorter than 6 characters",
    pinMismatch: "PINs do not match",
    pinCountdown: (time: string) => `Wait ${time}`,
    pinQueueConfirm: (count: number) =>
      `${count} unsent message${count === 1 ? "" : "s"} will be deleted. Continue?`,
    forgotPin: "Forgot PIN?",
    forgotFinish: "End session",
    forgotConfirm:
      "You cannot continue this session without your PIN. To access your chats again, sign in to your account with your seed phrase (12 or 24 words).\n\nMake sure you have access to your seed phrase before continuing. All messages will remain on the server and will be restored after you sign in again.\n\nEnd the current session?",
  },
  uk: {
    notificationsTitle: "Сповіщення",
    notificationsBrowserTitle: "У браузері",
    notificationsIntro:
      "Коли сайт закритий або його вкладка не на екрані, на пристрої можуть з’явитися сповіщення про нові повідомлення та вхідні дзвінки. У них немає імені відправника й тексту повідомлення.",
    notificationsLoading: "Перевіряємо…",
    notificationsStateOn: "Сповіщення ввімкнені на цьому пристрої.",
    notificationsStateOff: "Сповіщення вимкнені на цьому пристрої.",
    notificationsEnable: "Увімкнути",
    notificationsDisable: "Вимкнути",
    notificationsUnsupported: "Цей браузер не підтримує сповіщення.",
    notificationsServerOff:
      "Сповіщення зараз недоступні: їх вимкнено на сервері.",
    notificationsHomeScreen:
      "На iPhone та iPad сповіщення працюють лише для сайту, доданого на головний екран. Відкрийте сайт у Safari, натисніть «Поділитися», виберіть «На початковий екран», потім відкрийте сайт із головного екрана й поверніться сюди.",
    notificationsDenied:
      "Сповіщення заборонені в налаштуваннях браузера. Дозвольте їх для цього сайту (значок біля адреси), а потім поверніться сюди.",
    notificationsDismissed:
      "Дозвіл не надано. Натисніть «Увімкнути» ще раз і дозвольте сповіщення.",
    notificationsFailed:
      "Не вдалося ввімкнути сповіщення. Перевірте з’єднання та спробуйте ще раз.",
    notificationsUnavailable:
      "Зараз не можна ввімкнути сповіщення: їх вимкнено на сервері.",
    notificationsNote:
      "Доставку забезпечує служба вашого браузера (Google, Mozilla, Apple або Microsoft): сповіщення можуть приходити із затримкою або не приходити. Ця служба бачить, що сповіщення надіслано і коли, але не бачить тексту повідомлень.",
    callStatusIncoming: "Вхідний дзвінок",
    callStatusOutgoing: "Дзвонимо…",
    callStatusConnecting: "З’єднуємо…",
    callStatusReconnecting: "Відновлюємо зв’язок…",
    callMinimize: "Згорнути",
    callExpand: "Розгорнути",
    callIpHint:
      "Дзвінок іде напряму: співрозмовник побачить вашу IP-адресу (за нею приблизно визначаються мережа й місто).",
    title: "Messages",
    callButton: "Подзвонити",
    callButtonOffline: "Дзвінок недоступний",
    callVideoButton: "Відеодзвінок",
    callIncoming: (name: string) => `Дзвонить ${name}`,
    callIncomingVideo: (name: string) => `Відеодзвінок від ${name}`,
    callOutgoing: (name: string) => `Дзвонимо: ${name}…`,
    callConnecting: (name: string) => `З’єднуємо з ${name}…`,
    callActive: (name: string) => `Розмова з ${name}`,
    callAccept: "Прийняти",
    callAcceptVideo: "Прийняти з відео",
    callAcceptAudio: "Лише звук",
    callDecline: "Відхилити",
    callCancel: "Скасувати",
    callHangUp: "Завершити",
    callMute: "Вимкнути мікрофон",
    callUnmute: "Увімкнути мікрофон",
    callCameraOff: "Вимкнути камеру",
    callCameraOn: "Увімкнути камеру",
    callRemoteVideoOff: "Немає відео від співрозмовника",
    callVideoDeclined: "Співрозмовник прийняв лише звук",
    callLocalVideoLabel: "Ваша камера",
    callClose: "Закрити",
    callEnd_completed: "Дзвінок завершено",
    callEnd_cancelled: "Той, хто дзвонив, скасував дзвінок",
    callEnd_rejected: "Співрозмовник відхилив дзвінок",
    callEnd_rejected_elsewhere: "Ви відхилили дзвінок на іншому пристрої",
    callEnd_taken_elsewhere: "Дзвінок прийнято на іншому пристрої",
    callEnd_missed: "Пропущений дзвінок",
    callEnd_no_answer: "Немає відповіді",
    callEnd_connect_timeout:
      "Не вдалося з’єднатися. Можливо, мережа не підтримує прямі дзвінки",
    callEnd_peer_offline: "Співрозмовник відключився",
    callEnd_connection_lost: "Зв’язок втрачено",
    callEnd_offline: "Співрозмовник не в мережі",
    callEnd_busy: "Співрозмовник зайнятий іншим дзвінком",
    callEnd_not_allowed: "Дзвонити можна лише тим, з ким ви вже листувалися",
    callEnd_rate_limited: "Забагато дзвінків поспіль. Зачекайте хвилину",
    callEnd_clock:
      "Годинник на вашому пристрої сильно відрізняється від точного. Перевірте час",
    callEnd_gone: "Дзвінок уже недоступний",
    callEnd_failed: "Не вдалося виконати дзвінок",
    callErr_micDenied:
      "Немає доступу до мікрофона. Дозвольте його в налаштуваннях браузера та повторіть",
    callErr_micUnavailable:
      "Мікрофон не знайдено або він зайнятий іншою програмою",
    callErr_cameraDenied:
      "Немає доступу до камери. Дозвольте камеру в налаштуваннях браузера",
    callErr_cameraUnavailable:
      "Камеру не знайдено або її використовує інша програма",
    callErr_unsupported: "Цей браузер не підтримує дзвінки",
    callRecordDoneOut: "Вихідний дзвінок",
    callRecordDoneIn: "Вхідний дзвінок",
    callRecordMissedIn: "Пропущений дзвінок",
    callRecordMissedOut: "Дзвінок без відповіді",
    callRecordDeclined: "Відхилений дзвінок",
    callRecordFailed: "Не вдалося з’єднатися",
    create: "Створити обліковий запис",
    login: "Увійти за сід-фразою",
    welcome: "Ласкаво просимо",
    createTitle: "Створення облікового запису",
    words: "Кількість слів",
    twelve: "12 слів",
    twentyFour: "24 слова",
    warning:
      "Запишіть фразу на папері та зберігайте її в надійному місці. Нікому її не показуйте. Якщо фразу буде втрачено, відновити обліковий запис неможливо.",
    saved: "Я зберіг(ла) фразу",
    next: "Продовжити",
    verify: "Перевірка фрази",
    enterWord: (n: number) => `Введіть слово №${n}`,
    finish: "Завершити створення",
    loginTitle: "Вхід за сід-фразою",
    phrase: "Сід-фраза",
    signIn: "Увійти",
    invalid: "Невірна сід-фраза. Перевірте слова й спробуйте ще раз.",
    loggingIn: "Входимо…",
    registrationNetworkError:
      "Не вдалося зв’язатися з сервером. Перевірте інтернет і спробуйте ще раз. Дані не збережено.",
    registrationError: "Не вдалося увійти. Спробуйте ще раз.",
    deviceRevokedNotice:
      "Цей вхід завершено на іншому пристрої. Увійдіть знову за сід-фразою.",
    loginNotConfirmedNotice:
      "Не вдалося підтвердити вхід на цьому пристрої. Увійдіть знову за сід-фразою.",
    previousLogoutReason: (code: string) => `Попередній вихід: код ${code}`,
    logoutReasonSuffix: (code: string) => `(код: ${code})`,
    chats: "Чати",
    profile: "Профіль",
    lockNow: "Заблокувати",
    profileMe: "Мій профіль",
    profileNameLabel: "Ім’я",
    profileAboutLabel: "Про себе (необов’язково)",
    profileSaved: "Збережено",
    profileHint:
      "Ім’я та «Про себе» побачать люди, яким ви пишете або яких додали в контакти. Показане людині приховати вже не можна. Ім’я — лише підпис: воно не доводить, хто ви.",
    profileNotLoaded: "Профіль ще не завантажено.",
    profileLoadFailed:
      "Не вдалося завантажити профіль. Перевірте зв’язок і повторіть.",
    profileErrorNameRequired: "Введіть ім’я.",
    profileErrorNameTooLong: "Ім’я — не більше 64 символів.",
    profileErrorAboutTooLong: "«Про себе» — не більше 200 символів.",
    profileErrorInvalidChars:
      "Приберіть із тексту невидимі або керувальні символи.",
    profileErrorSaveFailed: "Не вдалося зберегти профіль. Спробуйте ще раз.",
    createChat: "Створити чат",
    connectionError: "Помилка з’єднання",
    userId: "Мій ID",
    copy: "Копіювати",
    copied: "Скопійовано",
    copyPeerId: "Скопіювати ID",
    idCopied: "ID скопійовано",
    idCopyFailed:
      "Не вдалося скопіювати автоматично. Виділіть і скопіюйте ID вручну:",
    contactsTitle: "Контакти",
    contactsPickTitle: "Обрати контакт",
    contactsPickEmpty: "Контактів поки немає. Створіть чат за ID.",
    newChatFromContacts: "З контактів",
    newChatById: "За ID",
    contactsAddToContacts: "Додати до контактів",
    contactsNotInContacts: "Немає у ваших контактах",
    contactsOpenCard: "Картка контакту",
    contactsAdd: "Додати контакт",
    contactsAdding: "Додаємо…",
    contactsId: "ID контакту",
    contactsName: "Ім’я",
    peerNotInContacts: "немає в контактах",
    peerProfileName: "Ім’я в профілі",
    peerProfileAbout: "Про себе",
    contactsNoteLabel: "Опис (необов’язково)",
    contactsNoteHint: "Хто це і навіщо доданий",
    contactsCopyId: "Копіювати ID",
    contactsCount: (n: number) => `${n} з 200`,
    contactsNoNote: "Опису немає",
    contactsMyNote: "Мій опис",
    contactsWrite: "Написати",
    contactsEditName: "Змінити ім’я",
    contactsEditNote: "Змінити опис",
    contactsSave: "Зберегти",
    contactsRemove: "Прибрати з контактів",
    contactsRemovePrompt:
      "Прибрати контакт зі списку? Чат і повідомлення залишаться, але ім’я в чаті зникне: залишиться лише кінець ID.",
    contactsRemoveConfirm: "Прибрати",
    contactsEmpty: "Контактів поки немає. Додайте контакт за ID.",
    contactsLoading: "Завантажуємо контакти…",
    contactsLoadFailed:
      "Не вдалося завантажити контакти. Перевірте з’єднання та відкрийте екран ще раз.",
    contactsErrorInvalidId:
      "Невірний ID: потрібно 64 символи (цифри 0–9 і літери a–f).",
    contactsErrorOwnId:
      "Це ваш власний ID. «Обране» не потрібно додавати до контактів.",
    contactsErrorNotLoaded:
      "Контакти ще не завантажилися. Зачекайте або оновіть сторінку.",
    contactsErrorNameRequired: "Введіть ім’я.",
    contactsErrorNameTooLong: "Ім’я довше за 64 символи.",
    contactsErrorNameInvalid: "Ім’я містить недопустимі символи.",
    contactsErrorNoteTooLong: "Опис довший за 200 символів.",
    contactsErrorNoteInvalid: "Опис містить недопустимі символи.",
    contactsErrorNotContact: "Цього контакту більше немає у списку.",
    contactsErrorAlreadyContact: "Цей контакт уже є у списку.",
    contactsErrorLimit: "Досягнуто межу: 1000 контактів.",
    contactsErrorBookLarge:
      "Список контактів заповнений. Приберіть непотрібні контакти.",
    contactsErrorUserNotFound: "Користувача з таким ID не знайдено.",
    contactsErrorBadPeerKey:
      "Не вдалося перевірити ключі цього користувача. Перевірте ID.",
    contactsErrorServer:
      "Сервер недоступний. Перевірте з’єднання та повторіть.",
    contactsErrorSave: "Не вдалося зберегти. Спробуйте ще раз.",
    logout: "Вийти",
    logoutCheckTitle: "Перед виходом перевіримо сід-фразу",
    logoutCheckHint:
      "Введіть усю сід-фразу цього акаунта. Після виходу увійти можна лише з нею, відновити її неможливо.",
    logoutCheckSubmit: "Перевірити й вийти",
    logoutCheckWrong:
      "Ця фраза не підходить до вашого акаунта. Перевірте слова та їх порядок.",
    logoutSkip: "Вийти без перевірки",
    logoutSkipWarning:
      "Якщо ви не пам’ятаєте сід-фразу, після виходу ви не зможете увійти в цей акаунт. Втрата фрази означає втрату акаунта та листування: відновити доступ неможливо. Переконайтеся, що фразу записано в надійному місці.",
    logoutSkipConfirm: "Усе одно вийти",
    confirm: "Вийти",
    cancel: "Скасувати",
    clearChatMenu: "Очистити чат",
    deleteChatMenu: "Видалити чат",
    chatActions: "Дії чату",
    clear: "Очистити",
    clearChatConfirmation:
      "Переписку буде очищено лише у вас, на всіх ваших пристроях, а порожній чат залишиться у списку. Повідомлення залишаться на сервері та у співрозмовника. Ненадіслані повідомлення цього чату також буде видалено.",
    savedClearChatConfirmation:
      "Нотатки буде очищено лише у вас, на всіх ваших пристроях, а «Збережене» залишиться у списку. Повідомлення залишаться на сервері. Ненадіслані нотатки також буде видалено.",
    eraseChatConfirmation:
      "Чат буде прибрано з вашого списку на всіх пристроях, а всі ваші повідомлення в ньому буде стерто із сервера. Повідомлення співрозмовника не зачіпаються; на їхньому місці він побачить «Співрозмовник видалив повідомлення». Гарантій немає: співрозмовник міг прочитати, скопіювати або сфотографувати повідомлення раніше; хостинг може обмежений час зберігати резервні копії; змінений клієнт міг зберегти текст. Метадані листування залишаться. Ненадіслані повідомлення цього чату також буде видалено.",
    savedEraseChatConfirmation:
      "Нотатки буде очищено на всіх ваших пристроях, а всі ваші повідомлення в цьому чаті буде стерто із сервера. «Збережене» залишиться у списку. Гарантій немає: текст могли прочитати, скопіювати або сфотографувати раніше; хостинг може обмежений час зберігати резервні копії; змінений клієнт міг зберегти текст. Метадані залишаться. Ненадіслані нотатки також буде видалено.",
    clearChatFailed:
      "Не вдалося очистити чат. Перевірте з’єднання та спробуйте ще раз.",
    savedClearChatFailed:
      "Не вдалося очистити нотатки. Перевірте з’єднання та спробуйте ще раз.",
    eraseChatFailed:
      "Не вдалося видалити чат. Перевірте з’єднання та спробуйте ще раз.",
    savedEraseChatFailed:
      "Не вдалося видалити нотатки. Перевірте з’єднання та спробуйте ще раз.",
    outboxClearFailed:
      "Чат приховано, але не вдалося очистити чергу повідомлень. Перезавантажте сторінку та спробуйте ще раз.",
    delete: "Видалити",
    back: "Назад",
    language: "Мова",
    serverUnavailable: "Сервер недоступний. Спробуйте пізніше.",
    connected: "підключено",
    connecting: "підключення…",
    offline: "немає зв’язку",
    peerId: "ID співрозмовника",
    newChat: "Новий чат",
    invalidId: "Введіть ID із 64 малих шістнадцяткових символів.",
    savedMessages: "Збережене",
    savedHint:
      "Нотатки для себе. Вони зберігаються зашифрованими й доступні на всіх ваших пристроях.",
    userNotFound:
      "Користувача не знайдено. Він має хоча б раз увійти в обліковий запис.",
    badPeerKey: "Не вдалося перевірити ключ користувача.",
    decryptFailed: "Не вдалося розшифрувати повідомлення",
    sendFailed: "Не вдалося надіслати повідомлення.",
    invalidText: "Повідомлення має містити від 1 до 4000 символів.",
    replyAction: "Відповісти",
    replyCancel: "Скасувати відповідь",
    replyMissing: "Повідомлення не завантажено",
    forwardAction: "Переслати",
    forwardTitle: "Переслати до…",
    forwarded: "Переслано",
    forwardClose: "Закрити",
    forwardLimit: "Не більше 30 повідомлень за раз",
    forwardedPartial: (sent: number, total: number) =>
      `Переслано ${sent} з ${total}`,
    selectAction: "Вибрати",
    selectedCount: (count: number) => `Вибрано ${count}`,
    selectCancel: "Скасувати вибір",
    edit: "Змінити",
    editBanner: "Редагування повідомлення",
    edited: "змінено",
    editLimit: "Це повідомлення вже змінено максимальну кількість разів",
    editNotEditable: "Це повідомлення не можна змінити",
    editPending: "Зачекайте на надсилання повідомлення",
    editMessageDeleted: "Повідомлення вже видалено",
    editUnknownMessage:
      "Повідомлення не знайдено. Оновіть сторінку та спробуйте ще раз.",
    deleteMessage: "Видалити повідомлення",
    deleteConfirm:
      "Видалити це повідомлення? Його текст буде стерто на сервері та у співрозмовника. Гарантій немає: співрозмовник міг уже прочитати або зберегти повідомлення.",
    savedDeleteConfirm:
      "Видалити цю нотатку? Її текст буде стерто на сервері. Гарантій немає: текст могли прочитати, скопіювати або сфотографувати раніше; хостинг може обмежений час зберігати резервні копії; змінений клієнт міг зберегти текст.",
    deleteManyConfirm:
      "Видалити вибрані повідомлення? Їх текст буде стерто на сервері та у співрозмовника. Гарантій немає: він міг уже прочитати або зберегти їх.",
    savedDeleteManyConfirm:
      "Видалити вибрані нотатки? Їх текст буде стерто на сервері. Гарантій немає: їх могли прочитати або скопіювати раніше.",
    deleteManyLimit: "Не більше 30 своїх повідомлень за раз",
    deleteManyFailed: "Видалено не всі повідомлення. Спробуйте ще раз.",
    hideConfirm: "Видалити вибрані повідомлення лише у вас?",
    hideConfirmNote: "У співрозмовника вони залишаться.",
    hideFailed: "Не вдалося видалити повідомлення. Спробуйте ще раз.",
    hideLimit: "Не більше 100 повідомлень за раз",
    deletePending: "Зачекайте: видалення вже виконується",
    deleteNotDeletable: "Це повідомлення не можна видалити",
    deletedOwnMessage: "Ви видалили повідомлення",
    deletedOwnMessages: "Ви видалили кілька повідомлень",
    deletedPeerMessage: "Співрозмовник видалив повідомлення",
    deletedPeerMessages: "Співрозмовник видалив кілька повідомлень",
    savedDeletedMessage: "Ви видалили повідомлення",
    savedDeletedMessages: "Ви видалили кілька повідомлень",
    messageDeleted: "Повідомлення видалено",
    sending: "надсилається",
    sent: "надіслано",
    delivered: "доставлено",
    read: "прочитано",
    failed: "помилка",
    retry: "Повторити",
    send: "Надіслати",
    messagePlaceholder: "Повідомлення",
    noMessages: "Повідомлень немає",
    clearedChat: "Чат очищено",
    clearedChatNotice: "Ви очистили чат",
    you: "Ви",
    selectChat: "Виберіть чат або створіть новий.",
    contactName: "Ім’я (необов’язково)",
    newChatNameHint:
      "Якщо вказати ім’я, контакт збережеться у ваших контактах.",
    contactSaveFailed: "Не вдалося зберегти ім’я контакту",
    contactsDecryptError:
      "Не вдалося завантажити контакти. У чатах показано ID.",
    loadMore: "Завантажити ще",
    loading: "Завантаження…",
    presenceOnline: "у мережі",
    pinTitle: "PIN",
    autoLock: "Автоблокування",
    autoLockOff: "Вимкнено",
    autoLockMinutes: (count: number) =>
      `${count} ${count % 10 === 1 && count % 100 !== 11 ? "хвилина" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "хвилини" : "хвилин"}`,
    autoLockHours: (count: number) =>
      `${count} ${count % 10 === 1 && count % 100 !== 11 ? "година" : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14) ? "години" : "годин"}`,
    devicesTitle: "Пристрої",
    devicesHint:
      "Пристрої, на яких виконано вхід до вашого облікового запису. Завершений пристрій більше не зможе увійти: щоб увійти знову, потрібна seed-фраза.",
    devicesLoading: "Завантажуємо список…",
    devicesCurrent: "Цей пристрій",
    devicesUnknown: "невідомо",
    devicesUnknownLabel: "Невідомий пристрій",
    devicesLastSeen: "Остання активність:",
    devicesCreated: "Додано:",
    devicesRevoke: "Завершити",
    devicesRevokeConfirmTitle: "Завершити вхід на цьому пристрої?",
    devicesRevokeOthers: "Завершити всі інші",
    devicesRevokeOthersConfirmTitle: "Завершити вхід на всіх інших пристроях?",
    devicesNotice: "Вхід на пристрої завершено.",
    devicesOthersNotice: "Вхід на інших пристроях завершено.",
    devicesLoadError:
      "Не вдалося завантажити список пристроїв. Перевірте зв’язок і спробуйте ще раз.",
    devicesRevokeError: "Не вдалося завершити вхід. Спробуйте ще раз.",
    devicesRateLimited: "Забагато спроб, зачекайте хвилину.",
    devicesRetry: "Повторити",
    pinNew: "Новий PIN",
    pinConfirm: "Повторіть PIN",
    pinCurrent: "Поточний PIN",
    pinHint:
      "Рекомендуємо щонайменше 8 символів, бажано з літерами. Короткий PIN можна підібрати. PIN захищає ключі лише на цьому пристрої: на інших пристроях задайте свій. Він не захищає від того, хто знає сід-фразу. Не використовуйте PIN від банку та інших сервісів.",
    pinEnable: "Увімкнути PIN",
    pinInstallSubmit: "Встановити",
    pinChange: "Змінити PIN",
    pinChangeSubmit: "Змінити",
    pinDisable: "Вимкнути PIN",
    pinDisableSubmit: "Вимкнути",
    pinUnlock: "Розблокувати",
    pinUnlockTitle: "Введіть PIN, щоб розблокувати",
    pinInstalling: "Налаштування…",
    pinChanging: "Зміна…",
    pinDisabling: "Вимкнення…",
    pinUnlocking: "Розблокування…",
    pinOperationFailed: "Не вдалося виконати дію",
    pinCheckFailed: "Не вдалося перевірити PIN. Спробуйте ще раз",
    pinIncorrect: "Невірний PIN",
    pinTooShort: "PIN має містити щонайменше 6 символів",
    pinMismatch: "PIN не збігаються",
    pinCountdown: (time: string) => `Зачекайте ${time}`,
    pinQueueConfirm: (count: number) =>
      `${count} ${ukrainianPlural(count, "ненадіслане повідомлення", "ненадіслані повідомлення", "ненадісланих повідомлень")} буде видалено. Продовжити?`,
    forgotPin: "Забули PIN?",
    forgotFinish: "Завершити сеанс",
    forgotConfirm:
      "Без PIN продовжити цей сеанс неможливо. Щоб знову отримати доступ до чатів, увійдіть в обліковий запис за допомогою сід-фрази (12 або 24 слова).\n\nПерш ніж продовжити, переконайтеся, що маєте доступ до сід-фрази. Усі повідомлення залишаться на сервері й відновляться після повторного входу.\n\nЗавершити поточний сеанс?",
  },
} as const;

export type Strings = (typeof strings)[Language];

export function detectLanguage(browserLanguages: readonly string[]): Language {
  for (const browserLanguage of browserLanguages) {
    const code = browserLanguage.trim().toLowerCase().split(/[-_]/u)[0];
    if (code === "uk") return "uk";
    if (code === "ru" || code === "be") return "ru";
    if (code === "en") return "en";
  }
  return "en";
}

export function getInitialLanguage(
  browserLanguages: readonly string[],
  storage?: Pick<Storage, "getItem">,
): Language {
  try {
    const saved = (storage ?? globalThis.localStorage).getItem(
      languageStorageKey,
    );
    if (saved === "ru" || saved === "en" || saved === "uk") return saved;
  } catch {
    // Storage can be unavailable in private or restricted browser contexts.
  }
  return detectLanguage(browserLanguages);
}

export function saveLanguagePreference(
  language: Language,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    (storage ?? globalThis.localStorage).setItem(languageStorageKey, language);
  } catch {
    // Keep the in-memory language selection when storage is unavailable.
  }
}

export function getLanguageLocale(language: Language): string {
  return supportedLanguages.find((entry) => entry.code === language)!.locale;
}

export function ukrainianPlural(
  count: number,
  one: string,
  few: string,
  many: string,
): string {
  const category = new Intl.PluralRules("uk-UA").select(count);
  return category === "one" ? one : category === "few" ? few : many;
}

export function chooseCheckPositions(
  length: number,
  random = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 0x1_0000_0000,
): number[] {
  if (length < 3) throw new RangeError("At least three words are required");
  const chosen = new Set<number>();
  while (chosen.size < 3) chosen.add(Math.floor(random() * length));
  return [...chosen].sort((a, b) => a - b);
}

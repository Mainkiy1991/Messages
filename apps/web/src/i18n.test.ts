import { describe, expect, it, vi } from "vitest";
import {
  chooseCheckPositions,
  detectLanguage,
  languageStorageKey,
  getInitialLanguage,
  saveLanguagePreference,
  strings,
  ukrainianPlural,
} from "./i18n.js";

describe("localization", () => {
  it.each([
    ["ru-RU", "ru"],
    ["uk", "uk"],
    ["uk-UA", "uk"],
    ["be", "ru"],
    ["en-US", "en"],
    ["de", "en"],
  ] as const)("detects %s as %s", (browserLanguage, expected) => {
    expect(detectLanguage([browserLanguage])).toBe(expected);
  });
  it("uses navigator language order and defaults an empty list to English", () => {
    expect(detectLanguage(["fr-FR", "ru-RU", "en-US"])).toBe("ru");
    expect(detectLanguage([])).toBe("en");
  });
  it("uses a saved language preference before browser detection", () => {
    expect(getInitialLanguage(["ru-RU"], { getItem: () => "en" })).toBe("en");
    expect(getInitialLanguage(["en-US"], { getItem: () => "ru" })).toBe("ru");
  });
  it("ignores a damaged saved preference", () => {
    expect(getInitialLanguage(["ru-RU"], { getItem: () => "invalid" })).toBe(
      "ru",
    );
  });
  it("falls back to browser detection when local storage is unavailable", () => {
    expect(
      getInitialLanguage(["ru-RU"], {
        getItem: () => {
          throw new Error("storage disabled");
        },
      }),
    ).toBe("ru");
    expect(() =>
      saveLanguagePreference("en", {
        setItem: () => {
          throw new Error("storage disabled");
        },
      }),
    ).not.toThrow();
  });
  it("keeps all translation keys in sync", () => {
    expect(Object.keys(strings.ru).sort()).toEqual(
      Object.keys(strings.en).sort(),
    );
    expect(Object.keys(strings.uk).sort()).toEqual(
      Object.keys(strings.en).sort(),
    );
  });
  it.each([
    ["ru", "1 минута", "2 минуты", "5 минут", "1 час", "2 часа", "5 часов"],
    [
      "en",
      "1 minute",
      "2 minutes",
      "5 minutes",
      "1 hour",
      "2 hours",
      "5 hours",
    ],
    [
      "uk",
      "1 хвилина",
      "2 хвилини",
      "5 хвилин",
      "1 година",
      "2 години",
      "5 годин",
    ],
  ] as const)("formats auto-lock durations in %s", (language, ...expected) => {
    const [minute1, minute2, minute5, hour1, hour2, hour5] = expected;
    expect(strings[language].autoLockMinutes(1)).toBe(minute1);
    expect(strings[language].autoLockMinutes(2)).toBe(minute2);
    expect(strings[language].autoLockMinutes(5)).toBe(minute5);
    expect(strings[language].autoLockHours(1)).toBe(hour1);
    expect(strings[language].autoLockHours(2)).toBe(hour2);
    expect(strings[language].autoLockHours(5)).toBe(hour5);
  });
  it("uses consistent Ukrainian PIN and unsent-message wording", () => {
    const ukText = (Object.values(strings.uk) as unknown[])
      .filter((value): value is string => typeof value === "string")
      .join(" ");
    expect(ukText).not.toContain("PIN-код");
    expect(ukText).not.toContain("Неправильн");
    expect(strings.uk.pinTitle).toBe("PIN");
    expect(strings.uk.pinNew).toBe("Новий PIN");
    expect(strings.uk.pinConfirm).toBe("Повторіть PIN");
    expect(strings.uk.pinCurrent).toBe("Поточний PIN");
    expect(strings.uk.pinUnlockTitle).toBe("Введіть PIN, щоб розблокувати");
    expect(strings.uk.pinIncorrect).toBe("Невірний PIN");
    expect(strings.uk.invalid).toContain("Невірна сід-фраза");
    expect(strings.uk.pinQueueConfirm(1)).toContain("ненадіслане повідомлення");
    expect(strings.uk.pinQueueConfirm(2)).toContain("ненадіслані повідомлення");
    expect(strings.uk.pinQueueConfirm(5)).toContain("ненадісланих повідомлень");
  });
  it("shows translated text after changing the selected language", () => {
    let language: "ru" | "en" | "uk" = "ru";
    expect(strings[language].create).toBe("Создать аккаунт");
    language = "en";
    expect(strings[language].create).toBe("Create account");
    language = "uk";
    expect(strings[language].create).toBe("Створити обліковий запис");
  });
  it("saves the manual language under the expected preference key", () => {
    const setItem = vi.fn();
    saveLanguagePreference("ru", { setItem });
    expect(setItem).toHaveBeenCalledWith(languageStorageKey, "ru");
  });
  it("provides translated visible labels", () => {
    expect(strings.ru.login).not.toBe(strings.en.login);
    expect(strings.ru.deleteChatMenu).toBe("Удалить чат");
    expect(strings.ru.delete).toBe("Удалить");
    expect(strings.ru.cancel).toBe("Отмена");
    expect(strings.ru.clearChatConfirmation).toContain(
      "Сообщения останутся на сервере и у собеседника.",
    );
    expect(strings.en.clearChatConfirmation).toContain(
      "Messages will remain on the server and with the other person.",
    );
    expect(strings.en.eraseChatFailed).toContain("try again");
    expect([
      strings.ru.replyAction,
      strings.en.replyAction,
      strings.uk.replyAction,
    ]).toEqual(["Ответить", "Reply", "Відповісти"]);
    expect([
      strings.ru.replyCancel,
      strings.en.replyCancel,
      strings.uk.replyCancel,
    ]).toEqual(["Отменить ответ", "Cancel reply", "Скасувати відповідь"]);
    expect([
      strings.ru.replyMissing,
      strings.en.replyMissing,
      strings.uk.replyMissing,
    ]).toEqual([
      "Сообщение не загружено",
      "Message not loaded",
      "Повідомлення не завантажено",
    ]);
    expect([
      strings.ru.forwardAction,
      strings.en.forwardAction,
      strings.uk.forwardAction,
    ]).toEqual(["Переслать", "Forward", "Переслати"]);
    expect([
      strings.ru.forwardTitle,
      strings.en.forwardTitle,
      strings.uk.forwardTitle,
    ]).toEqual(["Переслать в…", "Forward to…", "Переслати до…"]);
    expect([
      strings.ru.forwarded,
      strings.en.forwarded,
      strings.uk.forwarded,
    ]).toEqual(["Переслано", "Forwarded", "Переслано"]);
    expect([
      strings.ru.forwardClose,
      strings.en.forwardClose,
      strings.uk.forwardClose,
    ]).toEqual(["Закрыть", "Close", "Закрити"]);
    expect([
      strings.ru.selectAction,
      strings.en.selectAction,
      strings.uk.selectAction,
    ]).toEqual(["Выбрать", "Select", "Вибрати"]);
    expect([
      strings.ru.selectedCount(2),
      strings.en.selectedCount(2),
      strings.uk.selectedCount(2),
    ]).toEqual(["Выбрано 2", "Selected 2", "Вибрано 2"]);
    expect([
      strings.ru.selectCancel,
      strings.en.selectCancel,
      strings.uk.selectCancel,
    ]).toEqual(["Отменить выбор", "Cancel selection", "Скасувати вибір"]);
  });
  it("provides every video-call label and error in all languages", () => {
    const expected = {
      callVideoButton: ["Видеозвонок", "Video call", "Відеодзвінок"],
      callIncomingVideo: [
        "Видеозвонок от Имя",
        "Video call from Name",
        "Відеодзвінок від Ім’я",
      ],
      callAcceptVideo: [
        "Принять с видео",
        "Accept with video",
        "Прийняти з відео",
      ],
      callAcceptAudio: ["Только звук", "Audio only", "Лише звук"],
      callCameraOff: ["Выключить камеру", "Turn camera off", "Вимкнути камеру"],
      callCameraOn: ["Включить камеру", "Turn camera on", "Увімкнути камеру"],
      callRemoteVideoOff: [
        "Нет видео от собеседника",
        "No video from the other person",
        "Немає відео від співрозмовника",
      ],
      callVideoDeclined: [
        "Собеседник принял только звук",
        "The other person joined with audio only",
        "Співрозмовник прийняв лише звук",
      ],
      callLocalVideoLabel: ["Ваша камера", "Your camera", "Ваша камера"],
      callErr_cameraDenied: [
        "Нет доступа к камере. Разрешите камеру в настройках браузера",
        "No camera access. Allow the camera in your browser settings",
        "Немає доступу до камери. Дозвольте камеру в налаштуваннях браузера",
      ],
      callErr_cameraUnavailable: [
        "Камера не найдена или занята другим приложением",
        "Camera not found or used by another app",
        "Камеру не знайдено або її використовує інша програма",
      ],
    } as const;
    const names = ["Имя", "Name", "Ім’я"];
    const languages = ["ru", "en", "uk"] as const;
    for (const [index, language] of languages.entries()) {
      for (const [key, translations] of Object.entries(expected)) {
        const value: unknown =
          strings[language][key as keyof (typeof strings)["ru"]];
        const translated =
          typeof value === "function"
            ? (value as (name: string) => string)(names[index])
            : value;
        expect(translated).toBe(translations[index]);
      }
    }
  });
  it("provides the login-not-confirmed notice in every language", () => {
    expect(strings.ru.loginNotConfirmedNotice).toBe(
      "Не удалось подтвердить вход на этом устройстве. Войдите снова по сид-фразе.",
    );
    expect(strings.en.loginNotConfirmedNotice).toBe(
      "Could not confirm sign-in on this device. Sign in again with your seed phrase.",
    );
    expect(strings.uk.loginNotConfirmedNotice).toBe(
      "Не вдалося підтвердити вхід на цьому пристрої. Увійдіть знову за сід-фразою.",
    );
  });
  it("provides all chat deletion strings in every language without peers in Saved messages", () => {
    const savedKeys = [
      "savedClearChatConfirmation",
      "savedEraseChatConfirmation",
      "savedClearChatFailed",
      "savedEraseChatFailed",
      "savedDeleteConfirm",
      "savedDeletedMessage",
      "savedDeletedMessages",
    ] as const;
    for (const language of ["ru", "en", "uk"] as const) {
      for (const key of savedKeys) expect(strings[language][key]).toBeTruthy();
      const savedText = savedKeys
        .map((key) => strings[language][key])
        .join(" ");
      expect(savedText).not.toMatch(
        language === "ru"
          ? /собеседник|peer/iu
          : language === "uk"
            ? /співрозмовник|peer/iu
            : /peer/iu,
      );
    }
    expect(strings.ru.savedDeleteConfirm).toContain("Удалить эту заметку?");
    expect(strings.en.savedDeleteConfirm).toContain("Delete this note?");
    expect(strings.uk.savedDeleteConfirm).toContain("Видалити цю нотатку?");
  });
  it("uses Ukrainian plural forms, including 11–14 exceptions", () => {
    expect(ukrainianPlural(1, "one", "few", "many")).toBe("one");
    expect(ukrainianPlural(2, "one", "few", "many")).toBe("few");
    expect(ukrainianPlural(4, "one", "few", "many")).toBe("few");
    for (const count of [5, 11, 12, 13, 14, 25]) {
      expect(ukrainianPlural(count, "one", "few", "many")).toBe("many");
    }
  });
  it("formats Ukrainian dates with the Ukrainian locale", async () => {
    const { getLanguageLocale } = await import("./i18n.js");
    expect(getLanguageLocale("uk")).toBe("uk-UA");
    expect(
      new Date("2026-03-08T12:00:00Z").toLocaleDateString("uk-UA", {
        month: "long",
      }),
    ).toBe("березень");
  });
});

describe("random word checks", () => {
  it("selects exactly three unique word positions", () => {
    const values = [0.8, 0.1, 0.5];
    const positions = chooseCheckPositions(12, () => values.shift()!);
    expect(positions).toEqual([1, 6, 9]);
  });
});

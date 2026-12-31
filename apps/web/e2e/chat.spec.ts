import {
  expect,
  test as base,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from "@playwright/test";
import { createRequire } from "node:module";
import { strings } from "../src/i18n.js";
import { startNewChatById } from "./chat-helpers.js";

const require = createRequire(import.meta.url);
const { Pool } = require("../../server/node_modules/pg") as {
  Pool: new (options: { connectionString: string }) => {
    query(sql: string, values: unknown[]): Promise<unknown>;
    end(): Promise<void>;
  };
};

type User = {
  context: BrowserContext;
  page: Page;
  errors: string[];
  expectedDisconnect: boolean;
  expectedContactsFailure: boolean;
  expectedProfileFailure: boolean;
  expectedDeleteFailure: boolean;
  expectedEditFailure: boolean;
  expectedUserNotFoundFailure: boolean;
};
type Fixtures = {
  serverControl: { stop(): Promise<void>; start(): Promise<void> };
};
const test = base.extend<Fixtures>({
  serverControl: async ({ browser }, use) => {
    void browser;
    const control = async (action: "stop" | "start") => {
      const response = await fetch(`http://127.0.0.1:3001/${action}`, {
        method: "POST",
      });
      expect(response.ok, `API server ${action} request`).toBeTruthy();
    };
    await use({ stop: () => control("stop"), start: () => control("start") });
  },
});
let activeUsers: User[] = [];

async function openUser(
  browser: Browser,
  contextOptions?: BrowserContextOptions,
  instrumentCalls = false,
  beforeLoad?: (page: Page) => Promise<void>,
): Promise<User> {
  const context = await browser.newContext(contextOptions);
  await context.addInitScript(() => {
    if (localStorage.getItem("messages-lang") === null) {
      localStorage.setItem("messages-lang", "en");
    }
  });
  if (instrumentCalls) {
    await context.addInitScript(() => {
      const instrumentation = window as typeof window & {
        __pcs: RTCPeerConnection[];
        __gum: MediaStreamConstraints[];
      };
      instrumentation.__pcs = [];
      instrumentation.__gum = [];

      const NativePeerConnection = window.RTCPeerConnection;
      window.RTCPeerConnection = new Proxy(NativePeerConnection, {
        construct(target, args, newTarget) {
          const peerConnection = Reflect.construct(
            target,
            args,
            newTarget,
          ) as RTCPeerConnection;
          instrumentation.__pcs.push(peerConnection);
          return peerConnection;
        },
      });

      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(
        navigator.mediaDevices,
      );
      navigator.mediaDevices.getUserMedia = (constraints) => {
        instrumentation.__gum.push(constraints);
        return getUserMedia(constraints);
      };
    });
  }
  const page = await context.newPage();
  const user: User = {
    context,
    page,
    errors: [],
    expectedDisconnect: false,
    expectedContactsFailure: false,
    expectedProfileFailure: false,
    expectedDeleteFailure: false,
    expectedEditFailure: false,
    expectedUserNotFoundFailure: false,
  };
  page.on("pageerror", (error) =>
    user.errors.push(`pageerror: ${error.message}`),
  );
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const expectedSocketRefusal =
      user.expectedDisconnect &&
      /^WebSocket connection to 'ws:\/\/localhost:3000\/ws' failed: Error in connection establishment: net::ERR_CONNECTION_REFUSED$/u.test(
        message.text(),
      );
    const expectedApiRefusal =
      user.expectedDisconnect &&
      /localhost:3000|ERR_CONNECTION_REFUSED/u.test(message.text());
    const expectedContactsFailure =
      user.expectedContactsFailure &&
      /Failed to load resource: the server responded with a status of 500/u.test(
        message.text(),
      );
    // Chromium reports intentionally failed conversation requests as console errors.
    const expectedDeleteFailure =
      user.expectedDeleteFailure &&
      /Failed to load resource: net::ERR_(?:FAILED|INTERNET_DISCONNECTED)/u.test(
        message.text(),
      );
    // The same console error comes from the deliberately aborted edit request.
    const expectedEditFailure =
      user.expectedEditFailure &&
      message.text() === "Failed to load resource: net::ERR_FAILED";
    const expectedProfileFailure =
      user.expectedProfileFailure &&
      message.text() === "Failed to load resource: net::ERR_FAILED";
    const expectedUserNotFoundFailure =
      user.expectedUserNotFoundFailure &&
      /Failed to load resource: the server responded with a status of 404/u.test(
        message.text(),
      );
    // Chromium emits this network diagnostic during the deliberately stopped-server window.
    if (
      !expectedSocketRefusal &&
      !expectedApiRefusal &&
      !expectedContactsFailure &&
      !expectedDeleteFailure &&
      !expectedEditFailure &&
      !expectedProfileFailure &&
      !expectedUserNotFoundFailure
    )
      user.errors.push(`console.error: ${message.text()}`);
  });
  await beforeLoad?.(page);
  await page.goto("/");
  activeUsers.push(user);
  return user;
}

async function showSeedPhrase(page: Page, wordCount: 12 | 24 = 12) {
  await page.getByTestId("create-account").click();
  await page.locator(".auth-card select").selectOption(String(wordCount));
  await page.locator(".auth-card > .primary").click();
  await expect(page.getByTestId("seed-phrase")).toBeVisible();
}

async function createAccount(
  page: Page,
  wordCount: 12 | 24 = 12,
): Promise<{ phrase: string; id: string }> {
  await showSeedPhrase(page, wordCount);
  const words = (
    await page
      .getByTestId("seed-phrase")
      .locator("li > span:last-child")
      .allTextContents()
  ).map((word) => word.trim());
  const phrase = words.join(" ");
  const verificationInputs = page.locator('[data-testid^="seed-answer-"]');
  const count = await verificationInputs.count();
  for (let index = 0; index < count; index++) {
    const labelText = await verificationInputs
      .nth(index)
      .locator("xpath=..")
      .innerText();
    const position = Number(labelText.match(/#(\d+)/)?.[1]);
    await verificationInputs.nth(index).fill(words[position - 1]!);
  }
  await page.getByLabel("I have saved the phrase").check();
  await page.getByRole("button", { name: "Finish account setup" }).click();
  await expect(page.getByTestId("profile")).toBeVisible();
  await expect(page.getByTestId("connection-status")).toHaveAttribute(
    "data-state",
    "connected",
  );
  const id = await revealUserId(page);
  return { phrase, id };
}

async function revealUserId(page: Page): Promise<string> {
  await page.getByTestId("profile").click();
  await page.getByTestId("profile-me").click();
  const id = (await page.getByTestId("user-id").innerText()).trim();
  await page.getByTestId("profile-back").click();
  await expect(page.getByTestId("profile-contacts")).toBeVisible();
  await page.getByTestId("profile-back").click();
  await expect(page.getByTestId("profile-window")).toHaveCount(0);
  return id;
}

async function signIn(page: Page, phrase: string): Promise<string> {
  await page.getByTestId("open-login").click();
  await page.getByLabel("Seed phrase").fill(phrase);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByTestId("profile")).toBeVisible();
  await expect(page.getByTestId("connection-status")).toHaveAttribute(
    "data-state",
    "connected",
  );
  return revealUserId(page);
}

async function logout(page: Page, phrase: string): Promise<void> {
  await page.getByTestId("profile").click();
  await page.getByTestId("logout").click();
  await page.getByTestId("logout-phrase").fill(phrase);
  await page.getByTestId("logout-verify").click();
  await expect(page.getByTestId("open-login")).toBeVisible();
}

async function expectStackedButtons(
  page: Page,
  buttons: Locator[],
): Promise<void> {
  const panel = page.locator(".logout-window .contacts-body");
  await expect(panel).toHaveCount(1);
  const panelBox = await panel.boundingBox();
  if (!panelBox) throw new Error("The confirmation panel is not visible");
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("The viewport size is not set");
  expect(
    await panel.evaluate((element) => getComputedStyle(element).display),
  ).toBe("grid");
  expect(panelBox.x).toBeGreaterThanOrEqual(0);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewport.width);
  const boxes: { x: number; y: number; width: number; height: number }[] = [];
  for (const button of buttons) {
    const box = await button.boundingBox();
    if (!box) throw new Error("A stacked button is not visible");
    boxes.push(box);
  }
  expect(boxes).toHaveLength(buttons.length);
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(panelBox.width - 48 - 2);
    expect(Math.abs(box.width - boxes[0]!.width)).toBeLessThanOrEqual(2);
  }
  for (let index = 1; index < boxes.length; index += 1) {
    const previous = boxes[index - 1]!;
    expect(boxes[index]!.y).toBeGreaterThanOrEqual(
      previous.y + previous.height,
    );
  }
}

async function openChat(page: Page, peerId: string): Promise<void> {
  await startNewChatById(page);
  await page.getByTestId("peer-id-input").fill(peerId);
  await page.getByTestId("new-chat").click();
  await expect(page.locator(".conversation-head")).toContainText(
    peerId.slice(-10),
  );
}

async function send(page: Page, message: string): Promise<void> {
  await page.getByTestId("message-input").fill(message);
  await page.getByTestId("send-message").click();
}

function chatWith(page: Page, peerId: string) {
  return page.locator(`[data-testid="chat-item"][data-peer-id="${peerId}"]`);
}

async function mutualChat(
  a: User,
  b: User,
  alice: { id: string },
  bob: { id: string },
): Promise<void> {
  await openChat(a.page, bob.id);
  await send(a.page, "Hello Bob");
  await openChat(b.page, alice.id);
  await send(b.page, "Hello Alice");
  await expect(
    a.page
      .locator(".message-list .message-text")
      .filter({ hasText: startsWithText("Hello Alice") }),
  ).toBeVisible();
  await expect(
    b.page
      .locator(".message-list .message-text")
      .filter({ hasText: startsWithText("Hello Bob") }),
  ).toBeVisible();
  await chatWith(a.page, bob.id).click();
  await expect(a.page.locator(".conversation-head")).toContainText(
    bob.id.slice(-10),
  );
}

function panel(page: Page) {
  return page.getByTestId("call-panel");
}

async function audioTracks(page: Page): Promise<number> {
  return page.evaluate(() => {
    const el = document.querySelector(
      '[data-testid="call-audio"]',
    ) as HTMLAudioElement | null;
    const stream = el?.srcObject as MediaStream | null;
    return stream ? stream.getAudioTracks().length : 0;
  });
}

type InboundStats = {
  packets: number;
  bytes: number;
};

async function inboundStats(
  page: Page,
  kind: "audio" | "video",
): Promise<InboundStats> {
  return page.evaluate(async (kind) => {
    const instrumentation = window as typeof window & {
      __pcs: RTCPeerConnection[];
    };
    const peerConnection = instrumentation.__pcs.at(-1);
    if (!peerConnection) throw new Error("No peer connection");

    const report = await peerConnection.getStats();
    let packets = 0;
    let bytes = 0;
    for (const stat of report.values()) {
      if (
        stat.type !== "inbound-rtp" ||
        !("kind" in stat) ||
        stat.kind !== kind
      )
        continue;
      const inbound = stat as RTCInboundRtpStreamStats;
      packets +=
        kind === "audio"
          ? (inbound.packetsReceived ?? 0)
          : (inbound.framesDecoded ?? 0);
      bytes += inbound.bytesReceived ?? 0;
    }
    return { packets, bytes };
  }, kind);
}

async function expectGrowing(
  page: Page,
  kind: "audio" | "video",
): Promise<void> {
  const first = await inboundStats(page, kind);
  await page.waitForTimeout(2_000);
  const second = await inboundStats(page, kind);
  expect(second.packets, `${kind} packets`).toBeGreaterThan(first.packets);
  expect(second.bytes, `${kind} bytes`).toBeGreaterThan(first.bytes);
}

function startsWithText(text: string): RegExp {
  return new RegExp(`^${text}`, "u");
}

test.describe("real browser chat", () => {
  test("global search opens the selected message and browser back restores results on mobile", async ({
    browser,
  }) => {
    const central = await openUser(browser);
    const first = await openUser(browser);
    const second = await openUser(browser);
    const centralAccount = await createAccount(central.page);
    const firstAccount = await createAccount(first.page);
    const secondAccount = await createAccount(second.page);
    await openChat(first.page, centralAccount.id);
    await send(first.page, "Earlier needle target");
    for (let index = 0; index < 30; index += 1)
      await send(first.page, `Intermediate message ${index}`);
    await send(first.page, "Later needle result");
    await openChat(second.page, centralAccount.id);
    await send(second.page, "Other chat needle result");
    await expect(chatWith(central.page, firstAccount.id)).toBeVisible();
    await expect(chatWith(central.page, secondAccount.id)).toBeVisible();
    await central.page.setViewportSize({ width: 390, height: 844 });
    await central.page
      .getByRole("textbox", { name: "Search chats" })
      .fill("needle");
    await central.page
      .getByRole("textbox", { name: "Search chats" })
      .press("Enter");
    const results = central.page.getByTestId("global-search-result");
    await expect(results).toHaveCount(3);
    await results.filter({ hasText: "Earlier needle target" }).click();
    await expect(central.page.locator(".conversation-head")).toContainText(
      firstAccount.id.slice(-10),
    );
    const selectedMessage = central.page
      .getByTestId("message-row")
      .filter({ hasText: "Earlier needle target" });
    await expect(selectedMessage).toBeInViewport();
    await expect(
      selectedMessage.locator('[data-testid="search-match"].search-current'),
    ).toHaveText("needle");
    await selectedMessage.getByTestId("message").click();
    await central.page.getByTestId("message-menu-reply").click();
    await expect(central.page.getByTestId("chat-search-bar")).toHaveCount(0);
    await expect(central.page.getByTestId("reply-banner")).toBeVisible();
    await central.page.goBack();
    await expect(central.page.getByTestId("reply-banner")).toHaveCount(0);
    await expect(central.page.getByTestId("chat-search-bar")).toHaveCount(0);
    await expect(central.page.locator(".conversation-head")).toBeVisible();
    await central.page.goBack();
    await expect(central.page.getByTestId("global-search-panel")).toBeVisible();
    await expect(central.page.getByTestId("global-search-result")).toHaveCount(
      3,
    );
    await results.filter({ hasText: "Earlier needle target" }).click();
    await expect(central.page.getByTestId("chat-search-bar")).toBeVisible();
    await central.page.getByRole("button", { name: "Close search" }).click();
    await expect(central.page.getByTestId("chat-search-bar")).toHaveCount(0);
    await central.page.setViewportSize({ width: 1280, height: 900 });
    await expect(
      chatWith(central.page, firstAccount.id).getByTestId("unread-count"),
    ).toHaveCount(0);
    await results.filter({ hasText: "Other chat needle result" }).click();
    await expect(central.page.getByTestId("chat-search-bar")).toBeVisible();
    await central.page.getByRole("button", { name: "Close search" }).click();
    await expect(central.page.getByTestId("chat-search-bar")).toHaveCount(0);
    await central.page.getByRole("button", { name: "Cancel" }).click();
    await expect(central.page.getByTestId("global-search-result")).toHaveCount(
      0,
    );
    await chatWith(central.page, firstAccount.id).click();
    await expect(central.page.locator(".conversation-head")).toContainText(
      firstAccount.id.slice(-10),
    );
    await expect(central.page.getByTestId("chat-search-bar")).toHaveCount(0);
  });

  test("seed phrase numbers and words fit their cells at mobile widths", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const page = user.page;

    for (const language of ["ru", "en", "uk"]) {
      await page.evaluate(
        (value) => localStorage.setItem("messages-lang", value),
        language,
      );
      await page.reload();

      for (const width of [360, 320]) {
        await page.setViewportSize({ width, height: 900 });
        for (const wordCount of [12, 24] as const) {
          await showSeedPhrase(page, wordCount);
          const seedList = page.getByTestId("seed-phrase");
          await expect(seedList.locator("li")).toHaveCount(wordCount);
          const selectionStyles = await seedList.evaluate((list) => {
            const number = getComputedStyle(list.querySelector(".seed-index")!);
            const word = getComputedStyle(
              list.querySelector("li span:last-child")!,
            );
            return {
              number: number.userSelect || number.webkitUserSelect,
              word: word.userSelect || word.webkitUserSelect,
            };
          });
          expect(selectionStyles.number).toBe("none");
          expect(selectionStyles.word).not.toBe("none");
          const layout = await seedList.evaluate((list) => {
            const items = [...list.querySelectorAll("li")];
            const rect = (element: Element) => {
              const box = element.getBoundingClientRect();
              return { left: box.left, right: box.right, width: box.width };
            };
            return items.map((item) => {
              const number = item.querySelector(".seed-index")!;
              const word = item.querySelector("span:last-child")!;
              return {
                item: rect(item),
                number: rect(number),
                word: rect(word),
                wordScrollWidth: word.scrollWidth,
                wordClientWidth: word.clientWidth,
              };
            });
          });

          for (const item of layout) {
            expect(item.number.right).toBeLessThanOrEqual(item.item.right + 1);
            expect(item.word.right).toBeLessThanOrEqual(item.item.right + 1);
            expect(item.wordScrollWidth).toBeLessThanOrEqual(
              item.wordClientWidth,
            );
          }
          const leftColumn = layout.filter((_, index) => index % 2 === 0);
          const rightColumn = layout.filter((_, index) => index % 2 === 1);
          expect(
            Math.max(...leftColumn.map((item) => item.item.right)),
          ).toBeLessThanOrEqual(
            Math.min(...rightColumn.map((item) => item.item.left)) + 1,
          );

          await seedList
            .locator("li span:last-child")
            .first()
            .evaluate((word) => {
              word.textContent = "absolute";
            });
          const longWord = await seedList
            .locator("li span:last-child")
            .first()
            .evaluate((word) => ({
              scrollWidth: word.scrollWidth,
              clientWidth: word.clientWidth,
              right: word.getBoundingClientRect().right,
              itemRight: word.parentElement!.getBoundingClientRect().right,
            }));
          expect(longWord.scrollWidth).toBeLessThanOrEqual(
            longWord.clientWidth,
          );
          expect(longWord.right).toBeLessThanOrEqual(longWord.itemRight + 1);

          await page.goto("/");
        }
      }
    }
  });

  test("welcome controls keep one full-width layout in every language", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const page = user.page;
    const languageSelect = page.locator(".welcome-language-select");

    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const language of ["ru", "en", "uk"]) {
        await languageSelect.selectOption(language);
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        const layout = await page.evaluate(() => {
          const card = document.querySelector(".auth-card")!;
          const elements = [
            document.querySelector('[data-testid="create-account"]')!,
            document.querySelector('[data-testid="open-login"]')!,
            document.querySelector(".welcome-language-select")!,
          ];
          const cardRect = card.getBoundingClientRect();
          return {
            card: { left: cardRect.left, right: cardRect.right },
            elements: elements.map((element) => {
              const rect = element.getBoundingClientRect();
              return {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                right: rect.right,
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
              };
            }),
          };
        });
        const [create, login, select] = layout.elements;
        for (const element of layout.elements) {
          expect(Math.abs(element.x - create!.x)).toBeLessThanOrEqual(1);
          expect(Math.abs(element.width - create!.width)).toBeLessThanOrEqual(
            1,
          );
          expect(element.height).toBe(44);
          expect(element.x).toBeGreaterThanOrEqual(layout.card.left);
          expect(element.right).toBeLessThanOrEqual(layout.card.right);
          expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
        }
        expect(login!.y).toBeGreaterThan(create!.y);
        expect(select!.y).toBeGreaterThan(login!.y);

        if (language === "ru") {
          const baseline = layout.elements.map(({ x, y, width, height }) => ({
            x,
            y,
            width,
            height,
          }));
          for (const nextLanguage of ["en", "uk"]) {
            await languageSelect.selectOption(nextLanguage);
            const changed = await page.evaluate(() =>
              [
                document.querySelector('[data-testid="create-account"]')!,
                document.querySelector('[data-testid="open-login"]')!,
                document.querySelector(".welcome-language-select")!,
              ].map((element) => {
                const rect = element.getBoundingClientRect();
                return {
                  x: rect.x,
                  y: rect.y,
                  width: rect.width,
                  height: rect.height,
                };
              }),
            );
            changed.forEach((item, index) => {
              expect(Math.abs(item.y - baseline[index]!.y)).toBeLessThanOrEqual(
                1,
              );
              expect(Math.abs(item.x - baseline[index]!.x)).toBeLessThanOrEqual(
                1,
              );
              expect(
                Math.abs(item.width - baseline[index]!.width),
              ).toBeLessThanOrEqual(1);
            });
          }
          await languageSelect.selectOption("ru");
        }
      }
    }

    await languageSelect.selectOption("uk");
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    expect(
      await page.evaluate(() => localStorage.getItem("messages-lang")),
    ).toBe("uk");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    await expect(page.locator(".welcome-language-select")).toHaveValue("uk");
  });

  test.beforeEach(async ({ serverControl }) => {
    activeUsers = [];
    await serverControl.stop();
    await serverControl.start();
  });

  test("shows live and persisted read receipts", async ({ browser }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    let pageLoads = 0;
    a.page.on("load", () => pageLoads++);

    await openChat(a.page, bob.id);
    await send(a.page, "Read this while online");
    await openChat(b.page, alice.id);
    await expect(
      a.page.locator('[data-testid="message"][data-direction="out"]'),
    ).toHaveAttribute("data-status", "read");
    await expect(
      a.page.getByTestId("message-status").filter({ hasText: "Read" }),
    ).toBeVisible();

    await logout(b.page, bob.phrase);
    await send(a.page, "Read this after reconnecting");
    await expect(
      a.page.locator(
        '[data-testid="message"][data-direction="out"][data-status="sent"]',
      ),
    ).toContainText("Read this after reconnecting");
    await logout(a.page, alice.phrase);
    expect(await signIn(b.page, bob.phrase)).toBe(bob.id);
    await chatWith(b.page, alice.id).click();
    await expect(
      b.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText("Read this after reconnecting") }),
    ).toBeVisible();
    expect(await signIn(a.page, alice.phrase)).toBe(alice.id);
    await chatWith(a.page, bob.id).click();
    await expect(
      a.page
        .locator('[data-testid="message"][data-direction="out"]')
        .filter({ hasText: startsWithText("Read this after reconnecting") }),
    ).toHaveAttribute("data-status", "read");
  });

  test("sends, accepts, and saves a file with identical bytes", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    const bytes = Buffer.from([0, 1, 2, 127, 128, 254, 255]);
    await mutualChat(a, b, alice, bob);
    await a.page.getByTestId("attach-file").click();
    await a.page.getByTestId("file-picker").setInputFiles({
      name: "sample.bin",
      mimeType: "application/octet-stream",
      buffer: bytes,
    });
    await expect(a.page.getByTestId("file-panel")).toContainText("sample.bin");
    await expect(b.page.getByTestId("file-panel")).toContainText("sample.bin");
    const filePanel = b.page.getByTestId("file-panel");
    await filePanel
      .getByRole("button", { name: strings.en.fileAccept, exact: true })
      .click();
    await expect(
      filePanel.getByRole("button", {
        name: strings.en.fileSave,
        exact: true,
      }),
    ).toBeVisible({ timeout: 20_000 });
    const downloadPromise = b.page.waitForEvent("download", {
      timeout: 20_000,
    });
    await filePanel
      .getByRole("button", { name: strings.en.fileSave, exact: true })
      .click();
    await expect(
      filePanel.getByRole("button", {
        name: strings.en.fileClose,
        exact: true,
      }),
    ).toBeVisible();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    const stream = await download.createReadStream();
    if (!stream) throw new Error("The file download did not produce a stream");
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks)).toEqual(bytes);
  });

  test("syncs own messages instantly across devices and keeps reply order", async ({
    browser,
  }) => {
    const firstDevice = await openUser(browser);
    const alice = await createAccount(firstDevice.page);
    const secondDevice = await openUser(browser);
    expect(await signIn(secondDevice.page, alice.phrase)).toBe(alice.id);
    const bobUser = await openUser(browser);
    const bob = await createAccount(bobUser.page);

    await openChat(firstDevice.page, bob.id);
    await openChat(secondDevice.page, bob.id);
    await send(firstDevice.page, "Alice device one");
    const secondDeviceMessages = secondDevice.page.locator(
      ".message-list .message-text",
    );
    await expect(
      secondDeviceMessages.filter({ hasText: /^Alice device one/u }),
    ).toBeVisible();

    await openChat(bobUser.page, alice.id);
    await send(bobUser.page, "Bob replies");
    await send(firstDevice.page, "Alice follows up");

    for (const page of [firstDevice.page, secondDevice.page]) {
      const messages = page.locator(".message-list .message-text");
      await expect(messages).toHaveText([
        /^Alice device one/u,
        /^Bob replies/u,
        /^Alice follows up/u,
      ]);
    }
  });

  test("chat controls and long message fit a 360px viewport", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const user = await openUser(browser);
    const { page } = user;
    await createAccount(page);
    const bob = await createAccount((await openUser(browser)).page);
    await page.setViewportSize({ width: 360, height: 780 });
    await openChat(page, bob.id);

    const backButton = page.getByTestId("mobile-back");
    await expect(backButton).toBeVisible();
    await expect(backButton).toHaveAccessibleName("Back");
    await expect(backButton).toHaveAttribute("title", "Back");
    await expect(backButton).toHaveText("");
    const backBox = await backButton.boundingBox();
    expect(backBox).not.toBeNull();
    expect(backBox!.width).toBeGreaterThanOrEqual(44);
    expect(backBox!.height).toBeGreaterThanOrEqual(44);

    await page.getByTestId("chat-menu").click();
    const menu = page.locator(".conversation-menu-panel");
    const clearButton = page.getByTestId("clear-chat");
    const deleteButton = page.getByTestId("delete-chat");
    await expect(clearButton).toBeVisible();
    await expect(deleteButton).toBeVisible();
    expect(
      await menu.evaluate((element) => getComputedStyle(element).display),
    ).toBe("grid");
    const menuBox = await menu.boundingBox();
    const clearBox = await clearButton.boundingBox();
    const deleteBox = await deleteButton.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(clearBox).not.toBeNull();
    expect(deleteBox).not.toBeNull();
    expect(deleteBox!.y).toBeGreaterThan(clearBox!.y);
    expect(Math.abs(deleteBox!.x - clearBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(deleteBox!.width - clearBox!.width)).toBeLessThanOrEqual(1);
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(360);
    await page.getByTestId("chat-menu").click();

    const text = Array.from({ length: 34 }, () => "ordinary").join(" ");
    await send(page, text);
    const message = page.locator(
      '[data-testid="message"][data-direction="out"]',
    );
    await expect(message).toContainText(text);
    const listBox = await page.locator(".message-list").boundingBox();
    const messageBox = await message.boundingBox();
    expect(listBox).not.toBeNull();
    expect(messageBox).not.toBeNull();
    const widthRatio = messageBox!.width / listBox!.width;
    expect(widthRatio).toBeGreaterThan(0.78);
    expect(widthRatio).toBeLessThanOrEqual(0.9);
    const row = message.locator("xpath=..");
    const rowSpan = await row.evaluate((element) => {
      const list = element.closest(".message-list")!;
      const listStyle = getComputedStyle(list);
      const listRect = list.getBoundingClientRect();
      const rowRect = element.getBoundingClientRect();
      return {
        paddingLeft: parseFloat(listStyle.paddingLeft),
        paddingRight: parseFloat(listStyle.paddingRight),
        left: rowRect.left - listRect.left,
        width: rowRect.width,
        innerWidth: list.clientWidth,
      };
    });
    /* The row takes the whole feed, while the bubble keeps its share of it. */
    expect(Math.abs(rowSpan.left - rowSpan.paddingLeft)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        rowSpan.width -
          (rowSpan.innerWidth - rowSpan.paddingLeft - rowSpan.paddingRight),
      ),
    ).toBeLessThanOrEqual(1);
    expect(messageBox!.width).toBeLessThanOrEqual(rowSpan.width * 0.88 + 1);
    expect(
      await message.evaluate((element) => {
        const style = getComputedStyle(element);
        return { overflowWrap: style.overflowWrap, wordBreak: style.wordBreak };
      }),
    ).toEqual({ overflowWrap: "anywhere", wordBreak: "normal" });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);

    await send(page, "needle in the middle, another needle at the end");
    await page.getByTestId("chat-menu").click();
    await page.getByTestId("chat-menu-search").click();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    const searchInput = page.getByTestId("chat-search-input");
    await searchInput.fill("needle");
    await searchInput.press("Enter");
    await expect(page.getByTestId("search-match")).toHaveCount(2);
    await expect(page.getByTestId("chat-search-count")).toHaveText("1 of 2");
    await page.getByRole("button", { name: "Earlier" }).click();
    await expect(page.getByTestId("chat-search-count")).toHaveText("2 of 2");
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page.getByTestId("search-match")).toHaveCount(0);

    const searchableRow = page
      .getByTestId("message-row")
      .filter({ hasText: "needle in the middle" });
    await page.getByTestId("chat-menu").click();
    await page.getByTestId("chat-menu-search").click();
    await page.getByTestId("chat-search-input").fill("needle");
    await page.getByTestId("chat-search-input").press("Enter");
    await searchableRow.getByTestId("message").click();
    await page.getByTestId("message-menu-select").click();
    await expect(page.getByTestId("selection-bar")).toBeVisible();
    await expect(page.getByTestId("chat-search-bar")).toHaveCount(0);
    await page.getByTestId("selection-close").click();

    await page.getByTestId("chat-menu").click();
    await page.getByTestId("chat-menu-search").click();
    await page.getByTestId("chat-search-input").fill("needle");
    await page.getByTestId("chat-search-input").press("Enter");
    await searchableRow.getByTestId("message").click();
    await page.getByTestId("message-menu-reply").click();
    await expect(page.getByTestId("chat-search-bar")).toHaveCount(0);
    await expect(page.getByTestId("reply-banner")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("reply-banner")).toHaveCount(0);
    await expect(page.getByTestId("chat-header-name")).toBeVisible();

    const uniqueWord = "search98bviewport";
    await send(page, uniqueWord);
    await expect(
      page.locator('[data-testid="message"][data-direction="out"]').filter({
        hasText: uniqueWord,
      }),
    ).toHaveAttribute("data-status", /^(sent|delivered|read)$/u);
    for (let index = 0; index < 55; index += 1) {
      const text = `after search message ${index}`;
      await send(page, text);
      await expect(
        page.locator('[data-testid="message"][data-direction="out"]').filter({
          hasText: text,
        }),
      ).toHaveAttribute("data-status", /^(sent|delivered|read)$/u);
    }
    await page.reload();
    await expect(page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await page.getByTestId("mobile-back").click();
    await chatWith(page, bob.id).click();
    await expect(page.getByTestId("chat-header-name")).toContainText(
      bob.id.slice(-10),
    );
    await page.getByTestId("chat-menu").click();
    await page.getByTestId("chat-menu-search").click();
    const viewportSearchInput = page.getByTestId("chat-search-input");
    await viewportSearchInput.fill(uniqueWord);
    await viewportSearchInput.press("Enter");
    await expect(page.getByTestId("chat-search-count")).toHaveText("1 of 1");
    const viewportMatch = page.getByTestId("search-match");
    await expect(viewportMatch).toBeInViewport();
    await page.locator(".message-list").evaluate((list) => {
      list.scrollTop = list.scrollHeight;
    });
    await viewportSearchInput.press("Enter");
    await expect(viewportMatch).toBeInViewport();
  });

  test("copies the full peer ID from the chat menu", async ({ browser }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.context.grantPermissions(["clipboard-read", "clipboard-write"]);

    await openChat(a.page, bob.id);
    await a.page.getByTestId("chat-menu").click();
    const copyButton = a.page.getByTestId("copy-peer-id");
    await copyButton.click();

    await expect(copyButton).toHaveText("ID copied");
    await expect(a.page.locator(".conversation-menu-panel")).toBeVisible();
    expect(await a.page.evaluate(() => navigator.clipboard.readText())).toBe(
      bob.id,
    );
    await expect(a.page.locator(".contact-name-trigger small")).toHaveText(
      bob.id.slice(-10),
    );
    await expect(a.page.locator(".conversation-menu-panel")).toHaveCount(0, {
      timeout: 3000,
    });
  });

  test("starts the queued chat search load for the newly active chat", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const c = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    const carol = await createAccount(c.page);
    await openChat(a.page, bob.id);
    for (let index = 0; index < 55; index++)
      await send(a.page, `Bob history ${index}`);
    await openChat(a.page, carol.id);
    for (let index = 0; index < 55; index++)
      await send(a.page, `Carol history ${index}`);
    await a.page.reload();
    await expect(a.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await chatWith(a.page, bob.id).click();
    await expect(
      a.page.locator(".message-list [data-testid=message]"),
    ).toHaveCount(50);

    let releaseHistory!: () => void;
    const historyBlocked = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    let historyStarted!: () => void;
    const historyStartedPromise = new Promise<void>((resolve) => {
      historyStarted = resolve;
    });
    let carolHistoryRequests = 0;
    await a.page.route(`**/history/${bob.id}*`, async (route) => {
      historyStarted();
      await historyBlocked;
      await route.continue();
    });
    await a.page.route(`**/history/${carol.id}*`, async (route) => {
      carolHistoryRequests += 1;
      await route.continue();
    });

    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("chat-menu-search").click();
    const search = a.page.getByTestId("chat-search-input");
    await search.fill("missing phrase");
    await search.press("Enter");
    await historyStartedPromise;
    await chatWith(a.page, carol.id).click();
    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("chat-menu-search").click();
    await a.page.getByTestId("chat-search-input").fill("missing phrase");
    await a.page.getByTestId("chat-search-input").press("Enter");
    const carolRequestsBeforeRelease = carolHistoryRequests;
    releaseHistory();
    await expect
      .poll(() => carolHistoryRequests)
      .toBeGreaterThan(carolRequestsBeforeRelease);
  });

  test("clears the empty search status when a matching message arrives", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    await send(b.page, "ordinary incoming message");
    await expect(
      a.page.locator(".message-list [data-testid=message]"),
    ).toHaveCount(1);
    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("chat-menu-search").click();
    await a.page.getByTestId("chat-search-input").fill("arrives later");
    await a.page.getByTestId("chat-search-input").press("Enter");
    await expect(a.page.getByTestId("chat-search-status")).toHaveText(
      "No results found",
    );
    await send(b.page, "The phrase arrives later");
    await expect(a.page.getByTestId("search-match")).toHaveCount(1);
    await expect(a.page.getByTestId("chat-search-status")).toHaveCount(0);
  });

  test("shows the full peer ID manually when clipboard copying fails on mobile", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    await createAccount(user.page);
    const bob = await createAccount((await openUser(browser)).page);
    await user.page.setViewportSize({ width: 360, height: 780 });
    await openChat(user.page, bob.id);
    await user.page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error("blocked")) },
      });
      document.execCommand = () => false;
    });

    await user.page.getByTestId("chat-menu").click();
    await user.page.getByTestId("copy-peer-id").click();

    const failure = user.page.getByTestId("id-copy-failed");
    const fallback = user.page.getByTestId("id-copy-fallback");
    await expect(user.page.locator(".conversation-menu-panel")).toHaveCount(0);
    await expect(failure).toContainText(
      /^Could not copy automatically\. Select and copy the ID manually:/u,
    );
    await expect(fallback).toHaveText(bob.id);
    const box = await failure.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    expect(
      await user.page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
  });

  test("hides peer ID copying in Saved messages and keeps profile copying", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const alice = await createAccount(user.page);
    await user.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await startNewChatById(user.page);
    await user.page.getByTestId("peer-id-input").fill(alice.id);
    await user.page.getByTestId("new-chat").click();
    await expect(user.page.getByTestId("saved-chat-title")).toBeVisible();

    await user.page.getByTestId("chat-menu").click();
    await expect(user.page.getByTestId("copy-peer-id")).toHaveCount(0);
    await user.page.getByTestId("chat-menu").click();
    await user.page.getByTestId("profile").click();
    await expect(user.page.getByTestId("profile-id")).toHaveCount(0);
    await user.page.getByTestId("profile-me").click();
    await user.page.getByTestId("user-id").click();

    await expect(
      user.page
        .getByTestId("profile-window")
        .locator(".profile-id [role=status]"),
    ).toHaveText("Copied");
    expect(await user.page.evaluate(() => navigator.clipboard.readText())).toBe(
      alice.id,
    );
  });

  test("copies an ID from a conversation initiated by the other account", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.context.grantPermissions(["clipboard-read", "clipboard-write"]);

    await openChat(b.page, alice.id);
    await send(b.page, "Started by Bob");
    const aliceChat = chatWith(a.page, bob.id);
    await expect(aliceChat).toBeVisible();
    await aliceChat.click();
    await a.page.getByTestId("chat-menu").click();
    const copyButton = a.page.getByTestId("copy-peer-id");
    await copyButton.click();

    await expect(copyButton).toHaveText("ID copied");
    await expect(a.page.locator(".conversation-menu-panel")).toBeVisible();
    expect(await a.page.evaluate(() => navigator.clipboard.readText())).toBe(
      bob.id,
    );
    await expect(a.page.locator(".conversation-menu-panel")).toHaveCount(0, {
      timeout: 3000,
    });
  });

  test("resets copy feedback when switching to another chat", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    await createAccount(user.page);
    const bob = await createAccount((await openUser(browser)).page);
    const carol = await createAccount((await openUser(browser)).page);
    await user.context.grantPermissions(["clipboard-read", "clipboard-write"]);

    await openChat(user.page, bob.id);
    await user.page.getByTestId("chat-menu").click();
    const copyButton = user.page.getByTestId("copy-peer-id");
    await copyButton.click();
    await expect(copyButton).toHaveText("ID copied");
    await openChat(user.page, carol.id);
    await expect(copyButton).toHaveText("Copy ID");

    await copyButton.click();
    await expect(copyButton).toHaveText("ID copied");
    expect(await user.page.evaluate(() => navigator.clipboard.readText())).toBe(
      carol.id,
    );
  });

  test("shows a visible profile copy error when automatic copying fails", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const alice = await createAccount(user.page);
    await user.page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error("blocked")) },
      });
      document.execCommand = () => false;
    });

    await user.page.getByTestId("profile").click();
    await user.page.getByTestId("profile-me").click();
    await user.page.getByTestId("user-id").click();

    await expect(user.page.getByTestId("profile-id-copy-failed")).toContainText(
      /^Could not copy automatically\. Select and copy the ID manually:/u,
    );
    await expect(user.page.getByTestId("user-id")).toHaveText(alice.id);
  });

  test("keeps a cleared chat in the interface after reload and shows Bob's new message", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "Old conversation");
    await openChat(b.page, alice.id);
    await expect(
      b.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Old conversation/u }),
    ).toBeVisible();

    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("clear-chat").click();
    await expect(a.page.getByRole("alertdialog")).toContainText(
      "The conversation will be cleared only for you, on all your devices,",
    );
    await a.page.getByRole("button", { name: "Cancel" }).click();
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(a.page.locator(".message-list .message-text")).toContainText(
      "Old conversation",
    );

    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("clear-chat").click();
    await a.page.getByTestId("confirm-clear-chat").click();
    await expect(a.page.getByTestId("chat-cleared-notice")).toHaveText(
      "You cleared this chat",
    );
    await expect(chatWith(a.page, bob.id)).toContainText("Chat cleared");
    await expect(
      b.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Old conversation/u }),
    ).toBeVisible();

    await a.page.reload();
    await expect(a.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await expect(chatWith(a.page, bob.id)).toContainText("Chat cleared");
    await send(b.page, "A new conversation");
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await chatWith(a.page, bob.id).click();
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^A new conversation/u }),
    ).toBeVisible();
  });

  test("keeps the chat on network failure and allows retry from the confirmation dialog", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Keep me if deletion fails");

    const deleteRoute = async (route: import("@playwright/test").Route) => {
      if (route.request().method() === "DELETE") await route.abort();
      else await route.continue();
    };
    await a.page.route("**/conversations/**", deleteRoute);
    a.expectedDeleteFailure = true;
    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("clear-chat").click();
    await a.page.getByTestId("confirm-clear-chat").click();
    await expect(a.page.getByTestId("chat-error")).toBeVisible();
    await expect(a.page.getByTestId("chat-error")).toHaveText(
      "Could not clear the chat. Check your connection and try again.",
    );
    a.expectedDeleteFailure = false;
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Keep me if deletion fails/u }),
    ).toBeVisible();

    await a.page.unroute("**/conversations/**", deleteRoute);
    await a.page.getByTestId("confirm-clear-chat").click();
    await expect(a.page.getByTestId("chat-cleared-notice")).toBeVisible();
    await expect(chatWith(a.page, bob.id)).toContainText("Chat cleared");
  });

  test("erases Alice's messages for Bob as one stub and keeps Bob's own message", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "Erase group one");
    await send(a.page, "Erase group two");
    await send(a.page, "Erase group three");
    await openChat(b.page, alice.id);
    const bobMessages = b.page.locator(".message-list .message-text");
    for (const text of [
      "Erase group one",
      "Erase group two",
      "Erase group three",
    ])
      await expect(
        bobMessages.filter({ hasText: new RegExp(`^${text}`, "u") }),
      ).toBeVisible();

    await send(b.page, "Bob's own message");
    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("delete-chat").click();
    await expect(a.page.getByRole("alertdialog")).toContainText(
      "all your messages in it will be erased from the server",
    );
    await a.page.getByTestId("confirm-delete-chat").click();

    await expect(b.page.getByTestId("message-deleted")).toHaveCount(1);
    await expect(b.page.getByTestId("message-deleted")).toHaveText(
      "The other person deleted these messages",
    );
    await expect(
      bobMessages.filter({ hasText: /^Bob's own message/u }),
    ).toBeVisible();
    await expect(b.page.locator('[data-testid="message-row"]')).toHaveCount(2);
  });

  test("shows a visible error and keeps the chat when delete-chat is offline", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const bob = await createAccount(b.page);
    await createAccount(a.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Keep this while offline");
    a.expectedDeleteFailure = true;
    await a.context.setOffline(true);

    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("delete-chat").click();
    await a.page.getByTestId("confirm-delete-chat").click();
    const error = a.page.getByTestId("chat-error");
    await expect(error).toBeVisible();
    expect(
      await error.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.display !== "none" && style.visibility !== "hidden";
      }),
    ).toBe(true);
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Keep this while offline/u }),
    ).toBeVisible();
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    a.expectedDeleteFailure = false;
    await a.context.setOffline(false);
  });

  test("updates another window without reloading and fits the cleared notice at 360px", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Across Alice's windows");

    const secondWindow = await a.context.newPage();
    await secondWindow.goto("/");
    await expect(secondWindow.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(chatWith(secondWindow, bob.id)).toBeVisible();
    await a.page.setViewportSize({ width: 360, height: 780 });
    await a.page.getByTestId("chat-menu").click();
    await expect(a.page.getByTestId("chat-menu")).toBeVisible();
    expect(
      await a.page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
    await a.page.getByTestId("clear-chat").click();
    await a.page.getByTestId("confirm-clear-chat").click();
    const notice = a.page.getByTestId("chat-cleared-notice");
    await expect(notice).toBeVisible();
    await expect(chatWith(a.page, bob.id)).toContainText("Chat cleared");
    await expect(chatWith(secondWindow, bob.id)).toContainText("Chat cleared");
    const noticeBox = await notice.boundingBox();
    expect(noticeBox).not.toBeNull();
    expect(noticeBox!.x).toBeGreaterThanOrEqual(0);
    expect(noticeBox!.x + noticeBox!.width).toBeLessThanOrEqual(360);
    expect(
      await a.page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
  });

  test("delete chat removes it immediately in both windows", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Delete from both windows");

    const secondWindow = await a.context.newPage();
    await secondWindow.goto("/");
    await expect(secondWindow.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await expect(chatWith(secondWindow, bob.id)).toBeVisible();

    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("delete-chat").click();
    await a.page.getByTestId("confirm-delete-chat").click();
    await expect(chatWith(a.page, bob.id)).toHaveCount(0);
    await expect(chatWith(secondWindow, bob.id)).toHaveCount(0);
    await expect(a.page.locator(".messenger")).not.toHaveClass(/show-chat/u);
  });

  test("deletes a chat from the list with hover, keyboard focus, and confirmation", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(b.page, alice.id);
    await send(b.page, "Hover delay test");
    await send(b.page, "Delete from the list");

    const secondWindow = await a.context.newPage();
    await secondWindow.goto("/");
    await expect(secondWindow.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(chatWith(secondWindow, bob.id)).toBeVisible();
    const row = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
    const item = chatWith(a.page, bob.id);
    const basket = row.getByTestId("chat-row-delete");
    expect(await row.locator("button button").count()).toBe(0);
    await expect
      .poll(() =>
        basket.evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe("0");
    await row.hover();
    const opacity = () =>
      basket.evaluate((element) => getComputedStyle(element).opacity);
    await expect.poll(opacity).toBe("1");
    await item.focus();
    await a.page.keyboard.press("Tab");
    await expect(basket).toBeFocused();
    expect(await opacity()).toBe("1");
    await expect(basket).toHaveAttribute("aria-label", "Delete chat");

    await basket.click();
    const dialog = a.page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "all your messages in it will be erased from the server",
    );
    await expect(a.page.locator(".messenger")).not.toHaveClass(/show-chat/u);
    await a.page.getByTestId("confirm-delete-chat").click();
    await expect(chatWith(a.page, bob.id)).toHaveCount(0);
    await expect(chatWith(secondWindow, bob.id)).toHaveCount(0);
  });

  test("chat row basket appears only after a delayed mouse hover", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(b.page, alice.id);
    await send(b.page, "Hover delay test");

    const row = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
    const basket = row.getByTestId("chat-row-delete");
    const opacity = () =>
      basket.evaluate((element) => getComputedStyle(element).opacity);
    await expect(row).toBeVisible();
    await row.hover();
    expect(await opacity()).toBe("0");
    await a.page.waitForTimeout(300);
    expect(await opacity()).toBe("0");
    await expect.poll(opacity, { timeout: 3000 }).toBe("1");

    await a.page.mouse.move(0, 0);
    await expect.poll(opacity).toBe("0");
  });

  test("selected chat basket hides after the mouse leaves its row", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(b.page, alice.id);
    await send(b.page, "Selected chat hover");

    const row = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
    const item = row.getByTestId("chat-item");
    const basket = row.getByTestId("chat-row-delete");
    const opacity = () =>
      basket.evaluate((element) => getComputedStyle(element).opacity);
    await expect(item).toBeVisible();
    await item.click();
    await expect(item).toHaveClass(/selected/u);
    await a.page.getByTestId("message-input").hover();
    await a.page.waitForTimeout(1500);
    await expect.poll(opacity).toBe("0");
  });

  test("deleting an unopened list chat leaves the open chat selected", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const c = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    const charlie = await createAccount(c.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Bob remains unopened");
    await openChat(a.page, charlie.id);

    const bobRow = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
    await bobRow.hover();
    const basket = bobRow.getByTestId("chat-row-delete");
    await expect
      .poll(() =>
        basket.evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe("1");
    await basket.click();
    await a.page.getByTestId("confirm-delete-chat").click();

    await expect(chatWith(a.page, bob.id)).toHaveCount(0);
    await expect(a.page.locator(".messenger")).toHaveClass(/show-chat/u);
    await expect(a.page.locator(".chat-list-item.selected")).toHaveAttribute(
      "data-peer-id",
      charlie.id,
    );
  });

  test("shows list deletion failure in the dialog and succeeds on retry", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Keep this after list delete fails");

    const deleteRoute = async (route: import("@playwright/test").Route) => {
      if (
        route.request().method() === "POST" &&
        route.request().url().includes("/erase")
      )
        await route.abort();
      else await route.continue();
    };
    await a.page.route("**/conversations/**", deleteRoute);
    a.expectedDeleteFailure = true;
    const row = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
    await row.hover();
    const basket = row.getByTestId("chat-row-delete");
    await expect
      .poll(() =>
        basket.evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe("1");
    await basket.click();
    await a.page.getByTestId("confirm-delete-chat").click();
    await expect(a.page.getByTestId("chat-error")).toHaveText(
      "Could not delete the chat. Check your connection and try again.",
    );
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Keep this after list delete fails/u }),
    ).toBeVisible();
    a.expectedDeleteFailure = false;

    await a.page.unroute("**/conversations/**", deleteRoute);
    await a.page.getByTestId("confirm-delete-chat").click();
    await expect(chatWith(a.page, bob.id)).toHaveCount(0);
  });

  test("long press reveals the list basket on touch without opening the chat", async ({
    browser,
  }) => {
    const a = await openUser(browser, {
      viewport: { width: 360, height: 780 },
      isMobile: true,
      hasTouch: true,
    });
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Touch list basket");
    await a.page.getByTestId("mobile-back").click();
    await openChat(b.page, alice.id);
    await send(b.page, "Unread mobile preview");

    const row = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
    const item = chatWith(a.page, bob.id);
    const basket = row.getByTestId("chat-row-delete");
    const unread = row.getByTestId("unread-count");
    await expect(unread).toBeVisible();
    const itemBox = await item.boundingBox();
    expect(itemBox).not.toBeNull();
    await item.dispatchEvent("pointerdown", {
      pointerId: 7,
      pointerType: "touch",
      isPrimary: true,
      clientX: itemBox!.x + 20,
      clientY: itemBox!.y + 20,
    });
    await expect(basket).toHaveCSS("opacity", "1");
    await item.dispatchEvent("pointerup", {
      pointerId: 7,
      pointerType: "touch",
      isPrimary: true,
      clientX: itemBox!.x + 20,
      clientY: itemBox!.y + 20,
    });
    await expect(basket).toHaveCSS("opacity", "1");
    await expect(a.page.locator(".messenger")).not.toHaveClass(/show-chat/u);

    await item.click();
    await expect(a.page.locator(".messenger")).not.toHaveClass(/show-chat/u);
    await expect(basket).toHaveCSS("opacity", "1");

    const basketBox = await basket.boundingBox();
    const timeBox = await row.locator("small").boundingBox();
    const unreadBox = await unread.boundingBox();
    expect(basketBox).not.toBeNull();
    expect(timeBox).not.toBeNull();
    expect(unreadBox).not.toBeNull();
    await expect(row.getByTestId("chat-item-time")).toHaveCSS("opacity", "0");
    await expect(unread).toHaveCSS("opacity", "0");
    expect(basketBox!.x).toBeGreaterThanOrEqual(0);
    expect(basketBox!.x + basketBox!.width).toBeLessThanOrEqual(360);
    expect(
      await a.page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);

    await chatWith(a.page, alice.id).click();
    await expect(basket).toHaveCSS("opacity", "0");
    await a.page.getByTestId("mobile-back").click();
    await expect(a.page.locator(".messenger")).not.toHaveClass(/show-chat/u);
    await item.click();
    await expect(a.page.locator(".messenger")).toHaveClass(/show-chat/u);
  });

  test("Saved messages has a list basket and remains after deletion", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const user = await createAccount(a.page);
    const row = a.page.locator(`.chat-row[data-peer-id="${user.id}"]`);
    await expect(row.getByTestId("chat-row-delete")).toHaveCount(1);
    await row.hover();
    const basket = row.getByTestId("chat-row-delete");
    await expect
      .poll(() =>
        basket.evaluate((element) => getComputedStyle(element).opacity),
      )
      .toBe("1");
    await basket.click();
    const dialog = a.page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      "Your notes will be cleared on all your devices",
    );
    await expect(dialog).not.toContainText("other person");
    await a.page.getByTestId("confirm-delete-chat").click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(1);
  });

  test("a new message restores a chat after deletion", async ({ browser }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Initial message before deletion");
    await openChat(b.page, alice.id);

    await a.page.getByTestId("chat-menu").click();
    await a.page.getByTestId("delete-chat").click();
    await a.page.getByTestId("confirm-delete-chat").click();
    await expect(chatWith(a.page, bob.id)).toHaveCount(0);

    await send(b.page, "Message restores the chat");
    await expect(chatWith(a.page, bob.id)).toContainText(
      "Message restores the chat",
    );
    await chatWith(a.page, bob.id).click();
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Message restores the chat/u }),
    ).toBeVisible();
  });

  test("shows presence only after two-way chat and updates after reconnect", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    let b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await expect(a.page.getByTestId("presence-label")).toHaveCount(0);
    await expect(
      chatWith(a.page, bob.id).getByTestId("presence-dot"),
    ).toHaveCount(0);
    await send(a.page, "Hello Bob");
    await openChat(b.page, alice.id);
    await send(b.page, "Hello Alice");

    await expect(a.page.getByTestId("presence-label")).toHaveText("online");
    await expect(
      chatWith(a.page, bob.id).getByTestId("presence-dot"),
    ).toBeVisible();

    await b.context.close();
    await expect(a.page.getByTestId("presence-label")).toContainText(
      "last seen",
    );
    await expect(
      chatWith(a.page, bob.id).getByTestId("presence-dot"),
    ).toHaveCount(0);
    b = await openUser(browser);
    await signIn(b.page, bob.phrase);
    await expect(a.page.getByTestId("presence-label")).toHaveText("online");
    await expect(
      chatWith(a.page, bob.id).getByTestId("presence-dot"),
    ).toBeVisible();
  });

  test("updates presence after the first reply without reloading", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    let pageLoads = 0;
    a.page.on("load", () => pageLoads++);

    await openChat(a.page, bob.id);
    await expect(a.page.getByTestId("presence-label")).toHaveCount(0);
    await send(a.page, "First message from Alice");
    await openChat(b.page, alice.id);
    await send(b.page, "First reply from Bob");

    await expect(a.page.getByTestId("presence-label")).toHaveText("online");
    expect(pageLoads).toBe(0);
    await expect(
      chatWith(a.page, bob.id).getByTestId("presence-dot"),
    ).toBeVisible();
  });

  test("saved messages open from your own ID, stay single and sync to a second device", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const alice = await createAccount(a.page);

    await startNewChatById(a.page);
    await a.page.getByTestId("peer-id-input").fill(alice.id);
    await a.page.getByTestId("new-chat").click();
    await expect(a.page.getByTestId("saved-chat-title")).toHaveText(
      "Saved messages",
    );

    await send(a.page, "Note to myself");
    const notes = a.page.locator(".message-list .message-text");
    await expect(notes).toHaveText(["Note to myself"]);
    await expect(a.page.getByTestId("unread-count")).toHaveCount(0);
    const status = a.page.getByTestId("message-status");
    await expect(status).toHaveCount(1);
    expect(await status.innerText()).not.toMatch(
      /(sending|sent|delivered|read)/u,
    );
    await expect(a.page.getByTestId("presence-label")).toHaveCount(0);
    await expect(a.page.getByTestId("presence-dot")).toHaveCount(0);

    await a.page.reload();
    await expect(a.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await chatWith(a.page, alice.id).click();
    await expect(a.page.locator(".message-list .message-text")).toHaveText([
      "Note to myself",
    ]);
    await expect(a.page.getByTestId("unread-count")).toHaveCount(0);

    const second = await openUser(browser);
    expect(await signIn(second.page, alice.phrase)).toBe(alice.id);
    await chatWith(second.page, alice.id).click();
    await expect(second.page.locator(".message-list .message-text")).toHaveText(
      ["Note to myself"],
    );
    await expect(second.page.getByTestId("unread-count")).toHaveCount(0);
  });

  test("shows the empty saved messages row first with a hint", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const alice = await createAccount(a.page);

    const rows = a.page.locator('[data-testid="chat-item"]');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute("data-peer-id", alice.id);
    await chatWith(a.page, alice.id).click();
    await expect(a.page.getByTestId("saved-chat-title")).toHaveText(
      "Saved messages",
    );
    await expect(a.page.getByTestId("saved-hint")).toHaveText(
      "Notes to yourself. They are stored encrypted and available on all your devices.",
    );
    await expect(a.page.getByLabel("Contact name (optional)")).toHaveCount(0);

    const b = await openUser(browser);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "A newer chat with Bob");
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(
      a.page.locator('[data-testid="chat-item"]').first(),
    ).toHaveAttribute("data-peer-id", alice.id);
    await expect(chatWith(a.page, alice.id)).toContainText("Saved messages");
  });

  test.afterEach(async () => {
    const errors = activeUsers.flatMap((user, index) =>
      user.errors.map((error) => `user ${index + 1}: ${error}`),
    );
    await Promise.all(activeUsers.map((user) => user.context.close()));
    expect(errors, "pageerror or console.error from any test user").toEqual([]);
  });

  test("two users exchange a message, get delivery status and unread count without auto-opening", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "Hello from Alice");
    await expect(
      a.page.locator('[data-testid="message"][data-status="delivered"]'),
    ).toContainText("Hello from Alice");
    await expect(chatWith(b.page, alice.id)).toContainText("Hello from Alice");
    await expect(
      chatWith(b.page, alice.id).getByTestId("unread-count"),
    ).toHaveText("1");
    await expect(b.page.locator(".conversation-head")).toHaveCount(0);

    await chatWith(b.page, alice.id).click();
    await expect(b.page.getByTestId("message")).toContainText(
      "Hello from Alice",
    );
    await send(b.page, "Hi Alice");
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText("Hi Alice") }),
    ).toBeVisible();
    const expectedDay = await a.page.evaluate(() =>
      new Intl.DateTimeFormat(document.documentElement.lang, {
        day: "numeric",
        month: "long",
      }).format(new Date()),
    );
    await expect(a.page.getByTestId("day-separator")).toHaveCount(1);
    await expect(a.page.getByTestId("day-separator")).toHaveText(expectedDay);
  });

  test("keeps the composer visible and compact when the keyboard reduces the viewport", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Baseline for composer resize");

    await a.page.setViewportSize({ width: 360, height: 640 });
    const input = a.page.getByTestId("message-input");
    const sendButton = a.page.getByTestId("send-message");
    await input.click();
    await a.page.setViewportSize({ width: 360, height: 340 });

    const appHeader = await a.page.locator(".app-header").boundingBox();
    const chatHeader = await a.page.locator(".conversation-head").boundingBox();
    const emptyInput = await input.boundingBox();
    expect(appHeader).not.toBeNull();
    expect(chatHeader).not.toBeNull();
    expect(emptyInput).not.toBeNull();
    expect(appHeader!.y).toBeGreaterThanOrEqual(0);
    expect(chatHeader!.y).toBeGreaterThanOrEqual(0);
    expect(emptyInput!.y + emptyInput!.height).toBeLessThanOrEqual(340);
    expect(emptyInput!.height).toBeLessThanOrEqual(48);
    expect(
      await a.page.evaluate(() => getComputedStyle(document.body).overflow),
    ).toBe("hidden");
    expect(
      await a.page.evaluate(() => document.scrollingElement?.scrollTop),
    ).toBe(0);

    const sendBounds = await sendButton.boundingBox();
    expect(sendBounds).not.toBeNull();
    expect(
      Math.abs(sendBounds!.width - sendBounds!.height),
    ).toBeLessThanOrEqual(1);
    expect(sendBounds.width).toBeGreaterThanOrEqual(43);
    expect(sendBounds.width).toBeLessThanOrEqual(45);
    await expect(sendButton).toHaveText("");
    await expect(sendButton).toHaveAttribute("aria-label", "Send");

    await input.fill("Composer line 1");
    for (let line = 2; line <= 6; line++) {
      await input.press("Shift+Enter");
      await input.type(`Composer line ${line}`);
    }
    const expandedInput = await input.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(expandedInput.height).toBeGreaterThan(48);
    expect(expandedInput.height).toBeLessThanOrEqual(130);
    expect(expandedInput.scrollHeight).toBeGreaterThan(
      expandedInput.clientHeight,
    );
    const composerList = a.page.locator(".message-list");
    const composerLastMessage = composerList
      .locator('[data-testid="message"]')
      .last();
    await expect
      .poll(async () => {
        const [messageBox, listBox] = await Promise.all([
          composerLastMessage.boundingBox(),
          composerList.boundingBox(),
        ]);
        return (
          (messageBox?.y ?? 0) +
          (messageBox?.height ?? 0) -
          (listBox?.y ?? 0) -
          (listBox?.height ?? 0)
        );
      })
      .toBeLessThanOrEqual(1);

    await sendButton.click();
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: "Composer line 1" }),
    ).toBeVisible();
    await expect(input).toHaveValue("");
    await expect
      .poll(async () => (await input.boundingBox())?.height)
      .toBeLessThanOrEqual(48);
  });

  test("uses touch Enter for line breaks and desktop Enter for sending", async ({
    browser,
  }) => {
    const touch = await openUser(browser, {
      hasTouch: true,
      isMobile: true,
      viewport: { width: 360, height: 640 },
    });
    await createAccount(touch.page);
    const touchBobUser = await openUser(browser);
    const touchBob = await createAccount(touchBobUser.page);
    await openChat(touch.page, touchBob.id);

    expect(
      await touch.page.evaluate(
        () => window.matchMedia("(hover: none) and (pointer: coarse)").matches,
      ),
    ).toBe(true);
    const touchInput = touch.page.getByTestId("message-input");
    await expect(touchInput).toHaveAttribute("enterKeyHint", "enter");
    await touchInput.fill("Touch line 1");
    await touchInput.press("Enter");
    await expect(touchInput).toHaveValue("Touch line 1\n");
    await expect(
      touch.page
        .locator(".message-list .message-text")
        .filter({ hasText: /^Touch line 1$/u }),
    ).toHaveCount(0);
    await touch.page.getByTestId("send-message").click();
    await expect(
      touch.page
        .locator(".message-list .message-text")
        .filter({ hasText: "Touch line 1" }),
    ).toBeVisible();

    const desktop = await openUser(browser);
    await createAccount(desktop.page);
    const desktopBobUser = await openUser(browser);
    const desktopBob = await createAccount(desktopBobUser.page);
    await openChat(desktop.page, desktopBob.id);
    const desktopInput = desktop.page.getByTestId("message-input");
    await expect(desktopInput).toHaveAttribute("enterKeyHint", "send");
    await desktopInput.fill("Desktop send");
    await desktopInput.press("Enter");
    await expect(
      desktop.page
        .locator(".message-list .message-text")
        .filter({ hasText: "Desktop send" }),
    ).toBeVisible();
    await desktopInput.fill("Desktop line");
    await desktopInput.press("Shift+Enter");
    await desktopInput.type(" 2");
    await expect(desktopInput).toHaveValue("Desktop line\n 2");
  });

  test("hides textarea scrollbar and sticks at the bottom on resize", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);

    for (let index = 1; index <= 15; index++) {
      await send(a.page, `Resize history ${index}`);
    }
    await expect(
      a.page.locator('.message-list [data-testid="message"]'),
    ).toHaveCount(15);
    const messageList = a.page.locator(".message-list");
    const input = a.page.getByTestId("message-input");
    await a.page.setViewportSize({ width: 360, height: 640 });

    const styles = await input.evaluate((element) => ({
      scrollbarWidth: getComputedStyle(element).scrollbarWidth,
    }));
    expect(styles.scrollbarWidth).toBe("none");
    await input.fill(
      Array.from({ length: 8 }, (_, i) => `Line ${i + 1}`).join("\n"),
    );
    const textareaMetrics = await input.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    expect(textareaMetrics.scrollHeight).toBeGreaterThan(
      textareaMetrics.clientHeight,
    );

    const lastMessage = messageList.locator('[data-testid="message"]').last();
    await a.page.setViewportSize({ width: 360, height: 340 });
    await expect
      .poll(async () => {
        const [messageBox, listBox] = await Promise.all([
          lastMessage.boundingBox(),
          messageList.boundingBox(),
        ]);
        return (
          (messageBox?.y ?? 0) +
            (messageBox?.height ?? 0) -
            ((listBox?.y ?? 0) + (listBox?.height ?? 0)) <=
          1
        );
      })
      .toBe(true);

    await a.page.setViewportSize({ width: 360, height: 640 });
    await expect
      .poll(async () => {
        const [messageBox, listBox] = await Promise.all([
          lastMessage.boundingBox(),
          messageList.boundingBox(),
        ]);
        return (
          (messageBox?.y ?? 0) +
            (messageBox?.height ?? 0) -
            ((listBox?.y ?? 0) + (listBox?.height ?? 0)) <=
          1
        );
      })
      .toBe(true);
    /* Let the resize observer remember the new list height before scrolling. */
    await a.page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );

    await messageList.evaluate((list) => {
      list.scrollTop = Math.max(0, list.scrollTop - 500);
      list.dispatchEvent(new Event("scroll"));
    });
    const previousTop = await messageList.evaluate((list) => list.scrollTop);
    expect(
      await messageList.evaluate(
        (list) => list.scrollHeight - list.scrollTop - list.clientHeight,
      ),
    ).toBeGreaterThan(80);
    await a.page.setViewportSize({ width: 360, height: 340 });
    expect(
      await messageList.evaluate((list) => list.scrollTop),
    ).toBeGreaterThanOrEqual(previousTop - 1);
    expect(
      await messageList.evaluate((list) => list.scrollTop),
    ).toBeLessThanOrEqual(previousTop + 1);
  });

  test("does not jump to the bottom when a new message arrives while reading history", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    for (let index = 1; index <= 15; index++) {
      await send(a.page, `History while reading ${index}`);
    }

    const messageList = a.page.locator(".message-list");
    const viewportHeightBefore = await a.page.evaluate(
      () => window.innerHeight,
    );
    const before = await messageList.evaluate((list) => ({
      clientHeight: list.clientHeight,
      scrollHeight: list.scrollHeight,
      scrollTop: list.scrollTop,
    }));
    expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);
    await messageList.evaluate((list) => {
      list.scrollTop = Math.max(0, list.scrollTop - 500);
      list.dispatchEvent(new Event("scroll"));
    });
    const readingTop = await messageList.evaluate((list) => list.scrollTop);
    expect(readingTop).toBeLessThan(before.scrollTop);

    await send(b.page, "Incoming while reading history");
    await expect(
      messageList
        .locator('[data-testid="message"]')
        .last()
        .locator(".message-text"),
    ).toContainText("Incoming while reading history");
    const after = await messageList.evaluate((list) => ({
      scrollHeight: list.scrollHeight,
      scrollTop: list.scrollTop,
    }));
    expect(await a.page.evaluate(() => window.innerHeight)).toBe(
      viewportHeightBefore,
    );
    expect(after.scrollHeight).toBeGreaterThan(before.scrollHeight);
    expect(Math.abs(after.scrollTop - readingTop)).toBeLessThanOrEqual(2);
  });

  test("keeps bottom tracking active after resizing while reading history", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    await a.page.setViewportSize({ width: 360, height: 680 });
    for (let index = 1; index <= 15; index++) {
      await send(a.page, `Resize tracking history ${index}`);
    }

    const messageList = a.page.locator(".message-list");
    await messageList.evaluate((list) => {
      list.scrollTop = Math.max(0, list.scrollTop - 500);
      list.dispatchEvent(new Event("scroll"));
    });
    expect(
      await messageList.evaluate(
        (list) => list.scrollHeight - list.scrollTop - list.clientHeight,
      ),
    ).toBeGreaterThan(80);

    await a.page.setViewportSize({ width: 360, height: 340 });
    await a.page.setViewportSize({ width: 360, height: 640 });
    await a.page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await messageList.evaluate((list) => {
      list.scrollTop = list.scrollHeight;
      list.dispatchEvent(new Event("scroll"));
    });
    expect(
      await messageList.evaluate(
        (list) => list.scrollHeight - list.scrollTop - list.clientHeight,
      ),
    ).toBeLessThanOrEqual(2);

    await send(b.page, "Incoming after resize recovery");
    const lastMessage = messageList.locator('[data-testid="message"]').last();
    await expect(lastMessage.locator(".message-text")).toContainText(
      "Incoming after resize recovery",
    );
    await expect
      .poll(async () => {
        const [messageBox, listBox] = await Promise.all([
          lastMessage.boundingBox(),
          messageList.boundingBox(),
        ]);
        return (
          (messageBox?.y ?? 0) +
            (messageBox?.height ?? 0) -
            ((listBox?.y ?? 0) + (listBox?.height ?? 0)) <=
          1
        );
      })
      .toBe(true);
  });

  test("keeps the seed phrase confirmation reachable on a short viewport", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    await user.page.setViewportSize({ width: 360, height: 420 });
    await showSeedPhrase(user.page);

    const words = (
      await user.page
        .getByTestId("seed-phrase")
        .locator("li > span:last-child")
        .allTextContents()
    ).map((word) => word.trim());
    const verificationInputs = user.page.locator(
      '[data-testid^="seed-answer-"]',
    );
    const count = await verificationInputs.count();
    for (let index = 0; index < count; index++) {
      const labelText = await verificationInputs
        .nth(index)
        .locator("xpath=..")
        .innerText();
      const position = Number(labelText.match(/#(\d+)/)?.[1]);
      await verificationInputs.nth(index).fill(words[position - 1]!);
    }
    await user.page.getByLabel("I have saved the phrase").check();

    const pageScroll = await user.page.evaluate(() => ({
      scrollHeight: document.scrollingElement!.scrollHeight,
      clientHeight: document.scrollingElement!.clientHeight,
      bodyOverflow: getComputedStyle(document.body).overflow,
    }));
    expect(pageScroll.scrollHeight).toBeGreaterThan(pageScroll.clientHeight);
    expect(pageScroll.bodyOverflow).not.toBe("hidden");

    const confirmationButton = user.page.getByRole("button", {
      name: "Finish account setup",
    });
    await confirmationButton.scrollIntoViewIfNeeded();
    await expect(confirmationButton).toBeInViewport();
  });

  test("keeps the composer visible with long history and restores the latest preview", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);

    await a.page.setViewportSize({ width: 360, height: 760 });
    for (let index = 1; index <= 15; index++) {
      await send(a.page, `Long history message ${index}`);
      await expect(
        a.page
          .locator(".message-list .message-text")
          .filter({ hasText: startsWithText(`Long history message ${index}`) }),
      ).toBeVisible();
    }

    const input = a.page.getByTestId("message-input");
    const sendButton = a.page.getByTestId("send-message");
    await expect(input).toBeInViewport();
    await expect(sendButton).toBeInViewport();
    const messageList = a.page.locator(".message-list");
    expect(
      await messageList.evaluate(
        (list) => list.scrollHeight > list.clientHeight,
      ),
    ).toBe(true);
    expect(
      await messageList.evaluate((list) => list.scrollTop),
    ).toBeGreaterThan(0);
    const latestMessage = a.page
      .locator('[data-testid="message"][data-direction="out"]')
      .filter({ hasText: startsWithText("Long history message 15") });
    await latestMessage.click();
    await expect(a.page.getByTestId("message-menu")).toBeVisible();
    const listBox = (await messageList.boundingBox())!;
    const previousScrollTop = await messageList.evaluate(
      (list) => list.scrollTop,
    );
    await a.page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 24);
    await a.page.mouse.wheel(0, -500);
    await expect
      .poll(() => messageList.evaluate((list) => list.scrollTop))
      .not.toBe(previousScrollTop);
    await expect(a.page.getByTestId("message-menu")).toHaveCount(0);
    await expect(
      a.page
        .locator('[data-testid="message"][data-direction="out"]')
        .filter({ hasText: startsWithText("Long history message 15") }),
    ).toHaveAttribute("data-status", /^(sent|delivered)$/u);

    await a.page.setViewportSize({ width: 1440, height: 900 });
    await expect(input).toBeInViewport();
    await expect(sendButton).toBeInViewport();
    await a.page.reload();
    const preview = chatWith(a.page, bob.id);
    await expect(preview).toContainText("Long history message 15");
    await expect(a.page.locator(".conversation-head")).toContainText(
      bob.id.slice(-10),
    );
    await expect(preview.locator(".chat-item-copy > span")).toHaveCSS(
      "white-space",
      "nowrap",
    );
  });

  test("restores every message after reload and sign-in across history pages", async ({
    browser,
  }) => {
    test.setTimeout(180_000);

    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    const c = await openUser(browser);
    const charlie = await createAccount(c.page);
    await openChat(c.page, alice.id);
    for (let index = 1; index <= 25; index++) {
      await send(c.page, `Short peer history ${index}`);
    }
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);

    const expected: string[] = [];
    for (let index = 1; index <= 52; index++) {
      const text = `Reload history ${String(index).padStart(2, "0")}`;
      const sender = index % 2 ? a.page : b.page;
      await send(sender, text);
      await expect(
        sender
          .locator(".message-list .message-text")
          .filter({ hasText: startsWithText(text) }),
      ).toBeVisible();
      await expect(
        sender
          .locator('[data-testid="message"][data-direction="out"]')
          .filter({ hasText: startsWithText(text) }),
      ).toHaveAttribute("data-status", /^(sent|delivered|read)$/u);
      expected.push(text);
    }

    await a.page.reload();
    await b.page.reload();
    for (const user of [a, b]) {
      await expect(user.page.getByTestId("connection-status")).toHaveAttribute(
        "data-state",
        "connected",
      );
    }
    await logout(a.page, alice.phrase);
    await logout(b.page, bob.phrase);
    expect(await signIn(a.page, alice.phrase)).toBe(alice.id);
    expect(await signIn(b.page, bob.phrase)).toBe(bob.id);

    for (const [user, peerId] of [
      [a, bob.id],
      [b, alice.id],
    ] as const) {
      await chatWith(user.page, peerId).click();
      await expect(user.page.locator(".conversation-head")).toContainText(
        peerId.slice(-10),
      );
      const messageTexts = user.page.locator(".message-list .message-text");
      await expect
        .poll(() => messageTexts.count())
        .toBeGreaterThanOrEqual(Math.min(50, expected.length));
      while ((await messageTexts.count()) < expected.length) {
        const previousCount = await messageTexts.count();
        const loadMore = user.page.locator(".message-list .load-more");
        await expect(loadMore).toBeVisible();
        await expect(loadMore).toBeEnabled();
        await loadMore.click();
        await expect
          .poll(() => messageTexts.count())
          .toBeGreaterThan(previousCount);
      }
      await expect(messageTexts).toHaveText(expected);
      await expect(user.page.getByTestId("day-separator")).toHaveCount(1);
      await user.page.locator(".message-list").evaluate((list) => {
        list.scrollTop = 0;
      });
      const floatingDate = user.page.getByTestId("floating-day-label");
      await expect(floatingDate).toHaveCSS("opacity", "0");
      const today = await user.page.evaluate(() =>
        new Intl.DateTimeFormat(document.documentElement.lang, {
          day: "numeric",
          month: "long",
        }).format(new Date()),
      );
      await expect(user.page.getByTestId("day-separator")).toHaveText(today);
      await expect(
        user.page.locator('[data-testid="day-separator"]:visible'),
      ).toHaveCount(1);

      await user.page.locator(".message-list").evaluate((list) => {
        list.scrollTop = list.scrollHeight;
      });
      await user.page.locator(".message-list").evaluate(
        (list) =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => {
              list.scrollTop = list.scrollHeight / 2;
              requestAnimationFrame(() => resolve());
            }),
          ),
      );
      await expect(floatingDate).toHaveCSS("opacity", "1");
      await expect(floatingDate).toHaveText(today);
      await expect(
        user.page.locator('[data-testid="day-separator"]:visible'),
      ).toHaveCount(0);
      await expect(floatingDate).toHaveCSS("opacity", "0", {
        timeout: 2_000,
      });
      await expect(floatingDate).toHaveCSS("opacity", "0");

      if (user === a) {
        await openChat(user.page, charlie.id);
        await expect(floatingDate).toHaveCSS("opacity", "0");
      }
    }

    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    const floatingDate = a.page.getByTestId("floating-day-label");
    await a.page.locator(".message-list").evaluate((list) => {
      list.scrollTop = list.scrollHeight;
    });
    await expect(floatingDate).toHaveCSS("opacity", "0");

    const incomingText = "Incoming while the chat stays open";
    await send(b.page, incomingText);
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText(incomingText) }),
    ).toBeVisible();
    await expect(floatingDate).toHaveCSS("opacity", "0");

    const outgoingText = "Outgoing while the chat stays open";
    await send(a.page, outgoingText);
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText(outgoingText) }),
    ).toBeVisible();
    await expect(floatingDate).toHaveCSS("opacity", "0");
  });

  test("offline mailbox delivers exactly two queued messages after sign-in", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    expect(await a.page.evaluate(() => history.state)).toEqual({
      chat: bob.id,
    });
    expect(a.page.url()).not.toContain(bob.id);
    await logout(b.page, bob.phrase);
    await send(a.page, "Queued one");
    await send(a.page, "Queued two");

    expect(await signIn(b.page, bob.phrase)).toBe(bob.id);
    const bobChat = chatWith(b.page, alice.id);
    await expect(bobChat).toBeVisible();
    await bobChat.click();
    await expect(b.page.locator(".message-list .message-text")).toHaveText([
      "Queued one",
      "Queued two",
    ]);
  });

  test("does not show a replayed ciphertext after reload", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    await send(a.page, "Replay once");
    const bobMessages = b.page.locator(".message-list .message-text");
    await expect(bobMessages).toHaveText(["Replay once"]);

    const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL! });
    try {
      await pool.query(
        `INSERT INTO messages(sender_id, recipient_id, client_msg_id, ciphertext, sender_copy)
         SELECT sender_id, recipient_id, $3, ciphertext, sender_copy
         FROM messages WHERE sender_id=$1 AND recipient_id=$2
         ORDER BY seq DESC LIMIT 1`,
        [alice.id, bob.id, `replay-${crypto.randomUUID()}`],
      );
    } finally {
      await pool.end();
    }

    await b.page.reload();
    await openChat(b.page, alice.id);
    await expect(b.page.locator(".message-list .message-text")).toHaveText([
      "Replay once",
    ]);
  });

  test("restores conversations and encrypted contacts in a clean browser context", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await logout(b.page, bob.phrase);
    await send(a.page, "History survives a reload");
    await expect(
      a.page
        .locator('[data-testid="message"]')
        .filter({ hasText: /^History survives a reload/u }),
    ).toBeVisible();
    await a.page.locator(".contact-name-trigger").click();
    await expect(a.page.getByTestId("contact-peer-title")).toHaveText(
      "Not in your contacts",
    );
    await a.page.getByTestId("contact-peer-add").click();
    await a.page.getByTestId("contact-add-name").fill("Bob Contact");
    await a.page.getByTestId("contact-add-submit").click();
    await expect(a.page.getByTestId("contact-card-name")).toHaveText(
      "Bob Contact",
    );
    await a.page.getByTestId("contacts-back").click();
    await expect(a.page.locator(".conversation-head")).toContainText(
      "Bob Contact",
    );
    await a.page.goBack();
    await expect(a.page.locator(".chat-sidebar")).toBeVisible();
    await expect(a.page.locator(".empty-chat")).toBeVisible();
    await chatWith(a.page, bob.id).click();
    await expect(a.page.locator(".conversation-head")).toContainText(
      "Bob Contact",
    );
    await a.page.addInitScript(() => {
      const descriptor = Object.getOwnPropertyDescriptor(
        IDBRequest.prototype,
        "onsuccess",
      );
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        const request = get.call(this, key);
        if (
          (key === "deviceKeys" || key === "derivedKeys") &&
          descriptor?.set
        ) {
          let callback: ((event: Event) => void) | null = null;
          Object.defineProperty(request, "onsuccess", {
            configurable: true,
            get: () => callback,
            set: (value: ((event: Event) => void) | null) => {
              callback = value;
              descriptor.set!.call(request, (event: Event) => {
                setTimeout(() => callback?.call(request, event), 500);
              });
            },
          });
        }
        return request;
      };
    });
    await a.page.reload();
    await expect(a.page.getByTestId("create-account")).toHaveCount(0);
    await expect(a.page.getByTestId("profile")).toBeVisible();
    await expect(chatWith(a.page, bob.id)).toContainText("Bob Contact");
    await chatWith(a.page, bob.id).click();
    await expect(a.page.locator(".message-list .message-text")).toContainText(
      "History survives a reload",
    );

    expect(await signIn(b.page, bob.phrase)).toBe(bob.id);
    const bobChat = chatWith(b.page, alice.id);
    await expect(bobChat).toBeVisible();
    await bobChat.click();
    await expect(b.page.locator(".message-list .message-text")).toContainText(
      "History survives a reload",
    );

    const clean = await openUser(browser);
    expect(await signIn(clean.page, alice.phrase)).toBe(alice.id);
    await expect(
      clean.page
        .locator('[data-testid="chat-item"]')
        .filter({ hasText: "Bob Contact" }),
    ).toBeVisible();
  });

  test("shows chats and sent history when contacts return 500 after reload", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await logout(b.page, bob.phrase);
    await send(a.page, "Persisted outgoing history");
    await expect(
      a.page.locator('[data-testid="message"][data-status="sent"]'),
    ).toContainText("Persisted outgoing history");

    a.expectedContactsFailure = true;
    await a.page.route("**/contacts", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: "{}",
      }),
    );
    await a.page.reload();
    const restoredChat = chatWith(a.page, bob.id);
    await expect(restoredChat).toBeVisible();
    await restoredChat.click();
    const restoredMessage = a.page
      .locator('[data-testid="message"]')
      .filter({ hasText: startsWithText("Persisted outgoing history") });
    await expect(restoredMessage).toBeVisible();
    await expect(restoredMessage).toHaveAttribute(
      "data-status",
      /^(sent|delivered)$/u,
    );
    await expect(
      a.page.getByText("Could not load contacts. Chats are shown with IDs."),
    ).toBeVisible();
  });

  test("both clients reconnect after the server restarts without reloading", async ({
    browser,
    serverControl,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Before outage");
    await expect(
      a.page.locator('[data-testid="message"][data-status="delivered"]'),
    ).toBeVisible();
    await openChat(b.page, alice.id);
    await expect(
      b.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText("Before outage") }),
    ).toBeVisible();

    a.expectedDisconnect = true;
    b.expectedDisconnect = true;
    await serverControl.stop();
    await expect(a.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "offline",
      { timeout: 20_000 },
    );
    await expect(b.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "offline",
      { timeout: 20_000 },
    );
    await send(b.page, "During outage");
    await expect(
      b.page.locator('[data-testid="message"][data-status="sending"]'),
    ).toContainText("During outage");
    await b.page.reload();
    try {
      await expect(b.page.getByTestId("profile")).toBeVisible();
      await expect(b.page.getByTestId("connection-status")).toHaveAttribute(
        "data-state",
        "offline",
        { timeout: 20_000 },
      );
      const restoredChat = chatWith(b.page, alice.id);
      await expect(restoredChat).toBeVisible();
      await restoredChat.click();
      await expect(
        b.page.locator('[data-testid="message"][data-status="sending"]'),
      ).toContainText("During outage");
    } finally {
      await serverControl.start();
    }

    await expect(a.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
      { timeout: 45_000 },
    );
    await expect(b.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
      { timeout: 45_000 },
    );
    a.expectedDisconnect = false;
    b.expectedDisconnect = false;
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText("During outage") }),
    ).toBeVisible({
      timeout: 45_000,
    });
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText("Before outage") }),
    ).toBeVisible();
    await expect(
      b.page
        .locator(".message-list .message-text")
        .filter({ hasText: startsWithText("Before outage") }),
    ).toBeVisible();
  });

  test("incoming message from a third user does not change the active chat", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const c = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    const charlie = await createAccount(c.page);
    await openChat(a.page, bob.id);
    await startNewChatById(b.page);
    await b.page.getByTestId("peer-id-input").fill(alice.id);
    await b.page.getByTestId("new-chat").click();
    await startNewChatById(c.page);
    await c.page.getByTestId("peer-id-input").fill(alice.id);
    await c.page.getByTestId("new-chat").click();
    await send(c.page, "Hello Alice from Charlie");

    await expect(a.page.locator(".conversation-head")).toContainText(
      bob.id.slice(-10),
    );
    await expect(
      chatWith(a.page, charlie.id).getByTestId("unread-count"),
    ).toHaveText("1");
    await expect(a.page.locator(".message-list")).not.toContainText(
      "Hello Alice from Charlie",
    );
  });

  test("sign-out deletes IndexedDB session and re-entry preserves the account ID", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const account = await createAccount(user.page);
    await logout(user.page, account.phrase);
    const sessionDatabases = await user.page.evaluate(async () =>
      (await indexedDB.databases()).filter(
        (database) => database.name === "messages-session",
      ),
    );
    expect(sessionDatabases).toEqual([]);
    expect(await signIn(user.page, account.phrase)).toBe(account.id);
  });
  test("a wrong seed phrase keeps the session and shows an error", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    await createAccount(user.page);
    await user.page.getByTestId("profile").click();
    await user.page.getByTestId("logout").click();
    const phraseInput = user.page.getByTestId("logout-phrase");
    const wrongPhrase =
      "legal winner thank year wave sausage worth useful legal winner thank yellow";
    await phraseInput.fill(wrongPhrase);
    await user.page.getByTestId("logout-verify").click();
    await expect(user.page.getByTestId("logout-error")).toHaveText(
      "This phrase does not match your account. Check the words and their order.",
    );
    await expect(phraseInput).toHaveValue(wrongPhrase);
    await expect(user.page.getByTestId("profile")).toBeVisible();
    await expect(user.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await expect(user.page.getByTestId("open-login")).toHaveCount(0);
  });

  test("signing out without checking shows the warning before leaving", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const account = await createAccount(user.page);
    await user.page.getByTestId("profile").click();
    await user.page.getByTestId("logout").click();
    await user.page.getByTestId("logout-skip").click();
    const skipPanel = user.page.getByTestId("logout-window");
    await expect(skipPanel).toContainText(
      "you will not be able to sign in to this account again",
    );
    const skipBackButton = skipPanel
      .locator("main")
      .getByRole("button", { name: "Back", exact: true });
    await expect(skipBackButton).not.toBeFocused();
    await expect(user.page.getByTestId("confirm-logout")).not.toBeFocused();
    await skipBackButton.click();
    await expect(user.page.getByTestId("logout-phrase")).toBeVisible();
    await user.page.getByTestId("logout-skip").click();
    await user.page.getByTestId("confirm-logout").click();
    await expect(user.page.getByTestId("open-login")).toBeVisible();
    expect(account.id).toHaveLength(64);
  });

  test("logout panels stack their buttons at desktop and 360px", async ({
    browser,
  }) => {
    const buttonColors = async (button: Locator) =>
      button.evaluate((element) => {
        const style = getComputedStyle(element);
        return { backgroundColor: style.backgroundColor, color: style.color };
      });
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 360, height: 640 },
    ]) {
      const user = await openUser(browser);
      const page = user.page;
      await page.setViewportSize(viewport);
      await createAccount(page);
      await page.getByTestId("profile").click();
      await page.getByTestId("logout").click();
      await expectStackedButtons(page, [
        page.getByTestId("logout-verify"),
        page.getByTestId("logout-skip"),
        page.getByRole("button", { name: "Cancel", exact: true }),
      ]);
      const verifyColors = await buttonColors(
        page.getByTestId("logout-verify"),
      );
      const skipColors = await buttonColors(page.getByTestId("logout-skip"));
      expect(verifyColors.backgroundColor).not.toBe(skipColors.backgroundColor);
      expect(
        await page
          .getByTestId("logout-skip")
          .evaluate((element) => getComputedStyle(element).borderTopWidth),
      ).not.toBe("0px");
      await page.getByTestId("logout-skip").click();
      await expectStackedButtons(page, [
        page.getByTestId("confirm-logout"),
        page
          .getByTestId("logout-window")
          .locator("main")
          .getByRole("button", { name: "Back", exact: true }),
      ]);
      expect(await buttonColors(page.getByTestId("confirm-logout"))).toEqual(
        skipColors,
      );
    }
  });

  test("Ukrainian profile language persists and fits a 360px viewport", async ({
    browser,
  }) => {
    const user = await openUser(browser);
    const page = user.page;
    await page.setViewportSize({ width: 360, height: 740 });
    await createAccount(page);
    await page.getByTestId("profile").click();
    await page.getByTestId("profile-language").click();
    await page.getByLabel("Language").selectOption("uk");
    expect(
      (await page.getByLabel("Мова").boundingBox())!.width,
    ).toBeLessThanOrEqual(320);
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    await expect(page.getByTestId("profile")).toHaveAttribute(
      "aria-label",
      "Профіль",
    );
    await expect(page.getByTestId("connection-status")).toHaveAttribute(
      "aria-label",
      "підключено",
    );
    expect(
      await page.evaluate(() => localStorage.getItem("messages-lang")),
    ).toBe("uk");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "uk");
    await expect(page.getByRole("button", { name: "Новий чат" })).toBeVisible();

    const overflow = await page.evaluate(() => {
      const viewportWidth = document.documentElement.clientWidth;
      return [...document.querySelectorAll("h1, h2, button")]
        .filter((element) => {
          const style = getComputedStyle(element);
          return style.display !== "none" && style.visibility !== "hidden";
        })
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            text: element.textContent?.trim(),
            left: rect.left,
            right: rect.right,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            overflowX: getComputedStyle(element).overflowX,
          };
        })
        .filter(
          ({ left, right, scrollWidth, clientWidth, overflowX }) =>
            left < 0 ||
            right > viewportWidth ||
            (scrollWidth > clientWidth &&
              overflowX !== "auto" &&
              overflowX !== "scroll"),
        );
    });
    expect(overflow).toEqual([]);
  });

  test("new chat button fits the mobile viewport", async ({ browser }) => {
    const user = await openUser(browser);
    await user.page.setViewportSize({ width: 360, height: 640 });
    await createAccount(user.page);
    const fab = user.page.getByTestId("new-chat-toggle");
    await expect(fab).toBeVisible();
    const bounds = await fab.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.width).toBeGreaterThanOrEqual(40);
    expect(bounds!.height).toBeGreaterThanOrEqual(40);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360 - 8);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(640 - 8);
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
  });

  test("new chat button stays in the desktop sidebar", async ({ browser }) => {
    const user = await openUser(browser);
    await user.page.setViewportSize({ width: 1280, height: 720 });
    await createAccount(user.page);
    const fab = user.page.getByTestId("new-chat-toggle");
    await expect(fab).toBeVisible();
    const bounds = await fab.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x + bounds!.width / 2).toBeLessThan(320);
    expect(bounds!.y).toBeGreaterThan(720 / 2);
  });

  test("chat layout, compact forms, profile controls and responsive navigation", async ({
    browser,
  }, testInfo) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await expect(a.page.getByLabel("Language")).toHaveValue("en");
    await a.page.getByLabel("Language").selectOption("ru");
    await expect(
      a.page.getByRole("heading", { name: "Добро пожаловать" }),
    ).toBeVisible();
    await expect(a.page.locator("html")).toHaveAttribute("lang", "ru");
    await expect(a.page.locator("header")).not.toContainText("RU");
    await a.page.getByLabel("Язык").selectOption("en");
    await expect(
      a.page.getByRole("heading", { name: "Welcome" }),
    ).toBeVisible();
    await expect(a.page.locator("html")).toHaveAttribute("lang", "en");
    expect(
      await a.page.evaluate(() => localStorage.getItem("messages-lang")),
    ).toBe("en");
    await a.page.reload();
    await expect(
      a.page.getByRole("heading", { name: "Welcome" }),
    ).toBeVisible();
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Keep the chat in the conversation list");
    await expect(
      a.page.locator('[data-testid="message"][data-direction="out"]').filter({
        hasText: startsWithText("Keep the chat in the conversation list"),
      }),
    ).toHaveAttribute("data-status", /^(sent|delivered)$/u);
    await logout(a.page, alice.phrase);
    await a.page.setViewportSize({ width: 360, height: 640 });
    expect(await signIn(a.page, alice.phrase)).toBe(alice.id);
    await expect(a.page.locator(".chat-sidebar")).toBeVisible();
    await expect(chatWith(a.page, bob.id)).toBeVisible();
    await expect(
      a.page.getByRole("button", { name: /New chat/u }),
    ).toBeVisible();
    await expect(
      a.page.getByText("Select a chat or start a new one."),
    ).toBeHidden();

    await a.page.setViewportSize({ width: 1280, height: 720 });
    await expect(a.page.locator(".chat-sidebar")).toBeVisible();
    await expect(
      a.page.getByText("Select a chat or start a new one."),
    ).toBeVisible();
    await expect(a.page.getByTestId("connection-status")).toHaveAttribute(
      "aria-label",
      "connected",
    );
    await expect(a.page.getByTestId("new-chat-form")).toHaveCount(0);
    await a.page.getByRole("button", { name: /New chat/u }).click();
    await expect(a.page.getByTestId("new-chat-screen")).toBeVisible();
    await expect(a.page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
    await expect(a.page.getByTestId("new-chat-form")).toHaveCount(0);
    await expect(a.page.getByTestId("new-chat-by-id")).toBeVisible();
    await expect(a.page.getByTestId("new-chat-from-contacts")).toBeVisible();
    await a.page.getByTestId("new-chat-by-id").click();
    await expect(a.page.getByTestId("new-chat-form")).toBeVisible();
    await a.page.getByTestId("new-chat").click();
    await expect(a.page.getByTestId("new-chat-error")).toBeVisible();
    await a.page.getByTestId("peer-id-input").fill(bob.id);
    await a.page.getByTestId("new-chat").click();
    await expect(a.page.getByTestId("new-chat-form")).toHaveCount(0);
    await expect(a.page.locator(".conversation-head")).toContainText(
      bob.id.slice(-10),
    );

    await a.page.setViewportSize({ width: 360, height: 640 });
    await a.page.locator(".contact-name-trigger").click();
    const contactsBounds = await a.page
      .getByTestId("contacts-screen")
      .boundingBox();
    expect(contactsBounds).not.toBeNull();
    expect(contactsBounds!.x + contactsBounds!.width).toBeLessThanOrEqual(360);
    await a.page.keyboard.press("Escape");
    await expect(a.page.locator(".contact-name-trigger")).toBeVisible();

    await a.page.setViewportSize({ width: 1280, height: 720 });
    await expect(a.page.getByTestId("message-input")).toBeInViewport();
    await expect(a.page.getByTestId("send-message")).toBeInViewport();
    expect(
      await a.page
        .locator(".chat-sidebar")
        .evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(504);
    expect(
      await a.page
        .locator(".conversation")
        .evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(504);
    await a.page.screenshot({
      path: testInfo.outputPath("chat-desktop.png"),
      fullPage: true,
    });

    await a.page.setViewportSize({ width: 360, height: 640 });
    await expect(a.page.locator(".chat-sidebar")).toBeHidden();
    await expect(a.page.getByTestId("message-input")).toBeInViewport();
    expect(
      await a.page
        .locator(".conversation-head")
        .evaluate((el) => el.getBoundingClientRect().right),
    ).toBeLessThanOrEqual(360);
    await a.page.getByTestId("profile").click();
    await a.page.getByTestId("profile-language").click();
    await a.page.getByLabel("Language").selectOption("ru");
    await expect(a.page.locator("html")).toHaveAttribute("lang", "ru");
    await a.page.getByTestId("profile-back").click();
    await expect(a.page.getByTestId("profile-contacts")).toBeVisible();
    await a.page.getByTestId("profile-back").click();
    await expect(a.page.getByTestId("profile-window")).toHaveCount(0);
    await a.page.getByTestId("chat-menu").click();
    await expect(a.page.getByTestId("chat-menu-contact")).toHaveText(
      "Добавить в контакты",
    );
    await a.page.getByTestId("chat-menu-contact").click();
    await expect(a.page.getByTestId("contact-peer-title")).toHaveText(
      "Нет в ваших контактах",
    );
    await a.page.keyboard.press("Escape");
    await a.page.getByTestId("profile").click();
    await a.page.getByTestId("profile-language").click();
    await a.page.getByLabel("Язык").selectOption("en");
    await expect(a.page.locator("html")).toHaveAttribute("lang", "en");
    await a.page.getByTestId("profile-back").click();
    await expect(a.page.getByTestId("profile-contacts")).toBeVisible();
    await a.page.getByTestId("profile-back").click();
    await expect(a.page.getByTestId("profile-window")).toHaveCount(0);
    await a.page.screenshot({
      path: testInfo.outputPath("chat-mobile.png"),
      fullPage: true,
    });
    await a.page.getByRole("button", { name: "Back" }).click();
    await expect(a.page.locator(".chat-sidebar")).toBeVisible();
    await expect(a.page.locator(".conversation")).toBeHidden();
    await expect(
      a.page.getByRole("button", { name: /New chat/u }),
    ).toBeVisible();

    await a.page.getByTestId("profile").click();
    await expect(a.page.getByTestId("profile")).toHaveAttribute(
      "aria-label",
      "Profile",
    );
    await expect(a.page.getByTestId("profile")).toHaveAttribute(
      "title",
      "Profile",
    );
    expect(await a.page.getByTestId("profile").innerText()).toBe("");
    await a.page.getByTestId("profile-language").click();
    await expect(a.page.getByLabel("Language")).toHaveValue("en");
    await a.page.getByLabel("Language").selectOption("ru");
    await expect(a.page.getByTestId("profile")).toHaveAttribute(
      "aria-label",
      "Профиль",
    );
    await expect(a.page.getByTestId("profile")).toHaveAttribute(
      "title",
      "Профиль",
    );
    await a.page.getByLabel("Язык").selectOption("en");
    await a.page.getByTestId("profile-back").click();
    await expect(a.page.getByTestId("profile-me")).toBeVisible();
    await a.page.getByTestId("profile-me").click();
    await expect(a.page.getByTestId("user-id")).toBeVisible();
    await expect(a.page.getByText("My ID", { exact: true })).toBeVisible();
    await a.page.getByTestId("profile-back").click();
    await expect(a.page.getByTestId("logout")).toBeVisible();
    await a.page.getByTestId("logout").click();
    await expect(a.page.getByTestId("logout-window")).toBeVisible();
    await a.page.getByRole("button", { name: "Cancel" }).click();
    await expect(a.page.getByTestId("profile")).toBeVisible();
    expect(alice.id).toHaveLength(64);
  });

  test("opens message menus for own and incoming bubbles", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await a.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "Menu own copy text");
    await send(a.page, "Menu other message");
    await openChat(b.page, alice.id);
    await expect(
      b.page
        .getByTestId("message-row")
        .filter({ hasText: /^Menu own copy text/u }),
    ).toBeVisible();

    const ownRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: /^Menu own copy text/u });
    await ownRow.getByTestId("message").click();
    await expect(a.page.getByRole("menu")).toBeVisible();
    await expect(a.page.getByRole("menuitem")).toHaveCount(6);
    await expect(a.page.getByTestId("message-menu-reply")).toHaveText("Reply");
    await expect(a.page.getByTestId("message-menu-forward")).toHaveText(
      "Forward",
    );
    await expect(a.page.getByTestId("message-menu-select")).toHaveText(
      "Select",
    );
    await expect(a.page.getByTestId("edit-message")).toHaveCount(0);
    await expect(a.page.getByTestId("delete-message")).toHaveCount(0);
    await a.page.keyboard.press("Escape");
    await expect(a.page.getByRole("menu")).toHaveCount(0);

    await ownRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-copy").click();
    expect(await a.page.evaluate(() => navigator.clipboard.readText())).toBe(
      "Menu own copy text",
    );

    const otherBubble = a.page
      .getByTestId("message-row")
      .filter({ hasText: /^Menu other message/u })
      .getByTestId("message");
    await ownRow.getByTestId("message").click();
    await expect(a.page.getByTestId("message-menu")).toBeVisible();
    const otherBubbleBox = await otherBubble.boundingBox();
    expect(otherBubbleBox).not.toBeNull();
    await a.page.mouse.move(
      otherBubbleBox!.x + otherBubbleBox!.width / 2,
      otherBubbleBox!.y + otherBubbleBox!.height / 2,
    );
    await a.page.mouse.down();
    await a.page.mouse.up();
    await expect(a.page.getByTestId("message-menu")).toHaveCount(0);

    await a.page.waitForTimeout(700);
    await a.page.mouse.down();
    await a.page.mouse.up();
    await expect(a.page.getByTestId("message-menu")).toBeVisible();
    await a.page.keyboard.press("Escape");

    const incomingRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: /^Menu own copy text/u });
    await incomingRow.getByTestId("message").click();
    await expect(b.page.getByRole("menuitem")).toHaveCount(4);
    await expect(b.page.getByTestId("message-menu-reply")).toHaveText("Reply");
    await expect(b.page.getByTestId("message-menu-forward")).toHaveText(
      "Forward",
    );
    await expect(b.page.getByTestId("message-menu-copy")).toBeVisible();
    await expect(b.page.getByTestId("message-menu-select")).toHaveText(
      "Select",
    );

    await b.page.mouse.click(5, 5);
    await expect(b.page.getByRole("menu")).toHaveCount(0);

    await ownRow.getByTestId("message").click();
    await a.page.locator(".message-list").dispatchEvent("scroll");
    await expect(a.page.getByRole("menu")).toHaveCount(0);
  });

  test("replies with a quote, jumps to its source and clears deleted quotes", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    const sourceText = "Original message 👩‍💻";
    await send(b.page, sourceText);

    const rowWith = (page: Page, text: string) =>
      page.getByTestId("message-row").filter({ hasText: startsWithText(text) });
    const sourceTextRow = rowWith(a.page, sourceText);
    await expect(sourceTextRow).toBeVisible();
    const sourceReplayId = await sourceTextRow.getAttribute("data-replay-id");
    if (!sourceReplayId) throw new Error("Source message has no replay ID");
    const sourceRow = a.page.locator(
      `[data-testid="message-row"][data-replay-id="${sourceReplayId}"]`,
    );
    const input = a.page.getByTestId("message-input");
    const replyBanner = a.page.getByTestId("reply-banner");
    await expect(sourceRow).toBeVisible();
    const peerName = (
      await a.page.getByTestId("chat-header-name").innerText()
    ).trim();

    await input.fill("draft to keep");
    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(replyBanner).toContainText(peerName);
    await expect(replyBanner).toContainText(sourceText);
    await expect(input).not.toBeFocused();
    await expect(input).toHaveValue("draft to keep");
    await a.page.getByTestId("reply-cancel").click();
    await expect(replyBanner).toHaveCount(0);
    await expect(input).toHaveValue("draft to keep");

    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await a.page.keyboard.press("Escape");
    await expect(replyBanner).toHaveCount(0);
    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await input.fill("Reply message");
    await a.page.getByTestId("send-message").click();
    await expect(replyBanner).toHaveCount(0);

    const aReplyRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: "Reply message" });
    const bReplyRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: "Reply message" });
    await expect(aReplyRow.getByTestId("message-quote")).toHaveJSProperty(
      "tagName",
      "BUTTON",
    );
    await expect(aReplyRow.getByTestId("message-quote")).toContainText(
      sourceText,
    );
    await expect(bReplyRow.getByTestId("message-quote")).toContainText(
      sourceText,
    );

    await input.fill("draft to restore");
    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(replyBanner).toBeVisible();
    await aReplyRow.getByTestId("message-status").click();
    await a.page.getByTestId("message-menu-edit").click();
    await expect(replyBanner).toHaveCount(0);
    await expect(a.page.getByTestId("edit-banner")).toBeVisible();
    await input.press("Escape");
    await expect(input).toHaveValue("draft to restore");

    await input.fill("draft in another chat");
    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await chatWith(a.page, alice.id).click();
    await expect(a.page.getByTestId("saved-chat-title")).toBeVisible();
    await expect(replyBanner).toHaveCount(0);
    await expect(input).toHaveValue("draft in another chat");
    await openChat(a.page, bob.id);

    for (let index = 0; index < 12; index += 1) {
      const historyText = `History line ${index}`;
      await send(a.page, historyText);
      await expect(rowWith(a.page, historyText)).toBeVisible();
    }

    const sourceIsInViewport = await sourceRow.evaluate((row) => {
      const rowRect = row.getBoundingClientRect();
      const listRect = row.closest(".message-list")!.getBoundingClientRect();
      return rowRect.bottom > listRect.top && rowRect.top < listRect.bottom;
    });
    expect(sourceIsInViewport).toBe(false);
    await aReplyRow.getByTestId("message-quote").click();
    await expect(sourceRow).toHaveClass(/message-highlight/u);
    await expect(sourceRow).toBeInViewport();
    await expect(a.page.getByTestId("message-menu")).toHaveCount(0);
    await expect(sourceRow).not.toHaveClass(/message-highlight/u);

    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(replyBanner).toBeVisible();
    const bSourceRow = rowWith(b.page, sourceText);
    await bSourceRow.scrollIntoViewIfNeeded();
    await bSourceRow.getByTestId("message-status").click();
    await b.page.getByTestId("message-menu-delete").click();
    await b.page.getByTestId("confirm-delete-message").click();

    await expect(replyBanner).toHaveCount(0);
    await expect(aReplyRow.getByTestId("message-quote")).toContainText(
      "Message deleted",
    );
    await expect(aReplyRow.getByTestId("message-quote")).not.toContainText(
      sourceText,
    );
    await aReplyRow.getByTestId("message-quote").click();
    await expect(sourceRow).toHaveClass(/message-highlight/u);
    await expect(sourceRow).toBeInViewport();
    await expect(sourceRow).not.toHaveClass(/message-highlight/u);
    await sourceRow.getByTestId("message-deleted").click();
    await expect(a.page.getByTestId("message-menu")).toHaveCount(0);
  });

  test("forwards a message to Saved messages and to the peer with a caption", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    const sourceText = "Forward source message";
    await send(a.page, sourceText);

    const sourceRow = () =>
      a.page
        .getByTestId("message-row")
        .filter({ hasText: startsWithText(sourceText) });
    const bSourceRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(sourceRow()).toBeVisible();
    await expect(bSourceRow).toBeVisible();

    await sourceRow().getByTestId("message").click();
    await a.page.getByTestId("message-menu-forward").click();
    const dialog = a.page.getByTestId("forward-window");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("role", "dialog");
    await expect(dialog).toHaveClass(/contacts-overlay/u);
    await expect(dialog).toHaveAttribute("aria-label", "Forward to…");
    await expect(dialog.getByTestId("forward-target").first()).toContainText(
      "Saved messages",
    );

    await dialog
      .locator(`[data-testid="forward-target"][data-peer-id="${alice.id}"]`)
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(a.page.getByTestId("saved-chat-title")).toBeVisible();
    const favoritesRow = a.page.getByTestId("message-row").filter({
      has: a.page.getByTestId("message-forwarded"),
    });
    await expect(favoritesRow).toHaveCount(1);
    await expect(favoritesRow).toContainText(sourceText);
    await expect(favoritesRow.getByTestId("message-forwarded")).toHaveText(
      "Forwarded",
    );
    await expect(
      favoritesRow.getByTestId("message-forwarded"),
    ).toHaveJSProperty("tagName", "SPAN");
    await expect(a.page.getByTestId("message-input")).not.toBeFocused();

    await chatWith(a.page, bob.id).click();
    await expect(a.page.locator(".conversation-head")).toContainText(
      bob.id.slice(-10),
    );
    await expect(sourceRow()).toBeVisible();
    await sourceRow().getByTestId("message").click();
    await a.page.getByTestId("message-menu-forward").click();
    await expect(dialog).toBeVisible();
    await a.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(
      b.page.getByTestId("message-row").filter({
        has: b.page.getByTestId("message-forwarded"),
      }),
    ).toHaveCount(0);

    await sourceRow().getByTestId("message").click();
    await a.page.getByTestId("message-menu-forward").click();
    await expect(dialog).toBeVisible();
    await dialog
      .locator(`[data-testid="forward-target"][data-peer-id="${bob.id}"]`)
      .click();
    await expect(dialog).toHaveCount(0);
    const bForwardedRow = b.page.getByTestId("message-row").filter({
      has: b.page.getByTestId("message-forwarded"),
    });
    await expect(bForwardedRow).toHaveCount(1);
    await expect(bForwardedRow.getByTestId("message-forwarded")).toHaveText(
      "Forwarded",
    );
    await expect(bForwardedRow).toContainText(sourceText);
  });

  test("forward window closes with the phone Back button and keeps the chat open", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.page.setViewportSize({ width: 360, height: 800 });

    await openChat(a.page, bob.id);
    const sourceText = "Forward phone Back source";
    await send(a.page, sourceText);
    const sourceRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(sourceRow).toBeVisible();
    const dialog = a.page.getByTestId("forward-window");
    const head = a.page.locator(".conversation-head");
    const url = a.page.url();

    await sourceRow.getByTestId("message").click();
    await expect(a.page.getByTestId("message-menu")).toBeVisible();
    await a.page.goBack();
    await expect(a.page.getByTestId("message-menu")).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));

    await sourceRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-forward").click();
    await expect(dialog).toBeVisible();
    await a.page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    await expect(a.page.getByTestId("message-input")).toBeVisible();
    expect(a.page.url()).toBe(url);
    expect(
      await a.page.evaluate(() => ({
        forward: history.state?.forward === true,
        messageMenu: history.state?.messageMenu === true,
      })),
    ).toEqual({ forward: false, messageMenu: false });
  });

  test("closing the forward window leaves no forward or menu history entry", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.page.setViewportSize({ width: 360, height: 800 });

    await openChat(a.page, bob.id);
    const sourceText = "Forward close source";
    await send(a.page, sourceText);
    const sourceRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(sourceRow).toBeVisible();
    const dialog = a.page.getByTestId("forward-window");
    const head = a.page.locator(".conversation-head");
    const historyFlags = () =>
      a.page.evaluate(() => ({
        forward: history.state?.forward === true,
        messageMenu: history.state?.messageMenu === true,
      }));
    const expectNoWindowEntries = () =>
      expect.poll(historyFlags).toEqual({
        forward: false,
        messageMenu: false,
      });
    const openForward = async () => {
      await sourceRow.getByTestId("message").click();
      await a.page.getByTestId("message-menu-forward").click();
      await expect(dialog).toBeVisible();
    };

    await openForward();
    await a.page.getByTestId("forward-close").click();
    await expect(dialog).toHaveCount(0);
    await expectNoWindowEntries();

    await openForward();
    await a.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expectNoWindowEntries();

    await openForward();
    await dialog
      .locator(`[data-testid="forward-target"][data-peer-id="${alice.id}"]`)
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(a.page.getByTestId("saved-chat-title")).toBeVisible();
    await a.page.waitForFunction(
      (peerId) => history.state?.chat === peerId,
      alice.id,
    );
    await expectNoWindowEntries();

    await a.page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    expect(await historyFlags()).toEqual({
      forward: false,
      messageMenu: false,
    });
  });

  test("forwards several selected messages in feed order to Saved messages", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser, {
      viewport: { width: 360, height: 800 },
    });
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);

    await send(a.page, "Forward many first");
    const bFirstRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Forward many first") });
    await expect(bFirstRow).toBeVisible();
    await send(b.page, "Forward many second");
    await send(a.page, "Forward many third");

    const firstRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Forward many first") });
    const secondRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Forward many second") });
    const thirdRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Forward many third") });
    await expect(firstRow).toBeVisible();
    await expect(secondRow).toBeVisible();
    await expect(thirdRow).toBeVisible();

    await secondRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    const bar = a.page.getByTestId("selection-bar");
    await expect(bar).toBeVisible();
    await firstRow.getByTestId("message").click();
    await thirdRow.getByTestId("message").click();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 3",
    );
    const forwardButton = a.page.getByTestId("selection-forward");
    await expect(forwardButton).toBeVisible();
    await expect(forwardButton).toHaveAttribute("aria-label", "Forward");
    await forwardButton.click();
    await expect(bar).toHaveCount(0);

    const dialog = a.page.getByTestId("forward-window");
    await expect(dialog).toBeVisible();
    await dialog
      .locator(`[data-testid="forward-target"][data-peer-id="${alice.id}"]`)
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(a.page.getByTestId("saved-chat-title")).toBeVisible();

    const forwardedRows = a.page.getByTestId("message-row").filter({
      has: a.page.getByTestId("message-forwarded"),
    });
    await expect(forwardedRows).toHaveCount(3);
    await expect(forwardedRows.nth(0)).toContainText("Forward many first");
    await expect(forwardedRows.nth(1)).toContainText("Forward many second");
    await expect(forwardedRows.nth(2)).toContainText("Forward many third");
    for (let index = 0; index < 3; index++) {
      await expect(
        forwardedRows.nth(index).getByTestId("message-forwarded"),
      ).toHaveText("Forwarded");
    }

    await a.page.waitForFunction(
      (peerId) => history.state?.chat === peerId,
      alice.id,
    );
    expect(
      await a.page.evaluate(() => ({
        selection: Object.hasOwn(history.state ?? {}, "selection"),
        forward: Object.hasOwn(history.state ?? {}, "forward"),
        composerBar: Object.hasOwn(history.state ?? {}, "composerBar"),
      })),
    ).toEqual({ selection: false, forward: false, composerBar: false });

    await a.page.goBack();
    await expect(a.page.locator(".conversation-head")).toContainText(
      bob.id.slice(-10),
    );
    await expect(firstRow).toBeVisible();
  });

  test("phone Back from the selection forward window closes only the window", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser, {
      viewport: { width: 360, height: 800 },
    });
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Selection forward back first");
    await send(a.page, "Selection forward back second");
    const firstRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection forward back first") });
    const secondRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection forward back second") });
    await expect(firstRow).toBeVisible();
    await expect(secondRow).toBeVisible();

    await firstRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    const bar = a.page.getByTestId("selection-bar");
    await expect(bar).toBeVisible();
    await secondRow.getByTestId("message").click();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await a.page.getByTestId("selection-forward").click();
    const dialog = a.page.getByTestId("forward-window");
    await expect(dialog).toBeVisible();
    await expect(bar).toHaveCount(0);

    await a.page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await expect(a.page.locator(".conversation-head")).toContainText(
      bob.id.slice(-10),
    );
    await expect(a.page.getByTestId("message-input")).toBeVisible();
    await expect
      .poll(() =>
        a.page.evaluate(() => ({
          selection: Object.hasOwn(history.state ?? {}, "selection"),
          forward: Object.hasOwn(history.state ?? {}, "forward"),
          composerBar: Object.hasOwn(history.state ?? {}, "composerBar"),
        })),
      )
      .toEqual({ selection: false, forward: false, composerBar: false });
  });

  test("long press selects a message and tapping toggles selection until empty", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser, {
      viewport: { width: 360, height: 780 },
      isMobile: true,
      hasTouch: true,
    });
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Selection long press first");
    await send(a.page, "Selection long press second");
    const firstRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection long press first") });
    const secondRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection long press second") });
    const firstMessage = firstRow.getByTestId("message");
    const list = a.page.locator(".message-list");
    const menu = a.page.getByTestId("message-menu");
    const menuHistoryFlag = () =>
      a.page.evaluate(() => history.state?.messageMenu === true);
    const emptySpot = async (row: Locator, bubble: Locator) => {
      const listBox = await list.boundingBox();
      const rowBox = await row.boundingBox();
      const bubbleBox = await bubble.boundingBox();
      expect(listBox).not.toBeNull();
      expect(rowBox).not.toBeNull();
      expect(bubbleBox).not.toBeNull();
      const x = listBox!.x + 20;
      expect(x).toBeLessThan(bubbleBox!.x);
      expect(x).toBeLessThanOrEqual(rowBox!.x + rowBox!.width);
      expect(x).toBeGreaterThanOrEqual(rowBox!.x);
      return { x, y: rowBox!.y + rowBox!.height / 2 };
    };
    const firstSpot = await emptySpot(firstRow, firstMessage);
    await expect(list).toHaveCSS("user-select", "none");
    await expect(list).toHaveCSS("-webkit-user-select", "none");
    await expect(firstRow).toHaveCSS("cursor", "pointer");
    await expect(firstRow).toHaveCSS("user-select", "none");
    await expect(firstRow).toHaveCSS("-webkit-user-select", "none");

    await a.page.touchscreen.tap(firstSpot.x, firstSpot.y);
    await expect(menu).toBeVisible();
    await a.page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect.poll(menuHistoryFlag).toBe(false);

    await a.page.mouse.click(firstSpot.x, firstSpot.y);
    await expect(menu).toHaveCount(0);

    const bar = a.page.getByTestId("selection-bar");
    await firstRow.dispatchEvent("pointerdown", {
      pointerId: 11,
      pointerType: "touch",
      isPrimary: true,
      clientX: firstSpot.x,
      clientY: firstSpot.y,
    });
    await expect(bar).toBeVisible();
    await firstRow.dispatchEvent("pointerup", {
      pointerId: 11,
      pointerType: "touch",
      isPrimary: true,
      clientX: firstSpot.x,
      clientY: firstSpot.y,
    });
    await expect(bar).toBeVisible();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 1",
    );
    await expect(menu).toHaveCount(0);
    await expect(a.page.getByTestId("message-select-box")).toHaveCount(2);
    await expect(firstRow.getByRole("checkbox")).toHaveAttribute(
      "aria-checked",
      "true",
    );

    const selectionSpot = async (row: Locator) => {
      const rowBox = await row.boundingBox();
      const checkBox = await row.getByRole("checkbox").boundingBox();
      expect(rowBox).not.toBeNull();
      expect(checkBox).not.toBeNull();
      const x = (rowBox!.x + checkBox!.x) / 2;
      expect(x).toBeGreaterThan(rowBox!.x);
      expect(x).toBeLessThan(checkBox!.x);
      return { x, y: rowBox!.y + rowBox!.height / 2 };
    };
    const firstSelectionSpot = await selectionSpot(firstRow);
    const secondSelectionSpot = await selectionSpot(secondRow);
    await a.page.touchscreen.tap(secondSelectionSpot.x, secondSelectionSpot.y);
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await expect(secondRow.getByRole("checkbox")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(menu).toHaveCount(0);

    await a.page.mouse.click(firstSelectionSpot.x, firstSelectionSpot.y);
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 1",
    );
    await expect(firstRow.getByRole("checkbox")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(secondRow.getByRole("checkbox")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(menu).toHaveCount(0);

    await secondRow.getByRole("checkbox").click();
    await expect(a.page.getByTestId("selection-bar")).toHaveCount(0);
    await expect
      .poll(() => a.page.evaluate(() => history.state?.selection === true))
      .toBe(false);
  });

  test("Back, close and Escape leave selection mode without a selection history entry", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Selection back first");
    await send(a.page, "Selection back second");
    const head = a.page.locator(".conversation-head");
    const bar = a.page.getByTestId("selection-bar");
    const url = a.page.url();
    const firstRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection back first") });
    const secondRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection back second") });
    const historyFlags = () =>
      a.page.evaluate(() => ({
        selection: history.state?.selection === true,
        messageMenu: history.state?.messageMenu === true,
      }));
    const expectNoWindowEntries = () =>
      expect
        .poll(historyFlags)
        .toEqual({ selection: false, messageMenu: false });
    const openSelectionFromMenu = async (row: Locator) => {
      await row.getByTestId("message").click();
      await a.page.getByTestId("message-menu-select").click();
      await expect(bar).toBeVisible();
    };

    await openSelectionFromMenu(firstRow);
    await a.page.goBack();
    await expect(bar).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    await expect(a.page.getByTestId("message-input")).toBeVisible();
    expect(a.page.url()).toBe(url);
    await expectNoWindowEntries();

    await openSelectionFromMenu(secondRow);
    await a.page.getByTestId("selection-close").click();
    await expect(bar).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    await expectNoWindowEntries();

    await firstRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(a.page.getByTestId("reply-banner")).toBeVisible();
    await expect
      .poll(() => a.page.evaluate(() => history.state?.messageMenu === true))
      .toBe(false);
    await openSelectionFromMenu(secondRow);
    await a.page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await expect(a.page.getByTestId("reply-banner")).toBeVisible();
    await expect(head).toContainText(bob.id.slice(-10));
    await expectNoWindowEntries();
  });

  test("copies selected messages in feed order and closes the mode", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await a.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Selection copy first");
    await send(a.page, "Selection copy second");
    const firstRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection copy first") });
    const secondRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection copy second") });

    await secondRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    await expect(a.page.getByTestId("selection-bar")).toBeVisible();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 1",
    );
    await firstRow.getByTestId("message").click();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await expect(a.page.getByTestId("selection-copy")).toHaveAttribute(
      "aria-label",
      "Copy",
    );
    await a.page.getByTestId("selection-copy").click();
    await expect(a.page.getByTestId("selection-bar")).toHaveCount(0);
    expect(
      (await a.page.evaluate(() => navigator.clipboard.readText())).replace(
        /\r\n/gu,
        "\n",
      ),
    ).toBe("Selection copy first\nSelection copy second");
    await expect
      .poll(() => a.page.evaluate(() => history.state?.selection === true))
      .toBe(false);
  });

  test("replies to a single selected message from the selection bar", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Selection reply text");
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection reply text") });

    await expect(row.getByTestId("message")).toHaveAttribute(
      "data-status",
      /^(sent|delivered)$/u,
    );
    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    await expect(a.page.getByTestId("selection-bar")).toBeVisible();
    await expect(a.page.getByTestId("selection-reply")).toBeVisible();
    await a.page.getByTestId("selection-reply").click();
    await expect(a.page.getByTestId("selection-bar")).toHaveCount(0);
    const banner = a.page.getByTestId("reply-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Selection reply text");
    await expect
      .poll(() => a.page.evaluate(() => history.state?.selection === true))
      .toBe(false);
  });

  test("edits a single selected message from the selection bar", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Selection edit text");
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Selection edit text") });

    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    await expect(a.page.getByTestId("selection-bar")).toBeVisible();
    await expect(a.page.getByTestId("selection-edit")).toBeVisible();
    await a.page.getByTestId("selection-edit").click();
    await expect(a.page.getByTestId("selection-bar")).toHaveCount(0);
    await expect(a.page.getByTestId("edit-banner")).toBeVisible();
    await expect(a.page.getByTestId("message-input")).toHaveValue(
      "Selection edit text",
    );
    await expect
      .poll(() =>
        a.page.evaluate(() => Object.hasOwn(history.state ?? {}, "selection")),
      )
      .toBe(false);
  });

  test("deletes two selected own messages in both chats", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    await send(a.page, "Selection delete keep");
    await send(a.page, "Selection delete first");
    await send(a.page, "Selection delete second");
    const messageTexts = (page: Page) =>
      page.locator(".message-list .message-text");
    await expect(messageTexts(a.page)).toHaveText([
      "Selection delete keep",
      "Selection delete first",
      "Selection delete second",
    ]);
    await expect(messageTexts(b.page)).toHaveText([
      "Selection delete keep",
      "Selection delete first",
      "Selection delete second",
    ]);
    const rows = a.page.getByTestId("message-row");
    const keepRow = rows.filter({
      hasText: startsWithText("Selection delete keep"),
    });
    const firstRow = rows.filter({
      hasText: startsWithText("Selection delete first"),
    });
    const secondRow = rows.filter({
      hasText: startsWithText("Selection delete second"),
    });

    await keepRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    await firstRow.getByTestId("message").click();
    await secondRow.getByTestId("message").click();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 3",
    );
    await expect(a.page.getByTestId("selection-copy")).toBeVisible();
    await expect(a.page.getByTestId("selection-reply")).toHaveCount(0);
    await expect(a.page.getByTestId("selection-edit")).toHaveCount(0);

    await keepRow.getByTestId("message").click();
    await expect(a.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    const deleteButton = a.page.getByTestId("selection-delete");
    await expect(deleteButton).toBeVisible();
    await expect(deleteButton).toBeEnabled();
    await deleteButton.click();
    await expect(a.page.getByTestId("selection-bar")).toBeVisible();
    const confirmation = a.page.getByTestId("delete-confirm");
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText("Delete the selected messages?");
    await expect(a.page.getByTestId("selection-copy")).toBeDisabled();
    await a.page.getByTestId("confirm-delete-message").click();

    await expect(messageTexts(a.page)).toHaveText([
      "Selection delete keep",
      "You deleted these messages",
    ]);
    await expect(messageTexts(b.page)).toHaveText([
      "Selection delete keep",
      "The other person deleted these messages",
    ]);
    await expect(a.page.getByTestId("delete-confirm")).toHaveCount(0);
    await expect(a.page.getByTestId("selection-bar")).toHaveCount(0);
    expect(await a.page.content()).not.toContain("Selection delete first");
    expect(await b.page.content()).not.toContain("Selection delete second");
  });

  test("hides selected incoming messages for Bob only and on his second device", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const mobile = { viewport: { width: 360, height: 800 } };
    const a = await openUser(browser, mobile);
    const b = await openUser(browser, mobile);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    const b2 = await openUser(browser, mobile);
    expect(await signIn(b2.page, bob.phrase)).toBe(bob.id);
    await openChat(a.page, bob.id);
    await openChat(b.page, alice.id);
    await openChat(b2.page, alice.id);
    const messageTexts = (page: Page) =>
      page.locator(".message-list .message-text");
    await send(a.page, "Hide one");
    await send(a.page, "Hide two");
    await send(a.page, "Hide keep");
    for (const page of [a.page, b.page, b2.page])
      await expect(messageTexts(page)).toHaveText([
        "Hide one",
        "Hide two",
        "Hide keep",
      ]);

    const rows = b.page.getByTestId("message-row");
    const rowWith = (text: string) =>
      rows.filter({ hasText: startsWithText(text) });
    await rowWith("Hide one").getByTestId("message").click();
    await b.page.getByTestId("message-menu-select").click();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await rowWith("Hide two").getByTestId("message").click();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await expect(b.page.getByTestId("selection-delete")).toBeVisible();
    await b.page.getByTestId("selection-delete").click();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    const confirmation = b.page.getByTestId("delete-confirm");
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(
      "Delete the selected messages only for you?",
    );
    await expect(confirmation).toContainText(
      "They will stay with the other person.",
    );
    await b.page.getByTestId("confirm-delete-message").click();

    await expect(messageTexts(b.page)).toHaveText(["Hide keep"]);
    await expect(messageTexts(b2.page)).toHaveText(["Hide keep"]);
    await expect(messageTexts(a.page)).toHaveText([
      "Hide one",
      "Hide two",
      "Hide keep",
    ]);
    await expect(b.page.getByTestId("delete-confirm")).toHaveCount(0);
    await expect(b.page.getByTestId("selection-bar")).toHaveCount(0);
    await expect(b.page.getByTestId("message-deleted")).toHaveCount(0);
    expect(await b.page.content()).not.toContain("Hide one");

    /* A reload brings back only the row that stayed visible. */
    await b.page.reload();
    await expect(b.page.getByTestId("connection-status")).toHaveAttribute(
      "data-state",
      "connected",
    );
    await expect(messageTexts(b.page)).toHaveText(["Hide keep"]);
  });

  test("phone Back closes the hide confirmation and keeps the messages", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const mobile = { viewport: { width: 360, height: 800 } };
    const a = await openUser(browser, mobile);
    const b = await openUser(browser, mobile);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Hide back stays");
    await openChat(b.page, alice.id);
    const row = b.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Hide back stays") });
    await expect(row).toBeVisible();
    const head = b.page.locator(".conversation-head");
    const url = b.page.url();
    await row.getByTestId("message").click();
    await b.page.getByTestId("message-menu-select").click();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await b.page.getByTestId("selection-delete").click();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 1",
    );
    const confirmation = b.page.getByTestId("delete-confirm");
    await expect(confirmation).toBeVisible();
    await expect
      .poll(() => b.page.evaluate(() => history.state?.selection === true))
      .toBe(true);
    await expect
      .poll(() => b.page.evaluate(() => history.state?.composerBar === true))
      .toBe(false);
    await b.page.goBack();
    await expect(confirmation).toHaveCount(0);
    await expect(b.page.getByTestId("selection-bar")).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect(b.page.getByTestId("message-deleted")).toHaveCount(0);
    await expect(head).toContainText(alice.id.slice(-10));
    await expect(b.page.getByTestId("message-input")).toBeVisible();
    expect(b.page.url()).toBe(url);
    await expect
      .poll(() =>
        b.page.evaluate(() => {
          const state = (history.state ?? {}) as Record<string, unknown>;
          return !("selection" in state) && !("composerBar" in state);
        }),
      )
      .toBe(true);
  });

  test("hide confirmation cancel keeps the selection and row taps keep it", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const mobile = { viewport: { width: 360, height: 800 } };
    const a = await openUser(browser, mobile);
    const b = await openUser(browser, mobile);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Hide cancel one");
    await send(a.page, "Hide cancel two");
    await send(a.page, "Hide cancel keep");
    await openChat(b.page, alice.id);
    const rows = b.page.getByTestId("message-row");
    const rowWith = (text: string) =>
      rows.filter({ hasText: startsWithText(text) });
    const first = rowWith("Hide cancel one");
    const second = rowWith("Hide cancel two");
    const keep = rowWith("Hide cancel keep");
    await expect(keep).toBeVisible();
    await first.getByTestId("message").click();
    await b.page.getByTestId("message-menu-select").click();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await second.getByTestId("message").click();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await b.page.getByTestId("selection-delete").click();
    const confirmation = b.page.getByTestId("delete-confirm");
    await expect(confirmation).toBeVisible();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await expect(b.page.getByTestId("selection-copy")).toBeDisabled();
    await expect(b.page.getByTestId("selection-forward")).toBeDisabled();
    await expect(b.page.getByTestId("selection-delete")).toBeDisabled();
    await expect(first.getByTestId("message-select-box")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(keep.getByTestId("message-select-box")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    /* Taps on the rows change nothing while the confirmation is open. */
    await keep.getByTestId("message").click();
    await first.getByTestId("message").click();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await expect(keep.getByTestId("message-select-box")).toHaveAttribute(
      "aria-checked",
      "false",
    );

    await b.page.getByTestId("cancel-delete-message").click();
    await expect(confirmation).toHaveCount(0);
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await expect(first.getByTestId("message-select-box")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(second.getByTestId("message-select-box")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(keep.getByTestId("message-select-box")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(b.page.getByTestId("selection-copy")).toBeEnabled();
    await expect
      .poll(() => b.page.evaluate(() => history.state?.selection === true))
      .toBe(true);
  });

  test("hide confirmation success closes the selection mode", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const mobile = { viewport: { width: 360, height: 800 } };
    const a = await openUser(browser, mobile);
    const b = await openUser(browser, mobile);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Hide done one");
    await send(a.page, "Hide done two");
    await send(a.page, "Hide done keep");
    await openChat(b.page, alice.id);
    const messageTexts = b.page.locator(".message-list .message-text");
    await expect(messageTexts).toHaveText([
      "Hide done one",
      "Hide done two",
      "Hide done keep",
    ]);
    const rows = b.page.getByTestId("message-row");
    const rowWith = (text: string) =>
      rows.filter({ hasText: startsWithText(text) });
    await rowWith("Hide done one").getByTestId("message").click();
    await b.page.getByTestId("message-menu-select").click();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await rowWith("Hide done two").getByTestId("message").click();
    await expect(b.page.getByTestId("selection-count")).toHaveText(
      "Selected 2",
    );
    await b.page.getByTestId("selection-delete").click();
    const confirmation = b.page.getByTestId("delete-confirm");
    await expect(confirmation).toBeVisible();
    await expect(b.page.getByTestId("selection-bar")).toBeVisible();
    await b.page.getByTestId("confirm-delete-message").click();
    await expect(messageTexts).toHaveText(["Hide done keep"]);
    await expect(confirmation).toHaveCount(0);
    await expect(b.page.getByTestId("selection-bar")).toHaveCount(0);
    await expect(b.page.getByTestId("message-select-box")).toHaveCount(0);
    await expect
      .poll(() =>
        b.page.evaluate(() => {
          const state = (history.state ?? {}) as Record<string, unknown>;
          return !("selection" in state) && !("composerBar" in state);
        }),
      )
      .toBe(true);
  });

  test("phone Back closes the reply bar before leaving the chat", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.page.setViewportSize({ width: 360, height: 800 });
    await openChat(a.page, bob.id);
    const sourceText = "Composer bar reply source";
    await send(a.page, sourceText);
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(row).toBeVisible();
    const head = a.page.locator(".conversation-head");
    const banner = a.page.getByTestId("reply-banner");
    const url = a.page.url();
    const composerBarFlag = () =>
      a.page.evaluate(() => history.state?.composerBar === true);
    const expectNoComposerBarEntry = () =>
      expect.poll(composerBarFlag).toBe(false);

    await expect(row.getByTestId("message")).toHaveAttribute(
      "data-status",
      /^(sent|delivered)$/u,
    );
    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(banner).toBeVisible();
    await expect.poll(composerBarFlag).toBe(true);
    await a.page.goBack();
    await expect(banner).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    await expect(a.page.getByTestId("message-input")).toBeVisible();
    expect(a.page.url()).toBe(url);
    await expectNoComposerBarEntry();
    await a.page.goBack();
    await expect(a.page.getByTestId("chat-list")).toBeVisible();
    await expect(head).toHaveCount(0);
  });

  test("phone Back cancels an edit opened from the selection bar", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.page.setViewportSize({ width: 360, height: 800 });
    await openChat(a.page, bob.id);
    const sourceText = "Composer bar edit text";
    await send(a.page, sourceText);
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(row).toBeVisible();
    const input = a.page.getByTestId("message-input");
    const head = a.page.locator(".conversation-head");
    const editBanner = a.page.getByTestId("edit-banner");
    const composerBarFlag = () =>
      a.page.evaluate(() => history.state?.composerBar === true);

    await input.fill("draft to keep");
    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    await expect(a.page.getByTestId("selection-bar")).toBeVisible();
    await a.page.getByTestId("selection-edit").click();
    await expect(editBanner).toBeVisible();
    await expect(input).toHaveValue(sourceText);
    await expect.poll(composerBarFlag).toBe(true);
    await a.page.goBack();
    await expect(editBanner).toHaveCount(0);
    await expect(input).toHaveValue("draft to keep");
    await expect(head).toContainText(bob.id.slice(-10));
    await expect.poll(composerBarFlag).toBe(false);
  });

  test("phone Back dismisses the delete confirmation from the message menu", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.page.setViewportSize({ width: 360, height: 800 });
    await openChat(a.page, bob.id);
    const sourceText = "Composer bar delete text";
    await send(a.page, sourceText);
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(row).toBeVisible();
    const head = a.page.locator(".conversation-head");
    const confirmation = a.page.getByTestId("delete-confirm");
    const composerBarFlag = () =>
      a.page.evaluate(() => history.state?.composerBar === true);

    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-delete").click();
    await expect(confirmation).toBeVisible();
    await expect.poll(composerBarFlag).toBe(true);
    await a.page.goBack();
    await expect(confirmation).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect(a.page.getByTestId("message-deleted")).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    await expect.poll(composerBarFlag).toBe(false);
  });

  test("phone Back leaves after a sent reply and survives reply plus selection", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await a.page.setViewportSize({ width: 360, height: 800 });
    await openChat(a.page, bob.id);
    const sourceText = "Composer bar send source";
    await send(a.page, sourceText);
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText(sourceText) });
    await expect(row).toBeVisible();
    const banner = a.page.getByTestId("reply-banner");
    const input = a.page.getByTestId("message-input");
    const head = a.page.locator(".conversation-head");
    const composerBarFlag = () =>
      a.page.evaluate(() => history.state?.composerBar === true);

    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(banner).toBeVisible();
    await expect.poll(composerBarFlag).toBe(true);
    await input.fill("Composer bar reply sent");
    await a.page.getByTestId("send-message").click();
    await expect(banner).toHaveCount(0);
    await expect.poll(composerBarFlag).toBe(false);
    await a.page.goBack();
    await expect(a.page.getByTestId("chat-list")).toBeVisible();
    await expect(head).toHaveCount(0);

    await openChat(a.page, bob.id);
    await expect(row).toBeVisible();
    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-reply").click();
    await expect(banner).toBeVisible();
    await expect.poll(composerBarFlag).toBe(true);
    await row.getByTestId("message").click();
    await a.page.getByTestId("message-menu-select").click();
    const selectionBar = a.page.getByTestId("selection-bar");
    await expect(selectionBar).toBeVisible();
    await expect(banner).toBeVisible();
    await a.page.getByTestId("selection-delete").click();
    await expect(selectionBar).toHaveCount(0);
    const confirmation = a.page.getByTestId("delete-confirm");
    await expect(confirmation).toBeVisible();
    await expect.poll(composerBarFlag).toBe(true);
    await a.page.goBack();
    await expect(confirmation).toHaveCount(0);
    await expect(banner).toHaveCount(0);
    await expect(head).toContainText(bob.id.slice(-10));
    await expect(input).toBeVisible();
    await expect.poll(composerBarFlag).toBe(false);
  });

  test("touch disables text selection outside selection mode and enables it in mode", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser, {
      viewport: { width: 360, height: 780 },
      isMobile: true,
      hasTouch: true,
    });
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Touch selection text");
    const row = a.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Touch selection text") });
    const bubble = row.getByTestId("message");
    const messageText = row.locator(".message-text");
    const status = row.getByTestId("message-status");
    const selectionBar = a.page.getByTestId("selection-bar");
    const list = a.page.locator(".message-list");
    expect(
      await a.page.evaluate(
        () => window.matchMedia("(pointer: coarse)").matches,
      ),
    ).toBe(true);
    await expect(bubble).toHaveCSS("user-select", "none");
    await expect(messageText).toHaveCSS("user-select", "none");
    await expect(status).toHaveCSS("user-select", "none");
    expect(
      await bubble.evaluate((element) => {
        element.dispatchEvent(
          new PointerEvent("pointerdown", {
            pointerId: 9,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        const event = new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
        });
        element.dispatchEvent(event);
        element.dispatchEvent(
          new PointerEvent("pointerup", {
            pointerId: 9,
            pointerType: "touch",
            bubbles: true,
          }),
        );
        return event.defaultPrevented;
      }),
    ).toBe(true);

    await expect(bubble).toHaveAttribute("data-status", /^(sent|delivered)$/u);
    await bubble.click();
    await a.page.getByTestId("message-menu-select").click();
    await expect(selectionBar).toBeVisible();
    await expect(bubble).toHaveCSS("user-select", "none");
    await expect(status).toHaveCSS("user-select", "none");
    await expect(messageText).toHaveCSS("user-select", "text");
    await a.page.getByTestId("selection-close").click();
    await expect(selectionBar).toHaveCount(0);
    await expect(messageText).toHaveCSS("user-select", "none");

    const press = (pointerId: number) =>
      bubble.evaluate((element, id) => {
        element.dispatchEvent(
          new PointerEvent("pointerdown", {
            pointerId: id,
            pointerType: "touch",
            bubbles: true,
          }),
        );
      }, pointerId);
    const release = (pointerId: number) =>
      bubble.evaluate((element, id) => {
        element.dispatchEvent(
          new PointerEvent("pointerup", {
            pointerId: id,
            pointerType: "touch",
            bubbles: true,
          }),
        );
      }, pointerId);

    await press(11);
    await expect(selectionBar).toBeVisible();
    await expect(messageText).toHaveCSS("user-select", "none");
    await expect(status).toHaveCSS("user-select", "none");
    await expect
      .poll(async () =>
        a.page.evaluate(() => {
          const probe = document.createElement("span");
          probe.textContent = "probe";
          probe.style.userSelect = "text";
          document.body.append(probe);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          const range = document.createRange();
          range.selectNodeContents(probe);
          selection?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          const remaining = selection?.toString() ?? "";
          selection?.removeAllRanges();
          probe.remove();
          return remaining;
        }),
      )
      .toBe("");
    await release(11);
    await expect(list).toHaveClass(/\btext-ready\b/u);
    await expect(messageText).toHaveCSS("user-select", "text");
    await expect(bubble).toHaveCSS("user-select", "none");
    await expect(status).toHaveCSS("user-select", "none");
    await a.page.getByTestId("selection-close").click();
    await expect(selectionBar).toHaveCount(0);
    await expect(list).not.toHaveClass(/\btext-ready\b/u);
    await expect(messageText).toHaveCSS("user-select", "none");

    await press(12);
    await expect(selectionBar).toBeVisible();
    await expect(messageText).toHaveCSS("user-select", "none");
    await expect(status).toHaveCSS("user-select", "none");
    await release(12);
    await expect(messageText).toHaveCSS("user-select", "text");
    await a.page.getByTestId("selection-close").click();
    await expect(selectionBar).toHaveCount(0);
  });

  test("touch disables text selection on the day label and floating date", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser, {
      viewport: { width: 360, height: 800 },
      isMobile: true,
      hasTouch: true,
    });
    const b = await openUser(browser);
    await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Day label selection");
    const daySeparator = a.page.getByTestId("day-separator");
    const floatingDate = a.page.getByTestId("floating-day-label");
    const floatingText = floatingDate.locator("span");
    expect(
      await a.page.evaluate(
        () => window.matchMedia("(pointer: coarse)").matches,
      ),
    ).toBe(true);
    await expect(daySeparator).toBeVisible();
    for (const label of [daySeparator, floatingDate, floatingText]) {
      await expect(label).toHaveCSS("user-select", "none");
      await expect(label).toHaveCSS("-webkit-user-select", "none");
    }
  });

  test("mouse keeps message text selectable while the status is not", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    await openChat(a.page, bob.id);
    await send(a.page, "Mouse selection text");
    await openChat(b.page, alice.id);
    const row = b.page
      .getByTestId("message-row")
      .filter({ hasText: startsWithText("Mouse selection text") });
    expect(
      await b.page.evaluate(
        () => window.matchMedia("(pointer: coarse)").matches,
      ),
    ).toBe(false);
    await expect(row.getByTestId("message-status")).toHaveCSS(
      "user-select",
      "none",
    );
    expect(
      await row
        .locator(".message-text")
        .evaluate((element) => getComputedStyle(element).userSelect),
    ).not.toBe("none");
  });

  test("links message URLs without opening the message menu", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    await b.context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await b.context.route("https://example.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<title>stub</title>",
      }),
    );
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "смотри https://example.com/test.");
    await openChat(b.page, alice.id);

    const incomingRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: /^смотри https:\/\/example\.com\/test\./u });
    const link = incomingRow.getByRole("link");
    await expect(link).toHaveAttribute("href", "https://example.com/test");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/u);
    await expect(link).toHaveAttribute("rel", /noreferrer/u);
    await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");

    const [openedPage] = await Promise.all([
      b.context.waitForEvent("page"),
      link.click(),
    ]);
    await expect(openedPage).toHaveURL("https://example.com/test");
    await expect(b.page.getByRole("menu")).toHaveCount(0);
    await openedPage.close();

    const textPosition = await incomingRow
      .locator(".message-text")
      .evaluate((element) => {
        const textNode = element.firstChild;
        if (!(textNode instanceof Text)) {
          throw new Error("Message text does not start with a text node");
        }
        const range = document.createRange();
        range.setStart(textNode, 0);
        range.setEnd(textNode, "смотри".length);
        const rect = range.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
    await b.page.mouse.click(textPosition.x, textPosition.y);
    await expect(b.page.getByRole("menu")).toBeVisible();
    await b.page.keyboard.press("Escape");

    await send(a.page, "https://example.com/only.");
    const incomingLinkRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: /^https:\/\/example\.com\/only\./u });
    await expect(incomingLinkRow.getByRole("link")).toHaveAttribute(
      "href",
      "https://example.com/only",
    );
    await incomingLinkRow.getByTestId("message-status").click();
    await expect(b.page.getByTestId("message-menu-copy")).toBeVisible();
    await b.page.getByTestId("message-menu-copy").click();
    expect(await b.page.evaluate(() => navigator.clipboard.readText())).toBe(
      "https://example.com/only.",
    );

    const ownLinkRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: /^https:\/\/example\.com\/only\./u });
    await ownLinkRow.getByTestId("message-status").click();
    await expect(a.page.getByTestId("message-menu-edit")).toBeVisible();
    await a.page.getByTestId("message-menu-edit").click();
    await a.page
      .getByTestId("message-input")
      .fill("https://example.com/only/edited");
    await a.page.getByTestId("send-message").click();
    const updatedLinkRow = b.page
      .getByTestId("message-row")
      .filter({ hasText: /^https:\/\/example\.com\/only\/edited/u });
    await expect(updatedLinkRow.getByRole("link")).toHaveAttribute(
      "href",
      "https://example.com/only/edited",
    );
  });

  test("edits a sent message from the message menu and marks it for both users", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "First version");
    await send(a.page, "Width compare");
    await openChat(b.page, alice.id);
    const bobText = b.page.locator(".message-list .message-text");
    /* A row is matched by the beginning of its text, not by a substring. */
    const rowStart = (text: string) => new RegExp(`^${text}`, "u");
    await expect(
      bobText.filter({ hasText: rowStart("First version") }),
    ).toBeVisible();

    const rows = a.page.locator('[data-testid="message-row"]');
    const firstRow = rows.filter({ hasText: rowStart("First version") });
    const widthRow = rows.filter({ hasText: rowStart("Width compare") });
    const firstBubble = firstRow.getByTestId("message");
    const widthBubble = widthRow.getByTestId("message");
    await expect(firstBubble).toHaveAttribute("data-status", "read");
    await expect(widthBubble).toHaveAttribute("data-status", "read");

    const outline = (locator: typeof firstBubble) =>
      locator.evaluate((element) => getComputedStyle(element).outlineStyle);

    // The draft written before the edit comes back when the mode is left.
    await a.page.getByTestId("message-input").fill("draft to keep");
    await firstBubble.click();
    await expect(a.page.getByTestId("message-menu")).toBeVisible();
    await expect(a.page.getByTestId("message-menu-edit")).toHaveText("Edit");
    await a.page.getByTestId("message-menu-edit").click();
    await expect(a.page.getByTestId("edit-banner")).toContainText(
      "Editing message",
    );
    await expect(a.page.getByTestId("message-input")).toHaveValue(
      "First version",
    );
    await expect(a.page.getByTestId("message-input")).not.toBeFocused();
    // Only the message that is being edited gets the accent outline.
    expect(await outline(firstBubble)).toBe("solid");
    expect(await outline(widthBubble)).toBe("none");
    await a.page.getByTestId("message-input").press("Escape");
    await expect(a.page.getByTestId("edit-banner")).toHaveCount(0);
    expect(await outline(firstBubble)).toBe("none");
    await expect(a.page.getByTestId("message-input")).toHaveValue(
      "draft to keep",
    );

    // Empty and unchanged text cannot be sent.
    await a.page.getByTestId("message-input").fill("");
    await firstBubble.click();
    await a.page.getByTestId("message-menu-edit").click();
    await expect(a.page.getByTestId("edit-banner")).toBeVisible();
    await expect(a.page.getByTestId("send-message")).toBeDisabled();
    await a.page.getByTestId("message-input").fill("");
    await expect(a.page.getByTestId("send-message")).toBeDisabled();
    await a.page.getByTestId("message-input").fill("Width compare");
    await expect(a.page.getByTestId("send-message")).toBeEnabled();
    await a.page.getByTestId("send-message").click();

    // Both users see the new text instead of the old one.
    await expect(a.page.getByTestId("edit-banner")).toHaveCount(0);
    await expect(a.page.getByTestId("message-input")).toHaveValue("");
    await expect(
      bobText.filter({ hasText: rowStart("First version") }),
    ).toHaveCount(0);
    await expect(
      bobText.filter({ hasText: rowStart("Width compare") }),
    ).toHaveCount(2);
    await expect(a.page.locator(".message-text")).toHaveCount(2);
    await expect(a.page.getByTestId("edited-mark")).toHaveCount(1);
    await expect(b.page.getByTestId("edited-mark")).toHaveCount(1);
    await expect(b.page.getByTestId("edited-mark")).toHaveText("edited");
    /* The edit replaced the same row: the peer has no extra bubble. */
    const bobRows = b.page.locator('[data-testid="message-row"]');
    await expect(bobRows).toHaveCount(2);
    await expect(rows).toHaveCount(2);
    await expect(bobRows.nth(0).locator(".message-text")).toHaveText(
      "Width compare",
    );

    // "edited" is a separate line under the status, with the same type.
    const markLayout = await b.page
      .getByTestId("edited-mark")
      .evaluate((element) => {
        const bubble = element.closest(".message")!;
        const status = bubble.querySelector('[data-testid="message-status"]')!;
        const text = bubble.querySelector(".message-text")!;
        const markStyle = getComputedStyle(element);
        const statusStyle = getComputedStyle(status);
        return {
          markTop: element.getBoundingClientRect().top,
          statusBottom: status.getBoundingClientRect().bottom,
          markDisplay: markStyle.display,
          markSize: Number.parseFloat(markStyle.fontSize),
          statusSize: Number.parseFloat(statusStyle.fontSize),
          markColor: markStyle.color,
          statusColor: statusStyle.color,
          textSize: Number.parseFloat(getComputedStyle(text).fontSize),
          textColor: getComputedStyle(text).color,
        };
      });
    expect(markLayout.markTop).toBeGreaterThanOrEqual(
      markLayout.statusBottom - 1,
    );
    expect(markLayout.markDisplay).toBe("block");
    expect(markLayout.markSize).toBe(markLayout.statusSize);
    expect(markLayout.markColor).toBe(markLayout.statusColor);
    expect(markLayout.markSize).toBeLessThan(markLayout.textSize);
    expect(markLayout.markColor).not.toBe(markLayout.textColor);

    // The note never widens a bubble: same text and status, different marks.
    const editedRow = rows.filter({ has: a.page.getByTestId("edited-mark") });
    const plainRow = rows.filter({
      hasNot: a.page.getByTestId("edited-mark"),
    });
    const editedBubble = editedRow.getByTestId("message");
    const plainBubble = plainRow.getByTestId("message");
    await expect(editedBubble).toHaveCount(1);
    await expect(plainBubble).toHaveCount(1);
    expect(await editedBubble.getAttribute("data-status")).toBe(
      await plainBubble.getAttribute("data-status"),
    );
    expect(await editedBubble.locator(".message-text").innerText()).toBe(
      await plainBubble.locator(".message-text").innerText(),
    );
    const editedBox = (await editedBubble.boundingBox())!;
    const plainBox = (await plainBubble.boundingBox())!;
    expect(editedBox.width).toBeLessThanOrEqual(plainBox.width + 1);

    // Narrow screen: opening the menu keeps it within 16px of the viewport.
    await a.page.setViewportSize({ width: 360, height: 640 });
    await editedBubble.click();
    const narrowMenu = a.page.getByTestId("message-menu");
    await expect(narrowMenu).toBeVisible();
    const narrowMenuBox = (await narrowMenu.boundingBox())!;
    const conversation = (await a.page.locator(".conversation").boundingBox())!;
    expect(narrowMenuBox.x).toBeGreaterThanOrEqual(conversation.x);
    expect(narrowMenuBox.x + narrowMenuBox.width).toBeLessThanOrEqual(
      conversation.x + conversation.width,
    );
    expect(narrowMenuBox.x).toBeGreaterThanOrEqual(8);
    expect(narrowMenuBox.x + narrowMenuBox.width).toBeLessThanOrEqual(352);
    await a.page.getByTestId("message-menu-edit").click();
    const banner = a.page.getByTestId("edit-banner");
    await expect(banner).toBeVisible();
    const bannerBox = (await banner.boundingBox())!;
    expect(bannerBox.x).toBeGreaterThanOrEqual(0);
    expect(bannerBox.width).toBeLessThanOrEqual(360);
    expect(
      await banner.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    expect(await outline(editedBubble)).toBe("solid");
    await a.page.getByTestId("cancel-edit").click();
    await expect(banner).toHaveCount(0);
    expect(await outline(editedBubble)).toBe("none");
    await expect(a.page.getByTestId("message-input")).toHaveValue("");
  });

  test("keeps the edit draft and shows the failure above the composer at 360px", async ({
    browser,
  }) => {
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);
    /* A row is matched by the beginning of its text, not by a substring. */
    const rowStart = (text: string) => new RegExp(`^${text}`, "u");

    await openChat(a.page, bob.id);
    await send(a.page, "Version with connection");
    await expect(
      a.page.locator('[data-testid="message"][data-status="delivered"]'),
    ).toContainText("Version with connection");
    await openChat(b.page, alice.id);
    const bobText = b.page.locator(".message-list .message-text");
    await expect(
      bobText.filter({ hasText: rowStart("Version with connection") }),
    ).toBeVisible();

    await a.page.setViewportSize({ width: 360, height: 640 });
    const oldRow = a.page
      .getByTestId("message-row")
      .filter({ hasText: rowStart("Version with connection") });
    await oldRow.getByTestId("message").click();
    await a.page.getByTestId("message-menu-edit").click();
    await expect(a.page.getByTestId("edit-banner")).toBeVisible();
    const edited = "Version without connection";
    await a.page.getByTestId("message-input").fill(edited);

    // Without a connection the PUT is cut off; the draft and the mode stay.
    const editRoute = async (route: import("@playwright/test").Route) => {
      if (route.request().method() === "PUT") await route.abort();
      else await route.continue();
    };
    await a.page.route("**/messages/**", editRoute);
    a.expectedEditFailure = true;
    await a.page.getByTestId("send-message").click();
    const composerError = a.page.getByTestId("composer-error");
    await expect(composerError).toHaveText(strings.en.serverUnavailable);
    a.expectedEditFailure = false;
    await expect(a.page.getByTestId("edit-banner")).toBeVisible();
    await expect(a.page.getByTestId("message-input")).toHaveValue(edited);
    const errorBox = (await composerError.boundingBox())!;
    expect(errorBox.x).toBeGreaterThanOrEqual(0);
    expect(errorBox.y).toBeGreaterThanOrEqual(0);
    expect(errorBox.width).toBeLessThanOrEqual(360);
    expect(errorBox.x + errorBox.width).toBeLessThanOrEqual(360);
    expect(errorBox.y + errorBox.height).toBeLessThanOrEqual(640);

    // The same tap goes through once the route is gone.
    await a.page.unroute("**/messages/**", editRoute);
    await a.page.getByTestId("send-message").click();
    await expect(a.page.getByTestId("composer-error")).toHaveCount(0);
    await expect(a.page.getByTestId("edit-banner")).toHaveCount(0);
    await expect(bobText.filter({ hasText: rowStart(edited) })).toBeVisible();
    await expect(
      bobText.filter({ hasText: rowStart("Version with connection") }),
    ).toHaveCount(0);
  });

  test("erases your own message for both sides and keeps the stub after reload", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    const b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "Stays in the chat");
    await send(a.page, "Secret to erase");
    await openChat(b.page, alice.id);
    /* A row is matched by the beginning of its text, not by a substring. */
    const rowStart = (text: string) => new RegExp(`^${text}`, "u");
    const bobText = b.page.locator(".message-list .message-text");
    await expect(
      bobText.filter({ hasText: rowStart("Secret to erase") }),
    ).toBeVisible();

    const rows = a.page.locator('[data-testid="message-row"]');
    const rowWith = (text: string) => rows.filter({ hasText: rowStart(text) });
    const secretRow = rowWith("Secret to erase");
    await secretRow.getByTestId("message").click();
    await expect(a.page.getByTestId("message-menu-delete")).toHaveText(
      "Delete",
    );
    await a.page.getByTestId("message-menu-delete").click();

    /* Nothing is erased before the confirmation. */
    const confirm = a.page.getByTestId("delete-confirm");
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(
      "Delete this message? Its text will be erased on the server and for the other person.",
    );
    await expect(
      a.page.locator(".message-list .message-text").filter({
        hasText: rowStart("Secret to erase"),
      }),
    ).toBeVisible();
    await a.page.getByTestId("confirm-delete-message").click();

    /* Your own row keeps its place and becomes a stub. */
    await expect(a.page.getByTestId("message-deleted")).toHaveCount(1);
    await expect(a.page.getByTestId("message-deleted")).toHaveText(
      "You deleted this message",
    );
    await expect(rows).toHaveCount(2);
    await expect(
      a.page
        .locator(".message-list .message-text")
        .filter({ hasText: rowStart("Stays in the chat") }),
    ).toBeVisible();

    /* The peer gets the stub of an erased message instead of the text. */
    await expect(b.page.locator('[data-testid="message-row"]')).toHaveCount(2);
    await expect(b.page.getByTestId("message-deleted")).toHaveCount(1);
    await expect(b.page.getByTestId("message-deleted")).toHaveText(
      "The other person deleted this message",
    );

    /* Neither the chat nor the list of chats keeps the text anywhere. */
    expect(await a.page.content()).not.toContain("Secret to erase");
    expect(await b.page.content()).not.toContain("Secret to erase");
    await expect(
      chatWith(a.page, bob.id).locator(".chat-item-copy > span"),
    ).toHaveText("Message deleted");
    await expect(
      chatWith(b.page, alice.id).locator(".chat-item-copy > span"),
    ).toHaveText("Message deleted");

    /* After a reload the stub comes from the history on both sides. */
    await a.page.reload();
    await b.page.reload();
    for (const user of [a, b]) {
      await expect(user.page.getByTestId("connection-status")).toHaveAttribute(
        "data-state",
        "connected",
      );
    }
    await expect(a.page.getByTestId("message-deleted")).toHaveText(
      "You deleted this message",
    );
    await expect(b.page.getByTestId("message-deleted")).toHaveText(
      "The other person deleted this message",
    );
    await expect(a.page.locator('[data-testid="message-row"]')).toHaveCount(2);
    await expect(b.page.locator('[data-testid="message-row"]')).toHaveCount(2);
    expect(await a.page.content()).not.toContain("Secret to erase");
    expect(await b.page.content()).not.toContain("Secret to erase");
  });
  test("shows the stub to a peer who was away when the message was erased", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await openUser(browser);
    let b = await openUser(browser);
    const alice = await createAccount(a.page);
    const bob = await createAccount(b.page);

    await openChat(a.page, bob.id);
    await send(a.page, "Erased while away");
    await openChat(b.page, alice.id);
    const rowStart = (text: string) => new RegExp(`^${text}`, "u");
    await expect(
      b.page
        .locator(".message-list .message-text")
        .filter({ hasText: rowStart("Erased while away") }),
    ).toBeVisible();

    /* Bob closes the tab, so the frame of the deletion reaches nobody. */
    await b.context.close();

    const rows = a.page.locator('[data-testid="message-row"]');
    const rowWith = (text: string) => rows.filter({ hasText: rowStart(text) });
    await rowWith("Erased while away").getByTestId("message").click();
    await a.page.getByTestId("message-menu-delete").click();
    await a.page.getByTestId("confirm-delete-message").click();
    await expect(a.page.getByTestId("message-deleted")).toHaveText(
      "You deleted this message",
    );

    /* Bob opens the app again: the history gives a stub instead of the text. */
    b = await openUser(browser);
    await signIn(b.page, bob.phrase);
    await openChat(b.page, alice.id);
    await expect(b.page.locator('[data-testid="message-row"]')).toHaveCount(1);
    await expect(b.page.getByTestId("message-deleted")).toHaveCount(1);
    await expect(b.page.getByTestId("message-deleted")).toHaveText(
      "The other person deleted this message",
    );
    expect(await b.page.content()).not.toContain("Erased while away");
  });
  test.describe("profile window", () => {
    test("shows the profile menu in its required order with centered labels", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await user.page.setViewportSize({ width: 360, height: 800 });
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      const ids = [
        "profile-me",
        "profile-contacts",
        "profile-devices",
        "profile-pin",
        "profile-language",
        "logout",
      ];
      await expect(user.page.getByTestId("profile-id")).toHaveCount(0);
      const rows = await Promise.all(
        ids.map(async (id) => {
          const button = user.page.getByTestId(id);
          await expect(button).toBeVisible();
          return button.evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            const range = document.createRange();
            range.selectNodeContents(element);
            const text = range.getBoundingClientRect();
            return {
              top: bounds.top,
              center: bounds.left + bounds.width / 2,
              textCenter: text.left + text.width / 2,
            };
          });
        }),
      );
      expect(rows.map(({ top }) => top)).toEqual(
        [...rows.map(({ top }) => top)].sort((a, b) => a - b),
      );
      for (const row of rows)
        expect(Math.abs(row.center - row.textCenter)).toBeLessThanOrEqual(2);
      const bounds = await user.page
        .getByTestId("profile-window")
        .boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBe(0);
      expect(bounds!.y).toBe(0);
      expect(bounds!.width).toBe(360);
      expect(bounds!.height).toBe(
        await user.page.evaluate(() => window.innerHeight),
      );
    });

    test("my profile screen opens, steps back and does not autofocus", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      const { page } = user;
      await page.setViewportSize({ width: 360, height: 800 });
      await createAccount(page);
      await page.evaluate(() => {
        const original = history.pushState.bind(history);
        const tracked = window as Window & { __myProfilePushCount: number };
        tracked.__myProfilePushCount = 0;
        history.pushState = (...args) => {
          tracked.__myProfilePushCount++;
          original(...args);
        };
      });
      const pushesBefore = await page.evaluate(
        () =>
          (window as Window & { __myProfilePushCount: number })
            .__myProfilePushCount,
      );
      await page.getByTestId("profile").click();
      await page.getByTestId("profile-me").click();
      await expect(page.getByTestId("profile-name-input")).toBeVisible();
      await expect(page.getByTestId("profile-name-input")).not.toBeFocused();
      await expect(page.getByTestId("profile-about-input")).not.toBeFocused();
      await expect(
        page.getByTestId("profile-window").getByRole("heading"),
      ).toHaveText("My profile");
      expect(
        await page.evaluate(
          () =>
            (window as Window & { __myProfilePushCount: number })
              .__myProfilePushCount,
        ),
      ).toBe(pushesBefore + 1);
      await page.goBack();
      await expect(page.getByTestId("profile-me")).toBeVisible();
      await expect(page.getByTestId("profile-window")).toBeVisible();
      await page.goBack();
      await expect(page.getByTestId("profile-window")).toHaveCount(0);
    });

    test("my profile saves and syncs to another device without reloading", async ({
      browser,
    }) => {
      const first = await openUser(browser);
      const account = await createAccount(first.page);
      const second = await openUser(browser);
      expect(await signIn(second.page, account.phrase)).toBe(account.id);

      await second.page.getByTestId("profile").click();
      await second.page.getByTestId("profile-me").click();
      await expect(second.page.getByTestId("profile-name-input")).toBeVisible();
      await expect(second.page.getByTestId("profile-name-input")).toHaveValue(
        "",
      );
      await first.page.getByTestId("profile").click();
      await first.page.getByTestId("profile-me").click();
      await first.page.getByTestId("profile-name-input").fill("Alice");
      await first.page.getByTestId("profile-about-input").fill("Hello there");
      await first.page.getByTestId("profile-save").click();
      await expect(first.page.getByTestId("profile-saved")).toBeVisible();
      await expect(second.page.getByTestId("profile-name-input")).toHaveValue(
        "Alice",
      );
      await expect(second.page.getByTestId("profile-about-input")).toHaveValue(
        "Hello there",
      );

      await first.page.reload();
      await expect(first.page.getByTestId("profile")).toBeVisible();
      await first.page.getByTestId("profile").click();
      await first.page.getByTestId("profile-me").click();
      await expect(first.page.getByTestId("profile-name-input")).toHaveValue(
        "Alice",
      );
      await expect(first.page.getByTestId("profile-about-input")).toHaveValue(
        "Hello there",
      );
      await first.page.getByTestId("profile-name-input").fill("Alice B");
      await first.page.getByTestId("profile-name-input").press("Enter");
      await expect(first.page.getByTestId("profile-saved")).toBeVisible();
      await expect(second.page.getByTestId("profile-name-input")).toHaveValue(
        "Alice B",
      );
    });

    test("shows a peer's chosen name with a mark and lets my contact name win", async ({
      browser,
    }) => {
      const a = await openUser(browser);
      const b = await openUser(browser);
      const alice = await createAccount(a.page);
      const bob = await createAccount(b.page);

      await b.page.getByTestId("profile").click();
      await b.page.getByTestId("profile-me").click();
      await b.page.getByTestId("profile-name-input").fill("Bob <b>Self</b>");
      await b.page.getByTestId("profile-about-input").fill("About Bob");
      await b.page.getByTestId("profile-save").click();
      await expect(b.page.getByTestId("profile-saved")).toBeVisible();
      await b.page.getByTestId("profile-back").click();
      await b.page.getByTestId("profile-back").click();
      await openChat(b.page, alice.id);
      await send(b.page, "hello");

      const aChat = chatWith(a.page, bob.id);
      await expect(aChat.getByTestId("chat-title")).toHaveText(
        "Bob <b>Self</b>",
      );
      await expect(aChat.getByTestId("chat-title-mark")).toHaveCount(0);
      await expect(aChat.getByTestId("chat-title").locator("b")).toHaveCount(0);
      const aRow = a.page.locator(`.chat-row[data-peer-id="${bob.id}"]`);
      const time = aChat.getByTestId("chat-item-time");
      const rowBox = await aRow.boundingBox();
      const timeBox = await time.boundingBox();
      expect(rowBox).not.toBeNull();
      expect(timeBox).not.toBeNull();
      expect(
        rowBox!.x + rowBox!.width - (timeBox!.x + timeBox!.width),
      ).toBeLessThanOrEqual(12);
      await aRow.hover();
      await expect(aRow.getByTestId("chat-row-delete")).toHaveCSS(
        "opacity",
        "1",
      );
      await expect(time).toHaveCSS("opacity", "0");
      await a.page.mouse.move(0, 0);
      await expect(time).toHaveCSS("opacity", "1");
      await aChat.click();
      await expect(a.page.getByTestId("chat-header-name")).toHaveText(
        "Bob <b>Self</b>",
      );
      await expect(a.page.getByTestId("chat-header-sub")).toContainText(
        /not in contacts.*[a-f0-9]{10}$/u,
      );
      await a.page.locator(".contact-name-trigger").click();
      await expect(a.page.getByTestId("peer-profile-name")).toContainText(
        "Bob <b>Self</b>",
      );
      await expect(a.page.getByTestId("peer-profile-about")).toContainText(
        "About Bob",
      );
      const profileNameColor = await aChat
        .getByTestId("chat-title")
        .evaluate((element) => getComputedStyle(element).color);
      await a.page.getByTestId("contact-peer-add").click();
      await a.page.getByTestId("contact-add-name").fill("Bobby");
      await a.page.getByTestId("contact-add-submit").click();
      await expect(a.page.getByTestId("chat-header-name")).toHaveText("Bobby");
      const contactNameColor = await aChat
        .getByTestId("chat-title")
        .evaluate((element) => getComputedStyle(element).color);
      expect(profileNameColor).toBe(contactNameColor);
      await expect(a.page.getByTestId("peer-profile-name")).toContainText(
        "Bob <b>Self</b>",
      );
      await expect(a.page.getByTestId("peer-profile-about")).toContainText(
        "About Bob",
      );
      await a.page.getByTestId("contact-remove").click();
      await a.page.getByTestId("contact-remove-confirm").click();
      await expect(aChat.getByTestId("chat-title")).toHaveText(
        "Bob <b>Self</b>",
      );
      await a.page.getByTestId("contacts-back").click();

      await b.page.getByTestId("profile").click();
      await b.page.getByTestId("profile-me").click();
      await b.page.getByTestId("profile-name-input").fill(`B${"x".repeat(63)}`);
      await b.page.getByTestId("profile-save").click();
      await expect(b.page.getByTestId("profile-saved")).toBeVisible();
      await expect(aChat.getByTestId("chat-title")).toHaveText(
        `B${"x".repeat(63)}`,
      );
      await b.page.getByTestId("profile-about-input").fill("x".repeat(200));
      await b.page.getByTestId("profile-save").click();
      await expect(b.page.getByTestId("profile-saved")).toBeVisible();
      await a.page.setViewportSize({ width: 360, height: 740 });
      await a.page.getByTestId("mobile-back").click();
      const narrowRowBox = await aRow.boundingBox();
      const narrowTitleBox = await aChat
        .getByTestId("chat-title")
        .boundingBox();
      const narrowTimeBox = await time.boundingBox();
      expect(narrowRowBox).not.toBeNull();
      expect(narrowTitleBox).not.toBeNull();
      expect(narrowTimeBox).not.toBeNull();
      expect(narrowTitleBox!.x).toBeGreaterThanOrEqual(narrowRowBox!.x);
      expect(narrowTitleBox!.x + narrowTitleBox!.width).toBeLessThanOrEqual(
        narrowRowBox!.x + narrowRowBox!.width,
      );
      expect(narrowTimeBox!.x + narrowTimeBox!.width).toBeLessThanOrEqual(
        narrowRowBox!.x + narrowRowBox!.width,
      );
      await aChat.click();
      const widths = await a.page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
      }));
      expect(widths.scroll).toBeLessThanOrEqual(widths.inner);
      const menu = await a.page.getByTestId("chat-menu").boundingBox();
      expect(menu).not.toBeNull();
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(360);
      await a.page.locator(".contact-name-trigger").click();
      await expect(a.page.getByTestId("peer-profile-about")).toContainText(
        "x".repeat(200),
      );
      const about = await a.page
        .getByTestId("peer-profile-about")
        .evaluate((el) => ({
          scroll: el.scrollWidth,
          parent: el.parentElement!.clientWidth,
        }));
      expect(about.scroll).toBeLessThanOrEqual(about.parent);
    });

    test("shows my profile name only after I act toward the person", async ({
      browser,
    }) => {
      const a = await openUser(browser);
      const b = await openUser(browser);
      const alice = await createAccount(a.page);
      const bob = await createAccount(b.page);
      await a.page.getByTestId("profile").click();
      await a.page.getByTestId("profile-me").click();
      await a.page.getByTestId("profile-name-input").fill("Alice");
      await a.page.getByTestId("profile-save").click();
      await expect(a.page.getByTestId("profile-saved")).toBeVisible();
      await a.page.getByTestId("profile-back").click();
      await a.page.getByTestId("profile-back").click();
      await openChat(b.page, alice.id);
      await send(b.page, "hello");
      const bChat = chatWith(b.page, alice.id);
      await expect(bChat.getByTestId("chat-title")).not.toHaveText("Alice");
      await expect(bChat.getByTestId("chat-title")).toHaveText(
        alice.id.slice(-10),
      );
      await expect(b.page.getByTestId("chat-header-name")).toHaveText(
        alice.id.slice(-10),
      );
      await expect(b.page.getByTestId("chat-header-sub")).toHaveText(
        alice.id.slice(-10),
      );
      await expect(b.page.getByTestId("chat-header-sub")).not.toContainText(
        "not in contacts",
      );
      await expect(chatWith(a.page, bob.id)).toBeVisible();
      await chatWith(a.page, bob.id).click();
      await send(a.page, "reply");
      await expect(bChat.getByTestId("chat-title")).toHaveText("Alice");
      await expect(b.page.getByTestId("chat-header-name")).toHaveText("Alice");
      await expect(b.page.getByTestId("chat-header-sub")).toContainText(
        "not in contacts",
      );
    });

    test("my profile shows every validation error", async ({ browser }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("profile-me").click();
      const name = user.page.getByTestId("profile-name-input");
      const about = user.page.getByTestId("profile-about-input");
      const error = user.page.getByTestId("profile-error");
      const saved = user.page.getByTestId("profile-saved");

      await user.page.getByTestId("profile-save").click();
      await expect(error).toHaveText("Enter a name.");
      await expect(saved).toHaveCount(0);
      await name.fill("A");
      await expect(error).toHaveCount(0);

      await name.fill("a".repeat(65));
      await user.page.getByTestId("profile-save").click();
      await expect(error).toHaveText("The name can be up to 64 characters.");
      await expect(saved).toHaveCount(0);

      await name.fill("Alice");
      await about.fill("a".repeat(201));
      await user.page.getByTestId("profile-save").click();
      await expect(error).toHaveText("“About me” can be up to 200 characters.");
      await expect(saved).toHaveCount(0);

      await name.fill("a\u200Bb");
      await about.fill("");
      await user.page.getByTestId("profile-save").click();
      await expect(error).toHaveText(
        "Remove invisible or control characters from the text.",
      );
      await expect(saved).toHaveCount(0);
    });

    test("my profile reports an unavailable profile and can retry", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      const pattern = "**/profile";
      const failProfileRead = async (
        route: import("@playwright/test").Route,
      ) => {
        if (route.request().method() === "GET") await route.abort();
        else await route.continue();
      };
      user.expectedProfileFailure = true;
      await user.page.route(pattern, failProfileRead);
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("profile-me").click();
      await expect(user.page.getByTestId("profile-not-loaded")).toHaveText(
        "Your profile hasn’t loaded yet.",
      );
      await expect(user.page.getByTestId("profile-retry")).toBeVisible();
      await expect(user.page.getByTestId("profile-name-input")).toHaveCount(0);
      await user.page.getByTestId("profile-retry").click();
      await expect(user.page.getByTestId("profile-not-loaded")).toHaveText(
        "Couldn’t load your profile. Check your connection and try again.",
      );
      await user.page.unroute(pattern, failProfileRead);
      user.expectedProfileFailure = false;
      await user.page.getByTestId("profile-retry").click();
      await expect(user.page.getByTestId("profile-name-input")).toBeVisible();
      await expect(user.page.getByTestId("profile-not-loaded")).toHaveCount(0);
      await user.page.getByTestId("profile-name-input").fill("Alice");
      await user.page.getByTestId("profile-save").click();
      await expect(user.page.getByTestId("profile-saved")).toBeVisible();
    });

    test("my profile fits a 360 px phone screen", async ({ browser }) => {
      const user = await openUser(browser);
      await user.page.setViewportSize({ width: 360, height: 800 });
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("profile-me").click();
      await expect(user.page.getByTestId("profile-hint")).toBeVisible();
      for (const testId of [
        "profile-name-input",
        "profile-about-input",
        "profile-save",
      ]) {
        const bounds = await user.page.getByTestId(testId).boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(360);
      }
      const panel = await user.page
        .locator(".profile-panel")
        .evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        }));
      expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
    });

    test("is 560px wide and horizontally centered on desktop", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await user.page.setViewportSize({ width: 1280, height: 800 });
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      const bounds = await user.page
        .getByTestId("profile-window")
        .boundingBox();
      expect(bounds).not.toBeNull();
      expect(Math.abs(bounds!.width - 560)).toBeLessThanOrEqual(1);
      expect(Math.abs(bounds!.x + bounds!.width / 2 - 640)).toBeLessThanOrEqual(
        2,
      );
    });

    test("profile Back steps through My profile and closes after the menu", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.evaluate(() => {
        const original = window.history.pushState.bind(window.history);
        const tracked = window as Window & { __profilePushCount: number };
        tracked.__profilePushCount = 0;
        window.history.pushState = (...args) => {
          tracked.__profilePushCount++;
          original(...args);
        };
      });
      const pushCount = () =>
        user.page.evaluate(
          () =>
            (window as Window & { __profilePushCount: number })
              .__profilePushCount,
        );
      const initial = await pushCount();
      for (const back of ["history", "arrow", "escape"] as const) {
        await user.page.getByTestId("profile").click();
        await user.page.getByTestId("profile-me").click();
        await expect(
          user.page.getByRole("heading", { name: "My profile" }),
        ).toBeVisible();
        await expect(user.page.getByTestId("user-id")).toBeVisible();
        if (back === "history") await user.page.goBack();
        else if (back === "arrow")
          await user.page.getByTestId("profile-back").click();
        else await user.page.keyboard.press("Escape");
        await expect(user.page.getByTestId("profile-me")).toBeVisible();
        await expect(user.page.getByTestId("user-id")).toHaveCount(0);
        await expect(user.page.getByTestId("profile-window")).toBeVisible();
        expect(
          await user.page.evaluate(
            () => (history.state as { profile?: boolean } | null)?.profile,
          ),
        ).toBe(true);
        await user.page.goBack();
        await expect(user.page.getByTestId("profile-window")).toHaveCount(0);
        await expect(user.page.getByTestId("chat-list")).toBeVisible();
      }
      expect(await pushCount()).toBe(initial + 3);
    });

    test("PIN is a profile subview with one history entry", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("profile-pin").click();
      await expect(
        user.page.getByRole("heading", { name: "PIN", exact: true }),
      ).toBeVisible();
      await expect(
        user.page.getByRole("button", { name: "Enable PIN" }),
      ).toBeVisible();
      await user.page.goBack();
      await expect(user.page.getByTestId("profile-contacts")).toBeVisible();
      expect(
        await user.page.evaluate(
          () => (history.state as { profile?: boolean } | null)?.profile,
        ),
      ).toBe(true);
    });

    test("copies the ID from its profile button", async ({ browser }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.context.grantPermissions([
        "clipboard-read",
        "clipboard-write",
      ]);
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("profile-me").click();
      const id = (await user.page.getByTestId("user-id").innerText()).trim();
      await user.page.getByTestId("user-id").click();
      await expect(
        user.page
          .getByTestId("profile-window")
          .locator(".profile-id [role=status]"),
      ).toHaveText("Copied");
      expect(
        await user.page.evaluate(() => navigator.clipboard.readText()),
      ).toBe(id);
      await expect(
        user.page
          .getByTestId("profile-window")
          .getByRole("button", { name: "Copy", exact: true }),
      ).toHaveCount(0);
    });

    test("logout opens as a window and Escape closes it", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      await expect(user.page.getByTestId("profile-window")).toBeVisible();
      await user.page.getByTestId("logout").click();
      const dialog = user.page.getByTestId("logout-window");
      await expect(dialog).toBeVisible();
      await expect(user.page.getByTestId("logout-phrase")).not.toBeFocused();
      await user.page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(user.page.getByTestId("profile-window")).toBeVisible();
      await user.page.keyboard.press("Escape");
      await expect(user.page.getByTestId("profile-window")).toHaveCount(0);
    });

    test("phone Back cancels the logout confirmation before closing the profile", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.setViewportSize({ width: 360, height: 800 });
      await user.page.evaluate(() => {
        const original = window.history.pushState.bind(window.history);
        const tracked = window as Window & { __profilePushCount: number };
        tracked.__profilePushCount = 0;
        window.history.pushState = (...args) => {
          tracked.__profilePushCount++;
          original(...args);
        };
      });
      const pushCount = () =>
        user.page.evaluate(
          () =>
            (window as Window & { __profilePushCount: number })
              .__profilePushCount,
        );
      const initialPushCount = await pushCount();
      await user.page.getByTestId("profile").click();
      await expect(user.page.getByTestId("profile-window")).toBeVisible();
      await user.page.getByTestId("logout").click();
      await expect(user.page.getByTestId("logout-phrase")).toBeVisible();
      expect(await pushCount()).toBe(initialPushCount + 1);

      await user.page.goBack();
      await expect(user.page.getByTestId("profile-window")).toBeVisible();
      await user.page.waitForFunction(() => history.state?.profile === true);
      await expect(user.page.getByTestId("logout")).toBeVisible();
      await expect(user.page.getByTestId("logout-window")).toHaveCount(0);
      expect(await pushCount()).toBe(initialPushCount + 1);

      await user.page.goBack();
      await expect(user.page.getByTestId("chat-list")).toBeVisible();
      await expect(user.page.getByTestId("profile-window")).toHaveCount(0);
      await expect(user.page.getByTestId("logout-window")).toHaveCount(0);
    });

    test("phone Back from the logout warning returns to the phrase check", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.setViewportSize({ width: 360, height: 800 });
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("logout").click();
      await expect(user.page.getByTestId("logout-phrase")).toBeVisible();
      await user.page.getByTestId("logout-skip").click();
      await expect(user.page.getByTestId("confirm-logout")).toBeVisible();

      await user.page.goBack();
      await expect(user.page.getByTestId("logout-phrase")).toBeVisible();
      await expect(user.page.getByTestId("confirm-logout")).toHaveCount(0);
      await expect(user.page.getByTestId("profile-window")).toBeVisible();

      await user.page.goBack();
      await expect(user.page.getByTestId("logout")).toBeVisible();
      await expect(user.page.getByTestId("profile-window")).toBeVisible();
      await expect(user.page.getByTestId("logout-window")).toHaveCount(0);

      await user.page.goBack();
      await expect(user.page.getByTestId("chat-list")).toBeVisible();
      await expect(user.page.getByTestId("profile-window")).toHaveCount(0);
      await expect(user.page.getByTestId("logout-window")).toHaveCount(0);
    });

    test("closing the profile from its header cancels logout confirmation", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await user.page.setViewportSize({ width: 1280, height: 800 });
      await createAccount(user.page);
      await user.page.getByTestId("profile").click();
      await user.page.getByTestId("logout").click();
      await expect(user.page.getByTestId("logout-window")).toBeVisible();
      const profileButton = user.page.getByTestId("profile");
      const bounds = await profileButton.boundingBox();
      expect(bounds).not.toBeNull();
      const buttonIsHitTarget = await user.page.evaluate(
        ({ x, y }) => {
          const button = document.querySelector('[data-testid="profile"]');
          const hit = document.elementFromPoint(x, y);
          return Boolean(button && hit && button.contains(hit));
        },
        {
          x: bounds!.x + bounds!.width / 2,
          y: bounds!.y + bounds!.height / 2,
        },
      );
      expect(buttonIsHitTarget).toBe(true);
      await profileButton.click();
      await expect(user.page.getByTestId("chat-list")).toBeVisible();
      await expect(user.page.getByTestId("logout-window")).toHaveCount(0);
      await expect(user.page.getByTestId("profile-window")).toHaveCount(0);
    });

    test("contacts is a profile subview and Back follows contact steps", async ({
      browser,
    }) => {
      const user = await openUser(browser);
      await createAccount(user.page);
      await user.page.evaluate(() => {
        const original = window.history.pushState.bind(window.history);
        const tracked = window as Window & { __profilePushCount: number };
        tracked.__profilePushCount = 0;
        window.history.pushState = (...args) => {
          tracked.__profilePushCount++;
          original(...args);
        };
      });
      await user.page.getByTestId("profile").click();
      const pushes = await user.page.evaluate(
        () =>
          (window as Window & { __profilePushCount: number })
            .__profilePushCount,
      );
      await user.page.getByTestId("profile-contacts").click();
      await expect(user.page.getByTestId("contacts-screen")).toBeVisible();
      await user.page.getByTestId("contact-add-open").click();
      await expect(user.page.getByTestId("contact-add-submit")).toBeVisible();
      await user.page.goBack();
      await expect(user.page.getByTestId("contact-add-submit")).toHaveCount(0);
      await expect(user.page.getByTestId("contacts-screen")).toBeVisible();
      await user.page.goBack();
      await expect(user.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(user.page.getByTestId("profile-window")).toBeVisible();
      await user.page.goBack();
      await expect(user.page.getByTestId("profile-window")).toHaveCount(0);
      await expect(user.page.getByTestId("chat-list")).toBeVisible();
      expect(
        await user.page.evaluate(
          () =>
            (window as Window & { __profilePushCount: number })
              .__profilePushCount,
        ),
      ).toBe(pushes);
    });
  });

  test.describe("contacts screen", () => {
    async function openContacts(page: Page) {
      const contactsScreen = page.getByTestId("contacts-screen");
      if (await contactsScreen.isVisible()) return;
      const contactsButton = page.getByTestId("profile-contacts");
      if (!(await contactsButton.isVisible())) {
        if (await page.getByTestId("profile-window").isVisible())
          await page.getByTestId("profile-back").click();
        else await page.getByTestId("profile").click();
      }
      await contactsButton.click();
      await expect(contactsScreen).toBeVisible();
    }
    async function addContact(
      page: Page,
      id: string,
      name: string,
      note: string,
    ) {
      const addButton = page.getByTestId("contact-add-open");
      if (!(await addButton.isVisible())) {
        if (await page.getByTestId("contacts-screen").isVisible())
          await page.getByTestId("contacts-back").click();
        if (!(await addButton.isVisible())) await openContacts(page);
      }
      await addButton.click();
      await page.getByTestId("contact-add-id").fill(id);
      await page.getByTestId("contact-add-name").fill(name);
      await page.getByTestId("contact-add-note").fill(note);
      await page.getByTestId("contact-add-submit").click();
    }

    test("adds, edits, copies, removes, and persists a contact", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      const aliceAccount = await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.context.grantPermissions([
        "clipboard-read",
        "clipboard-write",
      ]);
      await openContacts(alice.page);
      await expect(alice.page.getByText("No contacts yet.")).toBeVisible();
      await addContact(alice.page, "bad-id", "Bob", "");
      await expect(alice.page.getByTestId("contact-add-error")).toBeVisible();
      await alice.page.getByTestId("contacts-back").click();
      await addContact(alice.page, aliceAccount.id, "Me", "");
      await expect(alice.page.getByTestId("contact-add-error")).toBeVisible();
      await alice.page.getByTestId("contacts-back").click();
      alice.expectedUserNotFoundFailure = true;
      await addContact(alice.page, "f".repeat(64), "Unknown", "");
      await expect(alice.page.getByTestId("contact-add-error")).toBeVisible();
      alice.expectedUserNotFoundFailure = false;
      await alice.page.getByTestId("contacts-back").click();
      await addContact(alice.page, bobAccount.id, "", "");
      await expect(alice.page.getByTestId("contact-add-error")).toBeVisible();
      await alice.page.getByTestId("contact-add-name").fill("Bob Contact");
      await alice.page
        .getByTestId("contact-add-note")
        .fill("Met at the station");
      await alice.page.getByTestId("contact-add-submit").click();
      const row = alice.page.locator(
        `[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`,
      );
      await expect(row).toContainText("Bob Contact");
      await expect(row).toContainText(bobAccount.id.slice(-10));
      await expect(row).toContainText("Met at the station");
      await row.click();
      await expect(alice.page.getByTestId("contact-card-id")).toHaveText(
        bobAccount.id,
      );
      await expect(alice.page.getByTestId("contact-card-note")).toHaveText(
        "Met at the station",
      );
      await alice.page.getByTestId("contacts-back").click();
      await expect(row).toBeVisible();
      await expect(alice.page.getByTestId("contact-card-id")).toHaveCount(0);
      await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
      await alice.page.getByTestId("contact-add-open").click();
      await alice.page.getByTestId("contacts-back").click();
      await expect(row).toBeVisible();
      await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
      await row.click();
      await alice.page
        .getByRole("button", { name: "Edit description" })
        .click();
      await alice.page.getByTestId("contact-note-input").press("Escape");
      await expect(alice.page.getByTestId("contact-card-id")).toBeVisible();
      await expect(
        alice.page.getByRole("button", { name: "Edit description" }),
      ).toBeFocused();
      await alice.page.keyboard.press("Escape");
      await expect(row).toBeVisible();
      await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
      await row.click();
      await alice.page.getByRole("button", { name: "Edit name" }).click();
      await alice.page.getByTestId("contact-name-input").fill("Robert");
      await alice.page.getByTestId("contact-save-name").click();
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "Robert",
      );
      await expect(
        alice.page.getByRole("button", { name: "Edit name" }),
      ).toBeFocused();
      await alice.page.keyboard.press("Escape");
      await expect(row).toBeVisible();
      await row.click();
      await alice.page
        .getByRole("button", { name: "Edit description" })
        .click();
      await alice.page
        .getByTestId("contact-note-input")
        .fill("Long-time friend");
      await alice.page.getByTestId("contact-note-input").press("Enter");
      await expect(alice.page.getByTestId("contact-card-note")).toHaveText(
        "Long-time friend",
      );
      await alice.page.getByRole("button", { name: "Edit name" }).click();
      await alice.page.getByTestId("contact-name-input").fill("");
      await alice.page.getByTestId("contact-save-name").click();
      await expect(alice.page.getByTestId("contact-name-error")).toBeVisible();
      await expect(alice.page.getByTestId("contact-name-input")).toBeVisible();
      await alice.page.getByRole("button", { name: "Cancel" }).click();
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "Robert",
      );
      await alice.page.getByRole("button", { name: "Copy ID" }).click();
      await expect
        .poll(() => alice.page.evaluate(() => navigator.clipboard.readText()))
        .toBe(bobAccount.id);
      await alice.page.getByTestId("contact-remove").click();
      await expect(
        alice.page.getByTestId("contact-remove-confirm"),
      ).toBeVisible();
      await alice.page.getByTestId("contacts-back").click();
      await expect(
        alice.page.getByTestId("contact-remove-confirm"),
      ).toHaveCount(0);
      await expect(alice.page.getByTestId("contact-card-id")).toBeVisible();
      await alice.page.getByTestId("contact-remove").click();
      await alice.page.getByTestId("contact-remove-confirm").click();
      await expect(alice.page.getByText("No contacts yet.")).toBeVisible();
      await addContact(
        alice.page,
        bobAccount.id,
        "Robert",
        "Keep after reload",
      );
      await alice.page.reload();
      await openContacts(alice.page);
      await row.click();
      await expect(alice.page.getByTestId("contact-card-note")).toHaveText(
        "Keep after reload",
      );
    });

    test("phone keyboard line break saves an edited contact name", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.getByRole("button", { name: "Edit name" }).click();
      await alice.page.getByTestId("contact-name-input").evaluate((element) => {
        const field = element as HTMLTextAreaElement;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!;
        setter.call(field, "New name\n");
        field.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            inputType: "insertCompositionText",
            data: "\n",
          }),
        );
      });
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "New name",
      );
      await expect(alice.page.getByTestId("contact-name-input")).toHaveCount(0);
    });

    test("phone keyboard line break saves an edited contact description", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page
        .getByRole("button", { name: "Edit description" })
        .click();
      await alice.page.getByTestId("contact-note-input").evaluate((element) => {
        const field = element as HTMLTextAreaElement;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!;
        setter.call(field, "New description\n");
        field.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            inputType: "insertCompositionText",
            data: "\n",
          }),
        );
      });
      await expect(alice.page.getByTestId("contact-card-note")).toHaveText(
        "New description",
      );
      await expect(alice.page.getByTestId("contact-note-input")).toHaveCount(0);
    });

    test("writing opens the chat and deleting chat preserves contact", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.evaluate(() => {
        const original = history.pushState.bind(history);
        const tracked = window as Window & { __profilePushCount: number };
        tracked.__profilePushCount = 0;
        history.pushState = (...args) => {
          tracked.__profilePushCount++;
          original(...args);
        };
      });
      await openContacts(alice.page);
      const pushesBeforeWrite = await alice.page.evaluate(
        () =>
          (window as Window & { __profilePushCount: number })
            .__profilePushCount,
      );
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.getByTestId("contact-write").click();
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(alice.page.getByTestId("profile-window")).toHaveCount(0);
      await expect(alice.page.locator(".conversation-head")).toContainText(
        "Bob",
      );
      expect(
        await alice.page.evaluate(() => {
          const state = history.state as {
            chat?: string;
            profile?: boolean;
          } | null;
          return Boolean(state?.chat) && !state?.profile;
        }),
      ).toBe(true);
      expect(
        await alice.page.evaluate(
          () =>
            (window as Window & { __profilePushCount: number })
              .__profilePushCount,
        ),
      ).toBe(pushesBeforeWrite);
      await alice.page.goBack();
      await expect(alice.page.getByTestId("chat-list")).toBeVisible();
      await expect(alice.page.getByTestId("profile-window")).toHaveCount(0);
      await chatWith(alice.page, bobAccount.id).click();
      await send(alice.page, "Delete this chat");
      await alice.page.getByTestId("chat-menu").click();
      await alice.page.getByTestId("delete-chat").click();
      await alice.page.getByTestId("confirm-delete-chat").click();
      await expect(chatWith(alice.page, bobAccount.id)).toHaveCount(0);
      await openContacts(alice.page);
      await expect(
        alice.page.locator(
          `[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`,
        ),
      ).toBeVisible();
    });

    test("shows each contact card error once, in its own place", async ({
      browser,
      serverControl,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      const bobAccount = await createAccount(bob.page);
      await createAccount(alice.page);
      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob", "Description");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();

      const card = alice.page.locator(".contacts-card");
      const expectOneCardAlert = async () => {
        await expect(card.locator('[role="alert"]:visible')).toHaveCount(1);
      };

      await alice.page
        .getByRole("button", { name: "Edit description" })
        .click();
      await alice.page.getByTestId("contact-note-input").fill("x".repeat(201));
      await alice.page.getByTestId("contact-save-note").click();
      await expect(alice.page.getByTestId("contact-note-error")).toBeVisible();
      await expectOneCardAlert();
      await expect(alice.page.getByTestId("contact-write-error")).toHaveCount(
        0,
      );
      await expect(alice.page.getByTestId("contact-remove-error")).toHaveCount(
        0,
      );
      await alice.page.getByRole("button", { name: "Cancel" }).click();

      await alice.page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: () => Promise.reject(new Error("blocked")) },
        });
        document.execCommand = () => false;
      });
      await alice.page.getByRole("button", { name: "Copy ID" }).click();
      await expect(alice.page.getByTestId("contact-copy-error")).toBeVisible();
      await expectOneCardAlert();

      alice.expectedDisconnect = true;
      await serverControl.stop();
      try {
        await alice.page.getByTestId("contact-remove").click();
        await alice.page.getByTestId("contact-remove-confirm").click();
        await expect(
          alice.page.getByTestId("contact-remove-error"),
        ).toBeVisible();
        await expectOneCardAlert();
        await expect(alice.page.getByTestId("contact-write-error")).toHaveCount(
          0,
        );
        await alice.page.getByTestId("contact-remove-cancel").click();
      } finally {
        await serverControl.start();
      }
      await expect(alice.page.getByTestId("connection-status")).toHaveAttribute(
        "data-state",
        "connected",
        { timeout: 45_000 },
      );
      alice.expectedDisconnect = false;
      await alice.page.getByTestId("contact-remove").click();
      await alice.page.getByTestId("contact-remove-confirm").click();
      await expect(alice.page.getByText("No contacts yet.")).toBeVisible();
    });

    test("contacts window closes with the phone Back button", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      const url = alice.page.url();
      await alice.page.evaluate(() => {
        const originalPushState = window.history.pushState.bind(window.history);
        const trackedWindow = window as Window & {
          __contactsPushCount: number;
        };
        trackedWindow.__contactsPushCount = 0;
        window.history.pushState = (...args) => {
          trackedWindow.__contactsPushCount += 1;
          originalPushState(...args);
        };
      });

      await openContacts(alice.page);
      const pushCountAfterOpen = await alice.page.evaluate(
        () =>
          (window as Window & { __contactsPushCount: number })
            .__contactsPushCount,
      );
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.goBack();
      await alice.page.waitForFunction(() => history.state?.profile === true);
      await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
      await expect(alice.page.getByTestId("contact-card-id")).toHaveCount(0);
      await expect(alice.page.getByTestId("contact-row")).toBeVisible();
      expect(alice.page.url()).toBe(url);
      expect(
        await alice.page.evaluate(
          () =>
            (window as Window & { __contactsPushCount: number })
              .__contactsPushCount,
        ),
      ).toBe(pushCountAfterOpen);
      await alice.page.goBack();
      await expect(alice.page.getByTestId("profile-window")).toBeVisible();
      await expect(alice.page.getByTestId("chat-list")).toBeVisible();
      await alice.page.goBack();
      await expect(alice.page.getByTestId("profile-window")).toHaveCount(0);
      await expect(alice.page.getByTestId("profile")).toBeVisible();
      await expect(alice.page.locator(".messenger")).not.toHaveClass(
        /show-chat/u,
      );
      expect(alice.page.url()).toBe(url);

      await openContacts(alice.page);
      await alice.page.getByTestId("contacts-back").click();
      await expect(alice.page.getByTestId("profile-window")).toBeVisible();
      expect(
        await alice.page.evaluate(
          () => (history.state as { profile?: boolean } | null)?.profile,
        ),
      ).toBe(true);

      await openContacts(alice.page);
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.getByTestId("contact-write").click();
      await expect(alice.page.locator(".conversation-head")).toContainText(
        "Bob",
      );
      await openContacts(alice.page);
      await alice.page.goBack();
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(alice.page.locator(".conversation-head")).toContainText(
        "Bob",
      );
    });

    test("phone Back from contact add form returns to list, then closes window", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      await createAccount(alice.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      await openContacts(alice.page);
      await alice.page.getByTestId("contact-add-open").click();

      await alice.page.goBack();
      await alice.page.waitForFunction(() => history.state?.profile === true);
      await expect(alice.page.getByTestId("contact-add-open")).toBeVisible();
      await alice.page.goBack();
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(alice.page.getByTestId("profile-contacts")).toBeVisible();
      await alice.page.goBack();
      await expect(alice.page.getByTestId("profile-window")).toHaveCount(0);
    });

    test("phone Back closes contact editor before returning to list", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.getByRole("button", { name: "Edit name" }).click();

      await alice.page.goBack();
      await alice.page.waitForFunction(() => history.state?.profile === true);
      await expect(alice.page.getByTestId("contact-card-name")).toBeVisible();
      await expect(alice.page.getByTestId("contact-name-input")).toHaveCount(0);
      await alice.page.goBack();
      await expect(alice.page.getByTestId("contact-row")).toBeVisible();
    });

    test("phone Back dismisses contact removal confirmation", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.getByTestId("contact-remove").click();
      await expect(
        alice.page.getByTestId("contact-remove-confirm"),
      ).toBeVisible();

      await alice.page.goBack();
      await alice.page.waitForFunction(() => history.state?.profile === true);
      await expect(
        alice.page.getByTestId("contact-remove-confirm"),
      ).toHaveCount(0);
      await expect(alice.page.getByTestId("contact-card-id")).toBeVisible();
    });

    test("phone Back returns from peer add to chat and keeps the chat open", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      await openChat(alice.page, bobAccount.id);
      await alice.page.getByTestId("chat-menu").click();
      await alice.page.getByTestId("chat-menu-contact").click();
      await expect(alice.page.getByTestId("contact-peer-title")).toBeVisible();
      await alice.page.getByTestId("contact-peer-add").click();

      await alice.page.goBack();
      await alice.page.waitForFunction(() => history.state?.contacts === true);
      await expect(alice.page.getByTestId("contact-peer-add")).toBeVisible();
      await alice.page.goBack();
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(alice.page.locator(".conversation-head")).toBeVisible();
    });

    test("chat header opens contact card, menu item and Back keep the chat", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      await openChat(alice.page, bobAccount.id);

      await alice.page.getByTestId("chat-menu").click();
      await expect(alice.page.getByTestId("chat-menu-contact")).toHaveText(
        "Add to contacts",
      );
      await alice.page.getByTestId("chat-menu-contact").click();
      await expect(alice.page.getByTestId("contact-peer-title")).toHaveText(
        "Not in your contacts",
      );
      await expect(alice.page.getByTestId("contact-write")).toHaveCount(0);
      await alice.page.getByTestId("contact-peer-add").click();
      await alice.page.getByTestId("contact-add-submit").click();
      await expect(alice.page.getByTestId("contact-add-error")).toBeVisible();
      await alice.page.getByTestId("contact-add-name").fill("Bob Contact");
      await alice.page.getByTestId("contact-add-submit").click();
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "Bob Contact",
      );
      await expect(alice.page.getByTestId("contact-write")).toHaveCount(0);
      await alice.page.getByTestId("contacts-back").click();
      await expect(alice.page.locator(".contact-name-trigger")).toContainText(
        "Bob Contact",
      );

      await alice.page.getByTestId("chat-menu").click();
      await expect(alice.page.getByTestId("chat-menu-contact")).toHaveText(
        "Contact card",
      );
      await alice.page.getByTestId("chat-menu-contact").click();
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "Bob Contact",
      );
      await alice.page.goBack();
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(alice.page.locator(".contact-name-trigger")).toBeVisible();
      await expect(alice.page.locator(".chat-sidebar")).toBeHidden();
    });

    test("contact card from the header closes with Escape and shows no Write button", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await openChat(alice.page, bobAccount.id);
      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob Contact", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "Bob Contact",
      );
      await expect(alice.page.getByTestId("contact-write")).toBeVisible();
      await alice.page.getByTestId("contacts-back").click();
      await alice.page.getByTestId("contacts-back").click();
      await alice.page.getByTestId("profile-back").click();

      await alice.page.locator(".contact-name-trigger").click();
      await expect(alice.page.getByTestId("contact-card-name")).toHaveText(
        "Bob Contact",
      );
      await expect(alice.page.getByTestId("contact-write")).toHaveCount(0);
      await alice.page.keyboard.press("Escape");
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await expect(alice.page.locator(".conversation-head")).toBeVisible();
    });

    test("chat opened from contacts goes back to the chat list", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      const url = alice.page.url();

      await openContacts(alice.page);
      await addContact(alice.page, bobAccount.id, "Bob", "");
      await alice.page
        .locator(`[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`)
        .click();
      await alice.page.getByTestId("contact-write").click();
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      await alice.page.goBack();
      await expect(alice.page.locator(".messenger")).not.toHaveClass(
        /show-chat/u,
      );
      await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);
      expect(alice.page.url()).toBe(url);
    });

    test("contact card editor and name row do not stick together", async ({
      browser,
    }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);

      for (const width of [360, 1280]) {
        await alice.page.setViewportSize({ width, height: 800 });
        await openContacts(alice.page);
        await addContact(alice.page, bobAccount.id, "Bob", "Description");
        await alice.page
          .locator(
            `[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`,
          )
          .click();
        const measureAnchors = () =>
          alice.page.evaluate(() => {
            const id = document.querySelector<HTMLElement>(
              "[data-testid=contact-card-id]",
            )!;
            const write = document.querySelector<HTMLElement>(
              "[data-testid=contact-write]",
            )!;
            return {
              idY: id.getBoundingClientRect().top,
              writeY: write.getBoundingClientRect().top,
            };
          });
        const assertInlineEditor = async (
          fieldTestId: string,
          saveTestId: string,
          cancelTestId: string,
        ) => {
          const before = await measureAnchors();
          await alice.page
            .getByRole("button", {
              name:
                fieldTestId === "contact-name-input"
                  ? "Edit name"
                  : "Edit description",
            })
            .click();
          const field = alice.page.getByTestId(fieldTestId);
          const saveButton = alice.page.getByTestId(saveTestId);
          const cancelButton = alice.page.getByTestId(cancelTestId);
          await expect(field).toBeVisible();
          await expect(saveButton).toBeVisible();
          await expect(cancelButton).toBeVisible();
          const layout = await alice.page.evaluate(
            ({ fieldTestId, saveTestId, cancelTestId }) => {
              const field = document
                .querySelector<HTMLElement>(`[data-testid=${fieldTestId}]`)!
                .getBoundingClientRect();
              const buttons = [saveTestId, cancelTestId].map((testId) =>
                document
                  .querySelector<HTMLElement>(`[data-testid=${testId}]`)!
                  .getBoundingClientRect(),
              );
              const body =
                document.querySelector<HTMLElement>(".contacts-body")!;
              const id = document.querySelector<HTMLElement>(
                "[data-testid=contact-card-id]",
              )!;
              const write = document.querySelector<HTMLElement>(
                "[data-testid=contact-write]",
              )!;
              return {
                fieldRight: field.right,
                buttonRects: buttons.map((rect) => ({
                  left: rect.left,
                  right: rect.right,
                  width: rect.width,
                  height: rect.height,
                })),
                idY: id.getBoundingClientRect().top,
                writeY: write.getBoundingClientRect().top,
                bodyScrollWidth: body.scrollWidth,
                bodyClientWidth: body.clientWidth,
              };
            },
            { fieldTestId, saveTestId, cancelTestId },
          );
          expect(
            layout.buttonRects.every(
              (rect) => rect.width >= 40 && rect.height >= 40,
            ),
          ).toBe(true);
          expect(
            Math.min(...layout.buttonRects.map((rect) => rect.left)) -
              layout.fieldRight,
          ).toBeGreaterThanOrEqual(8);
          expect(layout.buttonRects.at(-1)!.right).toBeLessThanOrEqual(width);
          expect(Math.abs(layout.idY - before.idY)).toBeLessThanOrEqual(1);
          expect(Math.abs(layout.writeY - before.writeY)).toBeLessThanOrEqual(
            1,
          );
          expect(layout.bodyScrollWidth).toBeLessThanOrEqual(
            layout.bodyClientWidth,
          );
          await cancelButton.click();
          const after = await measureAnchors();
          expect(Math.abs(after.idY - before.idY)).toBeLessThanOrEqual(1);
          expect(Math.abs(after.writeY - before.writeY)).toBeLessThanOrEqual(1);
        };

        const controls = await alice.page.evaluate(() => {
          const nameEdit = document.querySelector<HTMLElement>(
            "[aria-label='Edit name']",
          )!;
          const noteEdit = document.querySelector<HTMLElement>(
            "[aria-label='Edit description']",
          )!;
          const back = document.querySelector<HTMLElement>(
            "[data-testid=contacts-back]",
          )!;
          const body = document.querySelector<HTMLElement>(".contacts-body")!;
          return {
            nameEdit: nameEdit.getBoundingClientRect().toJSON(),
            noteEdit: noteEdit.getBoundingClientRect().toJSON(),
            back: back.getBoundingClientRect().toJSON(),
            bodyScrollWidth: body.scrollWidth,
            bodyClientWidth: body.clientWidth,
          };
        });
        for (const rect of [
          controls.nameEdit,
          controls.noteEdit,
          controls.back,
        ]) {
          expect(rect.width).toBeGreaterThanOrEqual(40);
          expect(rect.height).toBeGreaterThanOrEqual(40);
        }
        expect(controls.bodyScrollWidth).toBeLessThanOrEqual(
          controls.bodyClientWidth,
        );
        await assertInlineEditor(
          "contact-name-input",
          "contact-save-name",
          "contact-cancel-name",
        );
        await assertInlineEditor(
          "contact-note-input",
          "contact-save-note",
          "contact-cancel-note",
        );

        await alice.page.getByTestId("contact-remove").click();
        await alice.page.getByTestId("contact-remove-confirm").click();
        await alice.page.reload();
      }
    });

    test("wraps the contact card at 360px", async ({ browser }) => {
      const alice = await openUser(browser);
      const bob = await openUser(browser);
      await createAccount(alice.page);
      const bobAccount = await createAccount(bob.page);
      await alice.page.setViewportSize({ width: 360, height: 800 });
      await openContacts(alice.page);
      await addContact(
        alice.page,
        bobAccount.id,
        "A".repeat(64),
        "N".repeat(200),
      );
      const row = alice.page.locator(
        `[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`,
      );
      const listLayout = await row.evaluate((element) => {
        const body = document.querySelector<HTMLElement>(".contacts-body")!;
        const name = element.querySelector<HTMLElement>("strong")!;
        return {
          row: element.getBoundingClientRect().toJSON(),
          name: {
            right: name.getBoundingClientRect().right,
            scrollWidth: name.scrollWidth,
            clientWidth: name.clientWidth,
          },
          bodyScrollWidth: body.scrollWidth,
          bodyClientWidth: body.clientWidth,
        };
      });
      expect(listLayout.row.height).toBeGreaterThanOrEqual(44);
      expect(listLayout.row.right).toBeLessThanOrEqual(360);
      expect(listLayout.name.scrollWidth).toBeLessThanOrEqual(
        listLayout.name.clientWidth,
      );
      expect(listLayout.name.right).toBeLessThanOrEqual(360);
      expect(listLayout.bodyScrollWidth).toBeLessThanOrEqual(
        listLayout.bodyClientWidth,
      );
      await row.click();
      const layout = await alice.page.evaluate(() => {
        const overlay = document.querySelector<HTMLElement>(
          "[data-testid=contacts-screen]",
        )!;
        const id = document.querySelector<HTMLElement>(
          "[data-testid=contact-card-id]",
        )!;
        const name = document.querySelector<HTMLElement>(
          "[data-testid=contact-card-name]",
        )!;
        const note = document.querySelector<HTMLElement>(
          "[data-testid=contact-card-note]",
        )!;
        const body = document.querySelector<HTMLElement>(".contacts-body")!;
        const buttons = [
          ...document.querySelectorAll<HTMLElement>(".contacts-card button"),
        ];
        return {
          rect: overlay.getBoundingClientRect().toJSON(),
          position: getComputedStyle(overlay).position,
          pageWidth: document.documentElement.scrollWidth,
          idScroll: id.scrollWidth,
          idClient: id.clientWidth,
          bodyScrollWidth: body.scrollWidth,
          bodyClientWidth: body.clientWidth,
          nameRight: name.getBoundingClientRect().right,
          nameScrollWidth: name.scrollWidth,
          nameClientWidth: name.clientWidth,
          noteRight: note.getBoundingClientRect().right,
          noteScrollWidth: note.scrollWidth,
          noteClientWidth: note.clientWidth,
          buttons: buttons.map((b) => ({
            height: b.getBoundingClientRect().height,
            right: b.getBoundingClientRect().right,
          })),
        };
      });
      expect(layout.position).toBe("fixed");
      expect(layout.rect.x).toBe(0);
      expect(layout.rect.width).toBe(360);
      expect(layout.pageWidth).toBeLessThanOrEqual(360);
      expect(layout.bodyScrollWidth).toBeLessThanOrEqual(
        layout.bodyClientWidth,
      );
      expect(layout.idScroll).toBeLessThanOrEqual(layout.idClient);
      expect(layout.nameScrollWidth).toBeLessThanOrEqual(
        layout.nameClientWidth,
      );
      expect(layout.nameRight).toBeLessThanOrEqual(360);
      expect(layout.noteScrollWidth).toBeLessThanOrEqual(
        layout.noteClientWidth,
      );
      expect(layout.noteRight).toBeLessThanOrEqual(360);
      expect(
        layout.buttons.every(
          (button) => button.height >= 40 && button.right <= 360,
        ),
      ).toBe(true);
    });
  });

  test("new chat from contacts opens the chosen contact", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    const bob = await openUser(browser);
    await createAccount(alice.page);
    const bobAccount = await createAccount(bob.page);
    await alice.page.getByTestId("profile").click();
    await alice.page.getByTestId("profile-contacts").click();
    await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
    await alice.page.getByTestId("contact-add-open").click();
    await alice.page.getByTestId("contact-add-id").fill(bobAccount.id);
    await alice.page.getByTestId("contact-add-name").fill("Bob Contact");
    await alice.page.getByTestId("contact-add-submit").click();
    await expect(alice.page.getByTestId("contact-row")).toContainText(
      "Bob Contact",
    );
    await alice.page.getByTestId("contacts-back").click();
    await alice.page.getByTestId("profile-back").click();

    await alice.page.setViewportSize({ width: 360, height: 640 });
    await alice.page.getByRole("button", { name: /New chat/u }).click();
    const modalBounds = await alice.page
      .getByTestId("new-chat-screen")
      .boundingBox();
    expect(modalBounds).not.toBeNull();
    expect(Math.abs(modalBounds!.width - 360)).toBeLessThanOrEqual(1);
    const choices = [
      alice.page.getByTestId("new-chat-from-contacts"),
      alice.page.getByTestId("new-chat-by-id"),
    ];
    for (const choice of choices) {
      const box = await choice.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(40);
      expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    }
    await expect(
      alice.page.getByRole("button", { name: "Cancel" }),
    ).toHaveCount(0);
    await alice.page.getByTestId("new-chat-from-contacts").click();
    await expect(alice.page.getByTestId("new-chat-screen")).toBeVisible();
    await expect(
      alice.page.getByRole("heading", { name: "Choose a contact" }),
    ).toBeVisible();
    await alice.page.getByTestId("contact-row").click();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await expect(alice.page.locator(".conversation-head")).toBeVisible();
    await expect(alice.page.locator(".contact-name-trigger")).toContainText(
      "Bob Contact",
    );
    await alice.page.goBack();
    await expect(alice.page.locator(".chat-sidebar")).toBeVisible();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await alice.page.setViewportSize({ width: 1280, height: 720 });
    await expect(alice.page.locator(".empty-chat")).toBeVisible();
  });

  test("new chat menu text is centered and ID fields do not autofocus", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    await createAccount(alice.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await alice.page.getByRole("button", { name: /New chat/u }).click();
    const idChoice = alice.page.getByRole("button", { name: /^By ID/u });
    const textCenterDifference = await idChoice.evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button);
      const textBounds = range.getBoundingClientRect();
      const buttonBounds = button.getBoundingClientRect();
      return Math.abs(
        textBounds.left +
          textBounds.width / 2 -
          (buttonBounds.left + buttonBounds.width / 2),
      );
    });
    expect(textCenterDifference).toBeLessThanOrEqual(2);
    await idChoice.click();
    await expect(alice.page.getByTestId("peer-id-input")).not.toBeFocused();
    await expect(
      alice.page.getByLabel(/^Name \(optional\)$/u),
    ).not.toBeFocused();
  });

  test("new chat ID fields are single-line textareas on a phone viewport", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    await createAccount(alice.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await startNewChatById(alice.page);

    for (const field of [
      alice.page.getByTestId("peer-id-input"),
      alice.page.getByLabel(/^Name \(optional\)$/u),
    ]) {
      const layout = await field.evaluate((element) => ({
        tagName: element.tagName,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        height: element.getBoundingClientRect().height,
      }));
      expect(layout.tagName).toBe("TEXTAREA");
      expect(layout.scrollHeight).toBeLessThanOrEqual(layout.clientHeight);
      expect(layout.height).toBeGreaterThanOrEqual(36);
      expect(layout.height).toBeLessThanOrEqual(56);
    }
  });

  test("Enter submits the new chat ID without adding a line break", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    const bob = await openUser(browser);
    await createAccount(alice.page);
    const bobAccount = await createAccount(bob.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await startNewChatById(alice.page);
    const idField = alice.page.getByTestId("peer-id-input");
    await alice.page.evaluate(() => {
      const w = window as unknown as { __enterDefaultPrevented?: boolean };
      w.__enterDefaultPrevented = undefined;
      document.addEventListener(
        "keydown",
        (event) => {
          if (event.key === "Enter")
            w.__enterDefaultPrevented = event.defaultPrevented;
        },
        { once: true },
      );
    });
    await idField.fill(bobAccount.id);
    await idField.press("Enter");
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await expect(alice.page.locator(".conversation-head")).toBeVisible();
    // Enter was canceled, so the input could not receive a line break.
    expect(
      await alice.page.evaluate(
        () =>
          (window as unknown as { __enterDefaultPrevented?: boolean })
            .__enterDefaultPrevented,
      ),
    ).toBe(true);
  });

  test("phone keyboard line break submits the new chat ID", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    const bob = await openUser(browser);
    await createAccount(alice.page);
    const bobAccount = await createAccount(bob.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await startNewChatById(alice.page);
    await alice.page.getByTestId("peer-id-input").evaluate((element, id) => {
      const field = element as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(field, `${id}\n`);
      field.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertCompositionText",
          data: "\n",
        }),
      );
    }, bobAccount.id);
    await expect(alice.page.locator(".conversation-head")).toBeVisible();
  });

  test("pasted line breaks are stripped without submitting the new chat ID", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    await createAccount(alice.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await startNewChatById(alice.page);
    const field = alice.page.getByTestId("peer-id-input");
    await field.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(textarea, "ab\ncd");
      textarea.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertFromPaste",
          data: "ab\ncd",
        }),
      );
    });
    await expect(field).toBeVisible();
    await expect(field).toHaveValue("abcd");
    await expect(alice.page.locator(".conversation-head")).toHaveCount(0);
  });

  test("contact add forms open without focusing their fields", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    const bob = await openUser(browser);
    await createAccount(alice.page);
    const bobAccount = await createAccount(bob.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });

    await alice.page.getByTestId("profile").click();
    await alice.page.getByTestId("profile-contacts").click();
    await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
    await alice.page.getByTestId("contact-add-open").click();
    await expect(alice.page.getByTestId("contact-add-id")).toBeVisible();
    await expect(alice.page.getByTestId("contact-add-id")).not.toBeFocused();
    await alice.page.getByTestId("contacts-back").click();
    await alice.page.getByTestId("contacts-back").click();
    await alice.page.getByTestId("profile-back").click();

    await openChat(alice.page, bobAccount.id);
    await alice.page.locator(".contact-name-trigger").click();
    await expect(alice.page.getByTestId("contact-peer-title")).toBeVisible();
    await alice.page.getByTestId("contact-peer-add").click();
    await expect(alice.page.getByTestId("contact-add-name")).toBeVisible();
    await expect(alice.page.getByTestId("contact-add-name")).not.toBeFocused();
  });

  test("profile Contacts starts at the list after a chat contact card was opened", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    const bob = await openUser(browser);
    await createAccount(alice.page);
    const bobAccount = await createAccount(bob.page);

    await alice.page.getByTestId("profile").click();
    await alice.page.getByTestId("profile-contacts").click();
    await expect(alice.page.getByTestId("contacts-screen")).toBeVisible();
    await alice.page.getByTestId("contact-add-open").click();
    await alice.page.getByTestId("contact-add-id").fill(bobAccount.id);
    await alice.page.getByTestId("contact-add-name").fill("Bob");
    await alice.page.getByTestId("contact-add-submit").click();
    await expect(
      alice.page.locator(
        `[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`,
      ),
    ).toBeVisible();
    await alice.page.getByTestId("contacts-back").click();
    await alice.page.getByTestId("profile-back").click();

    await openChat(alice.page, bobAccount.id);
    await alice.page.locator(".contact-name-trigger").click();
    await expect(alice.page.getByTestId("contact-card-id")).toHaveText(
      bobAccount.id,
    );
    await alice.page.keyboard.press("Escape");
    await expect(alice.page.getByTestId("contacts-screen")).toHaveCount(0);

    await alice.page.getByTestId("profile").click();
    await alice.page.getByTestId("profile-contacts").click();
    const bobRow = alice.page.locator(
      `[data-testid="contact-row"][data-peer-id="${bobAccount.id}"]`,
    );
    await expect(bobRow).toBeVisible();
    await expect(alice.page.getByTestId("contact-add-open")).toBeVisible();
    await expect(alice.page.getByTestId("contact-card-id")).toHaveCount(0);

    await bobRow.click();
    await expect(alice.page.getByTestId("contact-card-id")).toHaveText(
      bobAccount.id,
    );
    await expect(alice.page.getByTestId("contact-write")).toBeVisible();
    await alice.page.getByTestId("contacts-back").click();
    await expect(bobRow).toBeVisible();
    await expect(alice.page.getByTestId("contact-card-id")).toHaveCount(0);
  });

  test("new chat window: arrow and phone Back go step by step", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    await createAccount(alice.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await alice.page.evaluate(() => {
      const originalPushState = window.history.pushState.bind(window.history);
      const trackedWindow = window as Window & { __pushCount: number };
      trackedWindow.__pushCount = 0;
      window.history.pushState = (...args) => {
        trackedWindow.__pushCount += 1;
        originalPushState(...args);
      };
    });
    const initialPushCount = await alice.page.evaluate(
      () => (window as Window & { __pushCount: number }).__pushCount,
    );
    const open = () =>
      alice.page.getByRole("button", { name: /New chat/u }).click();
    await open();
    const pushCountAfterOpen = await alice.page.evaluate(
      () => (window as Window & { __pushCount: number }).__pushCount,
    );
    expect(pushCountAfterOpen).toBe(initialPushCount + 1);
    const url = alice.page.url();
    await alice.page.getByTestId("new-chat-by-id").click();
    await alice.page.goBack();
    await alice.page.waitForFunction(() => history.state?.newChat === true);
    await expect(alice.page.getByTestId("new-chat-screen")).toBeVisible();
    const pushCountAfterFirstBack = await alice.page.evaluate(
      () => (window as Window & { __pushCount: number }).__pushCount,
    );
    expect(pushCountAfterFirstBack).toBe(pushCountAfterOpen);
    await expect(alice.page.getByTestId("new-chat-form")).toHaveCount(0);
    await expect(alice.page.getByTestId("new-chat-by-id")).toBeVisible();
    await expect(alice.page.getByTestId("new-chat-screen")).toBeVisible();
    expect(alice.page.url()).toBe(url);
    await alice.page.goBack();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await expect(alice.page.getByTestId("chat-list")).toBeVisible();
    await open();
    await alice.page.getByTestId("new-chat-from-contacts").click();
    await alice.page.getByTestId("new-chat-back").click();
    await expect(alice.page.getByTestId("new-chat-by-id")).toBeVisible();
    await alice.page.getByTestId("new-chat-back").click();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await open();
    await alice.page.keyboard.press("Escape");
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
  });

  test("phone Back from new chat contacts returns to menu, then closes window", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    await createAccount(alice.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await alice.page.getByRole("button", { name: /New chat/u }).click();
    await alice.page.getByTestId("new-chat-from-contacts").click();
    await expect(
      alice.page.getByText("No contacts yet. Start a chat by ID."),
    ).toBeVisible();

    await alice.page.goBack();
    await alice.page.waitForFunction(() => history.state?.newChat === true);
    await expect(alice.page.getByTestId("new-chat-by-id")).toBeVisible();
    await alice.page.goBack();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await expect(alice.page.getByTestId("chat-list")).toBeVisible();
  });

  test("new chat window opens a chat and Back returns to the chat list", async ({
    browser,
  }) => {
    const alice = await openUser(browser);
    const bob = await openUser(browser);
    await createAccount(alice.page);
    const bobAccount = await createAccount(bob.page);
    await alice.page.setViewportSize({ width: 360, height: 640 });
    await startNewChatById(alice.page);
    await alice.page.getByTestId("peer-id-input").fill(bobAccount.id);
    await alice.page.getByLabel("Name (optional)").fill("Zed");
    await alice.page.getByTestId("new-chat").click();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await expect(alice.page.locator(".contact-name-trigger")).toContainText(
      "Zed",
    );
    await alice.page.goBack();
    await expect(alice.page.locator(".chat-sidebar")).toBeVisible();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
    await alice.page.getByRole("button", { name: /New chat/u }).click();
    await alice.page.getByTestId("new-chat-from-contacts").click();
    await alice.page
      .getByTestId("contact-row")
      .filter({ hasText: "Zed" })
      .click();
    await expect(alice.page.locator(".contact-name-trigger")).toContainText(
      "Zed",
    );
    await alice.page.goBack();
    await expect(alice.page.locator(".chat-sidebar")).toBeVisible();
    await expect(alice.page.getByTestId("new-chat-screen")).toHaveCount(0);
  });

  test("syncs renamed and removed contacts to another device without reloading", async ({
    browser,
  }) => {
    const first = await openUser(browser);
    const bobUser = await openUser(browser);
    const alice = await createAccount(first.page);
    const bob = await createAccount(bobUser.page);
    await openChat(first.page, bob.id);
    await send(first.page, "Contact sync conversation");
    await expect(
      first.page
        .locator('[data-testid="message"][data-direction="out"]')
        .filter({ hasText: startsWithText("Contact sync conversation") }),
    ).toBeVisible();
    await first.page.getByTestId("profile").click();
    await first.page.getByTestId("profile-contacts").click();
    await first.page.getByTestId("contact-add-open").click();
    await first.page.getByTestId("contact-add-id").fill(bob.id);
    await first.page.getByTestId("contact-add-name").fill("Bob Original");
    await first.page.getByTestId("contact-add-submit").click();
    await expect(first.page.getByTestId("contact-row")).toContainText(
      "Bob Original",
    );
    await first.page.getByTestId("contact-row").click();
    await first.page.getByTestId("contacts-back").click();
    await first.page.getByTestId("contacts-back").click();
    await first.page.getByTestId("profile-back").click();
    await expect(first.page.locator(".contact-name-trigger")).toContainText(
      "Bob Original",
    );

    const second = await openUser(browser);
    expect(await signIn(second.page, alice.phrase)).toBe(alice.id);
    const secondChat = chatWith(second.page, bob.id);
    await expect(secondChat).toHaveText(startsWithText("Bob Original"));

    await first.page.locator(".contact-name-trigger").click();
    await first.page.getByRole("button", { name: "Edit name" }).click();
    await first.page.getByTestId("contact-name-input").fill("Bob Renamed");
    await first.page.getByTestId("contact-save-name").click();
    await expect(first.page.getByTestId("contact-card-name")).toHaveText(
      "Bob Renamed",
    );
    await first.page.getByTestId("contacts-back").click();
    await expect(secondChat).toHaveText(startsWithText("Bob Renamed"));

    await first.page.locator(".contact-name-trigger").click();
    await first.page.getByTestId("contact-remove").click();
    await first.page.getByTestId("contact-remove-confirm").click();
    await expect(first.page.getByTestId("contact-row")).toHaveCount(0);
    await first.page.getByTestId("contacts-back").click();
    await expect(secondChat).toHaveText(startsWithText(bob.id.slice(-10)));
  });

  test.describe("voice calls", () => {
    test("call button rules, decline and cancel", async ({ browser }) => {
      const a = await openUser(browser);
      const alice = await createAccount(a.page);
      const b = await openUser(browser);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);

      await startNewChatById(a.page);
      await a.page.getByTestId("peer-id-input").fill(alice.id);
      await a.page.getByTestId("new-chat").click();
      await expect(a.page.getByTestId("saved-chat-title")).toBeVisible();
      await expect(a.page.getByTestId("call-button")).toHaveCount(0);
      await chatWith(a.page, bob.id).click();
      await expect(a.page.locator(".conversation-head")).toContainText(
        bob.id.slice(-10),
      );
      await expect(a.page.getByTestId("call-button")).toBeEnabled();

      await a.page.getByTestId("call-button").click();
      const aPanel = panel(a.page);
      const bPanel = panel(b.page);
      await expect(aPanel.getByTestId("call-outgoing")).toHaveText(
        strings.en.callStatusOutgoing,
      );
      await expect(aPanel.getByTestId("call-ip-hint")).toBeVisible();
      await expect(aPanel.getByTestId("call-minimize")).toBeVisible();
      await expect(aPanel.getByTestId("call-cancel")).toBeVisible();
      await expect(bPanel.getByTestId("call-incoming")).toHaveText(
        strings.en.callStatusIncoming,
      );
      await expect(bPanel.getByTestId("call-name")).toHaveText(
        alice.id.slice(-10),
      );
      await expect(bPanel.getByTestId("call-avatar")).toHaveText(
        alice.id.slice(-10)[0]!.toUpperCase(),
      );
      await expect(bPanel.getByTestId("call-ip-hint")).toBeVisible();
      await expect(bPanel.getByTestId("call-accept")).toBeVisible();
      await expect(bPanel.getByTestId("call-decline")).toBeVisible();
      await expect(b.page).toHaveTitle(/^📞/u);
      await bPanel.getByTestId("call-decline").click();
      await expect(aPanel.getByTestId("call-ended")).toHaveText(
        strings.en.callEnd_rejected,
      );
      await expect(aPanel.getByTestId("call-ip-hint")).toHaveCount(0);
      await expect(bPanel).toHaveCount(0);
      await aPanel.getByTestId("call-close").click();
      await expect(aPanel).toHaveCount(0);
      await expect(a.page.getByTestId("call-button")).toBeEnabled();

      await a.page.getByTestId("call-button").click();
      await expect(bPanel.getByTestId("call-incoming")).toBeVisible();
      await aPanel.getByTestId("call-cancel").click();
      await expect(bPanel.getByTestId("call-ended")).toHaveText(
        strings.en.callEnd_cancelled,
      );
      await expect(aPanel).toHaveCount(0);
      await bPanel.getByTestId("call-close").click();
    });

    test("call record in chat starts a new call on click", async ({
      browser,
    }) => {
      const a = await openUser(browser);
      const alice = await createAccount(a.page);
      const b = await openUser(browser);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);

      await a.page.getByTestId("call-button").click();
      const bPanel = panel(b.page);
      await bPanel.getByTestId("call-accept").click();
      await expect(panel(a.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await panel(a.page).getByTestId("call-hangup").click();
      await expect(bPanel.getByTestId("call-ended")).toBeVisible();
      await bPanel.getByTestId("call-close").click();
      await expect(bPanel).toHaveCount(0);

      const record = a.page
        .locator('[data-testid="message"][data-direction="out"]')
        .filter({ hasText: strings.en.callRecordDoneOut });
      await expect(record).toBeVisible();
      await expect(record).toContainText("↗");
      await expect(record).toHaveAttribute(
        "data-status",
        /^(sent|delivered|read)$/u,
      );
      await expect(record.getByTestId("message-status")).toHaveCount(0);
      await expect(record).not.toContainText(strings.en.sent);
      await expect(record).not.toContainText(strings.en.delivered);
      await expect(record).not.toContainText(strings.en.read);
      await expect(
        b.page
          .locator('[data-testid="message"][data-direction="in"]')
          .filter({ hasText: strings.en.callRecordDoneIn }),
      ).toBeVisible();

      await record.click({ button: "right" });
      await expect(a.page.getByTestId("message-menu")).toBeVisible();
      await expect(a.page.getByTestId("message-menu-delete")).toBeVisible();
      await expect(a.page.getByTestId("message-menu-reply")).toHaveCount(0);
      await record.click({ position: { x: 8, y: 8 } });
      await expect(a.page.getByTestId("message-menu")).toHaveCount(0);
      await a.page.waitForTimeout(300);
      await expect(panel(a.page)).toHaveCount(0);
      await expect(panel(b.page)).toHaveCount(0);

      await a.page.waitForTimeout(400);
      await record.click({ position: { x: 8, y: 8 } });
      await expect(panel(a.page).getByTestId("call-outgoing")).toBeVisible();
      await expect(bPanel.getByTestId("call-incoming")).toBeVisible();
      await panel(a.page).getByTestId("call-cancel").click();
      await expect(bPanel.getByTestId("call-ended")).toBeVisible();
      await bPanel.getByTestId("call-close").click();
    });

    test("full call, minimize, mute, hang up and a second call without stale mute", async ({
      browser,
    }) => {
      const a = await openUser(browser, undefined, true);
      const alice = await createAccount(a.page);
      const b = await openUser(browser, undefined, true);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);

      await a.page.getByTestId("call-button").click();
      await panel(b.page).getByTestId("call-accept").click();
      await expect(panel(a.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      for (const page of [a.page, b.page]) {
        await expect(panel(page).getByTestId("call-timer")).toHaveText(
          /^\d+:\d{2}$/u,
        );
        await expect(panel(page).getByTestId("call-ip-hint")).toHaveCount(0);
      }
      await expect
        .poll(() => audioTracks(b.page), { timeout: 15_000 })
        .toBeGreaterThan(0);
      await expect
        .poll(() => audioTracks(a.page), { timeout: 15_000 })
        .toBeGreaterThan(0);
      await expectGrowing(a.page, "audio");
      await expectGrowing(b.page, "audio");
      await expect(a.page.getByTestId("call-button")).toBeDisabled();

      const aPanel = panel(a.page);
      await aPanel.getByTestId("call-minimize").click();
      await expect(aPanel).toHaveAttribute("data-mode", "strip");
      await expect(aPanel.getByTestId("call-expand")).toBeVisible();
      await expect(aPanel.getByTestId("call-minimize")).toHaveCount(0);
      await expect(a.page.locator(".conversation-head")).toBeVisible();
      await aPanel.getByTestId("call-expand").click();
      await expect(aPanel).toHaveAttribute("data-mode", "window");

      const mute = aPanel.getByTestId("call-mute");
      await mute.click();
      await expect(mute).toHaveAttribute("aria-pressed", "true");
      await expect(mute).toHaveAttribute("aria-label", strings.en.callUnmute);
      await mute.click();
      await expect(mute).toHaveAttribute("aria-pressed", "false");
      await expect(mute).toHaveAttribute("aria-label", strings.en.callMute);
      await mute.click();
      await expect(mute).toHaveAttribute("aria-pressed", "true");

      await aPanel.getByTestId("call-hangup").click();
      const bPanel = panel(b.page);
      await expect(bPanel.getByTestId("call-ended")).toHaveText(
        strings.en.callEnd_completed,
      );
      await expect(aPanel).toHaveCount(0);
      await bPanel.getByTestId("call-close").click();

      await expect(a.page.getByTestId("call-button")).toBeEnabled();
      await a.page.getByTestId("call-button").click();
      await panel(b.page).getByTestId("call-accept").click();
      await expect(aPanel.getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(aPanel.getByTestId("call-mute")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(aPanel.getByTestId("call-mute")).toHaveAttribute(
        "aria-label",
        strings.en.callMute,
      );
      await panel(b.page).getByTestId("call-hangup").click();
      await expect(aPanel.getByTestId("call-ended")).toHaveText(
        strings.en.callEnd_completed,
      );
      await aPanel.getByTestId("call-close").click();
    });

    test("call window at 360px, errors and denied microphone", async ({
      browser,
    }) => {
      const a = await openUser(browser);
      const alice = await createAccount(a.page);
      const b = await openUser(browser, {
        viewport: { width: 360, height: 640 },
      });
      const bob = await createAccount(b.page);
      const c = await openUser(browser, {
        viewport: { width: 360, height: 640 },
      });
      const carol = await createAccount(c.page);
      void carol;
      await mutualChat(a, b, alice, bob);

      await a.page.getByTestId("call-button").click();
      const bPanel = panel(b.page);
      await expect(bPanel.getByTestId("call-incoming")).toBeVisible();
      const panelBox = await bPanel.boundingBox();
      expect(panelBox).not.toBeNull();
      expect(panelBox!.x).toBeGreaterThanOrEqual(-1);
      expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(361);
      expect(panelBox!.y).toBeGreaterThanOrEqual(-1);
      expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(641);
      expect(
        await bPanel.evaluate((element) => {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return {
            position: style.position,
            zIndex: style.zIndex,
            hitInside: Boolean(hit && element.contains(hit)),
          };
        }),
      ).toEqual({ position: "fixed", zIndex: "60", hitInside: true });
      for (const testId of ["call-ip-hint", "call-accept", "call-decline"]) {
        const box = await bPanel.getByTestId(testId).boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(361);
      }
      await bPanel.getByTestId("call-decline").click();
      const aPanel = panel(a.page);
      await expect(aPanel.getByTestId("call-ended")).toHaveText(
        strings.en.callEnd_rejected,
      );
      await aPanel.getByTestId("call-close").click();

      await b.page.evaluate(() => {
        navigator.mediaDevices.getUserMedia = () =>
          Promise.reject(new DOMException("denied", "NotAllowedError"));
      });
      await a.page.getByTestId("call-button").click();
      await bPanel.getByTestId("call-accept").click();
      const bNotice = bPanel.getByTestId("call-notice");
      await expect(bNotice).toHaveText(strings.en.callErr_micDenied);
      const noticeBox = await bNotice.boundingBox();
      expect(noticeBox).not.toBeNull();
      expect(noticeBox!.x).toBeGreaterThanOrEqual(-1);
      expect(noticeBox!.x + noticeBox!.width).toBeLessThanOrEqual(361);
      await expect
        .poll(() =>
          bNotice.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        )
        .toBe(true);
      await expect(bPanel.getByTestId("call-ip-hint")).toHaveCount(0);
      await expect(aPanel.getByTestId("call-ended")).toHaveText(
        strings.en.callEnd_rejected,
      );
      await bPanel.getByTestId("call-close").click();
      await aPanel.getByTestId("call-close").click();

      await a.page.evaluate(() => {
        navigator.mediaDevices.getUserMedia = () =>
          Promise.reject(new DOMException("denied", "NotAllowedError"));
      });
      await a.page.getByTestId("call-button").click();
      await expect(aPanel.getByTestId("call-notice")).toHaveText(
        strings.en.callErr_micDenied,
      );
      await expect(bPanel).toHaveCount(0);
      await aPanel.getByTestId("call-close").click();
      await expect(aPanel).toHaveCount(0);

      await openChat(c.page, alice.id);
      await expect(c.page.getByTestId("call-button")).toBeVisible();
      await c.page.getByTestId("call-button").click();
      const cPanel = panel(c.page);
      const cEnded = cPanel.getByTestId("call-ended");
      await expect(cEnded).toHaveText(strings.en.callEnd_not_allowed);
      const endedBox = await cEnded.boundingBox();
      expect(endedBox).not.toBeNull();
      expect(endedBox!.x).toBeGreaterThanOrEqual(-1);
      expect(endedBox!.x + endedBox!.width).toBeLessThanOrEqual(361);
      await expect
        .poll(() =>
          cEnded.evaluate(
            (element) => element.scrollWidth <= element.clientWidth,
          ),
        )
        .toBe(true);
      await expect(aPanel).toHaveCount(0);
      await cPanel.getByTestId("call-close").click();
    });
  });

  test.describe("video calls", () => {
    async function startVideoCall(a: User, b: User): Promise<void> {
      await a.page.getByTestId("chat-menu").click();
      await a.page.getByTestId("chat-menu-video-call").click();
      const bPanel = panel(b.page);
      await expect(bPanel.getByTestId("call-accept-video")).toBeVisible();
      await expect(bPanel.getByTestId("call-accept-audio")).toBeVisible();
      await expect(bPanel.getByTestId("call-decline")).toBeVisible();
      await bPanel.getByTestId("call-accept-video").click();
      await expect(panel(a.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
    }

    async function expectVideoCallMedia(a: User, b: User): Promise<void> {
      for (const user of [a, b]) {
        await expect
          .poll(() => audioTracks(user.page), { timeout: 15_000 })
          .toBeGreaterThan(0);
        await expect(
          panel(user.page).getByTestId("call-remote-video"),
        ).toBeVisible();
        await expect(
          panel(user.page).getByTestId("call-local-video"),
        ).toBeVisible();
      }
    }

    test("video call with video", async ({ browser }) => {
      const a = await openUser(browser, undefined, true);
      const alice = await createAccount(a.page);
      const b = await openUser(browser, undefined, true);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);

      await startVideoCall(a, b);
      await expectVideoCallMedia(a, b);
      await expectGrowing(a.page, "audio");
      await expectGrowing(b.page, "audio");
      await expectGrowing(a.page, "video");
      await expectGrowing(b.page, "video");
    });

    test("video call, accept audio only", async ({ browser }) => {
      const a = await openUser(browser, undefined, true);
      const alice = await createAccount(a.page);
      const b = await openUser(browser, undefined, true);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);

      await a.page.getByTestId("chat-menu").click();
      await a.page.getByTestId("chat-menu-video-call").click();
      const bPanel = panel(b.page);
      await expect(bPanel.getByTestId("call-accept-video")).toBeVisible();
      await expect(bPanel.getByTestId("call-accept-audio")).toBeVisible();
      await expect(bPanel.getByTestId("call-decline")).toBeVisible();
      await bPanel.getByTestId("call-accept-audio").click();
      await expect(panel(a.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(a.page).getByTestId("call-notice")).toHaveText(
        strings.en.callVideoDeclined,
      );
      expect(
        await b.page.evaluate(() => {
          const instrumentation = window as typeof window & {
            __gum: MediaStreamConstraints[];
          };
          return instrumentation.__gum.some((constraints) =>
            Boolean(constraints.video),
          );
        }),
      ).toBe(false);
      for (const user of [a, b]) {
        await expect
          .poll(() => audioTracks(user.page), { timeout: 15_000 })
          .toBeGreaterThan(0);
        await expectGrowing(user.page, "audio");
      }
    });

    test("camera off and on", async ({ browser }) => {
      const a = await openUser(browser, undefined, true);
      const alice = await createAccount(a.page);
      const b = await openUser(browser, undefined, true);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);

      await startVideoCall(a, b);
      await expectVideoCallMedia(a, b);
      const camera = panel(a.page).getByTestId("call-camera");
      await camera.click();
      await expect(camera).toHaveAttribute("aria-pressed", "true");
      await expect(panel(b.page).getByTestId("call-video-placeholder"), {
        timeout: 8_000,
      }).toBeVisible();
      await camera.click();
      await expect(camera).toHaveAttribute("aria-pressed", "false");
      await expect(panel(b.page).getByTestId("call-remote-video"), {
        timeout: 8_000,
      }).toBeVisible();
      await expectGrowing(b.page, "video");
    });

    test("reconnects a dropped call socket and keeps the call until hangup", async ({
      browser,
    }) => {
      let dropSocket: (() => void) | undefined;
      let releaseResume: (() => void) | undefined;
      const a = await openUser(browser, undefined, true, async (page) => {
        await page.routeWebSocket(/\/ws$/u, (webSocket) => {
          const server = webSocket.connectToServer();
          dropSocket = () =>
            webSocket.close({ code: 4000, reason: "test disconnect" });
          webSocket.onMessage((message) => server.send(message));
          server.onMessage((message) => {
            if (
              typeof message === "string" &&
              JSON.parse(message).type === "call_resumed"
            )
              releaseResume = () => webSocket.send(message);
            else webSocket.send(message);
          });
        });
      });
      const alice = await createAccount(a.page);
      const b = await openUser(browser, undefined, true);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);
      await a.page.getByTestId("call-button").click();
      await panel(b.page).getByTestId("call-accept").click();
      await expect(panel(a.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();

      expect(dropSocket).toBeDefined();
      dropSocket!();
      const reconnecting = panel(a.page).getByTestId("call-reconnecting");
      await expect(reconnecting).toHaveText(strings.en.callStatusReconnecting);
      await expect
        .poll(() => Boolean(releaseResume), { timeout: 10_000 })
        .toBe(true);
      await expect(panel(a.page).getByTestId("call-active")).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active")).toBeVisible();
      releaseResume!();
      await expect(reconnecting).toHaveCount(0);
      await panel(a.page).getByTestId("call-hangup").click();
      await expect(panel(b.page).getByTestId("call-ended")).toBeVisible();
    });

    test("page reload leaves the other caller within five seconds", async ({
      browser,
    }) => {
      const a = await openUser(browser, undefined, true);
      const alice = await createAccount(a.page);
      const b = await openUser(browser, undefined, true);
      const bob = await createAccount(b.page);
      await mutualChat(a, b, alice, bob);
      await a.page.getByTestId("call-button").click();
      await panel(b.page).getByTestId("call-accept").click();
      await expect(panel(a.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await expect(panel(b.page).getByTestId("call-active"), {
        timeout: 30_000,
      }).toBeVisible();
      await a.page.reload();
      await expect(panel(b.page).getByTestId("call-ended"), {
        timeout: 5_000,
      }).toBeVisible();
    });
  });
});

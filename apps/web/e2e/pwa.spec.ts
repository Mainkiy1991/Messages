import { expect, test } from "@playwright/test";

test("serves a valid manifest with icons", async ({ page, request }) => {
  await page.goto("/");
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );

  const manifestResponse = await request.get("/manifest.webmanifest");
  expect(manifestResponse.status()).toBe(200);
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    name: "Messages",
    display: "standalone",
    start_url: "/",
    scope: "/",
  });
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sizes: "192x192", purpose: "any" }),
      expect.objectContaining({ sizes: "512x512", purpose: "any" }),
      expect.objectContaining({ sizes: "512x512", purpose: "maskable" }),
    ]),
  );
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("image/png");
  }

  const appleIcon = await page
    .locator('link[rel="apple-touch-icon"]')
    .getAttribute("href");
  expect(appleIcon).toBeTruthy();
  const appleResponse = await request.get(appleIcon!);
  expect(appleResponse.status()).toBe(200);
  expect(appleResponse.headers()["content-type"]).toContain("image/png");
  const themeColor = await page
    .locator('meta[name="theme-color"]')
    .getAttribute("content");
  expect(themeColor).toBeTruthy();
  expect(themeColor).toBe(manifest.theme_color);
});

test("registers a minimal service worker", async ({ page, request }) => {
  await page.goto("/");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        return {
          state: registration.active?.state,
          scriptURL: registration.active?.scriptURL,
          scope: registration.scope,
        };
      }),
    )
    .toEqual({
      state: "activated",
      scriptURL: expect.stringMatching(/\/sw\.js$/),
      scope: `${new URL("http://localhost:5173").origin}/`,
    });

  const response = await request.get("/sw.js");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/javascript/);
  const source = await response.text();
  expect(source).not.toMatch(/addEventListener\s*\(\s*["']fetch["']/);
  expect(source).not.toMatch(/\bonfetch\b/);
  expect(source).not.toMatch(/\bcaches\b/);
});

import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings } from "../i18n.js";
import { MyProfileView } from "./my-profile-screen.js";

function render(
  ready: boolean,
  ownProfile: { name: string; about: string } | null,
  language: keyof typeof strings = "en",
) {
  return renderToStaticMarkup(
    <MyProfileView
      controller={{
        saveOwnProfile: async () => ({ ok: true }),
        reloadProfiles: async () => {},
      }}
      ownProfile={ownProfile}
      ready={ready}
      strings={strings[language]}
      userId="abc123"
      copied={false}
      copyFailed={false}
      onCopy={() => {}}
    />,
  );
}

describe("my profile screen", () => {
  it("renders the translated user ID label before the ID for each language", () => {
    for (const language of ["ru", "en", "uk"] as const) {
      const html = render(false, null, language);
      const label = `<span class="profile-me-label" id="profile-id-label">${strings[language].userId}</span>`;

      expect(html).toContain(label);
      expect(html.indexOf(label)).toBeLessThan(
        html.indexOf('data-testid="user-id"'),
      );
    }
  });

  it("disables the browser tap highlight in the app styles", () => {
    const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
    expect(css).toContain("-webkit-tap-highlight-color: transparent;");
  });

  it("renders retry without fields before the profile is loaded", () => {
    const html = render(false, null);
    expect(html).toContain('data-testid="profile-not-loaded"');
    expect(html).toContain('data-testid="profile-retry"');
    expect(html).not.toContain('data-testid="profile-name-input"');
  });

  it("renders loaded values and hint without autofocus", () => {
    const html = render(true, { name: "Alice", about: "Hi" });
    expect(html).toContain('data-testid="user-id"');
    expect(html).toContain(">abc123</code>");
    expect(html.indexOf('data-testid="user-id"')).toBeLessThan(
      html.indexOf('data-testid="profile-me-form"'),
    );
    expect(html).toContain('data-testid="profile-name-input"');
    expect(html).toContain(">Alice</textarea>");
    expect(html).toContain('data-testid="profile-about-input"');
    expect(html).toContain(">Hi</textarea>");
    expect(html).toContain('data-testid="profile-save"');
    expect(html).toContain('data-testid="profile-hint"');
    expect(html).not.toMatch(/\sautofocus(?:\s|=|>)/iu);
  });

  it("renders empty fields when no own profile exists", () => {
    const html = render(true, null);
    expect(html).toContain('data-testid="profile-name-input"');
    expect(html).toContain('data-testid="profile-about-input"');
    expect(html.match(/<textarea[^>]*><\/textarea>/gu)).toHaveLength(2);
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings } from "../i18n.js";
import { MyProfileView } from "./my-profile-screen.js";

function render(
  ready: boolean,
  ownProfile: { name: string; about: string } | null,
) {
  return renderToStaticMarkup(
    <MyProfileView
      controller={{
        saveOwnProfile: async () => ({ ok: true }),
        reloadProfiles: async () => {},
      }}
      ownProfile={ownProfile}
      ready={ready}
      strings={strings.en}
    />,
  );
}

describe("my profile screen", () => {
  it("renders retry without fields before the profile is loaded", () => {
    const html = render(false, null);
    expect(html).toContain('data-testid="profile-not-loaded"');
    expect(html).toContain('data-testid="profile-retry"');
    expect(html).not.toContain('data-testid="profile-name-input"');
  });

  it("renders loaded values and hint without autofocus", () => {
    const html = render(true, { name: "Alice", about: "Hi" });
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

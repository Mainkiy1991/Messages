import { describe, expect, it } from "vitest";
import { nextProfileFields } from "./profile-form.js";

describe("nextProfileFields", () => {
  it("keeps current values while dirty", () => {
    expect(
      nextProfileFields({
        dirty: true,
        ownProfile: { name: "Remote", about: "Updated" },
        current: { name: "Editing", about: "Draft" },
      }),
    ).toEqual({ name: "Editing", about: "Draft" });
  });

  it("uses the own profile while clean", () => {
    expect(
      nextProfileFields({
        dirty: false,
        ownProfile: { name: "Alice", about: "Hi" },
        current: { name: "Old", about: "Draft" },
      }),
    ).toEqual({ name: "Alice", about: "Hi" });
  });

  it("clears values when no profile exists", () => {
    expect(
      nextProfileFields({
        dirty: false,
        ownProfile: null,
        current: { name: "Old", about: "Draft" },
      }),
    ).toEqual({ name: "", about: "" });
  });
});

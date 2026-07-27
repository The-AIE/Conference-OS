/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

function sourceOf(relativePath: string): string {
  return readFileSync(join(root, relativePath), "utf8");
}

describe("Clerk UserProfile embed (#747)", () => {
  it("embeds full UserProfile with path routing on the profile home", () => {
    const section = sourceOf(
      "src/app/(public)/profile/clerk-account-section.tsx"
    );
    expect(section).toContain("UserProfile");
    expect(section).toContain('from \'@clerk/nextjs\'');
    expect(section).toContain('routing="path"');
    expect(section).toContain("path={PROFILE_PATH}");
    expect(section).toContain("/profile");
    // Must not open as a modal from this surface.
    expect(section).not.toMatch(/userProfileMode\s*=\s*["']modal["']/);
  });

  it("mounts the account section from the catch-all profile page", () => {
    const page = sourceOf(
      "src/app/(public)/profile/[[...user-profile]]/page.tsx"
    );
    expect(page).toContain("ClerkAccountSection");
    expect(page).toContain("../clerk-account-section");
  });

  it("sends UserButton Manage account to /profile instead of a modal", () => {
    const button = sourceOf("src/components/account-user-button.tsx");
    expect(button).toContain('userProfileMode="navigation"');
    expect(button).toContain('userProfileUrl="/profile"');
  });
});

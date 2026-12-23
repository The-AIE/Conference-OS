/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  parseSignoffs,
  validateCommitSignoff,
} from "../../scripts/check-dco.mjs";

const author = {
  authorName: "Alex Example",
  authorEmail: "alex@example.invalid",
};

describe("DCO sign-off validation", () => {
  it("accepts a final trailer matching the commit author", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message:
          "feat: add policy\n\nSigned-off-by: Alex Example <alex@example.invalid>\n",
      }).valid
    ).toBe(true);
  });

  it("matches names and emails case-insensitively", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message:
          "docs: clarify policy\n\nSigned-off-by: ALEX EXAMPLE <ALEX@EXAMPLE.INVALID>",
      }).valid
    ).toBe(true);
  });

  it("accepts the author among multiple trailers", () => {
    const message = [
      "feat: pair on policy",
      "",
      "Signed-off-by: Contributor <contributor@example.com>",
      "Signed-off-by: Alex Example <alex@example.invalid>",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n");

    expect(validateCommitSignoff({ ...author, message }).valid).toBe(true);
    expect(parseSignoffs(message)).toHaveLength(2);
  });

  it("rejects a sign-off from someone other than the commit author", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message:
          "feat: add policy\n\nSigned-off-by: Someone Else <else@example.com>",
      }).valid
    ).toBe(false);
  });

  it("rejects malformed and missing sign-offs", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message: "fix: malformed\n\nSigned-off-by: Alex Example",
      }).valid
    ).toBe(false);
    expect(
      validateCommitSignoff({ ...author, message: "fix: missing trailer" })
        .valid
    ).toBe(false);
  });

  it("rejects a sign-off that is not in the final trailer block", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message: [
          "docs: explain example",
          "",
          "Signed-off-by: Alex Example <alex@example.invalid>",
          "",
          "This is prose after the example.",
        ].join("\n"),
      }).valid
    ).toBe(false);
  });
});

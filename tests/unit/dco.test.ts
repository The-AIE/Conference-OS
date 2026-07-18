/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  parseSignoffs,
  validateCommitSignoff,
} from "../../scripts/check-dco.mjs";

const author = {
  authorName: "Mark Hinkle",
  authorEmail: "mrhinkle@peripety.com",
};

describe("DCO sign-off validation", () => {
  it("accepts a final trailer matching the commit author", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message:
          "feat: add policy\n\nSigned-off-by: Mark Hinkle <mrhinkle@peripety.com>\n",
      }).valid
    ).toBe(true);
  });

  it("matches names and emails case-insensitively", () => {
    expect(
      validateCommitSignoff({
        ...author,
        message:
          "docs: clarify policy\n\nSigned-off-by: MARK HINKLE <MRHINKLE@PERIPETY.COM>",
      }).valid
    ).toBe(true);
  });

  it("accepts the author among multiple trailers", () => {
    const message = [
      "feat: pair on policy",
      "",
      "Signed-off-by: Contributor <contributor@example.com>",
      "Signed-off-by: Mark Hinkle <mrhinkle@peripety.com>",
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
        message: "fix: malformed\n\nSigned-off-by: Mark Hinkle",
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
          "Signed-off-by: Mark Hinkle <mrhinkle@peripety.com>",
          "",
          "This is prose after the example.",
        ].join("\n"),
      }).valid
    ).toBe(false);
  });
});

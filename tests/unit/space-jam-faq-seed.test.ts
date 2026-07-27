/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #740 — AI Space Jam demo FAQs: exactly 10 published on-theme items plus one
 * unpublished draft that guards the public isPublished filter. Assert against
 * the seed source (readFileSync — the seed calls main() on import) so we never
 * need a live DB.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SEED = join(ROOT, "scripts", "seed-ai-space-jam.ts");
const src = readFileSync(SEED, "utf8");

const faqStart = src.indexOf("const FAQ_ITEMS:");
const faqEnd = src.indexOf("];", faqStart);
const faqBlock = faqStart >= 0 && faqEnd >= 0 ? src.slice(faqStart, faqEnd + 2) : "";

/** One object per FAQ entry in FAQ_ITEMS (question: is the stable opener). */
const questions = [...faqBlock.matchAll(/question:\s*"([^"]+)"/g)].map((m) => m[1]!);
const unpublishedCount = [
  ...faqBlock.matchAll(/isPublished:\s*false/g),
].length;
const publishedCount = questions.length - unpublishedCount;

/** Topics required by #740 acceptance criteria (match on question text). */
const REQUIRED_TOPIC_MATCHERS: Array<{ topic: string; re: RegExp }> = [
  { topic: "attendance", re: /who should attend/i },
  { topic: "tickets", re: /general admission ticket/i },
  { topic: "schedule", re: /schedule/i },
  { topic: "venue/parking", re: /where is the conference|park/i },
  { topic: "code of conduct", re: /code of conduct/i },
  { topic: "accessibility", re: /accessible/i },
  { topic: "refunds/transfers", re: /transfer|refund/i },
  { topic: "sponsors", re: /sponsor/i },
  { topic: "CFP", re: /submit a talk|cfp/i },
  { topic: "virtual access", re: /virtual|remote/i },
];

describe("AI Space Jam FAQ seed (#740)", () => {
  it("seeds exactly 10 published FAQs plus one unpublished draft", () => {
    expect(faqBlock.length).toBeGreaterThan(100);
    expect(questions).toHaveLength(11);
    expect(publishedCount).toBe(10);
    expect(unpublishedCount).toBe(1);
    expect(questions.some((q) => /INTERNAL DRAFT/i.test(q))).toBe(true);
  });

  it("covers the attendee staple topics called out in #740", () => {
    for (const { topic, re } of REQUIRED_TOPIC_MATCHERS) {
      const hit = questions.some((q) => re.test(q));
      expect(hit, `missing FAQ topic: ${topic}`).toBe(true);
    }
  });

  it("keeps the unpublished draft clearly marked as internal", () => {
    const draft = questions.find((q) => /INTERNAL DRAFT/i.test(q));
    expect(draft).toBeDefined();
    // Draft must not look like a real attendee question if it ever leaked.
    expect(draft).toMatch(/do not publish/i);
  });
});

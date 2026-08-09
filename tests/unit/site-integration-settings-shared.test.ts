/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  espConfigFingerprintKey,
  groupDistinctEventEspConfigs,
  type EventEspSourceRow,
} from "@/lib/site-integration-settings-shared";

function row(
  partial: Partial<EventEspSourceRow> & Pick<EventEspSourceRow, "id" | "slug">,
): EventEspSourceRow {
  return {
    name: partial.name ?? partial.slug,
    espEnabled: false,
    espProvider: null,
    espListId: null,
    webinarApiKey: null,
    ...partial,
  };
}

describe("groupDistinctEventEspConfigs (#658)", () => {
  it("ignores events with no ESP/webinar data", () => {
    const groups = groupDistinctEventEspConfigs([
      row({ id: "1", slug: "a" }),
      row({ id: "2", slug: "b", espEnabled: false }),
    ]);
    expect(groups).toHaveLength(0);
  });

  it("collapses identical configs into one group", () => {
    const groups = groupDistinctEventEspConfigs([
      row({
        id: "1",
        slug: "a",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
      }),
      row({
        id: "2",
        slug: "b",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
      }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.events).toHaveLength(2);
    expect(groups[0]!.fingerprint.espListId).toBe("pub_1");
  });

  it("reports multiple distinct combos without merging", () => {
    const groups = groupDistinctEventEspConfigs([
      row({
        id: "1",
        slug: "a",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
      }),
      row({
        id: "2",
        slug: "b",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_2",
      }),
    ]);
    expect(groups).toHaveLength(2);
    const keys = groups.map((g) => espConfigFingerprintKey(g.fingerprint));
    expect(new Set(keys).size).toBe(2);
  });

  it("treats webinar key presence as part of the fingerprint", () => {
    const groups = groupDistinctEventEspConfigs([
      row({
        id: "1",
        slug: "a",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
        webinarApiKey: "secret-a",
      }),
      row({
        id: "2",
        slug: "b",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
        webinarApiKey: null,
      }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it("does not merge events that share a binding but hold different webinar keys", () => {
    const groups = groupDistinctEventEspConfigs([
      row({
        id: "1",
        slug: "a",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
        webinarApiKey: "key-one",
      }),
      row({
        id: "2",
        slug: "b",
        espEnabled: true,
        espProvider: "BEEHIIV",
        espListId: "pub_1",
        webinarApiKey: "key-two",
      }),
    ]);
    // Same espEnabled/espProvider/espListId, same hasWebinarApiKey=true —
    // these must still land in separate groups, or one key is silently
    // dropped when the second event merges into the first's group.
    expect(groups).toHaveLength(2);
    const plainKeys = groups.map((g) => g.webinarApiKeyPlain).sort();
    expect(plainKeys).toEqual(["key-one", "key-two"]);
  });

  it("keeps webinarApiKeyPlain only for seed paths (value present in pure helper)", () => {
    const groups = groupDistinctEventEspConfigs([
      row({
        id: "1",
        slug: "a",
        webinarApiKey: "  webinar-secret  ",
      }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.webinarApiKeyPlain).toBe("webinar-secret");
    expect(groups[0]!.fingerprint.hasWebinarApiKey).toBe(true);
  });
});

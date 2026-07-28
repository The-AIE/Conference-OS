/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  buildIntegrationCatalog,
  type IntegrationEventSnapshot,
} from "@/lib/integrations/catalog";

const event: IntegrationEventSnapshot = {
  espEnabled: false,
  espProvider: null,
  espListId: null,
  agentEnabled: true,
  slackConfigured: false,
  slackEnabled: false,
  discordConfigured: false,
  discordEnabled: false,
};

function card(
  id: string,
  env: Record<string, string | undefined> = {},
  snapshot = event,
) {
  const result = buildIntegrationCatalog({
    eventSlug: "demo",
    event: snapshot,
    env,
  }).find((entry) => entry.id === id);
  expect(result).toBeDefined();
  return result!;
}

describe("integration catalog", () => {
  it("distinguishes absent, partial, placeholder, and complete configuration", () => {
    expect(card("clerk").status).toBe("not_configured");
    expect(card("clerk", { CLERK_SECRET_KEY: "secret" }).status).toBe("error");
    expect(
      card("clerk", {
        CLERK_SECRET_KEY: "replace-me",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_real",
      }).status,
    ).toBe("error");
    expect(
      card("clerk", {
        CLERK_SECRET_KEY: "sk_test_real",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_real",
      }).status,
    ).toBe("connected");
    expect(
      card("clerk", {
        CLERK_SECRET_KEY: "xxx",
        NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "xxx",
      }).status,
    ).toBe("error");
  });

  it("accepts any supported Twilio sender without weakening the required credentials", () => {
    const base = {
      TWILIO_ACCOUNT_SID: "account",
      TWILIO_AUTH_TOKEN: "token",
    };
    expect(card("twilio", base).status).toBe("error");
    expect(
      card("twilio", { ...base, TWILIO_MESSAGING_SERVICE_SID: "service" })
        .status,
    ).toBe("connected");
    expect(
      card("twilio", { ...base, TWILIO_PHONE_NUMBER: "+15551234567" }).status,
    ).toBe("connected");
    expect(
      card("twilio", { ...base, TWILIO_FROM_NUMBER: "+15557654321" }).status,
    ).toBe("connected");
  });

  it("reports event ESP inconsistency and exposes only honest deep-link capabilities", () => {
    const selected = {
      ...event,
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: null,
    };
    expect(
      card(
        "beehiiv",
        {
          BEEHIIV_API_KEY: "api-secret",
          BEEHIIV_PUBLICATION_ID: "publication",
        },
        selected,
      ).status,
    ).toBe("error");

    const ready = card(
      "beehiiv",
      { BEEHIIV_API_KEY: "api-secret", BEEHIIV_PUBLICATION_ID: "publication" },
      { ...selected, espListId: "event-list" },
    );
    expect(ready.status).toBe("connected");
    expect(ready.enabledForEvent).toBe(true);
    expect(ready.capabilities.configure).toEqual({
      mode: "in_app",
      label: "Configure event ESP",
      href: "/organizer/events/demo/esp",
    });
    expect(ready.capabilities.test.mode).toBe("unavailable");
  });

  it("derives Slack status without accepting or returning a webhook value", () => {
    const slack = card(
      "slack",
      {},
      { ...event, slackConfigured: true, slackEnabled: false },
    );
    expect(slack.status).toBe("connected");
    expect(slack.enabledForEvent).toBe(false);
    expect(slack.statusDetail).toContain("paused");
    expect(slack.capabilities.test.href).toBe(
      "/organizer/events/demo/settings?tab=slack",
    );
    expect(card("anthropic").capabilities.toggle.href).toBe(
      "/organizer/events/demo/settings?tab=agent",
    );
  });

  it("derives Discord status without accepting or returning a webhook value", () => {
    const discord = card(
      "discord",
      {},
      { ...event, discordConfigured: true, discordEnabled: false },
    );
    expect(discord.status).toBe("connected");
    expect(discord.enabledForEvent).toBe(false);
    expect(discord.statusDetail).toContain("paused");
    expect(discord.capabilities.test.href).toBe(
      "/organizer/events/demo/settings?tab=discord",
    );
  });

  it("never serializes injected credential values into the secret-free DTOs", () => {
    const secrets = {
      CLERK_SECRET_KEY: "canary-clerk-secret",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "canary-clerk-public",
      RESEND_API_KEY: "canary-resend-secret",
      ANTHROPIC_API_KEY: "canary-anthropic-secret",
    };
    const serialized = JSON.stringify(
      buildIntegrationCatalog({ eventSlug: "demo", event, env: secrets }),
    );

    for (const secret of Object.values(secrets)) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("RESEND_API_KEY");
    expect(serialized).toContain("ANTHROPIC_API_KEY");
  });

  it("keeps output ordering and category names stable for the admin grid", () => {
    const catalog = buildIntegrationCatalog({
      eventSlug: "demo",
      event,
      env: {},
    });
    // F-18 ESP priority: Beehiiv → Monday.com → Mailchimp → Kit.
    // #83 local CRM is always present (graceful default, no env).
    expect(catalog.map(({ id }) => id)).toEqual([
      "clerk",
      "stripe",
      "luma",
      "resend",
      "twilio",
      "web-push",
      "slack",
      "discord",
      "beehiiv",
      "monday",
      "mailchimp",
      "kit",
      "local-crm",
      "twenty",
      "anthropic",
      "linkedin-ads",
      "meta-ads",
      "google-ads",
    ]);
    expect(new Set(catalog.map(({ category }) => category))).toEqual(
      new Set([
        "Authentication",
        "Payments",
        "Communications",
        "ESP & Community",
        "CRM",
        "Media & AI",
        "Marketing & Ads",
      ]),
    );
  });

  it("exposes LinkedIn Ads env-gated card with promotions deep links", () => {
    const missing = card("linkedin-ads");
    expect(missing.status).toBe("not_configured");
    expect(missing.category).toBe("Marketing & Ads");
    expect(missing.requiredEnv.join(" ")).toMatch(/LINKEDIN_CLIENT_ID/);

    const ready = card("linkedin-ads", {
      LINKEDIN_CLIENT_ID: "app_123",
      LINKEDIN_CLIENT_SECRET: "secret_abc",
    });
    expect(ready.status).toBe("connected");
    expect(ready.capabilities.configure.href).toBe(
      "/organizer/events/demo/promotions",
    );
    expect(ready.capabilities.test.href).toContain(
      "/api/integrations/linkedin/connect",
    );
  });

  it("exposes Meta Ads env-gated card with promotions deep links", () => {
    const missing = card("meta-ads");
    expect(missing.status).toBe("not_configured");
    expect(missing.category).toBe("Marketing & Ads");
    expect(missing.requiredEnv.join(" ")).toMatch(/META_APP_ID/);

    const ready = card("meta-ads", {
      META_APP_ID: "app_123",
      META_APP_SECRET: "secret_abc",
    });
    expect(ready.status).toBe("connected");
    expect(ready.capabilities.configure.href).toBe(
      "/organizer/events/demo/promotions",
    );
    expect(ready.capabilities.test.href).toContain(
      "/api/integrations/meta/connect",
    );
  });

  it("includes Luma with env-gated status under Payments (#781)", () => {
    const missing = card("luma");
    expect(missing.status).toBe("not_configured");
    expect(missing.requiredEnv).toEqual(["LUMA_API_KEY"]);
    expect(missing.missingEnv).toEqual(["LUMA_API_KEY"]);
    expect(missing.category).toBe("Payments");
    expect(missing.description).toMatch(/Luma/i);
    expect(missing.capabilities.configure.mode).toBe("deployment");
    expect(missing.capabilities.toggle.mode).toBe("deployment");

    const connected = card("luma", { LUMA_API_KEY: "luma_live_calendar_key" });
    expect(connected.status).toBe("connected");
    expect(connected.missingEnv).toEqual([]);

    const placeholder = card("luma", { LUMA_API_KEY: "replace-me" });
    expect(placeholder.status).toBe("error");

    const serialized = JSON.stringify(
      buildIntegrationCatalog({
        eventSlug: "demo",
        event,
        env: { LUMA_API_KEY: "canary-luma-secret-key-token" },
      }),
    );
    expect(serialized).not.toContain("canary-luma-secret-key-token");
    expect(serialized).toContain("LUMA_API_KEY");
  });

  it("includes Monday.com with env-gated status and CRM-oriented capabilities", () => {
    const missing = card("monday");
    expect(missing.status).toBe("not_configured");
    expect(missing.requiredEnv).toEqual(["MONDAY_API_TOKEN"]);
    expect(missing.missingEnv).toEqual(["MONDAY_API_TOKEN"]);
    expect(missing.category).toBe("ESP & Community");
    expect(missing.capabilities.configure.mode).toBe("deployment");
    expect(missing.capabilities.toggle.mode).toBe("deployment");
    expect(missing.capabilities.test.mode).toBe("unavailable");

    const connected = card("monday", { MONDAY_API_TOKEN: "monday_live_token" });
    expect(connected.status).toBe("connected");
    expect(connected.missingEnv).toEqual([]);
    expect(connected.statusLabel).toBe("Connected");

    const placeholder = card("monday", { MONDAY_API_TOKEN: "replace-me" });
    expect(placeholder.status).toBe("error");

    // Never leak the token into the DTO.
    const serialized = JSON.stringify(
      buildIntegrationCatalog({
        eventSlug: "demo",
        event,
        env: { MONDAY_API_TOKEN: "canary-monday-secret-token" },
      }),
    );
    expect(serialized).not.toContain("canary-monday-secret-token");
    expect(serialized).toContain("MONDAY_API_TOKEN");
  });

  it("exposes local CRM as always connected without env keys", () => {
    const local = card("local-crm");
    expect(local.status).toBe("connected");
    expect(local.category).toBe("CRM");
    expect(local.requiredEnv).toEqual([]);
    expect(local.missingEnv).toEqual([]);
    expect(local.enabledForEvent).toBe(true);
    expect(local.capabilities.configure).toEqual({
      mode: "in_app",
      label: "Open local CRM",
      href: "/organizer/events/demo/crm",
    });
  });
});

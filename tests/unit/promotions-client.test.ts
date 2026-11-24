/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "../helpers/component-render";
import type { PromotionsClientProps } from "@/app/(admin)/organizer/events/[slug]/promotions/promotions-client-types";

const mocks = vi.hoisted(() => ({
  deletePromotionAssetSet: vi.fn(),
  exportPromotionAssetSet: vi.fn(),
  generatePromotionAssets: vi.fn(),
  refresh: vi.fn(),
  runPromotionPlaybook: vi.fn(),
  setPromotionAdsChannelToggle: vi.fn(),
  syncPromoChannelSpend: vi.fn(),
  testGoogleAdsConnection: vi.fn(),
  testLinkedInAdsConnection: vi.fn(),
  testMetaAdsConnection: vi.fn(),
  toastError: vi.fn(),
  toastMessage: vi.fn(),
  toastSuccess: vi.fn(),
  updateGoogleAdsCampaignStatus: vi.fn(),
  updateLinkedInCampaignStatus: vi.fn(),
  updateMetaCampaignStatus: vi.fn(),
  createCampaignLandingPage: vi.fn(),
  updateCampaignLandingPage: vi.fn(),
  setCampaignLandingPageStatus: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
    message: (...args: unknown[]) => mocks.toastMessage(...args),
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
  },
}));

vi.mock("@/app/(admin)/organizer/events/[slug]/promotions/actions", () => ({
  deletePromotionAssetSet: (...args: unknown[]) =>
    mocks.deletePromotionAssetSet(...args),
  exportPromotionAssetSet: (...args: unknown[]) =>
    mocks.exportPromotionAssetSet(...args),
  generatePromotionAssets: (...args: unknown[]) =>
    mocks.generatePromotionAssets(...args),
  runPromotionPlaybook: (...args: unknown[]) =>
    mocks.runPromotionPlaybook(...args),
  setPromotionAdsChannelToggle: (...args: unknown[]) =>
    mocks.setPromotionAdsChannelToggle(...args),
  syncPromoChannelSpend: (...args: unknown[]) =>
    mocks.syncPromoChannelSpend(...args),
  testGoogleAdsConnection: (...args: unknown[]) =>
    mocks.testGoogleAdsConnection(...args),
  testLinkedInAdsConnection: (...args: unknown[]) =>
    mocks.testLinkedInAdsConnection(...args),
  testMetaAdsConnection: (...args: unknown[]) =>
    mocks.testMetaAdsConnection(...args),
  updateGoogleAdsCampaignStatus: (...args: unknown[]) =>
    mocks.updateGoogleAdsCampaignStatus(...args),
  updateLinkedInCampaignStatus: (...args: unknown[]) =>
    mocks.updateLinkedInCampaignStatus(...args),
  updateMetaCampaignStatus: (...args: unknown[]) =>
    mocks.updateMetaCampaignStatus(...args),
  createCampaignLandingPage: (...args: unknown[]) =>
    mocks.createCampaignLandingPage(...args),
  updateCampaignLandingPage: (...args: unknown[]) =>
    mocks.updateCampaignLandingPage(...args),
  setCampaignLandingPageStatus: (...args: unknown[]) =>
    mocks.setCampaignLandingPageStatus(...args),
}));

const { PromotionsClient } =
  await import("@/app/(admin)/organizer/events/[slug]/promotions/promotions-client");

function connection(channel: "meta" | "linkedin" | "google", label: string) {
  return {
    channel,
    configured: true,
    connected: true,
    status: "connected" as const,
    statusDetail: `${label} ready`,
    accountLabel: `${label} …1234`,
    missingEnv: [],
    enabled: true,
  };
}

function props(): PromotionsClientProps {
  return {
    event: {
      id: "evt_1",
      name: "Demo Conf",
      slug: "demo-conf",
      cfpOpen: true,
      ticketSaleOpen: false,
    },
    adsToggles: {
      metaAdsEnabled: true,
      linkedInAdsEnabled: true,
      googleAdsEnabled: true,
    },
    skills: [
      {
        id: "speaker-announcement",
        name: "Speaker announcement",
        description: "Introduce a newly confirmed speaker.",
        category: "announcement",
        defaults: {
          intent: "speaker_announcement",
          landingTarget: "event",
          channelHint: "linkedin",
          variantCount: 2,
          includeCreative: true,
        },
      },
    ],
    assetSets: [
      {
        id: "set_1",
        intent: "early_bird",
        landingTarget: "register",
        channelHint: "meta",
        copySource: "fallback",
        status: "READY",
        utmSource: "meta",
        utmMedium: "paid_social",
        utmCampaign: "early-bird",
        createdAt: "2026-08-29T10:00:00.000Z",
        targeting: {
          channelHint: "meta",
          audienceSummary: "AI leaders in North Carolina",
          interests: ["AI", "leadership"],
        },
        schedule: {
          startAt: "2026-09-01T12:00:00.000Z",
          endAt: "2026-09-05T12:00:00.000Z",
          timezone: "America/New_York",
          rationale: "Reach buyers before the deadline.",
        },
        variants: [
          {
            id: "variant_1",
            variantIndex: 0,
            headline: "Register early",
            body: "Reserve your place.",
            cta: "Register now",
            imageUrl: null,
            imageProvider: null,
            landingUrl:
              "https://example.test/register?utm_source=meta&utm_medium=paid_social&utm_campaign=early-bird",
            utmSource: "meta",
            utmMedium: "paid_social",
            utmCampaign: "early-bird",
            utmContent: null,
          },
        ],
      },
    ],
    linkedInState: connection("linkedin", "LinkedIn"),
    linkedInCampaigns: [
      {
        id: "li_1",
        assetSetId: "set_1",
        linkedInCampaignId: "external_li_1",
        name: "LinkedIn campaign",
        status: "PAUSED",
        landingUrl: "https://example.test/linkedin?utm_campaign=one",
        dailyBudgetAmount: "25.00",
        createdAt: "2026-08-29T10:00:00.000Z",
        lastError: null,
      },
    ],
    metaState: connection("meta", "Meta"),
    metaCampaigns: [
      {
        id: "meta_1",
        assetSetId: "set_1",
        metaCampaignId: "external_meta_1",
        name: "Meta campaign",
        status: "PAUSED",
        landingUrl: "https://example.test/meta?utm_campaign=one",
        dailyBudgetAmount: "25.00",
        createdAt: "2026-08-29T10:00:00.000Z",
        lastError: null,
      },
    ],
    googleAdsState: connection("google", "Google"),
    googleAdsCampaigns: [
      {
        id: "google_1",
        assetSetId: "set_1",
        googleCampaignId: "external_google_1",
        name: "Google campaign",
        status: "PAUSED",
        landingUrl: "https://example.test/google?utm_campaign=one",
        dailyBudgetAmount: "25.00",
        createdAt: "2026-08-29T10:00:00.000Z",
        lastError: null,
        adGroupCount: 2,
        adCount: 4,
      },
    ],
    attribution: {
      byChannel: [],
      rows: [],
      campaignPages: [],
      notes: [],
      totals: {
        spendCents: 1000,
        registrations: 2,
        revenueCents: 5000,
        costPerRegistrationCents: 500,
        spendLabel: "$10.00",
        cprLabel: "$5.00",
        registrationsLabel: "2",
      },
    },
    campaignPages: [],
  };
}

function renderClient(overrides: Partial<PromotionsClientProps> = {}) {
  return render(createElement(PromotionsClient, { ...props(), ...overrides }));
}

function sectionForHeading(name: string | RegExp): HTMLElement {
  const heading = screen.getByRole("heading", { name });
  const section = heading.closest("section");
  if (!section) throw new Error(`No section for ${String(name)}`);
  return section;
}

describe("PromotionsClient orchestration boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deletePromotionAssetSet.mockResolvedValue({ success: true });
    mocks.exportPromotionAssetSet.mockResolvedValue({
      success: true,
      json: '{"ok":true}\n',
      filename: "promotion.json",
    });
    mocks.setPromotionAdsChannelToggle.mockResolvedValue({
      success: true,
      toggles: {
        metaAdsEnabled: false,
        linkedInAdsEnabled: true,
        googleAdsEnabled: true,
      },
    });
    mocks.syncPromoChannelSpend.mockResolvedValue({
      success: true,
      written: 0,
      degraded: [],
      byChannel: [],
      notes: ["Provider unavailable."],
    });
    mocks.testGoogleAdsConnection.mockResolvedValue({ success: true });
    mocks.testLinkedInAdsConnection.mockResolvedValue({ success: true });
    mocks.testMetaAdsConnection.mockResolvedValue({ success: true });
    mocks.updateGoogleAdsCampaignStatus.mockResolvedValue({
      success: true,
      status: "ACTIVE",
    });
    mocks.updateLinkedInCampaignStatus.mockResolvedValue({
      success: true,
      status: "ACTIVE",
    });
    mocks.updateMetaCampaignStatus.mockResolvedValue({
      success: true,
      status: "ACTIVE",
    });
  });

  it("preserves section composition, capability copy, defaults, and serialized rows", () => {
    renderClient();

    expect(
      screen.getByRole("heading", { name: "Ad assets for Demo Conf" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", {
        name: "Paid promo ROI (cost per registration)",
      }),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Meta Ads/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /LinkedIn Ads/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /Google Ads/ })).toBeTruthy();
    expect(screen.getByText(/does not do:/).parentElement?.textContent).toMatch(
      /not push, create, publish, or spend campaigns/,
    );
    expect(
      (screen.getByLabelText("Landing page") as HTMLSelectElement).value,
    ).toBe("cfp");
    expect(screen.getByText("Register early")).toBeTruthy();
    expect(screen.getByText("AI leaders in North Carolina")).toBeTruthy();
    expect(screen.getByText("$10.00")).toBeTruthy();
    expect(screen.getByText(/2 ad group\(s\).*4 ad\(s\)/)).toBeTruthy();
    expect(
      document.querySelector(
        'form[action="/api/integrations/meta/disconnect?eventSlug=demo-conf"]',
      ),
    ).toBeTruthy();
  });

  it("submits the exact trimmed generation payload and prepends the returned asset", async () => {
    mocks.generatePromotionAssets.mockResolvedValue({
      success: true,
      assetSetId: "set_new",
      copySource: "llm",
      package: {
        intent: "speaker_announcement",
        landingTarget: "event",
        channelHint: "generic",
        generatedAt: "2026-08-29T12:00:00.000Z",
        variants: [
          {
            index: 2,
            copy: {
              headline: "Meet our speaker",
              body: "New session announced.",
              cta: "View session",
            },
            creative: { imageUrl: null, provider: "placeholder" },
            landingUrl: "https://example.test/event?utm_campaign=speaker",
            utm: {
              source: "generic",
              medium: "paid",
              campaign: "speaker",
            },
          },
        ],
      },
    });
    renderClient();

    fireEvent.change(screen.getByLabelText("Campaign intent"), {
      target: { value: "speaker_announcement" },
    });
    fireEvent.change(screen.getByLabelText("Landing page"), {
      target: { value: "event" },
    });
    fireEvent.change(
      screen.getByLabelText("Channel packaging hint (does not publish)"),
      { target: { value: "generic" } },
    );
    fireEvent.change(screen.getByLabelText("Variants"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Optional brief"), {
      target: { value: "  Emphasize the new speaker.  " },
    });
    fireEvent.click(screen.getByLabelText(/Generate matching creative images/));
    fireEvent.click(screen.getByRole("button", { name: "Generate ad assets" }));

    await waitFor(() => {
      expect(mocks.generatePromotionAssets).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
        intent: "speaker_announcement",
        landingTarget: "event",
        channelHint: "generic",
        count: 5,
        brief: "Emphasize the new speaker.",
        includeCreative: false,
      });
    });
    expect(await screen.findByText("Meet our speaker")).toBeTruthy();
    expect(screen.getByText("Saved sets (2)")).toBeTruthy();
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "Ad assets generated (AI copy + creative).",
    );
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("leaves state and refresh untouched when generation fails", async () => {
    mocks.generatePromotionAssets.mockResolvedValue({
      success: false,
      error: "Generation unavailable.",
    });
    renderClient();

    fireEvent.click(screen.getByRole("button", { name: "Generate ad assets" }));

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith("Generation unavailable.");
    });
    expect(screen.getByText("Saved sets (1)")).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("runs a playbook with its optional channel and renders skill metadata", async () => {
    mocks.runPromotionPlaybook.mockResolvedValue({
      success: true,
      assetSetId: "set_skill",
      copySource: "provided",
      package: {
        intent: "speaker_announcement",
        landingTarget: "event",
        channelHint: "linkedin",
        generatedAt: "2026-08-29T13:00:00.000Z",
        variants: [
          {
            index: 0,
            copy: { headline: "Speaker ready", body: "Join us.", cta: "Learn" },
            creative: null,
            landingUrl: "https://example.test/event?utm_campaign=skill",
            utm: {
              source: "linkedin",
              medium: "paid_social",
              campaign: "skill",
              content: "v1",
            },
          },
        ],
      },
      skillPack: {
        skillId: "speaker-announcement",
        skillName: "Speaker announcement",
        targeting: {
          channelHint: "linkedin",
          audienceSummary: "Engineering leaders",
          interests: ["engineering"],
        },
        schedule: null,
      },
    });
    renderClient();

    fireEvent.change(
      screen.getByLabelText(
        "Channel packaging hint (optional — does not publish)",
      ),
      { target: { value: "linkedin" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Run playbook" }));

    await waitFor(() => {
      expect(mocks.runPromotionPlaybook).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
        skillId: "speaker-announcement",
        channelHint: "linkedin",
        includeCreative: true,
      });
    });
    expect(await screen.findByText("Engineering leaders")).toBeTruthy();
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "Playbook “Speaker announcement” ready — pack includes targeting + schedule.",
    );
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("preserves exact toggle and paid-campaign status orchestration", async () => {
    renderClient();

    fireEvent.click(
      screen.getByRole("switch", {
        name: "Use Meta Ads account for this site",
      }),
    );
    await waitFor(() => {
      expect(mocks.setPromotionAdsChannelToggle).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
        channel: "meta",
        enabled: false,
      });
    });
    expect(
      (
        screen.getByRole("switch", {
          name: "Use Meta Ads account for this site",
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Meta Ads turned off.");

    const linkedIn = sectionForHeading(/LinkedIn Ads/);
    const activateLinkedIn = within(linkedIn).getByRole("button", {
      name: "Active",
    }) as HTMLButtonElement;
    await waitFor(() => {
      expect(activateLinkedIn.disabled).toBe(false);
    });

    // #1684: activating spend prompts a per-launch confirmation naming the
    // budget. Declining aborts before the action fires.
    const spendConfirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(activateLinkedIn);
    expect(spendConfirm).toHaveBeenCalledWith(
      expect.stringContaining("$25.00/day"),
    );
    expect(mocks.updateLinkedInCampaignStatus).not.toHaveBeenCalled();

    // Accepting sends the confirmed budget the operator saw.
    spendConfirm.mockReturnValue(true);
    fireEvent.click(activateLinkedIn);
    await waitFor(() => {
      expect(mocks.updateLinkedInCampaignStatus).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
        campaignId: "li_1",
        status: "ACTIVE",
        confirmedBudget: "25.00",
      });
    });
    spendConfirm.mockRestore();
    expect(within(linkedIn).getByText("ACTIVE")).toBeTruthy();
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Campaign set to ACTIVE");
    expect(mocks.refresh).toHaveBeenCalledTimes(2);
  });

  it("refreshes spend without eagerly replacing the current attribution prop", async () => {
    renderClient();

    fireEvent.click(screen.getByRole("button", { name: "Refresh spend" }));

    await waitFor(() => {
      expect(mocks.syncPromoChannelSpend).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
      });
    });
    expect(mocks.toastMessage).toHaveBeenCalledWith("Provider unavailable.");
    expect(screen.getByText("$10.00")).toBeTruthy();
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("preserves export, clipboard, and confirmation-gated delete effects", async () => {
    const createObjectUrl = vi.fn(() => "blob:promotion");
    const revokeObjectUrl = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectUrl,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectUrl,
    });
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: clipboardWrite },
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderClient();

    fireEvent.click(screen.getByRole("button", { name: "Export JSON" }));
    await waitFor(() => {
      expect(mocks.exportPromotionAssetSet).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
        assetSetId: "set_1",
      });
    });
    expect(createObjectUrl).toHaveBeenCalledWith(expect.any(Blob));
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:promotion");

    fireEvent.click(screen.getByRole("button", { name: "Copy URL" }));
    await waitFor(() => {
      expect(clipboardWrite).toHaveBeenCalledWith(
        expect.stringContaining("utm_campaign=early-bird"),
      );
    });

    const deleteButton = screen.getByRole("button", {
      name: "Delete",
    }) as HTMLButtonElement;
    await waitFor(() => {
      expect(deleteButton.disabled).toBe(false);
    });
    fireEvent.click(deleteButton);
    expect(mocks.deletePromotionAssetSet).not.toHaveBeenCalled();
    confirmSpy.mockReturnValue(true);
    fireEvent.click(deleteButton);
    await waitFor(() => {
      expect(mocks.deletePromotionAssetSet).toHaveBeenCalledWith({
        eventId: "evt_1",
        slug: "demo-conf",
        assetSetId: "set_1",
      });
    });
    expect(await screen.findByText("Saved sets (0)")).toBeTruthy();
    expect(
      screen.getByText(/Run a playbook or generate assets to preview/),
    ).toBeTruthy();
  });

  it("resynchronizes server-owned props but preserves local asset and form state", async () => {
    const initial = props();
    const view = render(createElement(PromotionsClient, initial));
    fireEvent.change(screen.getByLabelText("Optional brief"), {
      target: { value: "Keep this local" },
    });

    const next = props();
    next.event = { ...next.event, cfpOpen: false, ticketSaleOpen: true };
    next.adsToggles = { ...next.adsToggles, googleAdsEnabled: false };
    next.attribution = {
      ...next.attribution,
      totals: {
        ...next.attribution.totals,
        spendLabel: "$99.00",
      },
    };
    next.assetSets = [];
    view.rerender(createElement(PromotionsClient, next));

    await waitFor(() => {
      expect(
        (
          screen.getByRole("switch", {
            name: "Use Google Ads account for this site",
          }) as HTMLInputElement
        ).checked,
      ).toBe(false);
    });
    expect(screen.getByText("$99.00")).toBeTruthy();
    expect(screen.getByText("Saved sets (1)")).toBeTruthy();
    expect(
      (screen.getByLabelText("Optional brief") as HTMLTextAreaElement).value,
    ).toBe("Keep this local");
    expect(
      (screen.getByLabelText("Landing page") as HTMLSelectElement).value,
    ).toBe("cfp");
  });

  it("renders and re-renders when the optional campaign lists are omitted", () => {
    const base = props();
    delete base.linkedInCampaigns;
    delete base.metaCampaigns;
    delete base.googleAdsCampaigns;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { rerender } = render(createElement(PromotionsClient, base));
      // A default rebuilt per render only bites on the next render.
      rerender(createElement(PromotionsClient, { ...base }));
      expect(
        screen.getByRole("heading", { name: "Ad assets for Demo Conf" }),
      ).toBeTruthy();
      expect(screen.getByRole("heading", { name: /LinkedIn Ads/ })).toBeTruthy();
    } finally {
      errors.mockRestore();
    }
  });

  it("preserves exact OAuth flash-message branches", async () => {
    renderClient({
      linkedInFlash: "connected_no_account",
      metaFlash: "connected_no_page",
      googleAdsFlash: "error",
      googleAdsMessage: "Consent expired",
    });

    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "LinkedIn connected. Set LINKEDIN_AD_ACCOUNT_ID or ensure one ad account is visible.",
      );
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Meta connected. Set META_ADS_PAGE_ID for link-ad creatives.",
      );
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Google Ads error: Consent expired",
      );
    });
  });
});

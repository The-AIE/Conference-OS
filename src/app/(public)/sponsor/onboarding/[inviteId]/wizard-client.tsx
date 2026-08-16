"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { HostedImageField } from "@/components/hosted-image-field";
import OrgPartnerContactsPanel from "@/components/organizer/org-partner-contacts-panel";
import {
  isWizardStep,
  type PartnerOnboardingStep,
} from "@/lib/partner-onboarding-core";
import type { OrgPartnerContactView } from "@/lib/org-partner-contacts-core";
import {
  addOnboardingContactAction,
  advanceOnboardingStepAction,
  completeOnboardingAction,
  deleteOnboardingContactAction,
  saveOnboardingLogoAction,
  saveOnboardingProfileAction,
  updateOnboardingContactAction,
} from "../wizard-actions";

const STEPS: { id: PartnerOnboardingStep; label: string }[] = [
  { id: "profile", label: "Company" },
  { id: "contacts", label: "Contacts" },
  { id: "logo", label: "Logo" },
  { id: "review", label: "Review" },
];

type Props = {
  inviteId: string;
  companyName: string;
  website: string;
  description: string;
  logoUrl: string;
  eventName: string | null;
  eventId: string | null;
  tierName: string | null;
  step: string;
  contacts: OrgPartnerContactView[];
  completed: boolean;
};

export default function PartnerOnboardingWizard({
  inviteId,
  companyName,
  website,
  description,
  logoUrl,
  eventName,
  eventId,
  tierName,
  step,
  contacts,
  completed,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState({
    companyName,
    website,
    description,
  });
  const [logo, setLogo] = useState(logoUrl);
  const current: PartnerOnboardingStep = isWizardStep(step) ? step : "profile";

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || "Something went wrong");
        return;
      }
      router.refresh();
    });
  };

  if (completed) {
    return (
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-16">
        <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
          Partner onboarding
        </p>
        <h1 className="mt-2 text-3xl font-bold text-gray-900">You&apos;re set</h1>
        <p className="mt-3 text-sm text-gray-600">
          {companyName}
          {eventName ? ` · ${eventName}` : ""} is ready. You can update details
          anytime from the sponsor portal.
        </p>
        <Link
          href="/sponsor"
          className="mt-6 inline-flex rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white"
        >
          Open sponsor portal
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-12">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        Partner onboarding
      </p>
      <h1 className="mt-2 text-3xl font-bold text-gray-900">{companyName}</h1>
      {eventName && (
        <p className="mt-1 text-sm text-gray-600">
          {eventName}
          {tierName ? ` · ${tierName}` : ""}
        </p>
      )}

      <ol className="mt-6 flex flex-wrap gap-2" aria-label="Onboarding steps">
        {STEPS.map((s, i) => {
          const active = s.id === current;
          return (
            <li
              key={s.id}
              className={`rounded-full px-3 py-1 text-xs font-medium ${
                active
                  ? "bg-[#0055FF] text-white"
                  : "bg-gray-100 text-gray-600"
              }`}
            >
              {i + 1}. {s.label}
            </li>
          );
        })}
      </ol>

      {error && (
        <p className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
          {error}
        </p>
      )}

      {current === "profile" && (
        <form
          className="mt-8 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveOnboardingProfileAction(inviteId, profile));
          }}
        >
          <label className="block text-sm font-medium text-gray-800">
            Company name
            <input
              required
              value={profile.companyName}
              onChange={(e) =>
                setProfile((p) => ({ ...p, companyName: e.target.value }))
              }
              className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="block text-sm font-medium text-gray-800">
            Website
            <input
              type="url"
              value={profile.website}
              onChange={(e) =>
                setProfile((p) => ({ ...p, website: e.target.value }))
              }
              className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
              placeholder="https://"
            />
          </label>
          <label className="block text-sm font-medium text-gray-800">
            Description
            <textarea
              value={profile.description}
              onChange={(e) =>
                setProfile((p) => ({ ...p, description: e.target.value }))
              }
              rows={4}
              className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
            />
          </label>
          <button
            type="submit"
            disabled={isPending}
            className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            Save and continue
          </button>
        </form>
      )}

      {current === "contacts" && (
        <div className="mt-8 space-y-4">
          <p className="text-sm text-gray-600">
            Add billing, marketing, and on-site contacts. At least one primary
            contact stays on file.
          </p>
          <div className="rounded-xl bg-gray-900 p-4">
            <OrgPartnerContactsPanel
              contacts={contacts}
              disabled={isPending}
              onAdd={(input) => addOnboardingContactAction(inviteId, input)}
              onUpdate={(id, input) =>
                updateOnboardingContactAction(inviteId, id, input)
              }
              onDelete={(id) => deleteOnboardingContactAction(inviteId, id)}
            />
          </div>
          <button
            type="button"
            disabled={isPending || contacts.length === 0}
            onClick={() =>
              run(() => advanceOnboardingStepAction(inviteId, "contacts"))
            }
            className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            Continue to logo
          </button>
        </div>
      )}

      {current === "logo" && (
        <div className="mt-8 space-y-4">
          <p className="text-sm text-gray-600">
            Upload a logo file or paste an HTTPS image URL.
          </p>
          <div className="rounded-xl bg-gray-900 p-4">
            {eventId ? (
              <HostedImageField
                eventId={eventId}
                kind="logo"
                value={logo}
                onChange={setLogo}
                label="Company logo"
                inputClassName="min-w-0 flex-1 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
              />
            ) : (
              <label className="block text-sm text-gray-300">
                Logo URL
                <input
                  value={logo}
                  onChange={(e) => setLogo(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
                />
              </label>
            )}
          </div>
          <button
            type="button"
            disabled={isPending}
            onClick={() => run(() => saveOnboardingLogoAction(inviteId, logo))}
            className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            Save logo and review
          </button>
        </div>
      )}

      {current === "review" && (
        <div className="mt-8 space-y-4">
          <dl className="space-y-2 rounded-xl border border-gray-200 p-4 text-sm">
            <div>
              <dt className="text-gray-500">Company</dt>
              <dd className="font-medium text-gray-900">{companyName}</dd>
            </div>
            {website && (
              <div>
                <dt className="text-gray-500">Website</dt>
                <dd className="text-gray-900">{website}</dd>
              </div>
            )}
            <div>
              <dt className="text-gray-500">Contacts</dt>
              <dd className="text-gray-900">
                {contacts.length === 0
                  ? "None yet"
                  : contacts.map((c) => `${c.name} (${c.email})`).join(", ")}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Logo</dt>
              <dd className="text-gray-900">{logoUrl ? "On file" : "Not uploaded"}</dd>
            </div>
          </dl>
          <button
            type="button"
            disabled={isPending}
            onClick={() => run(() => completeOnboardingAction(inviteId))}
            className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            Finish onboarding
          </button>
        </div>
      )}
    </main>
  );
}

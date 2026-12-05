"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useEffect, useState, useTransition } from "react";
import { useResettableState } from "@/lib/hooks/use-synced-state";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  EULA_TEXT,
  EULA_TITLE,
  EULA_VERSION,
  EULA_EFFECTIVE_DATE,
} from "@/lib/legal/eula";
import {
  claimAdminRole,
  createFirstRunEvent,
  getFirstRunStatus,
  getSetupHardeningReport,
  hasAcceptedCurrentEula,
  saveFirstRunFeatureFlags,
  saveFirstRunOrgIdentity,
} from "./actions";
import type { HardeningReport } from "@/lib/hardening";
import type { FirstRunStep } from "@/lib/setup/first-run";
import {
  STARTER_FEATURE_FLAGS,
  shouldRedirectAwayFromWizard,
} from "@/lib/setup/first-run";
import { THEME_PRESETS, type ThemePresetId } from "@/lib/theme";
import type { FeatureFlag } from "@/lib/event-features";

/**
 * Local wizard phase. `checking` / `sign-in` / `done` bracket the three
 * server-derivable steps (`admin`, `org`, `event`) plus two purely local,
 * forward-only steps (`services`, `flags`) that only ever run once, right
 * after `event` succeeds in the SAME session — see first-run.ts's
 * `FirstRunStep` doc for why those two have no independent resume signal.
 */
type WizardPhase =
  | "checking"
  | "sign-in"
  | "load-error"
  | FirstRunStep
  | "services"
  | "flags"
  | "done";

const VISIBLE_PHASES: WizardPhase[] = ["admin", "org", "event", "services", "flags"];

function StepProgress({ phase }: { phase: WizardPhase }) {
  const index = VISIBLE_PHASES.indexOf(phase);
  if (index === -1) return null;
  return (
    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
      Step {index + 1} of {VISIBLE_PHASES.length}
    </p>
  );
}

export default function SetupClient() {
  const { isLoaded, isSignedIn, user } = useUser();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  // Sign-in state drives the first phase: signed out shows the sign-in step,
  // signed in starts by checking the server. Both reset when it changes; the
  // wizard drives its own phase transitions from there.
  const authState = !isLoaded ? "loading" : isSignedIn ? "signed-in" : "signed-out";
  const [phase, setPhase] = useResettableState<WizardPhase>(
    () => (authState === "signed-out" ? "sign-in" : "checking"),
    [authState]
  );
  const [error, setError] = useResettableState<string | null>(() => null, [authState]);

  // Step 2: org identity
  const [orgName, setOrgName] = useState("");
  const [orgTagline, setOrgTagline] = useState("");
  const [orgLogoUrl, setOrgLogoUrl] = useState("");

  // Track EULA acceptance and hardening results for the first admin-claim step.
  const [eulaAccepted, setEulaAccepted] = useState(false);
  const [alreadyAcceptedEula, setAlreadyAcceptedEula] = useState(false);
  const [hardening, setHardening] = useState<HardeningReport | null>(null);

  // Step 3: first event quick-create
  const [eventName, setEventName] = useState("");
  const [eventStartDate, setEventStartDate] = useState("");
  const [themePresetId, setThemePresetId] = useState<ThemePresetId>("launchpad");
  const [createdEvent, setCreatedEvent] = useState<{ id: string; slug: string } | null>(
    null
  );

  // Step 5: starter feature flags
  const [flagValues, setFlagValues] = useState<Partial<Record<FeatureFlag, boolean>>>({});

  function loadInitialStatus() {
    setPhase("checking");
    setError(null);
    fetchInitialStatus();
  }

  // Sets state only once the reads settle, so the effect below can call it.
  function fetchInitialStatus() {
    Promise.all([
      getFirstRunStatus(),
      hasAcceptedCurrentEula(),
      getSetupHardeningReport().catch(() => null),
    ])
      .then(([status, eulaDone, hardeningReport]) => {
        if (shouldRedirectAwayFromWizard(status.step)) {
          router.replace("/organizer/events");
          return;
        }
        if (status.organization) {
          setOrgName(status.organization.name);
          setOrgTagline(status.organization.tagline ?? "");
          setOrgLogoUrl(status.organization.logoUrl ?? "");
        }
        setAlreadyAcceptedEula(eulaDone);
        if (eulaDone) setEulaAccepted(true);
        setHardening(hardeningReport);
        setPhase(status.step);
      })
      .catch(() => {
        // A dedicated phase, not a repurposed "sign-in" — that view has no
        // way to show `error` and its only action (a sign-in link) is
        // irrelevant to an already-signed-in user hitting a transient
        // failure. This phase renders the error with a real retry action.
        setError("Could not load setup status.");
        setPhase("load-error");
      });
  }

  useEffect(() => {
    if (authState !== "signed-in") return;
    fetchInitialStatus();
    // Re-run only when sign-in state changes; the wizard drives its own
    // phase transitions from here on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  /**
   * Re-derive the next phase from a FRESH server read rather than blindly
   * advancing to the "next" step in the issue's own listed order. A wizard
   * step earlier than `event` can complete on an install that already has
   * an admin and/or an event from outside this session (e.g. only org
   * identity was ever missing) — advancing unconditionally would either
   * dead-end on a redundant admin-claim screen or offer to create a
   * duplicate event. Falls back to a hard redirect (matching the
   * already-complete case in the bootstrap effect above) once the server
   * reports nothing is left to do.
   */
  async function advanceFromServer() {
    try {
      const status = await getFirstRunStatus();
      if (shouldRedirectAwayFromWizard(status.step)) {
        router.replace("/organizer/events");
        return;
      }
      setPhase(status.step);
    } catch {
      setError(
        "Saved, but could not confirm what's next. Refresh the page to continue."
      );
    }
  }

  if (phase === "checking") {
    return (
      <CenteredCard>
        <CardContent className="flex items-center justify-center py-12">
          <div className="flex flex-col items-center gap-3">
            <Spinner />
            <p className="text-sm text-muted-foreground">
              Checking setup status...
            </p>
          </div>
        </CardContent>
      </CenteredCard>
    );
  }

  if (phase === "sign-in") {
    return (
      <CenteredCard>
        <CardHeader>
          <CardTitle>Sign In Required</CardTitle>
          <CardDescription>
            You need to sign in before you can set up this install.
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button onClick={() => router.push("/sign-in")} className="w-full">
            Go to Sign In
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  if (phase === "load-error") {
    return (
      <CenteredCard>
        <CardHeader>
          <CardTitle>Something went wrong</CardTitle>
          <CardDescription>
            {error ?? "Could not load setup status."}
          </CardDescription>
        </CardHeader>
        <CardFooter>
          <Button onClick={loadInitialStatus} className="w-full">
            Try again
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  if (phase === "done") {
    return (
      <CenteredCard>
        <CardHeader>
          <CardTitle>Setup Complete</CardTitle>
          <CardDescription>
            Your event is ready. Redirecting to the admin dashboard...
          </CardDescription>
        </CardHeader>
        <CardContent className="flex items-center justify-center py-4">
          <Spinner />
        </CardContent>
      </CenteredCard>
    );
  }

  if (phase === "org") {
    return (
      <CenteredCard wide>
        <CardHeader>
          <StepProgress phase={phase} />
          <CardTitle>Name your site</CardTitle>
          <CardDescription>
            Now the basics: what should we call this site?
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="org-name">Site name</Label>
            <Input
              id="org-name"
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="Space Jam"
              disabled={isPending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="org-tagline">Tagline (optional)</Label>
            <Input
              id="org-tagline"
              value={orgTagline}
              onChange={(e) => setOrgTagline(e.target.value)}
              placeholder="The conference for..."
              disabled={isPending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="org-logo">Logo URL (optional)</Label>
            <Input
              id="org-logo"
              value={orgLogoUrl}
              onChange={(e) => setOrgLogoUrl(e.target.value)}
              placeholder="https://... or /brand/logo.svg"
              disabled={isPending}
            />
            <p className="text-xs text-muted-foreground">
              You can change this anytime later in Site Admin.
            </p>
          </div>
          {error && <ErrorBanner message={error} />}
        </CardContent>
        <CardFooter>
          <Button
            className="w-full"
            disabled={isPending}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                try {
                  const result = await saveFirstRunOrgIdentity({
                    name: orgName,
                    tagline: orgTagline,
                    logoUrl: orgLogoUrl,
                  });
                  if (result.ok) {
                    await advanceFromServer();
                  } else {
                    setError(
                      result.message ??
                        result.errors?.name ??
                        result.errors?.logoUrl ??
                        "Could not save. Check the fields above."
                    );
                  }
                } catch {
                  setError("Something went wrong saving this. Try again.");
                }
              });
            }}
          >
            {isPending ? "Saving..." : "Continue"}
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  if (phase === "admin") {
    const canSubmit = alreadyAcceptedEula || eulaAccepted;
    return (
      <CenteredCard wide>
        <CardHeader>
          <StepProgress phase={phase} />
          <CardTitle>Welcome to Conference OS</CardTitle>
          <CardDescription>
            No admin account exists yet. As the first user, you can claim the
            admin role — the rest of setup is admin-only. Review and accept the
            license and operator terms to continue.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border bg-muted/50 p-4">
            <p className="text-sm font-medium">Signed in as</p>
            <p className="text-sm text-muted-foreground">
              {user?.primaryEmailAddress?.emailAddress ??
                user?.firstName ??
                "Unknown"}
            </p>
          </div>

          {hardening ? (
            <div className="space-y-2 rounded-lg border p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold">Install readiness</h2>
                <p className="text-xs text-muted-foreground">
                  {hardening.summary.pass} pass · {hardening.summary.warn} warn ·{" "}
                  {hardening.summary.fail} fail · {hardening.summary.skipped}{" "}
                  skipped
                </p>
              </div>
              <ul className="max-h-40 space-y-1.5 overflow-y-auto text-xs">
                {hardening.checks.map((check) => (
                  <li
                    key={check.id}
                    className="flex flex-wrap items-baseline gap-2 border-b border-border/40 pb-1 last:border-0"
                  >
                    <span className="font-medium uppercase tracking-wide">
                      {check.status}
                    </span>
                    <span className="text-muted-foreground">{check.id}</span>
                    <span className="min-w-0 flex-1">{check.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold">{EULA_TITLE}</h2>
              <p className="text-xs text-muted-foreground">
                Version {EULA_VERSION} · effective {EULA_EFFECTIVE_DATE}
              </p>
            </div>
            <div
              role="region"
              aria-label="License and operator terms"
              tabIndex={0}
              className="h-64 overflow-y-auto rounded-lg border bg-background p-4 text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {EULA_TEXT}
            </div>
          </div>

          <div className="flex items-start gap-3 rounded-lg border p-3">
            <input
              id="eula-accept"
              type="checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
              checked={eulaAccepted}
              disabled={alreadyAcceptedEula || isPending}
              onChange={(e) => setEulaAccepted(e.target.checked)}
              aria-describedby={
                alreadyAcceptedEula ? "eula-already-accepted" : undefined
              }
            />
            <div className="space-y-1">
              <Label htmlFor="eula-accept" className="cursor-pointer font-normal">
                I have read and accept the license and operator terms (version {EULA_VERSION})
              </Label>
              {alreadyAcceptedEula && (
                <p id="eula-already-accepted" className="text-xs text-muted-foreground">
                  This version was already accepted for this instance.
                </p>
              )}
            </div>
          </div>

          {error && <ErrorBanner message={error} />}
        </CardContent>
        <CardFooter>
          <Button
            className="w-full"
            disabled={isPending || !canSubmit}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                try {
                  const result = await claimAdminRole({ eulaAccepted: true });
                  if (result.success) {
                    await advanceFromServer();
                  } else {
                    setError(result.error);
                  }
                } catch {
                  setError("Something went wrong claiming admin. Try again.");
                }
              });
            }}
          >
            {isPending ? "Setting up..." : "Claim Admin Role"}
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  if (phase === "event") {
    return (
      <CenteredCard wide>
        <CardHeader>
          <StepProgress phase={phase} />
          <CardTitle>Create your first event</CardTitle>
          <CardDescription>
            Just enough to get started — you can fill in everything else from
            the event&rsquo;s own settings afterward.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="event-name">Event name</Label>
            <Input
              id="event-name"
              value={eventName}
              onChange={(e) => setEventName(e.target.value)}
              placeholder="Space Jam 2027"
              disabled={isPending}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="event-start">Start date</Label>
            <Input
              id="event-start"
              type="date"
              value={eventStartDate}
              onChange={(e) => setEventStartDate(e.target.value)}
              disabled={isPending}
            />
            <p className="text-xs text-muted-foreground">
              Defaults to a one-day event; adjust the end date later in event
              settings.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Theme</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {THEME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isPending}
                  onClick={() => setThemePresetId(preset.id)}
                  aria-pressed={themePresetId === preset.id}
                  className={`rounded-lg border p-3 text-left text-xs transition-colors ${
                    themePresetId === preset.id
                      ? "border-primary ring-2 ring-primary"
                      : "border-input hover:border-primary/50"
                  }`}
                >
                  <span
                    className="mb-2 block h-6 w-full rounded"
                    style={{
                      background: `linear-gradient(90deg, ${preset.themePrimaryColor}, ${preset.themeAccentColor})`,
                    }}
                  />
                  <span className="font-medium">{preset.label}</span>
                </button>
              ))}
            </div>
          </div>
          {error && <ErrorBanner message={error} />}
        </CardContent>
        <CardFooter>
          <Button
            className="w-full"
            disabled={isPending || !eventName.trim() || !eventStartDate}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                try {
                  const result = await createFirstRunEvent({
                    name: eventName,
                    startDate: eventStartDate,
                    themePresetId,
                  });
                  if (result.success) {
                    setCreatedEvent({ id: result.eventId, slug: result.slug });
                    setPhase("services");
                  } else {
                    setError(result.error);
                  }
                } catch {
                  setError("Something went wrong creating the event. Try again.");
                }
              });
            }}
          >
            {isPending ? "Creating..." : "Create event"}
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  if (phase === "services") {
    return (
      <CenteredCard wide>
        <CardHeader>
          <StepProgress phase={phase} />
          <CardTitle>Service check</CardTitle>
          <CardDescription>
            A quick look at which optional services are configured for this
            install. Nothing here blocks you from continuing.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {hardening ? (
            <div className="space-y-2 rounded-lg border p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold">Install readiness</h2>
                <p className="text-xs text-muted-foreground">
                  {hardening.summary.pass} pass · {hardening.summary.warn} warn ·{" "}
                  {hardening.summary.fail} fail · {hardening.summary.skipped}{" "}
                  skipped
                </p>
              </div>
              <ul className="max-h-64 space-y-1.5 overflow-y-auto text-xs">
                {hardening.checks.map((check) => (
                  <li
                    key={check.id}
                    className="flex flex-wrap items-baseline gap-2 border-b border-border/40 pb-1 last:border-0"
                  >
                    <span className="font-medium uppercase tracking-wide">
                      {check.status}
                    </span>
                    <span className="text-muted-foreground">{check.id}</span>
                    <span className="min-w-0 flex-1">{check.message}</span>
                  </li>
                ))}
              </ul>
              {hardening.hasFailures ? (
                <p className="text-xs text-destructive">
                  Fail findings block production deploys. Follow remediation
                  in{" "}
                  <code className="rounded bg-muted px-1 py-0.5">
                    docs/runbooks/production-setup.md
                  </code>{" "}
                  or Site Admin → Site hardening after setup.
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Readiness report unavailable right now — you can re-run it
              anytime from Site Admin → Site hardening.
            </p>
          )}
        </CardContent>
        <CardFooter>
          <Button className="w-full" onClick={() => setPhase("flags")}>
            Continue
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  if (phase === "flags") {
    return (
      <CenteredCard wide>
        <CardHeader>
          <StepProgress phase={phase} />
          <CardTitle>Starting features</CardTitle>
          <CardDescription>
            Turn on any of these now, or skip — leaving them all off is the
            default anyway, so nothing is lost if you&rsquo;re not sure yet.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {STARTER_FEATURE_FLAGS.map(({ flag, label, description }) => (
            <div key={flag} className="flex items-start gap-3 rounded-lg border p-3">
              <input
                id={`flag-${flag}`}
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
                checked={Boolean(flagValues[flag])}
                disabled={isPending}
                onChange={(e) =>
                  setFlagValues((prev) => ({ ...prev, [flag]: e.target.checked }))
                }
              />
              <div className="space-y-0.5">
                <Label htmlFor={`flag-${flag}`} className="cursor-pointer font-normal">
                  {label}
                </Label>
                <p className="text-xs text-muted-foreground">{description}</p>
              </div>
            </div>
          ))}
          {error && <ErrorBanner message={error} />}
        </CardContent>
        <CardFooter className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={isPending}
            onClick={() => {
              setPhase("done");
              router.push("/organizer/events");
            }}
          >
            Skip
          </Button>
          <Button
            className="flex-1"
            disabled={isPending}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                if (!createdEvent) {
                  setPhase("done");
                  router.push("/organizer/events");
                  return;
                }
                try {
                  const result = await saveFirstRunFeatureFlags(
                    createdEvent.id,
                    flagValues
                  );
                  if (result.success) {
                    setPhase("done");
                    router.push(`/organizer/events/${createdEvent.slug}`);
                  } else {
                    setError(result.error);
                  }
                } catch {
                  setError("Something went wrong saving these. Try again, or Skip.");
                }
              });
            }}
          >
            {isPending ? "Saving..." : "Finish setup"}
          </Button>
        </CardFooter>
      </CenteredCard>
    );
  }

  return null;
}

function CenteredCard({
  children,
  wide,
}: {
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <Card className={wide ? "w-full max-w-2xl" : "w-full max-w-md"}>
        {children}
      </Card>
    </div>
  );
}

function Spinner() {
  return (
    <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3">
      <p className="text-sm text-destructive">{message}</p>
    </div>
  );
}

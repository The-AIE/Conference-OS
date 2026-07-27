"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState, useTransition } from "react";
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
import { Label } from "@/components/ui/label";
import {
  EULA_TEXT,
  EULA_TITLE,
  EULA_VERSION,
  EULA_EFFECTIVE_DATE,
} from "@/lib/legal/eula";
import {
  checkAdminExists,
  claimAdminRole,
  getSetupHardeningReport,
  hasAcceptedCurrentEula,
} from "./actions";
import type { HardeningReport } from "@/lib/hardening";

export default function SetupClient() {
  const { isLoaded, isSignedIn, user } = useUser();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [eulaAccepted, setEulaAccepted] = useState(false);
  const [alreadyAcceptedEula, setAlreadyAcceptedEula] = useState(false);
  const [hardening, setHardening] = useState<HardeningReport | null>(null);

  useEffect(() => {
    Promise.all([
      checkAdminExists(),
      hasAcceptedCurrentEula(),
      getSetupHardeningReport().catch(() => null),
    ]).then(([exists, eulaDone, hardeningReport]) => {
      if (exists) {
        router.replace("/organizer/events");
        return;
      }
      setAlreadyAcceptedEula(eulaDone);
      if (eulaDone) {
        setEulaAccepted(true);
      }
      setHardening(hardeningReport);
      setChecking(false);
    });
  }, [router]);

  if (!isLoaded || checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40">
        <Card className="w-full max-w-md">
          <CardContent className="flex items-center justify-center py-12">
            <div className="flex flex-col items-center gap-3">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <p className="text-sm text-muted-foreground">
                Checking setup status...
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>Sign In Required</CardTitle>
            <CardDescription>
              You need to sign in before you can set up the admin account.
            </CardDescription>
          </CardHeader>
          <CardFooter>
            <Button onClick={() => router.push("/sign-in")} className="w-full">
              Go to Sign In
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  if (success) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>Setup Complete</CardTitle>
            <CardDescription>
              You have been set as the admin. Redirecting to the admin
              dashboard...
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-center py-4">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </CardContent>
        </Card>
      </div>
    );
  }

  function handleClaim() {
    setError(null);
    if (!alreadyAcceptedEula && !eulaAccepted) {
      setError(
        "You must accept the End-User License Agreement to complete setup."
      );
      return;
    }
    startTransition(async () => {
      const result = await claimAdminRole({ eulaAccepted: true });
      if (result.success) {
        setSuccess(true);
        // Give Clerk a moment to propagate metadata, then redirect
        setTimeout(() => {
          router.push("/organizer/events");
        }, 1500);
      } else {
        setError(result.error);
      }
    });
  }

  const canSubmit = alreadyAcceptedEula || eulaAccepted;

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-2xl">
        <CardHeader>
          <CardTitle>Welcome to Conference OS</CardTitle>
          <CardDescription>
            No admin account has been set up yet. As the first user, you can
            claim the admin role to get started. Before completing setup, you
            must review and accept the End-User License Agreement.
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
              <p className="text-xs text-muted-foreground">
                Security posture for this install (issue #667). Services
                reachability is{" "}
                <code className="rounded bg-muted px-1 py-0.5">
                  npm run bootstrap
                </code>
                ; re-run or auto-fix later with{" "}
                <code className="rounded bg-muted px-1 py-0.5">
                  npm run harden
                </code>
                .
              </p>
              <ul className="max-h-48 space-y-1.5 overflow-y-auto text-xs">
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
                  Fail findings block production deploys. Follow remediation in{" "}
                  <code className="rounded bg-muted px-1 py-0.5">
                    docs/runbooks/production-setup.md
                  </code>{" "}
                  or Site Admin → Site hardening after setup.
                </p>
              ) : null}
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
              aria-label="End-User License Agreement"
              tabIndex={0}
              className="h-64 overflow-y-auto rounded-lg border bg-background p-4 text-xs leading-relaxed text-foreground/90 whitespace-pre-wrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {EULA_TEXT}
            </div>
            <p className="text-xs text-muted-foreground">
              Full terms also live in the repository at{" "}
              <code className="rounded bg-muted px-1 py-0.5">docs/EULA.md</code>
              . ConferenceOS is proprietary software (licensed, not sold); see{" "}
              <code className="rounded bg-muted px-1 py-0.5">LICENSE</code> and{" "}
              <code className="rounded bg-muted px-1 py-0.5">
                CONTRIBUTING.md
              </code>
              .
            </p>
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
                I have read and accept the EULA (version {EULA_VERSION})
              </Label>
              {alreadyAcceptedEula && (
                <p id="eula-already-accepted" className="text-xs text-muted-foreground">
                  This version was already accepted for this instance.
                </p>
              )}
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-3">
              <p className="text-sm text-destructive">{error}</p>
            </div>
          )}
        </CardContent>
        <CardFooter>
          <Button
            onClick={handleClaim}
            disabled={isPending || !canSubmit}
            className="w-full"
          >
            {isPending ? "Setting up..." : "Claim Admin Role"}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

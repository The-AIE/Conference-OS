"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { checkAdminExists, claimAdminRole } from "./actions";

export default function SetupClient() {
  const { isLoaded, isSignedIn, user } = useUser();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [checking, setChecking] = useState(true);
  const [adminExists, setAdminExists] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    checkAdminExists().then((exists) => {
      if (exists) {
        router.replace("/organizer/events");
        return;
      }
      setAdminExists(false);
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
              <p className="text-sm text-muted-foreground">Checking setup status...</p>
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
              You have been set as the admin. Redirecting to the admin dashboard...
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
    startTransition(async () => {
      const result = await claimAdminRole();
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

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Welcome to Conference OS</CardTitle>
          <CardDescription>
            No admin account has been set up yet. As the first user, you can claim
            the admin role to get started.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border bg-muted/50 p-4">
            <p className="text-sm font-medium">Signed in as</p>
            <p className="text-sm text-muted-foreground">
              {user?.primaryEmailAddress?.emailAddress ?? user?.firstName ?? "Unknown"}
            </p>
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
            disabled={isPending}
            className="w-full"
          >
            {isPending ? "Setting up..." : "Claim Admin Role"}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Button } from "@/components/ui/button";

const PROVIDER_CONFIG: Record<string, { label: string; icon: string; color: string }> = {
  oauth_google: {
    label: "Continue with Google",
    icon: "G",
    color: "bg-white text-gray-800 border hover:bg-gray-50",
  },
  oauth_microsoft: {
    label: "Continue with Microsoft",
    icon: "M",
    color: "bg-[#2F2F2F] text-white hover:bg-[#3F3F3F]",
  },
  oauth_github: {
    label: "Continue with GitHub",
    icon: "GH",
    color: "bg-[#24292F] text-white hover:bg-[#3B434B]",
  },
  oauth_linkedin: {
    label: "Continue with LinkedIn",
    icon: "in",
    color: "bg-[#0A66C2] text-white hover:bg-[#004182]",
  },
  saml: {
    label: "Sign in with SSO",
    icon: "SSO",
    color: "bg-primary text-primary-foreground hover:bg-primary/90",
  },
};

interface AuthProvidersProps {
  provider?: string | null;
  redirectUrl?: string;
}

export function AuthProviders({ provider, redirectUrl }: AuthProvidersProps) {
  if (!provider) return null;

  const config = PROVIDER_CONFIG[provider];
  if (!config) return null;

  // Clerk handles the actual authentication.
  // These buttons redirect to Clerk's sign-in page with the appropriate provider pre-selected.
  const signInUrl = `/sign-in?redirect_url=${encodeURIComponent(redirectUrl || "/")}`;

  return (
    <div className="space-y-3">
      <div className="relative">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-background px-2 text-muted-foreground">
            Required authentication
          </span>
        </div>
      </div>

      <Button
        className={`w-full ${config.color}`}
        variant="outline"
        asChild
      >
        <a href={signInUrl}>
          <span className="mr-2 font-bold">{config.icon}</span>
          {config.label}
        </a>
      </Button>
    </div>
  );
}

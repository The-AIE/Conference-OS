"use client";

import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Shield, ExternalLink } from "lucide-react";

const OAUTH_PROVIDERS = [
  {
    id: "google",
    name: "Google",
    description: "Allow sign-in with Google accounts. Ideal for general audiences.",
    docsUrl: "https://clerk.com/docs/authentication/social-connections/google",
  },
  {
    id: "microsoft",
    name: "Microsoft",
    description: "Allow sign-in with Microsoft/Azure AD accounts. Best for enterprise events.",
    docsUrl: "https://clerk.com/docs/authentication/social-connections/microsoft",
  },
  {
    id: "github",
    name: "GitHub",
    description: "Allow sign-in with GitHub accounts. Great for developer conferences.",
    docsUrl: "https://clerk.com/docs/authentication/social-connections/github",
  },
  {
    id: "linkedin",
    name: "LinkedIn",
    description: "Allow sign-in with LinkedIn accounts. Useful for professional networking events.",
    docsUrl: "https://clerk.com/docs/authentication/social-connections/linkedin-oidc",
  },
];

export default function AuthSettingsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Authentication Settings</h1>
        <p className="text-sm text-muted-foreground">
          Configure SSO and OAuth providers for attendee authentication. All providers are managed through Clerk.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Shield className="size-5" />
            SAML SSO
          </CardTitle>
          <CardDescription>
            Enterprise Single Sign-On for corporate attendees
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-lg border p-4 space-y-3">
            <h4 className="text-sm font-medium">Setup Guide</h4>
            <ol className="list-decimal list-inside space-y-2 text-sm text-muted-foreground">
              <li>Go to your Clerk Dashboard and navigate to <strong>SSO Connections</strong></li>
              <li>Click <strong>Add SSO Connection</strong> and select your identity provider (Okta, Azure AD, OneLogin, etc.)</li>
              <li>Enter your IdP metadata URL or upload the metadata XML</li>
              <li>Configure attribute mappings (email, first name, last name)</li>
              <li>Set the required email domain(s) for SSO enforcement</li>
              <li>Enable the connection and test with a sample user</li>
            </ol>
            <div className="flex gap-2 pt-2">
              <Button variant="outline" size="sm" asChild>
                <a href="https://dashboard.clerk.com" target="_blank" rel="noopener noreferrer">
                  Open Clerk Dashboard
                  <ExternalLink className="ml-2 size-3" />
                </a>
              </Button>
              <Button variant="ghost" size="sm" asChild>
                <a href="https://clerk.com/docs/authentication/saml/overview" target="_blank" rel="noopener noreferrer">
                  SAML Documentation
                  <ExternalLink className="ml-2 size-3" />
                </a>
              </Button>
            </div>
          </div>

          <div className="rounded-lg bg-muted/50 p-4">
            <p className="text-sm">
              <strong>Per-event SSO:</strong> After configuring SAML in Clerk, enable SSO requirements
              per-event in <strong>Event Settings &gt; SSO</strong> tab. You can set required email
              domains and choose between SAML or OAuth providers.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>OAuth Providers</CardTitle>
          <CardDescription>
            Social login options for attendee convenience
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {OAUTH_PROVIDERS.map((provider) => (
            <div key={provider.id} className="flex items-start justify-between rounded-lg border p-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-medium">{provider.name}</h4>
                  <Badge variant="secondary">OAuth 2.0</Badge>
                </div>
                <p className="text-xs text-muted-foreground">{provider.description}</p>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" asChild>
                  <a href="https://dashboard.clerk.com" target="_blank" rel="noopener noreferrer">
                    Configure
                  </a>
                </Button>
                <Button variant="ghost" size="sm" asChild>
                  <a href={provider.docsUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-3" />
                  </a>
                </Button>
              </div>
            </div>
          ))}

          <div className="rounded-lg bg-muted/50 p-4">
            <h4 className="text-sm font-medium mb-2">Setup Steps (for each provider)</h4>
            <ol className="list-decimal list-inside space-y-1 text-sm text-muted-foreground">
              <li>Create OAuth credentials in the provider&apos;s developer console</li>
              <li>Add the Clerk callback URL as an authorized redirect URI</li>
              <li>Enter the Client ID and Client Secret in Clerk Dashboard &gt; Social Connections</li>
              <li>Enable the provider</li>
            </ol>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Current Configuration Status</CardTitle>
          <CardDescription>
            Check which providers are active in your Clerk instance
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-lg bg-muted/50 p-4 space-y-2">
            <p className="text-sm text-muted-foreground">
              Provider status is managed entirely through the Clerk dashboard.
              Conference OS automatically detects enabled providers and shows
              the appropriate sign-in buttons on public event pages.
            </p>
            <Button variant="outline" size="sm" asChild>
              <a href="https://dashboard.clerk.com" target="_blank" rel="noopener noreferrer">
                View Configuration in Clerk
                <ExternalLink className="ml-2 size-3" />
              </a>
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

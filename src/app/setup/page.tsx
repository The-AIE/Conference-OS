// Server component gate: if Clerk isn't configured, redirect to the static
// /setup-required page instead of rendering SetupClient. SetupClient calls
// useUser(), which throws outside <ClerkProvider> — and ClerkProviderWrapper
// only mounts the provider when real keys are present (src/lib/auth.ts's
// fail-closed pattern, mirrored here for the client-hook boundary).
import { redirect } from "next/navigation";
import { isClerkConfigured } from "@/lib/auth";
import SetupClient from "./setup-client";

export default function SetupPage() {
  if (!isClerkConfigured) {
    redirect("/setup-required");
  }

  return <SetupClient />;
}

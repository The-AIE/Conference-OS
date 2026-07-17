import { Inngest } from "inngest";

/**
 * Single Inngest client for the app. `id` scopes functions/events to this
 * app in the Inngest dashboard. Event/signing keys come from env — see
 * docs/runbooks/production-setup.md §5. In local dev (no keys set) the
 * Inngest Dev Server auto-discovers functions from the /api/inngest route
 * without needing real keys.
 */
export const inngest = new Inngest({ id: "conference-os" });

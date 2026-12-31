/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { sendEmail } from "@/lib/resend";
import { escapeHtml } from "@/lib/safe-html";
import { configuredPublicOrigin } from "@/lib/speaker-share";
import { isCompClaimTokenShape } from "@/lib/sponsor-comp-tickets";

type Message = {
  email: string;
  path: string;
  beforeProviderSend: () => Promise<boolean>;
};

/** Only accept the server-generated route. Never fall back to a production host on preview. */
export async function deliverSponsorPass({ email, path, beforeProviderSend }: Message): Promise<boolean> {
  const origin = configuredPublicOrigin(process.env.NEXT_PUBLIC_APP_URL);
  if (!origin?.startsWith("https://") || typeof beforeProviderSend !== "function") return false;
  const match = /^\/events\/[A-Za-z0-9_-]+\/sponsor-claim\/([A-Za-z0-9_-]+)$/.exec(path);
  if (!match || match[0] !== path || !isCompClaimTokenShape(match[1])) return false;
  if (process.env.VERCEL_ENV === "preview" && (!process.env.VERCEL_URL ||
      origin !== configuredPublicOrigin("https://" + process.env.VERCEL_URL))) {
    return false;
  }
  const url = origin + path;
  const result = await sendEmail({
    to: email,
    subject: "Your complimentary event pass",
    text: "Use this private link to register for the event. Only the newest link works.\n\n" + url,
    html: '<p>Use this private link to register for the event. Only the newest link works.</p>' +
      '<p><a href="' + escapeHtml(url) + '">Claim your complimentary pass</a></p>',
    beforeProviderSend,
  });
  // An ambiguous receipt must leave this assignment retryable.
  const id = result.success === true ? result.data?.id : undefined;
  return typeof id === "string" && id.trim().length > 0;
}

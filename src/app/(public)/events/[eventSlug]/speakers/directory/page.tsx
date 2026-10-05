/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { redirect } from "next/navigation";

/**
 * Retired event-scoped directory. The site-wide directory now lives at
 * /speakers. Hash fragments (#slugify(name)) are client-only and are not
 * preserved by server redirects; a plain redirect is intentional.
 */
export default async function SpeakerDirectoryRedirectPage() {
  redirect("/speakers");
}

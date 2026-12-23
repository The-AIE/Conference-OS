/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Metadata } from "next";
import {
  generateSponsorDetailMetadata,
  renderSponsorDetailPage,
} from "./sponsor-detail-view";

export async function generateMetadata(props: {
  params: Promise<{ eventSlug: string; eventSponsorId: string }>;
}): Promise<Metadata> {
  return generateSponsorDetailMetadata(props);
}

export default async function SponsorDetailPage(props: {
  params: Promise<{ eventSlug: string; eventSponsorId: string }>;
}) {
  return renderSponsorDetailPage(props);
}

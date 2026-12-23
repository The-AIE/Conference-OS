/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public partner page (#27). Community and media partners get the same booth
 * page sponsors do, at the /partners URL they share with their members, while
 * non-partner paid sponsors return 404 on this route.
 */
import type { Metadata } from "next";
import {
  generateSponsorDetailMetadata,
  renderSponsorDetailPage,
} from "../../sponsors/[eventSponsorId]/sponsor-detail-view";

export async function generateMetadata(props: {
  params: Promise<{ eventSlug: string; eventSponsorId: string }>;
}): Promise<Metadata> {
  return generateSponsorDetailMetadata(props, { partnerOnly: true });
}

export default async function PartnerDetailPage(props: {
  params: Promise<{ eventSlug: string; eventSponsorId: string }>;
}) {
  return renderSponsorDetailPage(props, { partnerOnly: true });
}

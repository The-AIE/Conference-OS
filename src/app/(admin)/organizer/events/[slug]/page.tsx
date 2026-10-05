/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { redirect } from "next/navigation";
import { requireAdminOrDemoEvent } from "@/lib/auth";

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function AdminEventIndexPage({ params }: Props) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  redirect(`/organizer/events/${slug}/analytics`);
}

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

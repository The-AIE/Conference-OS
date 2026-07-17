/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function AdminEventIndexPage({ params }: Props) {
  const { slug } = await params;
  redirect(`/organizer/events/${slug}/analytics`);
}

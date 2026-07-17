/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from "next/navigation";

export default function AdminIndexPage() {
  redirect("/organizer/events");
}

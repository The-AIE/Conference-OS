/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { ImageResponse } from "next/og";
import { prisma } from "@/lib/db";

export const runtime = "edge";
export const contentType = "image/png";
export const size = { width: 32, height: 32 };

export default async function Icon({
  params,
}: {
  params: { eventSlug: string };
}) {
  const event = await prisma.event.findUnique({
    where: { slug: params.eventSlug },
    select: { name: true },
  });

  // Event has no dedicated icon/logo field yet (only bannerUrl, which is
  // full-size hero art, not favicon-shaped) — always generate a letter
  // icon until one is added to the schema.
  // Generate a simple icon with the first letter of the event name
  const initial = event?.name?.charAt(0).toUpperCase() || "C";

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#18181b",
          borderRadius: "6px",
          color: "white",
          fontSize: "20px",
          fontWeight: 700,
          fontFamily: "sans-serif",
        }}
      >
        {initial}
      </div>
    ),
    {
      ...size,
    }
  );
}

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
    select: { iconUrl: true, logoUrl: true, name: true },
  });

  // If the event has a custom icon URL, redirect to it
  if (event?.iconUrl) {
    // Fetch and proxy the icon
    try {
      const iconRes = await fetch(event.iconUrl);
      if (iconRes.ok) {
        return new Response(iconRes.body, {
          headers: {
            "Content-Type": iconRes.headers.get("content-type") || "image/png",
            "Cache-Control": "public, max-age=3600, s-maxage=86400",
          },
        });
      }
    } catch {
      // Fall through to generated icon
    }
  }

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

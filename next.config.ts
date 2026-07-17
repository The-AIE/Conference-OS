import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */

  // /admin -> /organizer rename (docs/marketing-site-and-profiles-spec.md
  // §"admin console"): keep old bookmarked/linked /admin URLs working
  // rather than 404ing or bouncing through the auth-gated /setup-required
  // flow. Permanent (308) since this is a real, final rename, not a
  // temporary move — matters for any search engines that indexed /admin.
  async redirects() {
    return [
      { source: "/admin", destination: "/organizer", permanent: true },
      { source: "/admin/:path*", destination: "/organizer/:path*", permanent: true },
    ];
  },

  async headers() {
    // Staging must never be indexed (NEXT.md 1.7). The <meta name="robots">
    // tag in layout.tsx covers crawlers that render meta; this header
    // covers everything else (some crawlers/link previewers only read
    // headers). Production/dev get no extra header.
    if (process.env.NEXT_PUBLIC_APP_ENV !== "staging") return [];
    return [
      {
        source: "/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;

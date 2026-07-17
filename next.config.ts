import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */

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

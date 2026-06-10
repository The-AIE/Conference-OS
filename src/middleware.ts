import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// Check if Clerk is properly configured (not placeholder keys)
const isClerkConfigured =
  process.env.CLERK_SECRET_KEY &&
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
  !process.env.CLERK_SECRET_KEY.includes("placeholder") &&
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes("placeholder");

let clerkMw: any = null;

if (isClerkConfigured) {
  try {
    const clerk = require("@clerk/nextjs/server");
    const isPublicRoute = clerk.createRouteMatcher([
      "/",
      "/sign-in(.*)",
      "/sign-up(.*)",
      "/api/webhooks/(.*)",
      "/api/support/chat",
      "/api/track",
      "/api/public/(.*)",
      "/api/v1/(.*)",
      "/api/docs",
      "/reports/(.*)",
      "/:eventSlug",
      "/:eventSlug/tickets",
      "/:eventSlug/schedule",
      "/:eventSlug/cfp",
      "/:eventSlug/scholarships(.*)",
      "/:eventSlug/policies/(.*)",
      "/:eventSlug/watch(.*)",
      "/:eventSlug/register",
    ]);

    clerkMw = clerk.clerkMiddleware(async (auth: any, request: NextRequest) => {
      if (!isPublicRoute(request)) {
        await auth.protect();
      }
    });
  } catch {
    // Clerk initialization failed, will use passthrough
  }
}

export default function middleware(req: NextRequest) {
  if (clerkMw) {
    return clerkMw(req);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};

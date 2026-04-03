import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

const isPublicRoute = createRouteMatcher([
  "/",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api/webhooks/(.*)",
  "/api/support/chat",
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

export default clerkMiddleware(async (auth, request) => {
  if (!isPublicRoute(request)) {
    await auth.protect();
  }
});

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};

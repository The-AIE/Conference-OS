import { redirect } from "next/navigation";

export type UserRole = "admin" | "speaker" | "sponsor" | "attendee" | "reviewer" | "promoter";

const isClerkConfigured =
  process.env.CLERK_SECRET_KEY &&
  !process.env.CLERK_SECRET_KEY.includes("placeholder");

export async function requireAuth() {
  if (!isClerkConfigured) {
    return "demo-user";
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }
  return userId;
}

export async function requireRole(role: UserRole) {
  if (!isClerkConfigured) {
    return "demo-user";
  }
  const { auth } = await import("@clerk/nextjs/server");
  const { userId, sessionClaims } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }

  const userRole = (sessionClaims?.metadata as { role?: string })?.role;
  if (userRole !== role && userRole !== "admin") {
    redirect("/unauthorized");
  }
  return userId;
}

export async function requireAdmin() {
  return requireRole("admin");
}

export async function getCurrentUser() {
  if (!isClerkConfigured) {
    return {
      id: "demo-user",
      email: "demo@conference-os.dev",
      firstName: "Demo",
      lastName: "User",
      imageUrl: "",
      role: "admin",
    };
  }
  const { currentUser } = await import("@clerk/nextjs/server");
  const user = await currentUser();
  if (!user) return null;
  return {
    id: user.id,
    email: user.emailAddresses[0]?.emailAddress,
    firstName: user.firstName,
    lastName: user.lastName,
    imageUrl: user.imageUrl,
    role: (user.publicMetadata as { role?: string })?.role || "attendee",
  };
}

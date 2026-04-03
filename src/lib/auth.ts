import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";

export type UserRole = "admin" | "speaker" | "sponsor" | "attendee" | "reviewer" | "promoter";

export async function requireAuth() {
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }
  return userId;
}

export async function requireRole(role: UserRole) {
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

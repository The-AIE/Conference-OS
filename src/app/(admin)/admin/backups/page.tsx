import { prisma } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { BackupsClient } from "./backups-client";

export default async function BackupsPage() {
  await requireRole(["admin"]);

  const events = await prisma.event.findMany({
    select: {
      id: true,
      name: true,
      slug: true,
      githubRepo: true,
      githubToken: true,
    },
    orderBy: { createdAt: "desc" },
  });

  // Get recent backup audit logs
  const backupLogs = await prisma.auditLog.findMany({
    where: { action: "GITHUB_BACKUP" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true,
      eventId: true,
      details: true,
      createdAt: true,
      event: { select: { name: true, slug: true } },
    },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Backups</h1>
        <p className="text-sm text-muted-foreground">
          Export event configurations and push backups to GitHub
        </p>
      </div>
      <BackupsClient events={events} backupLogs={backupLogs} />
    </div>
  );
}

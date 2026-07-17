import { prisma } from "@/lib/db";
import { requireRole } from "@/lib/auth";
import { notFound } from "next/navigation";
import { ThemeEditorClient } from "./theme-editor-client";

export default async function ThemePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  await requireRole(["admin"]);
  const { slug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug },
    include: { theme: true },
  });

  if (!event) notFound();

  // Get all events with themes for "Import from Event" dropdown
  const eventsWithThemes = await prisma.event.findMany({
    where: {
      themeId: { not: null },
      id: { not: event.id },
    },
    select: { id: true, name: true, slug: true },
    orderBy: { createdAt: "desc" },
  });

  // Get template themes
  const templates = await prisma.eventTheme.findMany({
    where: { isTemplate: true },
    orderBy: { createdAt: "desc" },
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Event Theme</h1>
        <p className="text-sm text-muted-foreground">
          Customize colors, fonts, and branding for {event.name}
        </p>
      </div>
      <ThemeEditorClient
        event={{
          id: event.id,
          name: event.name,
          slug: event.slug,
          startDate: event.startDate.toISOString(),
        }}
        theme={event.theme ? {
          id: event.theme.id,
          name: event.theme.name,
          description: event.theme.description,
          primaryColor: event.theme.primaryColor,
          secondaryColor: event.theme.secondaryColor,
          accentColor: event.theme.accentColor,
          backgroundColor: event.theme.backgroundColor,
          textColor: event.theme.textColor,
          headingFont: event.theme.headingFont,
          bodyFont: event.theme.bodyFont,
          logoUrl: event.theme.logoUrl,
          faviconUrl: event.theme.faviconUrl,
          heroPattern: event.theme.heroPattern,
        } : null}
        eventsWithThemes={eventsWithThemes}
        templates={templates.map((t) => ({
          id: t.id,
          name: t.name,
          primaryColor: t.primaryColor,
          secondaryColor: t.secondaryColor,
          accentColor: t.accentColor,
        }))}
      />
    </div>
  );
}

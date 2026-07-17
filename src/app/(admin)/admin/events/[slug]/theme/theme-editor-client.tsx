"use client";

import { useState, useTransition } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  updateEventTheme,
  saveThemeAsTemplate,
  cloneThemeToEvent,
  applyThemeTemplate,
} from "@/app/(admin)/admin/actions";

const FONT_OPTIONS = [
  "Inter",
  "Roboto",
  "Open Sans",
  "Lato",
  "Montserrat",
  "Poppins",
  "Raleway",
  "Playfair Display",
  "Merriweather",
  "Source Sans Pro",
  "Nunito",
  "Work Sans",
  "DM Sans",
  "Space Grotesk",
  "IBM Plex Sans",
  "Georgia",
  "Times New Roman",
  "Arial",
  "Helvetica",
  "Verdana",
];

type ThemeData = {
  id?: string;
  name: string;
  description: string | null;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  headingFont: string;
  bodyFont: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  heroPattern: string | null;
};

const DEFAULT_THEME: ThemeData = {
  name: "Default Theme",
  description: null,
  primaryColor: "#6366f1",
  secondaryColor: "#8b5cf6",
  accentColor: "#f59e0b",
  backgroundColor: "#ffffff",
  textColor: "#1f2937",
  headingFont: "Inter",
  bodyFont: "Inter",
  logoUrl: null,
  faviconUrl: null,
  heroPattern: null,
};

export function ThemeEditorClient({
  event,
  theme,
  eventsWithThemes,
  templates,
}: {
  event: { id: string; name: string; slug: string; startDate: string };
  theme: ThemeData | null;
  eventsWithThemes: { id: string; name: string; slug: string }[];
  templates: { id: string; name: string; primaryColor: string; secondaryColor: string; accentColor: string }[];
}) {
  const [isPending, startTransition] = useTransition();
  const [current, setCurrent] = useState<ThemeData>(theme ?? DEFAULT_THEME);
  const [templateName, setTemplateName] = useState("");

  function updateField<K extends keyof ThemeData>(key: K, value: ThemeData[K]) {
    setCurrent((prev) => ({ ...prev, [key]: value }));
  }

  function handleSave() {
    startTransition(async () => {
      try {
        await updateEventTheme(event.id, {
          name: current.name,
          description: current.description ?? undefined,
          primaryColor: current.primaryColor,
          secondaryColor: current.secondaryColor,
          accentColor: current.accentColor,
          backgroundColor: current.backgroundColor,
          textColor: current.textColor,
          headingFont: current.headingFont,
          bodyFont: current.bodyFont,
          logoUrl: current.logoUrl ?? undefined,
          faviconUrl: current.faviconUrl ?? undefined,
          heroPattern: current.heroPattern ?? undefined,
        });
        toast.success("Theme saved successfully");
      } catch {
        toast.error("Failed to save theme");
      }
    });
  }

  function handleSaveAsTemplate() {
    if (!templateName.trim()) {
      toast.error("Please enter a template name");
      return;
    }
    if (!theme?.id) {
      toast.error("Save the theme first before creating a template");
      return;
    }
    startTransition(async () => {
      try {
        await saveThemeAsTemplate(theme.id!, templateName);
        toast.success("Theme saved as template");
        setTemplateName("");
      } catch {
        toast.error("Failed to save template");
      }
    });
  }

  function handleImportFromEvent(sourceEventId: string) {
    startTransition(async () => {
      try {
        await cloneThemeToEvent(sourceEventId, event.id);
        toast.success("Theme imported from event. Refresh to see changes.");
        window.location.reload();
      } catch {
        toast.error("Failed to import theme");
      }
    });
  }

  function handleApplyTemplate(templateId: string) {
    startTransition(async () => {
      try {
        await applyThemeTemplate(templateId, event.id);
        toast.success("Template applied. Refresh to see changes.");
        window.location.reload();
      } catch {
        toast.error("Failed to apply template");
      }
    });
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Editor Panel */}
      <div className="space-y-6">
        {/* Import Section */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Import Theme</CardTitle>
            <CardDescription>Copy a theme from another event or use a template</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {eventsWithThemes.length > 0 && (
              <div className="space-y-2">
                <Label>Import from Event</Label>
                <Select onValueChange={handleImportFromEvent}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select an event..." />
                  </SelectTrigger>
                  <SelectContent>
                    {eventsWithThemes.map((e) => (
                      <SelectItem key={e.id} value={e.id}>
                        {e.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {templates.length > 0 && (
              <div className="space-y-2">
                <Label>Apply Template</Label>
                <Select onValueChange={handleApplyTemplate}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a template..." />
                  </SelectTrigger>
                  <SelectContent>
                    {templates.map((t) => (
                      <SelectItem key={t.id} value={t.id}>
                        <span className="flex items-center gap-2">
                          <span
                            className="inline-block w-3 h-3 rounded-full"
                            style={{ backgroundColor: t.primaryColor }}
                          />
                          {t.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Theme Name */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Theme Info</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-2">
              <Label>Theme Name</Label>
              <Input
                value={current.name}
                onChange={(e) => updateField("name", e.target.value)}
              />
            </div>
          </CardContent>
        </Card>

        {/* Colors */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Colors</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {([
                ["primaryColor", "Primary"],
                ["secondaryColor", "Secondary"],
                ["accentColor", "Accent"],
                ["backgroundColor", "Background"],
                ["textColor", "Text"],
              ] as const).map(([key, label]) => (
                <div key={key} className="space-y-2">
                  <Label>{label}</Label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={current[key]}
                      onChange={(e) => updateField(key, e.target.value)}
                      className="w-10 h-10 rounded border cursor-pointer"
                    />
                    <Input
                      value={current[key]}
                      onChange={(e) => updateField(key, e.target.value)}
                      className="font-mono text-sm"
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Fonts */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Fonts</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label>Heading Font</Label>
              <Select
                value={current.headingFont}
                onValueChange={(v) => updateField("headingFont", v)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FONT_OPTIONS.map((font) => (
                    <SelectItem key={font} value={font}>
                      <span style={{ fontFamily: font }}>{font}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Body Font</Label>
              <Select
                value={current.bodyFont}
                onValueChange={(v) => updateField("bodyFont", v)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FONT_OPTIONS.map((font) => (
                    <SelectItem key={font} value={font}>
                      <span style={{ fontFamily: font }}>{font}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        {/* Branding */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Branding</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-2">
              <Label>Logo URL</Label>
              <Input
                value={current.logoUrl ?? ""}
                onChange={(e) => updateField("logoUrl", e.target.value || null)}
                placeholder="https://..."
              />
            </div>
            <div className="space-y-2">
              <Label>Favicon URL</Label>
              <Input
                value={current.faviconUrl ?? ""}
                onChange={(e) => updateField("faviconUrl", e.target.value || null)}
                placeholder="https://..."
              />
            </div>
            <div className="space-y-2">
              <Label>Hero Pattern (CSS or image URL)</Label>
              <Input
                value={current.heroPattern ?? ""}
                onChange={(e) => updateField("heroPattern", e.target.value || null)}
                placeholder="linear-gradient(...) or https://..."
              />
            </div>
          </CardContent>
        </Card>

        {/* Actions */}
        <div className="flex flex-wrap gap-3">
          <Button onClick={handleSave} disabled={isPending}>
            {isPending ? "Saving..." : "Save Theme"}
          </Button>

          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline" disabled={!theme?.id}>
                Save as Template
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Save Theme as Template</DialogTitle>
              </DialogHeader>
              <div className="space-y-3 py-4">
                <Label>Template Name</Label>
                <Input
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  placeholder="e.g., Corporate Blue 2025"
                />
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">Cancel</Button>
                </DialogClose>
                <Button onClick={handleSaveAsTemplate} disabled={isPending}>
                  Save Template
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Live Preview Panel */}
      <div className="lg:sticky lg:top-24">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Live Preview</CardTitle>
          </CardHeader>
          <CardContent>
            <div
              className="rounded-lg overflow-hidden border"
              style={{
                backgroundColor: current.backgroundColor,
                color: current.textColor,
                fontFamily: `${current.bodyFont}, sans-serif`,
              }}
            >
              {/* Mini Header */}
              <div
                className="px-4 py-3 flex items-center justify-between"
                style={{ backgroundColor: current.primaryColor, color: "#fff" }}
              >
                <span
                  className="font-bold text-sm"
                  style={{ fontFamily: `${current.headingFont}, sans-serif` }}
                >
                  {event.name}
                </span>
                <div className="hidden sm:flex gap-2 text-xs opacity-80">
                  <span>Schedule</span>
                  <span>Speakers</span>
                  <span>Tickets</span>
                </div>
              </div>

              {/* Mini Hero */}
              <div
                className="px-6 py-8 text-center"
                style={{
                  background: current.heroPattern
                    ? current.heroPattern.startsWith("http")
                      ? `url(${current.heroPattern}) center/cover`
                      : current.heroPattern
                    : `linear-gradient(135deg, ${current.primaryColor}22, ${current.secondaryColor}22)`,
                }}
              >
                <h2
                  className="text-xl font-bold mb-1"
                  style={{ fontFamily: `${current.headingFont}, sans-serif` }}
                >
                  {event.name}
                </h2>
                <p className="text-xs opacity-70">
                  {new Date(event.startDate).toLocaleDateString("en-US", {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  })}
                </p>
              </div>

              {/* Mini Content */}
              <div className="px-6 py-4 space-y-3">
                <button
                  className="w-full rounded-md px-4 py-2 text-sm font-medium text-white"
                  style={{ backgroundColor: current.primaryColor }}
                >
                  Register Now
                </button>
                <button
                  className="w-full rounded-md px-4 py-2 text-sm font-medium border"
                  style={{
                    borderColor: current.secondaryColor,
                    color: current.secondaryColor,
                  }}
                >
                  Submit a Talk
                </button>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2">
                  {["Session A", "Session B", "Session C"].map((s) => (
                    <div
                      key={s}
                      className="rounded-md p-2 text-xs"
                      style={{ backgroundColor: `${current.accentColor}15` }}
                    >
                      <div
                        className="font-semibold mb-0.5"
                        style={{ fontFamily: `${current.headingFont}, sans-serif` }}
                      >
                        {s}
                      </div>
                      <div className="opacity-60">Speaker Name</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Mini Footer */}
              <div
                className="px-4 py-2 text-center text-xs opacity-50 border-t"
              >
                Theme Preview
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import type { EventFormat, EventStatus, EventType } from "@prisma/client";
import { createEvent } from "./actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { EVENT_TYPE_OPTIONS, getSuggestedEventFormat } from "@/lib/event-type";
import { FieldHelp, fieldHelpDescribedById } from "@/components/field-help";

function slugify(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)+/g, "");
}

type Venue = {
  id: string;
  name: string;
  city: string;
  state: string;
};

export function NewEventForm({ venues }: { venues: Venue[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [eventType, setEventType] = useState<EventType>("CONFERENCE");
  const [eventFormat, setEventFormat] = useState<EventFormat>("IN_PERSON");
  const [formatTouched, setFormatTouched] = useState(false);

  function handleNameChange(value: string) {
    setName(value);
    if (!slugEdited) {
      setSlug(slugify(value));
    }
  }

  function handleEventTypeChange(value: EventType) {
    setEventType(value);
    // VIRTUAL type prefers VIRTUAL format unless the organizer already chose.
    if (!formatTouched) {
      const suggested = getSuggestedEventFormat(value);
      setEventFormat(suggested ?? "IN_PERSON");
    }
  }

  async function handleSubmit(formData: FormData) {
    startTransition(async () => {
      try {
        const venueIdRaw = formData.get("venueId");
        const result = await createEvent({
          name: formData.get("name") as string,
          slug: formData.get("slug") as string,
          description: (formData.get("description") as string) || undefined,
          startDate: new Date(formData.get("startDate") as string),
          endDate: new Date(formData.get("endDate") as string),
          status: (formData.get("status") as EventStatus) || "DRAFT",
          eventType,
          eventFormat,
          venueId:
            typeof venueIdRaw === "string" && venueIdRaw.length > 0
              ? venueIdRaw
              : null,
        });
        if (result.success) {
          toast.success("Event created successfully");
          router.push(`/organizer/events/${slug}/settings`);
        } else {
          toast.error(result.error || "Failed to create event");
        }
      } catch {
        toast.error("Failed to create event");
      }
    });
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <Link href="/organizer/events" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors mb-2">
          <ArrowLeft className="size-4" />
          Back to Events
        </Link>
        <h1 className="font-heading text-2xl font-bold tracking-tight">Create Event</h1>
        <p className="text-sm text-muted-foreground">
          Set up a new conference or event
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Event Details</CardTitle>
        </CardHeader>
        <CardContent>
          <form action={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name" className="inline-flex items-center gap-1.5">
                Event Name
                <FieldHelp fieldKey="event-settings.name" label="Event Name" />
              </Label>
              <Input
                id="name"
                name="name"
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder="My Conference 2026"
                required
                aria-describedby={fieldHelpDescribedById("event-settings.name")}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="slug" className="inline-flex items-center gap-1.5">
                URL Slug
                <FieldHelp fieldKey="event-settings.slug" label="URL Slug" />
              </Label>
              <Input
                id="slug"
                name="slug"
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value);
                  setSlugEdited(true);
                }}
                placeholder="my-conference-2026"
                required
                aria-describedby={fieldHelpDescribedById("event-settings.slug")}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="description">Description</Label>
              <Textarea
                id="description"
                name="description"
                placeholder="Describe your event..."
                rows={4}
              />
            </div>

            <div className="border-t pt-4 mt-2"><h3 className="text-sm font-medium text-muted-foreground mb-3">Schedule</h3></div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="startDate">Start Date</Label>
                <Input
                  id="startDate"
                  name="startDate"
                  type="datetime-local"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="endDate">End Date</Label>
                <Input
                  id="endDate"
                  name="endDate"
                  type="datetime-local"
                  required
                />
              </div>
            </div>

            <div className="border-t pt-4 mt-2"><h3 className="text-sm font-medium text-muted-foreground mb-3">Configuration</h3></div>

            <div className="space-y-2">
              <Label htmlFor="eventType" className="inline-flex items-center gap-1.5">
                Event type
                <FieldHelp fieldKey="event-settings.eventType" label="Event type" />
              </Label>
              <Select
                name="eventType"
                value={eventType}
                onValueChange={(v) => handleEventTypeChange(v as EventType)}
              >
                <SelectTrigger
                  className="w-full"
                  id="eventType"
                  aria-describedby={fieldHelpDescribedById("event-settings.eventType")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EVENT_TYPE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="eventFormat" className="inline-flex items-center gap-1.5">
                  Format
                  <FieldHelp
                    fieldKey="event-settings.eventFormat"
                    label="Format"
                  />
                </Label>
                <Select
                  name="eventFormat"
                  value={eventFormat}
                  onValueChange={(v) => {
                    setFormatTouched(true);
                    setEventFormat(v as EventFormat);
                  }}
                >
                  <SelectTrigger
                    className="w-full"
                    id="eventFormat"
                    aria-describedby={fieldHelpDescribedById(
                      "event-settings.eventFormat"
                    )}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="IN_PERSON">In Person</SelectItem>
                    <SelectItem value="VIRTUAL">Virtual</SelectItem>
                    <SelectItem value="HYBRID">Hybrid</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="status" className="inline-flex items-center gap-1.5">
                  Status
                  <FieldHelp fieldKey="event-settings.status" label="Status" />
                </Label>
                <Select name="status" defaultValue="DRAFT">
                  <SelectTrigger
                    className="w-full"
                    id="status"
                    aria-describedby={fieldHelpDescribedById("event-settings.status")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DRAFT">Draft</SelectItem>
                    <SelectItem value="COMING_SOON">Coming Soon</SelectItem>
                    <SelectItem value="PUBLISHED">Published</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {venues.length > 0 ? (
              <div className="space-y-2">
                <Label>Venue</Label>
                <Select name="venueId">
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select a venue (optional)" />
                  </SelectTrigger>
                  <SelectContent>
                    {venues.map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.name} — {v.city}, {v.state}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  You can also set this later in Event Settings
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <Label>Venue</Label>
                <p className="text-sm text-muted-foreground">
                  No venues created yet.{" "}
                  <Link href="/organizer/venues" className="text-primary underline">
                    Create a venue
                  </Link>{" "}
                  to assign one to this event.
                </p>
              </div>
            )}

            <div className="flex justify-end gap-3 pt-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => router.push("/organizer/events")}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? "Creating..." : "Create Event"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "sonner";

export function ComingSoonEmailCapture({
  eventSlug,
  ctaText,
}: {
  eventSlug: string;
  ctaText: string;
}) {
  const [email, setEmail] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email) return;

    setIsSubmitting(true);
    try {
      const res = await fetch(`/api/events/${eventSlug}/notify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, website: "", kind: "save_the_date" }),
      });
      const data = await res.json();

      if (!res.ok) {
        toast.error(data.error || "Something went wrong");
        return;
      }

      setSubmitted(true);
      toast.success(data.message);
    } catch {
      toast.error("Failed to submit. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  if (submitted) {
    return (
      <Card className="max-w-md mx-auto">
        <CardContent className="p-6 text-center">
          <div className="text-4xl mb-3">&#9989;</div>
          <h3 className="font-semibold text-lg mb-1">You&apos;re on the list!</h3>
          <p className="text-muted-foreground text-sm">
            We&apos;ll notify you as soon as registration opens.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="max-w-md mx-auto">
      <CardContent className="p-6">
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {/* Honeypot — hidden from humans, filled by bots */}
          <div
            style={{
              position: "absolute",
              left: "-9999px",
              top: "-9999px",
              opacity: 0,
              height: 0,
              overflow: "hidden",
            }}
            aria-hidden="true"
          >
            <label htmlFor={`coming-soon-website-${eventSlug}`}>Website</label>
            <input
              type="text"
              id={`coming-soon-website-${eventSlug}`}
              name="website"
              tabIndex={-1}
              autoComplete="off"
            />
          </div>
          <Input
            type="email"
            placeholder="Enter your email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <Button type="submit" disabled={isSubmitting} size="lg">
            {isSubmitting ? "Submitting..." : ctaText}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

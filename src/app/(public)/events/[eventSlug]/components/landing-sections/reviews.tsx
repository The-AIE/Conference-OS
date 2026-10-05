/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { TestimonialScroller } from "@/components/testimonial-scroller";
import { type EventLandingSectionsProps } from "./_shared";

export function ReviewsSection(props: EventLandingSectionsProps) {
  const items = props.highlightedTestimonials ?? [];
  if (items.length === 0) return null;
  return (
    <TestimonialScroller
      items={items}
      reviewIcon={props.reviewIcon}
      heading="What people are saying"
      description="Highlighted attendee and partner testimonials."
    />
  );
}

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReactNode } from "react";
import type { HomeRenderContext } from "@/components/homepage-renderers";
import { TestimonialVideo } from "@/components/homepage/testimonial-video";
import {
  normalizeRenderedTestimonial,
  type HomepageTestimonial,
} from "@/lib/homepage-testimonial-packet";

function readTestimonials(value: unknown): readonly HomepageTestimonial[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  return Object.freeze(
    value.flatMap((candidate) => {
      const testimonial = normalizeRenderedTestimonial(candidate);
      return testimonial ? [testimonial] : [];
    }),
  );
}

function TestimonialsSection({
  testimonials,
}: {
  testimonials: readonly HomepageTestimonial[];
}) {
  return (
    <section aria-label="Testimonials" className="bg-space-900 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <ul className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {testimonials.map((testimonial) => (
            <li key={testimonial.id}>
              <article className="flex h-full flex-col gap-5 rounded-[18px] bg-white/[0.04] p-6 sm:p-8">
                {testimonial.video ? (
                  <TestimonialVideo
                    testimonialId={testimonial.id}
                    authorName={testimonial.authorName}
                    src={testimonial.video.src}
                    contentType={testimonial.video.contentType}
                    captionsSrc={testimonial.video.captionsSrc}
                    posterSrc={testimonial.video.posterSrc}
                  />
                ) : null}
                <figure className="flex flex-1 flex-col">
                  <blockquote className="flex-1 text-lg leading-relaxed text-white/80">
                    <p>&ldquo;{testimonial.quote}&rdquo;</p>
                  </blockquote>
                  <figcaption className="mt-5 text-sm text-white/60">
                    <cite className="font-medium not-italic text-white">
                      {testimonial.authorName}
                    </cite>
                  </figcaption>
                </figure>
              </article>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export function renderTestimonials(
  ctx: HomeRenderContext,
  _config: Record<string, unknown>,
): ReactNode {
  const testimonials = readTestimonials(ctx.sectionData.testimonials);
  return testimonials.length > 0 ? (
    <TestimonialsSection testimonials={testimonials} />
  ) : null;
}

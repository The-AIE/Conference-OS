"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from "react";
import { Card, CardContent } from "@/components/ui/card";

type Review = {
  id: string;
  rating: number;
  comment: string | null;
  attendeeName: string | null;
  isHighlighted: boolean;
  status: "PENDING" | "APPROVED" | "REJECTED";
  createdAt: Date;
  session: { id: string; title: string; speakerName: string | null };
};

export function ReviewsClient({
  event,
  reviews: initialReviews,
}: {
  event: { id: string; name: string; slug: string };
  reviews: Review[];
}) {
  const [reviews, setReviews] = useState(initialReviews);
  const [isPending, startTransition] = useTransition();
  const [filter, setFilter] = useState<"all" | "pending" | "approved" | "highlights">("all");

  const filtered = reviews.filter((r) => {
    if (filter === "pending") return r.status === "PENDING";
    if (filter === "approved") return r.status === "APPROVED";
    if (filter === "highlights") return r.isHighlighted;
    return true;
  });

  async function setStatus(reviewId: string, status: Review["status"]) {
    startTransition(async () => {
      const res = await fetch(`/api/admin/reviews/${reviewId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (res.ok) {
        setReviews((prev) =>
          prev.map((r) => (r.id === reviewId ? { ...r, status } : r))
        );
      }
    });
  }

  async function toggleHighlight(reviewId: string, isHighlighted: boolean) {
    startTransition(async () => {
      const res = await fetch(`/api/admin/reviews/${reviewId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isHighlighted }),
      });
      if (res.ok) {
        setReviews((prev) =>
          prev.map((r) => (r.id === reviewId ? { ...r, isHighlighted } : r))
        );
      }
    });
  }

  const stars = (n: number) => "\u2605".repeat(n) + "\u2606".repeat(5 - n);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <h1 className="text-xl md:text-2xl font-bold">Session Reviews — {event.name}</h1>
        <span className="text-sm text-muted-foreground">{reviews.length} total reviews</span>
      </div>

      <div className="flex flex-wrap gap-2">
        {(["all", "pending", "approved", "highlights"] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`px-3 py-2 text-sm rounded-md border min-h-[36px] ${
              filter === f ? "bg-primary text-primary-foreground" : "bg-background"
            }`}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)}
          </button>
        ))}
      </div>

      <div className="space-y-3">
        {filtered.map((review) => (
          <Card key={review.id} className={review.isHighlighted ? "border-amber-400" : ""}>
            <CardContent className="p-4">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-sm">{review.session.title}</p>
                  {review.session.speakerName && (
                    <p className="text-xs text-muted-foreground">{review.session.speakerName}</p>
                  )}
                  <p className="text-amber-500 mt-1">{stars(review.rating)}</p>
                  {review.comment && <p className="text-sm mt-2">{review.comment}</p>}
                  <p className="text-xs text-muted-foreground mt-1">
                    — {review.attendeeName || "Anonymous"}
                  </p>
                </div>
                <div className="flex gap-2 shrink-0">
                  <button
                    onClick={() =>
                      setStatus(review.id, review.status === "APPROVED" ? "PENDING" : "APPROVED")
                    }
                    disabled={isPending}
                    className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                      review.status === "APPROVED"
                        ? "bg-green-100 text-green-800"
                        : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {review.status === "APPROVED" ? "Approved" : "Approve"}
                  </button>
                  <button
                    onClick={() => toggleHighlight(review.id, !review.isHighlighted)}
                    disabled={isPending}
                    className={`px-3 py-1.5 text-xs rounded min-h-[36px] ${
                      review.isHighlighted
                        ? "bg-amber-100 text-amber-800"
                        : "bg-gray-100 text-gray-600"
                    }`}
                  >
                    {review.isHighlighted ? "\u2605 Highlight" : "\u2606 Highlight"}
                  </button>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
        {filtered.length === 0 && (
          <p className="text-center text-muted-foreground py-8">No reviews match this filter.</p>
        )}
      </div>
    </div>
  );
}

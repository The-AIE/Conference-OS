/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import Link from "next/link";
import {
  Users,
  Medal,
  HeartHandshake,
  GraduationCap,
  Repeat,
  HandHeart,
  CheckCircle2,
  type LucideIcon,
} from "lucide-react";

interface ScholarshipPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

const SCHOLARSHIP_CATEGORIES: Record<
  string,
  { title: string; description: string; Icon: LucideIcon }
> = {
  UNDERREPRESENTED_IN_TECH: {
    title: "Underrepresented in Tech",
    description:
      "For individuals from groups underrepresented in technology including women, BIPOC, LGBTQ+, and people with disabilities.",
    Icon: Users,
  },
  VETERAN: {
    title: "Veteran",
    description:
      "For military veterans transitioning to tech careers or looking to deepen their technical expertise.",
    Icon: Medal,
  },
  MILITARY_FAMILY: {
    title: "Military Family",
    description:
      "For active duty, reserve, and military family members seeking professional development in technology.",
    Icon: HeartHandshake,
  },
  STUDENT: {
    title: "Student",
    description:
      "For high school, undergraduate, and graduate students pursuing technology education.",
    Icon: GraduationCap,
  },
  CAREER_TRANSITION: {
    title: "Career Transition",
    description:
      "For professionals transitioning into technology from other industries.",
    Icon: Repeat,
  },
  NONPROFIT_PARTNER: {
    title: "Nonprofit Partner",
    description:
      "For employees of nonprofit organizations and social impact organizations.",
    Icon: HandHeart,
  },
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ eventSlug: string }>;
}) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({ where: { slug: eventSlug } });
  return {
    title: event ? `Scholarships — ${event.name}` : "Scholarships",
  };
}

export default async function ScholarshipPage({
  params,
}: ScholarshipPageProps) {
  const { eventSlug } = await params;
  const isAtai2027 = eventSlug === "all-things-ai-2027";
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: {
      id: true,
      name: true,
      scholarshipOpen: true,
    },
  });

  if (!event) {
    notFound();
  }
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900">
      <div className="max-w-6xl mx-auto px-4 py-12 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center mb-12">
          <h1 className="text-4xl sm:text-5xl font-bold text-slate-900 dark:text-white mb-4">
            {event.name}{" "}
            {isAtai2027 ? "Ada Lovelace Scholarships" : "Scholarships"}
          </h1>
          <p className="text-xl text-slate-600 dark:text-slate-300 mb-6">
            {isAtai2027
              ? "Ada Lovelace saw possibilities for computers beyond calculation. We see that same horizon in AI, and we want everyone to participate. These scholarships help students, career changers and people historically underrepresented in technology build practical skills."
              : "We believe in making tech events accessible to everyone. Our scholarships remove barriers and support diverse voices."}
          </p>

          {isAtai2027 && (
            <div className="mx-auto mb-8 max-w-3xl rounded-xl bg-nebula-50 p-6 text-left text-slate-800 dark:bg-slate-800 dark:text-slate-100">
              <p className="mb-3 text-lg font-semibold">
                1,000+ scholarships in 2026. 500 guaranteed in 2027.
              </p>
              <p>
                More scholarships may be available based on attendance and
                sponsorship. Sponsors fund seats; a nonprofit partner selects
                participants. Every sponsor is recognized for helping future AI
                leaders and a diverse North Carolina workforce take part.
              </p>
            </div>
          )}

          {!event.scholarshipOpen && (
            <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-900 rounded-lg p-4 mb-8 inline-block">
              <p className="text-amber-900 dark:text-amber-200 font-medium">
                Scholarship applications are currently closed. Check back soon!
                {isAtai2027 && (
                  <Link
                    href={`/events/${eventSlug}/save-the-date`}
                    className="ml-2 underline underline-offset-4"
                  >
                    Get application announcements
                  </Link>
                )}
              </p>
            </div>
          )}

          {event.scholarshipOpen && (
            <Link
              href={`/events/${eventSlug}/scholarships/apply`}
              className="inline-block bg-nebula-500 hover:bg-nebula-600 dark:bg-nebula-500 dark:hover:bg-nebula-500 text-white font-semibold py-3 px-8 rounded-lg transition-colors mb-8"
            >
              Apply Now
            </Link>
          )}
        </div>

        {/* Scholarship Categories Grid */}
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
          {Object.entries(SCHOLARSHIP_CATEGORIES).map(([key, category]) => {
            const Icon = category.Icon;
            return (
              <div
                key={key}
                className="bg-white dark:bg-slate-800 rounded-lg shadow-md hover:shadow-lg transition-shadow p-6 border border-slate-200 dark:border-slate-700"
              >
                <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-lg bg-nebula-50 text-nebula-600 dark:bg-nebula-500/10 dark:text-nebula-400">
                  <Icon className="h-6 w-6" aria-hidden="true" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-3">
                  {category.title}
                </h3>
                <p className="text-slate-600 dark:text-slate-300 text-sm leading-relaxed">
                  {category.description}
                </p>
              </div>
            );
          })}
        </div>

        {/* Additional Info Section */}
        <div className="mt-16 bg-nebula-50 dark:bg-blue-900/20 rounded-lg p-8 border border-nebula-200 dark:border-blue-900">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-4">
            What You Get
          </h2>
          <ul className="grid md:grid-cols-2 gap-4 text-slate-700 dark:text-slate-300">
            <li className="flex items-start">
              <CheckCircle2
                className="h-5 w-5 text-nebula-600 dark:text-blue-400 mr-3 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>Free admission to the full conference</span>
            </li>
            <li className="flex items-start">
              <CheckCircle2
                className="h-5 w-5 text-nebula-600 dark:text-blue-400 mr-3 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>
                {isAtai2027
                  ? "Conference sessions; training workshop access depends on the scholarship awarded"
                  : "Access to all sessions and workshops"}
              </span>
            </li>
            <li className="flex items-start">
              <CheckCircle2
                className="h-5 w-5 text-nebula-600 dark:text-blue-400 mr-3 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>Networking opportunities with industry professionals</span>
            </li>
            <li className="flex items-start">
              <CheckCircle2
                className="h-5 w-5 text-nebula-600 dark:text-blue-400 mr-3 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>Included meals and refreshments</span>
            </li>
          </ul>
        </div>

        {/* FAQ Section */}
        <div className="mt-16">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-8 text-center">
            Frequently Asked Questions
          </h2>
          <div className="space-y-6 max-w-3xl mx-auto">
            <div className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-slate-200 dark:border-slate-700">
              <h3 className="font-semibold text-slate-900 dark:text-white mb-2">
                When will I hear back about my application?
              </h3>
              <p className="text-slate-600 dark:text-slate-300 text-sm">
                We review applications on a rolling basis and typically respond
                within 5 business days. You&apos;ll receive updates via email.
              </p>
            </div>
            <div className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-slate-200 dark:border-slate-700">
              <h3 className="font-semibold text-slate-900 dark:text-white mb-2">
                Can I apply for multiple scholarship categories?
              </h3>
              <p className="text-slate-600 dark:text-slate-300 text-sm">
                You can only submit one application, but you can select the
                category that best describes your situation.
              </p>
            </div>
            <div className="bg-white dark:bg-slate-800 rounded-lg p-6 border border-slate-200 dark:border-slate-700">
              <h3 className="font-semibold text-slate-900 dark:text-white mb-2">
                Is there an application fee?
              </h3>
              <p className="text-slate-600 dark:text-slate-300 text-sm">
                No, scholarship applications are completely free to submit.
                There are no hidden fees or charges.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

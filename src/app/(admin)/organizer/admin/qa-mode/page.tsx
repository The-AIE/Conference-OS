/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { cookies } from "next/headers";
import { requireSiteAdmin } from "@/lib/event-permission";
import { isProductionAuthEnvironment } from "@/lib/clerk-production-keys";
import {
  isQaModeCookieActive,
  isQaModeQueryParamAllowed,
  QA_MODE_COOKIE,
} from "@/lib/qa/qa-mode";
import { countQaPages, QA_PAGE_TREE } from "@/lib/qa/page-tree";
import QaModeAdminClient from "./qa-mode-admin-client";

export const metadata = {
  title: "QA walkthrough",
  robots: { index: false, follow: false },
};

/**
 * Site-admin hub for QA walkthrough mode (#1059).
 *
 * Starts / stops the UI-only cos-qa-mode cookie for this browser so human
 * reviewers can open the top-drop panel without hunting for ?qa=1. Progress
 * stays client-local (localStorage) until a future schema session lands.
 */
export default async function AdminQaModePage() {
  await requireSiteAdmin();

  const store = await cookies();
  const active = isQaModeCookieActive(store.get(QA_MODE_COOKIE)?.value);
  const queryAllowed = isQaModeQueryParamAllowed(isProductionAuthEnvironment());
  const pageCount = countQaPages(QA_PAGE_TREE);

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link
            href="/organizer/admin"
            className="hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Site administration
          </Link>
          {" · "}
          QA walkthrough
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">QA walkthrough</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Turn on the top-drop feedback panel for this browser so you can walk
          the product, mark pages reviewed, and file structured feedback that
          lands in{" "}
          <Link
            href="/organizer/bug-reports"
            className="text-blue-300 underline-offset-2 hover:underline"
          >
            Bug reports
          </Link>
          . Fail-closed off by default; cookie is UI-only (never auth) (#1059).
        </p>
      </div>

      <QaModeAdminClient
        active={active}
        queryParamAllowed={queryAllowed}
        pageCount={pageCount}
      />
    </div>
  );
}

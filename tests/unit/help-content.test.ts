/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GET } from "../../src/app/api/docs/route";
import HelpPage from "../../src/app/help/page";
import HelpGuidePage from "../../src/app/help/[guide]/page";
import { HelpDocument } from "../../src/components/help-document";
import {
  HELP_GUIDES,
  listUnregisteredUserGuideFiles,
  readHelpGuide,
} from "../../src/lib/help-content";
import {
  extractHelpSection,
  extractHelpTableOfContents,
  listContextualHelpEntries,
} from "../../src/lib/contextual-help";

describe("version-matched help corpus", () => {
  it("has a unique, readable Markdown source for every required audience", async () => {
    expect(HELP_GUIDES.map(({ slug }) => slug)).toEqual(
      expect.arrayContaining([
        "organizer",
        "event-setup",
        "program-operations",
        "audience-operations",
        "crm-partners-support",
        "outreach-reporting",
        "operations-admin",
        "attendee",
        "speaker",
        "sponsor",
        "reviewer",
        "promoter",
        "self-hosting",
      ]),
    );
    expect(new Set(HELP_GUIDES.map(({ slug }) => slug)).size).toBe(
      HELP_GUIDES.length,
    );

    for (const metadata of HELP_GUIDES) {
      const guide = await readHelpGuide(metadata.slug);
      expect(guide?.content).toMatch(/^#\s+\S/m);
      expect(guide?.content.length).toBeGreaterThan(300);
    }
  });

  it("registers every docs/user/*.md file in the central manual index", async () => {
    expect(await listUnregisteredUserGuideFiles()).toEqual([]);
  });

  it("renders an index whose links resolve to every registered guide with a TOC", async () => {
    const result = await HelpPage();
    expect(result.type).toBe("main");

    const indexHtml = renderToStaticMarkup(result);
    expect(indexHtml).toContain("ConferenceOS manual");
    expect(indexHtml).toContain("Manual chapters");
    for (const guide of HELP_GUIDES) {
      expect(indexHtml).toContain(`href="/help/${guide.slug}"`);
      expect(indexHtml).toContain(`id="guide-${guide.slug}"`);
      const source = await readHelpGuide(guide.slug);
      const toc = extractHelpTableOfContents(source?.content ?? "");
      const section = toc.find((entry) => entry.level === 2);
      if (section) {
        expect(indexHtml).toContain(`href="/help/${guide.slug}#${section.id}"`);
      }
      const documentTitle = /^#\s+(.+)$/m.exec(source?.content ?? "")?.[1];
      const guideHtml = renderToStaticMarkup(
        await HelpGuidePage({ params: Promise.resolve({ guide: guide.slug }) }),
      );
      expect(guideHtml).toContain("<article");
      expect(guideHtml).toContain("On this page");
      expect(documentTitle).toBeTruthy();
      expect(guideHtml).toContain(documentTitle);
    }
  });

  it("renders supported Markdown without treating source text as HTML", () => {
    const html = renderToStaticMarkup(
      createElement(HelpDocument, {
        content:
          "# Safe guide\n\nUse **verified** `<script>alert(1)</script>` text and reject [unsafe](javascript:alert(1)) plus [protocol-relative](//evil.example).\n\n- One item",
      }),
    );
    expect(html).toContain("<h1");
    expect(html).toContain("<strong");
    expect(html).toContain("<ul");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('id="safe-guide"');
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="#"');
  });

  it("only emits in-app help links for registered user guides", async () => {
    const registeredSlugs = new Set(HELP_GUIDES.map(({ slug }) => slug));

    for (const guide of HELP_GUIDES) {
      const source = await readHelpGuide(guide.slug);
      const html = renderToStaticMarkup(
        createElement(HelpDocument, { content: source?.content ?? "" }),
      );
      const emittedHelpSlugs = [
        ...html.matchAll(/href="\/help\/([^/"#?]+)(?:#[^"]*)?"/g),
      ].map((match) => match[1]);

      for (const slug of emittedHelpSlugs) {
        expect(
          registeredSlugs.has(slug as (typeof HELP_GUIDES)[number]["slug"]),
          `${guide.slug} emits an unregistered /help/${slug} link`,
        ).toBe(true);
      }
    }

    const selfHosting = await readHelpGuide("self-hosting");
    const selfHostingHtml = renderToStaticMarkup(
      createElement(HelpDocument, { content: selfHosting?.content ?? "" }),
    );
    expect(selfHostingHtml).not.toContain('href="/help/deployment"');
    expect(selfHostingHtml).not.toContain('href="/help/production-setup"');

    const agents = await readHelpGuide("using-agents");
    const agentsHtml = renderToStaticMarkup(
      createElement(HelpDocument, { content: agents?.content ?? "" }),
    );
    expect(agentsHtml).not.toContain('href="/help/mcp-rbac"');
    expect(agentsHtml).not.toContain('href="/plugins/conference-os-admin/"');
  });

  it("renders handbook tables, guide links, screenshots, and wrapped list items", async () => {
    const handbook = await readHelpGuide("handbook");
    const html = renderToStaticMarkup(
      createElement(HelpDocument, { content: handbook?.content ?? "" }),
    );

    expect(html).toContain("<table");
    for (const guide of HELP_GUIDES.filter(({ slug }) => slug !== "handbook")) {
      expect(html).toContain(`href="/help/${guide.slug}"`);
    }
    expect(html).toContain(
      'alt="ConferenceOS Demo Mode event and role picker"',
    );
    expect(html).toContain(
      "%2Fhelp%2Fimages%2F1.0%2Fdemo-mode-event-picker.jpg",
    );
    expect(html).toContain("<ol");
    expect(html).toContain(
      "The organizer creates an event, configures branding",
    );
    expect(html).not.toContain("![");
    expect(html).not.toContain("| Role or task");
  });

  it("renders fenced commands and preserves underscored identifiers", async () => {
    const selfHosting = await readHelpGuide("self-hosting");
    const selfHostingHtml = renderToStaticMarkup(
      createElement(HelpDocument, { content: selfHosting?.content ?? "" }),
    );
    expect(selfHostingHtml).toContain("<pre");
    expect(selfHostingHtml).toContain('data-language="bash"');
    expect(selfHostingHtml).toContain("npm run auth:boundary:check");
    expect(selfHostingHtml).not.toContain("```");

    const agents = await readHelpGuide("using-agents");
    const agentsHtml = renderToStaticMarkup(
      createElement(HelpDocument, { content: agents?.content ?? "" }),
    );
    expect(agentsHtml).toContain("cos_admin");
    expect(agentsHtml).toContain("create_api_key");
    expect(agentsHtml).not.toContain("<em>admin");
    expect(agentsHtml).toMatch(
      /<strong[^>]*><code[^>]*>conference-os-admin@conference-os<\/code><\/strong>/,
    );
    expect(agentsHtml).toMatch(
      /<strong[^>]*><code[^>]*>\/conference-os-admin:cos-admin<\/code><\/strong>/,
    );
    expect(agentsHtml).toMatch(
      /<strong[^>]*><code[^>]*>get_design_contract<\/code><\/strong>/,
    );
    expect(agentsHtml).toContain('<ol start="3"');
    expect(agentsHtml).toContain('<ol start="4"');
    const exampleQuote = /<blockquote[^>]*>([\s\S]*?)<\/blockquote>/.exec(
      agentsHtml,
    );
    expect(exampleQuote?.[1].match(/<p>/g)).toHaveLength(8);
  });

  it("pins the account-free self-hosting rehearsal commands and success proof", async () => {
    const selfHosting = await readHelpGuide("self-hosting");
    const content = selfHosting?.content ?? "";

    expect(content).toContain(`export POSTGRES_BIN="$(pg_config --bindir)"
   test -x "$POSTGRES_BIN/initdb"
   test -x "$POSTGRES_BIN/pg_ctl"
   test -x "$POSTGRES_BIN/createdb"
   LOCAL_POSTGRES_DIR="$(mktemp --directory --tmpdir conferenceos-postgres.XXXXXX)"
   export LOCAL_POSTGRES_DIR
   case "$LOCAL_POSTGRES_DIR/" in
     "$PWD/"*) rmdir "$LOCAL_POSTGRES_DIR"; echo "Temporary directory is inside the checkout" >&2; exit 1 ;;
   esac
   touch "$LOCAL_POSTGRES_DIR/.conferenceos-local-cluster"
   export PGDATA="$LOCAL_POSTGRES_DIR/data"
   export PGSOCKET="$LOCAL_POSTGRES_DIR/socket"
   mkdir --mode=700 "$PGSOCKET"
   export PGPORT=55432
   export PGUSER="$(id -un)"
   "$POSTGRES_BIN/initdb" --pgdata="$PGDATA" --auth-local=trust --auth-host=trust
   "$POSTGRES_BIN/pg_ctl" --pgdata="$PGDATA" --log="$LOCAL_POSTGRES_DIR/server.log" \\
     --options="-p $PGPORT -h 127.0.0.1 -k $PGSOCKET" start
   "$POSTGRES_BIN/createdb" --host=127.0.0.1 --port="$PGPORT" conferenceos
   export DATABASE_URL="postgresql://$PGUSER@127.0.0.1:$PGPORT/conferenceos"`);
    expect(content).not.toContain(`export PGDATA="$PWD/.postgres-data"`);
    expect(content).toContain(`test "$PGDATA" = "$LOCAL_POSTGRES_DIR/data"
   test "$PGSOCKET" = "$LOCAL_POSTGRES_DIR/socket"
   test -O "$LOCAL_POSTGRES_DIR"
   test -f "$LOCAL_POSTGRES_DIR/.conferenceos-local-cluster"
   rm -rf -- "$LOCAL_POSTGRES_DIR"`);
    expect(content).toContain(`unset DATABASE_URL DIRECT_URL
   npx prisma generate
   npx prisma migrate deploy`);
    expect(content).toContain(
      `env -i PATH="$PATH" node --env-file=.env --import tsx scripts/seed-demo.ts`,
    );
    expect(content).toContain(`unset DATABASE_URL DIRECT_URL
   npm run dev`);
    expect(content).toContain(`export LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export LOCAL_REHEARSAL_NEXTAUTH_SECRET="$(openssl rand -base64 32)"`);
    expect(content).toContain(`npm ci
DATABASE_URL="$RESTORE_DATABASE_URL" npx prisma migrate deploy
export LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export LOCAL_REHEARSAL_NEXTAUTH_SECRET="$(openssl rand -base64 32)"
DATABASE_URL="$RESTORE_DATABASE_URL" \\
NEXT_PUBLIC_APP_URL='http://localhost:3112' \\
SECRETS_ENCRYPTION_KEY="$LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY" \\
NEXTAUTH_SECRET="$LOCAL_REHEARSAL_NEXTAUTH_SECRET" \\
  npm run build
DATABASE_URL="$RESTORE_DATABASE_URL" \\
NEXT_PUBLIC_APP_URL='http://localhost:3112' \\
SECRETS_ENCRYPTION_KEY="$LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY" \\
NEXTAUTH_SECRET="$LOCAL_REHEARSAL_NEXTAUTH_SECRET" \\
PORT=3112 npm start`);
    expect(content).toContain(`curl --fail --show-error --silent --output /dev/null \\
  http://localhost:3112/events/conferenceos-demo
curl --fail --show-error --silent --output /dev/null \\
  http://localhost:3112/events/conferenceos-demo/schedule
psql "$RESTORE_DATABASE_URL" --set=ON_ERROR_STOP=1 <<'SQL'
SELECT
  (SELECT count(*) FROM "Event") AS events,
  (SELECT count(*) FROM "Session") AS sessions,
  (SELECT count(*) FROM "TicketType") AS ticket_types,
  ((SELECT count(*) FROM "Event") > 0
    AND (SELECT count(*) FROM "Session") > 0
    AND (SELECT count(*) FROM "TicketType") > 0) AS counts_ok
\\gset proof_
\\echo Event=:proof_events Session=:proof_sessions TicketType=:proof_ticket_types
\\if :proof_counts_ok
\\else
  \\echo 'Account-free proof failed: every count must be positive.'
  \\quit 1
\\endif
SQL`);
    expect(content).toContain(
      "Those two public routes plus nonzero counts for all three non-PII fixture tables\nare the complete account-free success proof.",
    );
    expect(content).toContain(
      "Organizer sign-in is an additional\ncheck only when Clerk is already configured; it is not part of this\nprovider-free rehearsal.",
    );
    expect(content).toContain(`export SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export NEXTAUTH_SECRET="$(openssl rand -base64 32)"
env -i PATH="$PATH" \\
  SECRETS_ENCRYPTION_KEY="$SECRETS_ENCRYPTION_KEY" \\
  NEXTAUTH_SECRET="$NEXTAUTH_SECRET" \\
  node --env-file=.env --import tsx scripts/bootstrap.ts`);
    expect(content).toContain(`curl --fail --show-error --silent --output /dev/null \\
  http://localhost:3111/events/conferenceos-demo
curl --fail --show-error --silent --output /dev/null \\
  http://localhost:3111/events/conferenceos-demo/schedule
psql "$DATABASE_URL" --set=ON_ERROR_STOP=1 <<'SQL'
SELECT
  (SELECT count(*) FROM "Event") AS events,
  (SELECT count(*) FROM "Session") AS sessions,
  (SELECT count(*) FROM "TicketType") AS ticket_types,
  ((SELECT count(*) FROM "Event") > 0
    AND (SELECT count(*) FROM "Session") > 0
    AND (SELECT count(*) FROM "TicketType") > 0) AS counts_ok
\\gset proof_
\\echo Event=:proof_events Session=:proof_sessions TicketType=:proof_ticket_types
\\if :proof_counts_ok
\\else
  \\echo 'Account-free proof failed: every count must be positive.'
  \\quit 1
\\endif
SQL`);
    expect(content).toContain(
      "Both public routes must succeed and all three non-PII fixture counts must be\n   nonzero. That is the complete provider-free success criterion.",
    );
  });

  it("renders every corpus backtick only inside code markup", async () => {
    for (const guide of HELP_GUIDES) {
      const source = await readHelpGuide(guide.slug);
      const html = renderToStaticMarkup(
        createElement(HelpDocument, { content: source?.content ?? "" }),
      );
      const withoutCode = html.replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, "");
      expect(withoutCode, `${guide.slug} emits a raw backtick`).not.toContain(
        "`",
      );
    }
  });

  it("advances past supported and unsupported fenced-code info strings", () => {
    const html = renderToStaticMarkup(
      createElement(HelpDocument, {
        content:
          "# Fences\n\n```c++\nint main() {}\n```\n\n```bash copy\nnpm test\n```\n\nDone.",
      }),
    );
    expect(html).toContain('data-language="c++"');
    expect(html).toContain('data-language="bash copy"');
    expect(html).toContain("Done.");
  });

  it("resolves every contextual-help section against its registered guide", async () => {
    for (const entry of listContextualHelpEntries()) {
      const guide = await readHelpGuide(entry.guide);
      expect(guide, `${entry.feature} has no registered guide`).not.toBeNull();
      expect(
        extractHelpSection(guide?.content ?? "", entry.section),
        `${entry.feature} points at missing ${entry.guide}#${entry.section}`,
      ).not.toBeNull();
    }
  });

  it("serves a public JSON index at /api/docs", async () => {
    const response = await GET(new NextRequest("http://localhost/api/docs"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.guides).toHaveLength(HELP_GUIDES.length);
    expect(body.guides[0]).not.toHaveProperty("file");
  });

  it("serves one guide and rejects unknown guide names", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/docs?guide=attendee"),
    );
    const body = await response.json();
    expect(body.guide.slug).toBe("attendee");
    expect(body.guide.content).toContain("# Attendee guide");

    const missing = await GET(
      new NextRequest("http://localhost/api/docs?guide=../../secret"),
    );
    expect(missing.status).toBe(404);
  });

  it.each([
    [
      "event-sponsorship",
      "/help/crm-partners-support#create-and-fulfill-a-sponsorship",
      "## Create and fulfill a sponsorship",
    ],
    [
      "event-schedule",
      "/help/program-operations#build-the-schedule",
      "## Build the schedule",
    ],
    ["public-scholarships", "/help/attendee#scholarships", "## Scholarships"],
    ["public-recap", "/help/attendee#event-recap", "## Event recap"],
    [
      "attendee-report",
      "/help/outreach-reporting#share-a-tokenized-report-safely",
      "## Share a tokenized report safely",
    ],
    [
      "reviewer-portal",
      "/help/reviewer#reviewer-overview",
      "## Reviewer overview",
    ],
    [
      "promoter-portal",
      "/help/promoter#promoter-overview",
      "## Promoter overview",
    ],
  ])(
    "serves only the allowlisted Markdown section for %s",
    async (feature, href, heading) => {
      const response = await GET(
        new NextRequest(`http://localhost/api/docs?feature=${feature}`),
      );
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.help.feature).toBe(feature);
      expect(body.help.href).toBe(href);
      expect(body.help.content).toContain(heading);
      expect(body.help.content.match(/^##\s+/gm)).toHaveLength(1);
    },
  );

  it("serves the past-event records article as /profile help (#2001)", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost/api/docs?feature=profile-past-event-records",
      ),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.help.guide).toBe("past-event-records");
    expect(body.help.href).toBe(
      "/help/past-event-records#we-added-you-from-a-past-event-how-to-update-your-details",
    );
    const content: string = body.help.content;
    expect(content).toContain(
      "# We added you from a past event: how to update your details",
    );
    for (const heading of [
      "## Sign in with the email we have",
      "## Add and verify your other emails",
      "## What gets linked today",
      "## Your details on speaker pages",
    ]) {
      expect(content).toContain(heading);
    }
    expect(content).toContain("Registrations:");
    expect(content).toContain("CFP submissions:");
    expect(content).toContain("Speaker records:");
    expect(content).not.toContain("Coming soon");
    expect(content).toContain("An event organizer links your speaker record");
    expect(content.replace(/\s+/g, " ")).toContain(
      "the proposal's email is verified on your account",
    );
    expect(content).toContain("won't replace the details you");
    expect(content).toContain("never used to link records");
  });

  it("serves the organizer speaker account link steps as schedule help (#2001)", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/docs?feature=event-schedule"),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    const content: string = body.help.content;
    expect(content).toContain("## Build the schedule");
    expect(content).toContain("### Link a speaker to their account");
    expect(content).toContain("**Account email**");
    expect(content.match(/^##\s+/gm)).toHaveLength(1);
  });

  it("rejects unknown contextual feature identifiers", async () => {
    const missing = await GET(
      new NextRequest("http://localhost/api/docs?feature=../../organizer"),
    );
    expect(missing.status).toBe(404);
  });
});

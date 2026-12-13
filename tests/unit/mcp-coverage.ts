/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { isDeniedMcpTool } from "../../src/lib/mcp-acl";
export const REQUIRED_TOP_LEVEL_AREAS = [
  "admin",
  "compliance",
  "events",
  "health",
  "legal",
  "organization",
  "reviews",
  "support",
  "venues",
] as const;
type GapBinding = { route: string; operations: readonly string[] };
type ReviewedOpenGapIssue = {
  state: "OPEN" | "CLOSED";
  title: string;
  url: string;
  verifiedAt: string;
  bindings: readonly GapBinding[];
};
type GapContract = { title: string; bindings: readonly GapBinding[] };
const binding = (route: string, ...operations: string[]): readonly GapBinding[] => [{ route, operations }];
export const REVIEWED_GAP_CONTRACTS: ReadonlyMap<number, GapContract> = new Map([
  [139, { title: "MCP: add a read-only list_admins tool (install-wide roles, event members and API-key principals in one view)", bindings: binding("admin/users", "list privileged principals") }],
  [152, { title: "MCP: read and manage ticket types and discount codes", bindings: [...binding("events/[slug]/discount-codes", "manage discount codes"), ...binding("events/[slug]/tickets", "manage ticket types")] }],
  [155, { title: "MCP: read registrations, attendees, orders and check-in; guarded check-in and confirmation writes", bindings: [
    ...binding("events/[slug]/attendance", "read attendance"), ...binding("events/[slug]/attendance/export", "export attendance"),
    ...binding("events/[slug]/checkin", "check in attendees"), ...binding("events/[slug]/invites", "manage invite lists"),
    ...binding("events/[slug]/invites/[listId]", "manage invite-list members"), ...binding("events/[slug]/registrations", "manage registrations"),
    ...binding("events/[slug]/scholarships", "manage scholarship applications"),
  ] }],
  [161, { title: "MCP: sponsorship read tools (tiers, sponsor detail, booth spaces, benefit status)", bindings: binding("events/[slug]/sponsorship", "read sponsorship inventory and status") }],
  [162, { title: "MCP: sponsorship tier, sponsor attachment and benefit-status writes with a dedicated pricing scope", bindings: binding("events/[slug]/sponsorship", "write tiers, sponsor attachments, and benefit status") }],
  [163, { title: "MCP: booth assignment and sponsor comp-ticket issuance", bindings: binding("events/[slug]/sponsorship", "assign booths and issue comp tickets") }],
  [167, { title: "MCP: draft and preview broadcasts, and schedule them once scheduled sending exists (no immediate send)", bindings: binding("events/[slug]/messaging", "draft, preview, and schedule broadcasts") }],
  [168, { title: "MCP: support desk tools beyond listing cases (read thread, assign, status, note, draft reply, route)", bindings: [...binding("events/[slug]/support", "seed default support queues", "create saved support views", "delete saved support views"), ...binding("events/[slug]/support/cases/[caseId]", "manage support case"), ...binding("events/[slug]/support/settings", "manage support routing")] }],
  [171, { title: "MCP: tools for volunteers, vendors, offsite events, community and media partners, media resources and virtual sessions", bindings: ["community-partners", "media", "media-partners", "offsite-events", "vendors", "virtual", "volunteers"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`manage ${area}`] })) }],
  [175, { title: "MCP: read-only reports, revenue, traffic, activity and CE-readiness tools", bindings: [...["activity", "analytics", "ce-readiness", "reports", "revenue", "traffic"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`read ${area}`] })), ...binding("events/[slug]/reports/export", "export reports")] }],
  [178, { title: "MCP: reviews, testimonials, pull-quotes and session feedback moderation", bindings: [...["moderation", "pull-quotes", "reviews"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`manage ${area}`] })), ...binding("reviews", "manage site reviews")] }],
  [182, { title: "MCP: projects, tasks and event-plan tools", bindings: [...binding("events/[slug]/projects", "manage projects, tasks, milestones, and event plan"), ...binding("events/[slug]/projects/[projectId]", "manage project detail, tasks, and milestones"), ...binding("events/[slug]/projects/team", "manage project team")] }],
  [186, { title: "MCP: integration status, event navigation and webhook subscriptions (tracking; no secrets over MCP)", bindings: ["esp", "integrations", "navigation"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`manage event ${area}`] })) }],
  [208, { title: "CRM MCP: write tools for create, update, link, import and archive, plus list reads", bindings: [...binding("events/[slug]/crm", "list and manage CRM people"), ...binding("events/[slug]/crm/import", "import CRM records"), ...binding("events/[slug]/crm/orgs", "list CRM organizations and deals"), ...binding("events/[slug]/crm/people/[kind]/[id]", "manage CRM subject detail"), ...binding("events/[slug]/crm/pipeline", "manage sponsorship pipeline"), ...binding("events/[slug]/crm/pipeline/deals/[eventSponsorId]", "manage sponsorship deal detail")] }],
  [736, { title: "MCP coverage gap: admin/badges catalog operations", bindings: binding("admin/badges", "manage badge catalog") }],
  [738, { title: "MCP coverage gap: paid promotions operations", bindings: binding("events/[slug]/promotions", "manage paid promotions") }],
  [739, { title: "MCP coverage gap: organization homepage campaign phases", bindings: binding("organization/homepage/campaign", "manage campaign phases") }],
  [740, { title: "MCP coverage gap: session recap generate, edit, publish, and export", bindings: binding("events/[slug]/recap", "generate, edit, publish, and export recaps") }],
  [741, { title: "MCP coverage gap: organization site-profile settings", bindings: binding("organization", "manage site profile settings") }],
  [742, { title: "MCP coverage gap: site navigation editor operations", bindings: binding("admin/navigation", "manage site navigation rows") }],
  [743, { title: "MCP coverage gap: event settings surfaces", bindings: binding("events/[slug]/settings", "manage all event settings surfaces") }],
  [744, { title: "MCP coverage gap: CRM collision decisions", bindings: binding("events/[slug]/crm/collisions", "list and decide CRM collisions") }],
  [745, { title: "MCP coverage gap: saved-segment lifecycle and export", bindings: [...binding("events/[slug]/segments", "create, update, delete, query, evaluate, and push segments"), ...binding("events/[slug]/segments/export", "export segment matches")] }],
  [746, { title: "MCP coverage gap: speaker-card QA and export", bindings: binding("events/[slug]/speaker-cards", "QA-filter and download existing speaker cards") }],
  [747, { title: "MCP coverage gap: site-wide sponsor support inbox", bindings: binding("support/sponsors", "read cross-event sponsor support and assign unrouted mail") }],
  [748, { title: "MCP coverage gap: remaining sponsorship manager operations", bindings: binding("events/[slug]/sponsorship", "manage benefits, add-ons, booth catalog, sponsor details, inventory, revocation, and invitations") }],
  [749, { title: "MCP coverage gap: remaining project and plan-of-record operations", bindings: [...binding("events/[slug]/projects", "manage playbook templates and plan-of-record data"), ...binding("events/[slug]/projects/[projectId]", "manage project ordering, team, attachments, reanchoring, and plan history")] }],
  [750, { title: "MCP coverage gap: remaining karma catalog operations", bindings: binding("admin/karma", "delete and seed karma activities") }],
  [751, { title: "MCP coverage gap: complete CFP management and review operations", bindings: [...binding("events/[slug]/cfp", "manage CFP lifecycle, reviewers, communication, and export"), ...binding("events/[slug]/cfp/review", "score and annotate CFP reviews")] }],
  [752, { title: "MCP coverage gap: complete expense board lifecycle", bindings: binding("events/[slug]/expenses", "manage complete expense category and item lifecycle") }],
  [753, { title: "MCP coverage gap: complete schedule management operations", bindings: binding("events/[slug]/schedule", "manage complete schedule, material, publication, and signup lifecycle") }],
  [754, { title: "MCP coverage gap: remaining CRM workspace and sponsorship-deal operations", bindings: ["crm", "crm/people/[kind]/[id]", "crm/pipeline", "crm/pipeline/deals/[eventSponsorId]"].map((area) => ({ route: `events/[slug]/${area}`, operations: ["complete residual CRM route operations"] })) }],
  [755, { title: "MCP coverage gap: venue deletion, layouts, and booth catalog", bindings: binding("venues", "manage venue deletions, layouts, and booth catalog") }],
]);
export const REVIEWED_OPEN_GAP_ISSUES: ReadonlyMap<number, ReviewedOpenGapIssue> = new Map(
  [...REVIEWED_GAP_CONTRACTS].map(([number, contract]) => [number, {
    ...contract, state: "OPEN" as const,
    url: `https://github.com/The-AIE/Conference-OS/issues/${number}`,
    verifiedAt: "2026-12-13",
  }]),
);
type ToolCoverage = { tools: readonly string[]; operations: readonly string[] };
const toolCoverage = (tools: string[], ...operations: string[]): ToolCoverage => ({ tools, operations });
export const REVIEWED_TOOL_COVERAGE: ReadonlyMap<string, ToolCoverage> = new Map([
  [".", toolCoverage(["list_all_events"], "list available events")],
  ["admin/announcement", toolCoverage(["get_site_announcement", "update_site_announcement"], "read and update site announcement")],
  ["admin/updates", toolCoverage(["install_status", "promote_install"], "read and promote installation")],
  ["events", toolCoverage(["list_all_events", "create_event"], "list and create events")],
  ["events/[slug]", toolCoverage(["get_event_info"], "read event overview")],
  ["events/new", toolCoverage(["create_event"], "create event")],
  ["legal", toolCoverage(["list_legal_documents", "upsert_legal_document"], "manage legal documents")],
  ["organization/homepage", toolCoverage(["update_organization_homepage", "add_homepage_section", "set_homepage_order", "update_homepage_section_config"], "manage organization homepage")],
]);
const REVIEWED_EXEMPTIONS = new Map([
  ["admin/system", "Reads this deployment's version, commit SHA, environment, and git ref for direct human troubleshooting; deployment identity inspection remains a site-admin diagnostic workflow."],
  ["events/[slug]/search", "Searches this event's sessions, registrations, sponsors, CFP submissions, expenses, and vendors, including registration data; this cross-record navigation read remains human-only so an organizer reviews potentially personal results in the authenticated event UI."],
]);
const EXEMPTION_PLACEHOLDERS = new Set([
  "n/a",
  "na",
  "todo",
  "tbd",
  "later",
  "future",
  "not yet",
  "not currently exposed",
  "not applicable",
  "to be determined",
  "will add later",
  "not exposed yet",
]);

const ORGANIZER_ROUTE_FILES = new Set(
  ["js", "jsx", "ts", "tsx"].flatMap((extension) => [
    `page.${extension}`, `route.${extension}`,
  ]),
);

function isPlaceholderExemption(reason: string): boolean {
  const normalized = reason
    .trim()
.toLowerCase()
.replace(/^(n[\W_]*a|t[\W_]*b[\W_]*d|t[\W_]*o[\W_]*d[\W_]*o)\b/, (token) => token.replace(/[\W_]/g, ""))
.replace(/\s+/g, " ")
    .replace(/[.!?;:,]+$/g, "");
  if (EXEMPTION_PLACEHOLDERS.has(normalized)) return true;

  return [
    /^(?:todo|tbd)(?:\b|\s*[-:])/,
    /^n\s*\/?\s*a(?:\b|\s*[-:])/,
    /^not\s+(?:yet|currently)\s+exposed\b/,
    /^(?:not applicable|to be determined|will add later|later)\b/,
  ].some((pattern) => pattern.test(normalized));
}

function urlSegments(
  segments: readonly string[],
  directoryName: string,
  organizerUrlPrefix: string,
): string[] | null {
  const intercept = ["(..)(..)", "(...)", "(..)", "(.)"].find(
    (marker) =>
      directoryName.startsWith(marker) && directoryName.length > marker.length,
  );
  if (intercept) {
    const target = directoryName.slice(intercept.length);
    if (intercept === "(.)") return [...segments, target];
    if (intercept === "(..)") return [...segments.slice(0, -1), target];
    if (intercept === "(..)(..)") return [...segments.slice(0, -2), target];
    const absolute = target.split("/").filter(Boolean);
    return absolute[0] === organizerUrlPrefix ? absolute.slice(1) : null;
  }
  if (
    directoryName.startsWith("@") ||
    (directoryName.startsWith("(") && directoryName.endsWith(")"))
  ) {
    return [...segments];
  }
  return [...segments, directoryName];
}

export type CoverageValidationOptions = {
  requiredTopLevelAreas?: readonly string[];
  reviewedOpenGapIssues?: ReadonlyMap<number, ReviewedOpenGapIssue>;
  requireAllReviewedGapIssuesUsed?: boolean;
  enforceReviewedToolCoverage?: boolean;
  verificationDate?: string;
};

const MAX_VERIFICATION_AGE_DAYS = 7;

function parseDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
    ? timestamp
    : null;
}

type SourceValue =
  | { kind: "object"; entries: { key: string; value: SourceValue }[] }
  | { kind: "other" };

function parseSourceOrder(raw: string): SourceValue {
  let index = 0;

  function skipWhitespace(): void {
    while (/\s/.test(raw[index] ?? "")) index += 1;
  }

  function readString(): string {
    const start = index;
    index += 1;
    while (index < raw.length) {
      if (raw[index] === "\\") {
        index += 2;
        continue;
      }
      if (raw[index] === '"') {
        index += 1;
        return JSON.parse(raw.slice(start, index)) as string;
      }
      index += 1;
    }
    throw new Error("unterminated JSON string");
  }

  function readValue(): SourceValue {
    skipWhitespace();
    if (raw[index] === "{") return readObject();
    if (raw[index] === "[") {
      index += 1;
      skipWhitespace();
      while (raw[index] !== "]") {
        readValue();
        skipWhitespace();
        if (raw[index] === ",") {
          index += 1;
          continue;
        }
        break;
      }
      index += 1;
      return { kind: "other" };
    }
    if (raw[index] === '"') {
      readString();
      return { kind: "other" };
    }
    while (index < raw.length && !/[\s,}\]]/.test(raw[index] ?? "")) index += 1;
    return { kind: "other" };
  }

  function readObject(): SourceValue {
    const entries: { key: string; value: SourceValue }[] = [];
    index += 1;
    skipWhitespace();
    while (raw[index] !== "}") {
      const key = readString();
      skipWhitespace();
      index += 1;
      const value = readValue();
      entries.push({ key, value });
      skipWhitespace();
      if (raw[index] === ",") {
        index += 1;
        skipWhitespace();
        continue;
      }
      break;
    }
    index += 1;
    return { kind: "object", entries };
  }

  return readValue();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateMcpCoverage(
  raw: string,
  routeKeys: readonly string[],
  toolRegistry: Pick<ReadonlyMap<string, unknown>, "has">,
  options: CoverageValidationOptions = {},
): string[] {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ["manifest must be valid JSON"];
  }

  if (!isRecord(parsed)) return ["manifest must be one top-level JSON object"];

  const source = parseSourceOrder(raw);
  if (source.kind !== "object")
    return ["manifest must be one top-level JSON object"];

  const manifestKeys = source.entries.map(({ key }) => key);
  const manifestKeySet = new Set(manifestKeys);
  const duplicateKeys = manifestKeys.filter(
    (key, index) => manifestKeys.indexOf(key) !== index,
  );
  for (const key of [...new Set(duplicateKeys)].sort()) {
    errors.push(`duplicate route key: ${key}`);
  }
  const routeOccurrences = new Map<string, number>();
  for (const { key: route, value } of source.entries) {
    const occurrence = (routeOccurrences.get(route) ?? 0) + 1;
    routeOccurrences.set(route, occurrence);
    if (value.kind !== "object") continue;
    const keys = value.entries.map(({ key }) => key);
    for (const key of [...new Set(keys.filter((item, index) => keys.indexOf(item) !== index))].sort()) {
      const label = manifestKeys.filter((item) => item === route).length > 1
        ? `${route}[${occurrence}]`
        : route;
      errors.push(`${label}: duplicate coverage key: ${key}`);
    }
  }

  const sortedManifestKeys = [...manifestKeys].sort();
  if (JSON.stringify(manifestKeys) !== JSON.stringify(sortedManifestKeys)) {
    errors.push("manifest route keys must be sorted");
  }

  const sortedRouteKeys = [...routeKeys].sort();
  const routeKeySet = new Set(routeKeys);
  if (sortedRouteKeys.length === 0)
    errors.push("route traversal found zero organizer pages");
  if (new Set(sortedRouteKeys).size !== sortedRouteKeys.length) {
    errors.push("route traversal returned duplicate organizer routes");
  }

  for (const area of options.requiredTopLevelAreas ??
    REQUIRED_TOP_LEVEL_AREAS) {
    if (
      !sortedRouteKeys.some((key) => key === area || key.startsWith(`${area}/`))
    ) {
      errors.push(`route traversal missed required top-level area: ${area}`);
    }
  }

  for (const route of routeKeySet) {
    if (!Object.hasOwn(parsed, route))
      errors.push(`missing route key: ${route}`);
  }
  for (const route of manifestKeySet) {
    if (!routeKeySet.has(route)) errors.push(`stale route key: ${route}`);
  }

  const reviewedGapIssues =
    options.reviewedOpenGapIssues ?? REVIEWED_OPEN_GAP_ISSUES;
  const usedGapIssues = new Set<number>();
  const verificationTimestamp = parseDate(
    options.verificationDate ?? new Date().toISOString().slice(0, 10),
  ) as number;
  const seenBindings = new Set<string>();
  for (const [issueNumber, metadata] of reviewedGapIssues) {
    const contract = REVIEWED_GAP_CONTRACTS.get(issueNumber);
    if (!contract) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has no route-operation contract`);
      continue;
    }
    if (metadata.title !== contract.title)
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match exact reviewed title`);
    if (JSON.stringify(metadata.bindings) !== JSON.stringify(contract.bindings))
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match reviewed route-operation bindings`);
    if (metadata.state !== "OPEN")
      errors.push(`reviewed open-gap inventory issue #${issueNumber} is not recorded OPEN`);
    if (metadata.url !== `https://github.com/The-AIE/Conference-OS/issues/${issueNumber}`)
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has invalid reviewed metadata`);
    const verifiedTimestamp = parseDate(metadata.verifiedAt);
    if (verifiedTimestamp === null) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has invalid reviewed verification date`);
    } else if (verifiedTimestamp > verificationTimestamp) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has future reviewed verification date`);
    } else if (verificationTimestamp - verifiedTimestamp > MAX_VERIFICATION_AGE_DAYS * 86_400_000) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has stale reviewed verification date`);
    }
    for (const { route, operations } of Array.isArray(metadata.bindings) ? metadata.bindings : []) {
      for (const operation of operations) {
        const key = `${route}\0${operation}`;
        if (seenBindings.has(key))
          errors.push(`reviewed open-gap inventory has duplicate route-operation binding: ${route} / ${operation}`);
        seenBindings.add(key);
      }
    }
  }

  for (const [route, value] of Object.entries(parsed)) {
    if (!isRecord(value)) {
      errors.push(`${route}: coverage value must be an object`);
      continue;
    }
    const sourceValue = source.entries
      .filter(({ key }) => key === route)
      .at(-1)?.value;
    const coverageKeys =
      sourceValue?.kind === "object"
        ? sourceValue.entries.map(({ key }) => key)
        : Object.keys(value);
    const discriminators = coverageKeys.filter((key) =>
      ["tools", "exempt", "gap"].includes(key),
    );
    if (discriminators.length !== 1) {
      errors.push(
        `${route}: coverage value must have exactly one of tools, exempt, or gap`,
      );
      continue;
    }

    const allowedKeys =
      discriminators[0] === "tools"
        ? new Set(["tools", "justification"])
        : new Set(discriminators);
    if (coverageKeys.some((key) => !allowedKeys.has(key))) {
      errors.push(`${route}: coverage value has an unsupported key`);
      continue;
    }

    if ("tools" in value) {
      if (!Array.isArray(value.tools) || value.tools.length === 0) {
        errors.push(`${route}: tools must be a non-empty array`);
        continue;
      }
      if (
        value.tools.some(
          (name) => typeof name !== "string" || name.length === 0,
        )
      ) {
        errors.push(`${route}: every tool name must be a non-empty string`);
        continue;
      }
      const tools = value.tools as string[];
      if (
        typeof value.justification !== "string" ||
        value.justification.trim().length < 30 ||
        isPlaceholderExemption(value.justification)
      ) {
        errors.push(
          `${route}: tools coverage requires a concrete justification`,
        );
      }
      if (new Set(tools).size !== tools.length) {
        errors.push(`${route}: tool names must be unique within the route`);
      }
      for (const tool of tools) {
        if (!toolRegistry.has(tool)) {
          errors.push(`${route}: unknown BY_NAME tool: ${tool}`);
        } else if (isDeniedMcpTool(tool)) {
          errors.push(
            `${route}: BY_NAME tool is not exposed by MCP policy: ${tool}`,
          );
        }
      }
      if (options.enforceReviewedToolCoverage !== false) {
        const reviewed = REVIEWED_TOOL_COVERAGE.get(route);
        if (
          !reviewed ||
          reviewed.operations.length === 0 ||
          JSON.stringify([...tools].sort()) !== JSON.stringify([...reviewed.tools].sort())
        ) {
          errors.push(`${route}: tools do not match reviewed operation coverage`);
        }
      }
    } else if ("gap" in value) {
      const issueNumbers = Array.isArray(value.gap) ? value.gap : [value.gap];
      if (
        issueNumbers.length === 0 ||
        issueNumbers.some((number) => !Number.isInteger(number) || (number as number) <= 0) ||
        new Set(issueNumbers).size !== issueNumbers.length
      ) {
        errors.push(`${route}: gap must be a positive integer issue number`);
      } else {
        for (const [issueNumber, contract] of REVIEWED_GAP_CONTRACTS) {
          if (contract.bindings.some((binding) => binding.route === route) && !issueNumbers.includes(issueNumber))
            errors.push(`${route}: missing reviewed gap issue #${issueNumber}`);
        }
        for (const issueNumber of issueNumbers as number[]) {
          usedGapIssues.add(issueNumber);
          const metadata = reviewedGapIssues.get(issueNumber);
          if (!metadata) {
            errors.push(`${route}: gap issue #${issueNumber} is not in the reviewed open-gap inventory`);
          } else if (metadata.state !== "OPEN") {
            errors.push(`${route}: gap issue #${issueNumber} is not recorded OPEN in reviewed metadata`);
          } else if (!REVIEWED_GAP_CONTRACTS.get(issueNumber)?.bindings.some((binding) => binding.route === route)) {
            errors.push(`${route}: gap issue #${issueNumber} is not bound to this route`);
          }
        }
      }
    } else {
      if (typeof value.exempt !== "string") {
        errors.push(`${route}: exempt must be a string`);
        continue;
      }
      const reason = value.exempt.trim();
      if (reason.length < 15)
        errors.push(`${route}: exempt reason must have at least 15 characters`);
      if (isPlaceholderExemption(reason)) {
        errors.push(`${route}: exempt reason must not be a placeholder`);
      }
      if (REVIEWED_EXEMPTIONS.has(route) && reason !== REVIEWED_EXEMPTIONS.get(route))
        errors.push(`${route}: exemption does not match reviewed operation rationale`);
    }
  }

  if (options.requireAllReviewedGapIssuesUsed ?? true) {
    for (const issueNumber of reviewedGapIssues.keys()) {
      if (!usedGapIssues.has(issueNumber)) {
        errors.push(
          `reviewed open-gap inventory issue #${issueNumber} is unused`,
        );
      }
    }
  }

  return errors;
}

type RouteEnumerationOptions = { appRoot?: string; organizerUrlPrefix?: string };

export function isInsideOrganizerRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function enumerateOrganizerRoutes(
  root: string,
  options: RouteEnumerationOptions = {},
): string[] {
  const routes: Array<{ key: string; source: string }> = [];
  const realRoot = realpathSync(root);
  const organizerUrlPrefix = options.organizerUrlPrefix ?? (options.appRoot
    ? path.relative(realpathSync(options.appRoot), realRoot).split(path.sep)
      .filter((segment) => !(segment.startsWith("(") && segment.endsWith(")")))
      .join("/")
    : "organizer");

  const isInsideRoot = (target: string): boolean => isInsideOrganizerRoot(realRoot, target);

  function visit(
    directory: string,
    segments: string[],
    ancestors: ReadonlySet<string>,
  ): void {
    const realDirectory = realpathSync(directory);
    if (!isInsideRoot(realDirectory)) return;
    if (ancestors.has(realDirectory)) return;
    const nextAncestors = new Set(ancestors).add(realDirectory);
    const entries = readdirSync(directory, { withFileTypes: true }).sort(
      (left, right) => left.name.localeCompare(right.name),
    );

    for (const entry of entries) {
      if (!ORGANIZER_ROUTE_FILES.has(entry.name))
        continue;
      const included = (() => {
        if (entry.isFile()) return true;
        if (!entry.isSymbolicLink()) return false;
        try {
          const entryPath = path.join(directory, entry.name);
          return (
            statSync(entryPath).isFile() &&
            isInsideRoot(realpathSync(entryPath))
          );
        } catch {
          return false;
        }
      })();
      if (included) {
        routes.push({
          key: segments.length === 0 ? "." : segments.join("/"),
          source: path.relative(realRoot, path.join(directory, entry.name)),
        });
      }
    }

    for (const entry of entries) {
      if (entry.name.startsWith("_")) continue;
      const entryPath = path.join(directory, entry.name);
      let isDirectory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        try {
          isDirectory =
            statSync(entryPath).isDirectory() &&
            isInsideRoot(realpathSync(entryPath));
        } catch {
          isDirectory = false;
        }
      }
      if (isDirectory) {
        const nextSegments = urlSegments(segments, entry.name, organizerUrlPrefix);
        if (nextSegments !== null) visit(entryPath, nextSegments, nextAncestors);
      }
    }
  }

  visit(root, [], new Set());
  const byKey = new Map<string, string[]>();
  for (const route of routes) {
    const sources = byKey.get(route.key) ?? [];
    sources.push(route.source);
    byKey.set(route.key, sources);
  }
  for (const [key, sources] of byKey) {
    if (sources.length > 1)
      throw new Error(`organizer route collision for ${key}: ${sources.sort().join(", ")}`);
  }
  return [...byKey.keys()].sort();
}

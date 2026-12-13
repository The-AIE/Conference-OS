/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { lstatSync, readFileSync, readlinkSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import loadConfig from "next/dist/server/config";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { isDeniedMcpTool } from "../src/lib/mcp-acl";
import pageExtensions from "../src/lib/page-extensions";
export const REQUIRED_TOP_LEVEL_AREAS = ["admin", "compliance", "events", "health", "legal", "organization", "reviews", "support", "venues"] as const;
type GapBinding = { route: string; operations: readonly string[] };
type ReviewedOpenGapIssue = { title: string; bindings: readonly GapBinding[] };
type ReviewedGapEvidence = { number: number; state: "OPEN" | "CLOSED"; url: string; verifiedAt: string };
type ToolCoverage = { tools: readonly string[]; justification: string };
const binding = (route: string, ...operations: string[]): readonly GapBinding[] => [{ route, operations }];
const issue = (number: number, title: string, bindings: readonly GapBinding[]) => [number, { title, bindings }] as const;
const toolCoverage = (tools: string[], justification: string): ToolCoverage => ({ tools, justification });
const REVIEWED_COVERAGE_SOURCE = {
  gaps: new Map([
  issue(139, "MCP: add a read-only list_admins tool (install-wide roles, event members and API-key principals in one view)", binding("admin/users", "list privileged principals")),
  issue(152, "MCP: read and manage ticket types and discount codes", [...binding("events/[slug]/discount-codes", "manage discount codes"), ...binding("events/[slug]/tickets", "manage ticket types")]),
  issue(155, "MCP: read registrations, attendees, orders and check-in; guarded check-in and confirmation writes", [...binding("events/[slug]/attendance", "read attendance"), ...binding("events/[slug]/attendance/export", "export attendance"), ...binding("events/[slug]/checkin", "check in attendees"), ...binding("events/[slug]/invites", "manage invite lists"), ...binding("events/[slug]/invites/[listId]", "manage invite-list members"), ...binding("events/[slug]/registrations", "manage registrations"), ...binding("events/[slug]/scholarships", "manage scholarship applications")]),
  issue(161, "MCP: sponsorship read tools (tiers, sponsor detail, booth spaces, benefit status)", binding("events/[slug]/sponsorship", "read sponsorship inventory and status")),
  issue(162, "MCP: sponsorship tier, sponsor attachment and benefit-status writes with a dedicated pricing scope", binding("events/[slug]/sponsorship", "write tiers, sponsor attachments, and benefit status")),
  issue(163, "MCP: booth assignment and sponsor comp-ticket issuance", binding("events/[slug]/sponsorship", "assign booths and issue comp tickets")),
  issue(167, "MCP: draft and preview broadcasts, and schedule them once scheduled sending exists (no immediate send)", binding("events/[slug]/messaging", "draft, preview, and schedule broadcasts")),
  issue(168, "MCP: support desk tools beyond listing cases (read thread, assign, status, note, draft reply, route)", [...binding("events/[slug]/support", "list support queues"), ...binding("events/[slug]/support/cases/[caseId]", "manage support case")]),
  issue(171, "MCP: tools for volunteers, vendors, offsite events, community and media partners, media resources and virtual sessions", ["community-partners", "media", "media-partners", "offsite-events", "vendors", "virtual", "volunteers"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`manage ${area}`] }))),
  issue(175, "MCP: read-only reports, revenue, traffic, activity and CE-readiness tools", [...["activity", "analytics", "ce-readiness", "reports", "revenue", "traffic"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`read ${area}`] })), ...binding("events/[slug]/reports/export", "export reports")]),
  issue(178, "MCP: reviews, testimonials, pull-quotes and session feedback moderation", [...["moderation", "pull-quotes", "reviews"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`manage ${area}`] })), ...binding("reviews", "manage site reviews")]),
  issue(182, "MCP: projects, tasks and event-plan tools", [...binding("events/[slug]/projects", "manage projects, tasks, milestones, and event plan"), ...binding("events/[slug]/projects/[projectId]", "manage project detail, tasks, and milestones"), ...binding("events/[slug]/projects/team", "manage project team")]),
  issue(183, "MCP: integration, ESP and embed status reads and the event-scoped integration enable flag (no secrets)", [
    ...binding("events/[slug]/esp", "read redacted ESP and embed status; credential setup remains human-managed"),
    ...binding("events/[slug]/integrations", "read redacted integration status and toggle event-scoped enablement; credential setup remains human-managed"),
  ]),
  issue(184, "MCP: event navigation read and edit", binding("events/[slug]/navigation", "read and edit event header and footer navigation")),
  issue(208, "CRM MCP: write tools for create, update, link, import and archive, plus list reads", [...binding("events/[slug]/crm", "list and manage CRM people"), ...binding("events/[slug]/crm/import", "import CRM records"), ...binding("events/[slug]/crm/orgs", "list CRM organizations and deals"), ...binding("events/[slug]/crm/people/[kind]/[id]", "manage CRM subject detail"), ...binding("events/[slug]/crm/pipeline", "manage sponsorship pipeline"), ...binding("events/[slug]/crm/pipeline/deals/[eventSponsorId]", "manage sponsorship deal detail")]),
  issue(736, "MCP coverage gap: admin/badges catalog operations", binding("admin/badges", "manage badge catalog")),
  issue(738, "MCP coverage gap: paid promotions operations", binding("events/[slug]/promotions", "manage paid promotions")),
  issue(739, "MCP coverage gap: organization homepage campaign phases", binding("organization/homepage/campaign", "manage campaign phases")),
  issue(740, "MCP coverage gap: session recap generate, edit, publish, and export", binding("events/[slug]/recap", "generate, edit, publish, and export recaps")),
  issue(741, "MCP coverage gap: organization site-profile settings", binding("organization", "manage site profile settings")),
  issue(742, "MCP coverage gap: site navigation editor operations", binding("admin/navigation", "manage site navigation rows")),
  issue(743, "MCP coverage gap: event settings surfaces", binding("events/[slug]/settings", "manage all event settings surfaces")),
  issue(744, "MCP coverage gap: CRM collision decisions", binding("events/[slug]/crm/collisions", "list and decide CRM collisions")),
  issue(745, "MCP coverage gap: saved-segment lifecycle and export", [...binding("events/[slug]/segments", "create, update, delete, query, evaluate, and push segments"), ...binding("events/[slug]/segments/export", "export segment matches")]),
  issue(746, "MCP coverage gap: speaker-card QA and export", binding("events/[slug]/speaker-cards", "QA-filter and download existing speaker cards")),
  issue(747, "MCP coverage gap: site-wide sponsor support inbox", binding("support/sponsors", "read cross-event sponsor support and assign unrouted mail")),
  issue(748, "MCP coverage gap: remaining sponsorship manager operations", binding("events/[slug]/sponsorship", "manage benefits, add-ons, booth catalog, sponsor details, inventory, revocation, and invitations")),
  issue(749, "MCP coverage gap: remaining project and plan-of-record operations", [...binding("events/[slug]/projects", "manage playbook templates and plan-of-record data"), ...binding("events/[slug]/projects/[projectId]", "manage project ordering, team, attachments, reanchoring, and plan history")]),
  issue(750, "MCP coverage gap: remaining karma catalog operations", binding("admin/karma", "delete and seed karma activities")),
  issue(751, "MCP coverage gap: complete CFP management and review operations", [...binding("events/[slug]/cfp", "manage CFP lifecycle, reviewers, communication, and export"), ...binding("events/[slug]/cfp/review", "score and annotate CFP reviews")]),
  issue(752, "MCP coverage gap: complete expense board lifecycle", binding("events/[slug]/expenses", "manage complete expense category and item lifecycle")),
  issue(753, "MCP coverage gap: complete schedule management operations", binding("events/[slug]/schedule", "manage complete schedule, material, publication, and signup lifecycle")),
  issue(754, "MCP coverage gap: remaining CRM workspace and sponsorship-deal operations", ["crm", "crm/people/[kind]/[id]", "crm/pipeline", "crm/pipeline/deals/[eventSponsorId]"].map((area) => ({ route: `events/[slug]/${area}`, operations: ["complete residual CRM route operations"] }))),
  issue(755, "MCP coverage gap: venue deletion, layouts, and booth catalog", binding("venues", "manage venue deletions, layouts, and booth catalog")),
  issue(756, "MCP coverage gap: messaging immediate-send and test-send operations", binding("events/[slug]/messaging", "send broadcasts immediately", "send test broadcasts")),
  issue(757, "MCP coverage gap: support queue, saved-view, CSAT, auto-ack, and routing operations", [
    ...binding("events/[slug]/support", "seed default support queues", "create saved support views", "delete saved support views"),
    ...binding("events/[slug]/support/settings", "seed default support queues", "create support queues", "update support queues", "delete support queues", "update CSAT-on-resolve", "update auto-ack settings", "create routing rules", "update routing rules", "delete routing rules"),
  ]),
  issue(758, "MCP coverage gap: report generation and sending, revenue targets, and CE writes", [
    ...binding("events/[slug]/reports", "generate reports", "send reports"), ...binding("events/[slug]/revenue", "set revenue targets"),
    ...binding("events/[slug]/ce-readiness", "create CE programs", "update CE programs", "delete CE programs", "create and update CE approvals", "delete CE approvals", "create and update CE roles", "delete CE roles"),
  ]),
  ]),
  tools: new Map([
  ["admin/announcement", toolCoverage(["get_site_announcement", "update_site_announcement"], "These system-scoped tools read and update the site announcement managed by this route.")],
  ["admin/updates", toolCoverage(["install_status", "promote_install"], "These system-scoped tools read installation status and perform the guarded promotion operation managed here.")],
  ["events", toolCoverage(["list_all_events"], "This system-scoped read lists the event catalog displayed by this route.")],
  ["events/new", toolCoverage(["create_event"], "This system-scoped write creates the event record submitted through the new-event route.")],
  ["legal", toolCoverage(["list_legal_documents", "upsert_legal_document"], "These system-scoped legal tools list and update the legal documents managed by this route.")],
  ["organization/homepage", toolCoverage(["add_homepage_section", "set_homepage_order", "update_homepage_section_config"], "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration.")],
  ]),
  exemptions: new Map([
  [".", "Redirects to /organizer/events and has no independent organizer operation."],
  ["admin", "Navigation hub with no independent organizer operation."],
  ["admin/demo-mode", "Install-wide demo state requires an interactive site-admin decision."],
  ["admin/esp", "Provider credentials and connection setup must remain human-managed."],
  ["admin/hardening", "Security hardening controls require direct site-admin review."],
  ["admin/integrations", "OAuth connections and stored integration secrets must remain human-managed."],
  ["admin/mcp-access", "Agents must not administer their own OAuth credentials or connector session lifetime; these controls remain human-only."],
  ["admin/qa-mode", "Interactive browser walkthrough state has no server-side agent operation."],
  ["admin/system", "Reads this deployment's version, commit SHA, environment, and git ref for direct human troubleshooting; deployment identity inspection remains a site-admin diagnostic workflow."],
  ["admin/test-mode", "Install-wide payment test mode requires an interactive site-admin decision."],
  ["bug-reports", "Application defect triage is an internal maintainer workflow, not event operation."],
  ["compliance/data-requests", "Data export and erasure requests require direct human privacy review."],
  ["docs", "Read-only human documentation has no independent organizer operation."],
  ["events/[slug]", "Redirects to /organizer/events/[slug]/analytics and has no independent organizer operation."],
  ["events/[slug]/lead-capture", "Booth-staff access tokens are security credentials that must remain human-issued."],
  ["events/[slug]/reports/print", "Print-only presentation view has no independent organizer operation."],
  ["events/[slug]/search", "Searches this event's sessions, registrations, sponsors, CFP submissions, expenses, and vendors, including registration data; this cross-record navigation read remains human-only so an organizer reviews potentially personal results in the authenticated event UI."],
  ["health", "Hosted operational diagnostics require direct human site-admin review."],
  ["search", "Interactive UI navigation search has no independent organizer operation."],
  ]),
} as const;
export const REVIEWED_OPEN_GAP_ISSUES: ReadonlyMap<number, ReviewedOpenGapIssue> = REVIEWED_COVERAGE_SOURCE.gaps;
// Snapshot review date, deliberately independent of each issue's verification date.
export const REVIEWED_GAP_REVIEW_DATE = "2026-12-13";
export const REVIEWED_GAP_EVIDENCE: ReadonlyMap<number, ReviewedGapEvidence> = new Map([
  [139, { number: 139, url: "https://github.com/The-AIE/Conference-OS/issues/139", state: "OPEN", verifiedAt: "2026-12-13" }],
  [152, { number: 152, url: "https://github.com/The-AIE/Conference-OS/issues/152", state: "OPEN", verifiedAt: "2026-12-13" }],
  [155, { number: 155, url: "https://github.com/The-AIE/Conference-OS/issues/155", state: "OPEN", verifiedAt: "2026-12-13" }],
  [161, { number: 161, url: "https://github.com/The-AIE/Conference-OS/issues/161", state: "OPEN", verifiedAt: "2026-12-13" }],
  [162, { number: 162, url: "https://github.com/The-AIE/Conference-OS/issues/162", state: "OPEN", verifiedAt: "2026-12-13" }],
  [163, { number: 163, url: "https://github.com/The-AIE/Conference-OS/issues/163", state: "OPEN", verifiedAt: "2026-12-13" }],
  [167, { number: 167, url: "https://github.com/The-AIE/Conference-OS/issues/167", state: "OPEN", verifiedAt: "2026-12-13" }],
  [168, { number: 168, url: "https://github.com/The-AIE/Conference-OS/issues/168", state: "OPEN", verifiedAt: "2026-12-13" }],
  [171, { number: 171, url: "https://github.com/The-AIE/Conference-OS/issues/171", state: "OPEN", verifiedAt: "2026-12-13" }],
  [175, { number: 175, url: "https://github.com/The-AIE/Conference-OS/issues/175", state: "OPEN", verifiedAt: "2026-12-13" }],
  [178, { number: 178, url: "https://github.com/The-AIE/Conference-OS/issues/178", state: "OPEN", verifiedAt: "2026-12-13" }],
  [182, { number: 182, url: "https://github.com/The-AIE/Conference-OS/issues/182", state: "OPEN", verifiedAt: "2026-12-13" }],
  [183, { number: 183, url: "https://github.com/The-AIE/Conference-OS/issues/183", state: "OPEN", verifiedAt: "2026-12-13" }],
  [184, { number: 184, url: "https://github.com/The-AIE/Conference-OS/issues/184", state: "OPEN", verifiedAt: "2026-12-13" }],
  [208, { number: 208, url: "https://github.com/The-AIE/Conference-OS/issues/208", state: "OPEN", verifiedAt: "2026-12-13" }],
  [736, { number: 736, url: "https://github.com/The-AIE/Conference-OS/issues/736", state: "OPEN", verifiedAt: "2026-12-13" }],
  [738, { number: 738, url: "https://github.com/The-AIE/Conference-OS/issues/738", state: "OPEN", verifiedAt: "2026-12-13" }],
  [739, { number: 739, url: "https://github.com/The-AIE/Conference-OS/issues/739", state: "OPEN", verifiedAt: "2026-12-13" }],
  [740, { number: 740, url: "https://github.com/The-AIE/Conference-OS/issues/740", state: "OPEN", verifiedAt: "2026-12-13" }],
  [741, { number: 741, url: "https://github.com/The-AIE/Conference-OS/issues/741", state: "OPEN", verifiedAt: "2026-12-13" }],
  [742, { number: 742, url: "https://github.com/The-AIE/Conference-OS/issues/742", state: "OPEN", verifiedAt: "2026-12-13" }],
  [743, { number: 743, url: "https://github.com/The-AIE/Conference-OS/issues/743", state: "OPEN", verifiedAt: "2026-12-13" }],
  [744, { number: 744, url: "https://github.com/The-AIE/Conference-OS/issues/744", state: "OPEN", verifiedAt: "2026-12-13" }],
  [745, { number: 745, url: "https://github.com/The-AIE/Conference-OS/issues/745", state: "OPEN", verifiedAt: "2026-12-13" }],
  [746, { number: 746, url: "https://github.com/The-AIE/Conference-OS/issues/746", state: "OPEN", verifiedAt: "2026-12-13" }],
  [747, { number: 747, url: "https://github.com/The-AIE/Conference-OS/issues/747", state: "OPEN", verifiedAt: "2026-12-13" }],
  [748, { number: 748, url: "https://github.com/The-AIE/Conference-OS/issues/748", state: "OPEN", verifiedAt: "2026-12-13" }],
  [749, { number: 749, url: "https://github.com/The-AIE/Conference-OS/issues/749", state: "OPEN", verifiedAt: "2026-12-13" }],
  [750, { number: 750, url: "https://github.com/The-AIE/Conference-OS/issues/750", state: "OPEN", verifiedAt: "2026-12-13" }],
  [751, { number: 751, url: "https://github.com/The-AIE/Conference-OS/issues/751", state: "OPEN", verifiedAt: "2026-12-13" }],
  [752, { number: 752, url: "https://github.com/The-AIE/Conference-OS/issues/752", state: "OPEN", verifiedAt: "2026-12-13" }],
  [753, { number: 753, url: "https://github.com/The-AIE/Conference-OS/issues/753", state: "OPEN", verifiedAt: "2026-12-13" }],
  [754, { number: 754, url: "https://github.com/The-AIE/Conference-OS/issues/754", state: "OPEN", verifiedAt: "2026-12-13" }],
  [755, { number: 755, url: "https://github.com/The-AIE/Conference-OS/issues/755", state: "OPEN", verifiedAt: "2026-12-13" }],
  [756, { number: 756, url: "https://github.com/The-AIE/Conference-OS/issues/756", state: "OPEN", verifiedAt: "2026-12-13" }],
  [757, { number: 757, url: "https://github.com/The-AIE/Conference-OS/issues/757", state: "OPEN", verifiedAt: "2026-12-13" }],
  [758, { number: 758, url: "https://github.com/The-AIE/Conference-OS/issues/758", state: "OPEN", verifiedAt: "2026-12-13" }],
]);
export const REVIEWED_TOOL_COVERAGE: ReadonlyMap<string, ToolCoverage> = REVIEWED_COVERAGE_SOURCE.tools;
const REVIEWED_EXEMPTIONS: ReadonlyMap<string, string> = REVIEWED_COVERAGE_SOURCE.exemptions;
type CoverageEntry = { gap: number | number[] } | { tools: readonly string[]; justification: string } | { exempt: string };
export const compareMcpCoverageRouteKeys = (left: string, right: string): number => left < right ? -1 : left > right ? 1 : 0;
export function renderReviewedMcpCoverageManifest(): string {
  const entries = new Map<string, CoverageEntry>(), gaps = gapIssuesByRoute(REVIEWED_OPEN_GAP_ISSUES);
  for (const [route, numbers] of gaps) entries.set(route, { gap: numbers.length === 1 ? numbers[0] : numbers });
  for (const [route, { tools, justification }] of REVIEWED_TOOL_COVERAGE) {
    if (entries.has(route)) throw new Error(`reviewed coverage route has conflicting sources: ${route}`);
    entries.set(route, { tools, justification });
  }
  for (const [route, exempt] of REVIEWED_EXEMPTIONS) {
    if (entries.has(route)) throw new Error(`reviewed coverage route has conflicting sources: ${route}`);
    entries.set(route, { exempt });
  }
  return `${JSON.stringify(Object.fromEntries([...entries].sort(([left], [right]) => compareMcpCoverageRouteKeys(left, right))))}\n`;
}
function isPlaceholderExemption(reason: string): boolean {
  const normalized = reason.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (["na", "n a", "todo", "t o d o", "tbd", "t b d", "later", "future", "pending", "none"].includes(normalized)) return true;
  return /^(?:n *a|t *o *d *o|t *b *d|not yet(?: exposed| implemented)?|not currently exposed|not applicable|to be determined|will add later|not exposed yet|coming soon|later after)(?: |$)/.test(normalized) ||
    /^(?:pending (?:future|mcp|implementation|tool|work)|none (?:for now|until|yet))(?: |$)/.test(normalized);
}
function urlSegments(directories: readonly string[], prefix: readonly string[]): { segments: string[]; intercepted: boolean } | null {
  const markers = ["(..)(..)", "(.)", "(..)", "(...)"];
  let absolute = [...prefix], intercepted = false;
  for (const segment of directories) {
    if (segment.startsWith("@")) continue;
    const marker = markers.find((item) => segment.startsWith(item));
    if (!marker) {
      if (segment.startsWith("(") && segment.endsWith(")")) continue;
      if (segment.startsWith("(")) throw new Error("invalid organizer interception route");
      absolute.push(segment); continue;
    }
    intercepted = true;
    const target = segment.slice(marker.length);
    const climb = marker === "(..)(..)" ? 2 : marker === "(..)" ? 1 : 0;
    if (!target || target.startsWith("(") || absolute.length < climb) throw new Error("invalid organizer interception route");
    absolute = marker === "(...)" ? [] : absolute.slice(0, absolute.length - climb);
    absolute.push(target);
  }
  if (!prefix.every((segment, index) => absolute[index] === segment)) return null;
  return { segments: absolute.slice(prefix.length), intercepted };
}
export type CoverageValidationOptions = { requiredTopLevelAreas?: readonly string[]; reviewedOpenGapIssues?: ReadonlyMap<number, ReviewedOpenGapIssue>;
  reviewedGapEvidence?: ReadonlyMap<number, ReviewedGapEvidence>;
  requireAllReviewedGapIssuesUsed?: boolean; requireAllReviewedRoutesUsed?: boolean; enforceReviewedToolCoverage?: boolean; verificationDate?: string };
const MAX_VERIFICATION_AGE_DAYS = 7;
function parseDate(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
    ? timestamp
    : null;
}
type SourceEntry = { key: string; coverageKeys: string[] };
function scanSourceKeys(raw: string): SourceEntry[] {
  const entries: SourceEntry[] = [];
  let depth = 0;
  for (let index = 0; index < raw.length;) {
    if (raw[index] === "{") { depth += 1; index += 1; continue; }
    if (raw[index] === "}") { depth -= 1; index += 1; continue; }
    if (raw[index] !== '"') { index += 1; continue; }
    const start = index++;
    while (index < raw.length && raw[index] !== '"') index += raw[index] === "\\" ? 2 : 1;
    index += 1;
    let next = index;
    while (/\s/.test(raw[next] ?? "")) next += 1;
    if (raw[next] !== ":") continue;
    const key = JSON.parse(raw.slice(start, index)) as string;
    if (depth === 1) entries.push({ key, coverageKeys: [] });
    else if (depth === 2) entries.at(-1)?.coverageKeys.push(key);
  }
  return entries;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function gapIssuesByRoute(inventory: ReadonlyMap<number, ReviewedOpenGapIssue>): Map<string, number[]> {
  const byRoute = new Map<string, number[]>();
  for (const [number, metadata] of inventory) for (const { route } of Array.isArray(metadata.bindings) ? metadata.bindings : []) {
    const issues = byRoute.get(route) ?? [];
    issues.push(number);
    byRoute.set(route, issues);
  }
  return byRoute;
}
export function validateMcpCoverage(
  raw: string,
  routeKeys: readonly string[],
  toolRegistry: Pick<ReadonlyMap<string, unknown>, "has">,
  options: CoverageValidationOptions = {},
): string[] {
  if ((options.reviewedOpenGapIssues === undefined) !== (options.reviewedGapEvidence === undefined))
    return ["reviewed gap inventory and evidence must be injected together"];
  const verificationTimestamp = parseDate(options.verificationDate ?? REVIEWED_GAP_REVIEW_DATE);
  if (verificationTimestamp === null) return ["verificationDate must be a valid YYYY-MM-DD date"];
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return ["manifest must be valid JSON"];
  }
  if (!isRecord(parsed)) return ["manifest must be one top-level JSON object"];
  const sourceEntries = scanSourceKeys(raw);
  const manifestKeys = sourceEntries.map(({ key }) => key);
  const manifestKeySet = new Set(manifestKeys);
  const routeCounts = new Map<string, number>();
  const lastCoverageKeys = new Map<string, string[]>();
  for (const { key, coverageKeys } of sourceEntries) {
    routeCounts.set(key, (routeCounts.get(key) ?? 0) + 1);
    lastCoverageKeys.set(key, coverageKeys);
  }
  for (const key of [...routeCounts].filter(([, count]) => count > 1).map(([key]) => key).sort()) {
    errors.push(`duplicate route key: ${key}`);
  }
  const routeOccurrences = new Map<string, number>();
  for (const { key: route, coverageKeys } of sourceEntries) {
    const occurrence = (routeOccurrences.get(route) ?? 0) + 1;
    routeOccurrences.set(route, occurrence);
    const keyCounts = new Map<string, number>();
    for (const key of coverageKeys) keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    for (const key of [...keyCounts].filter(([, count]) => count > 1).map(([key]) => key).sort()) {
      const label = (routeCounts.get(route) ?? 0) > 1 ? `${route}[${occurrence}]` : route;
      errors.push(`${label}: duplicate coverage key: ${key}`);
    }
  }
  const sortedManifestKeys = [...manifestKeys].sort(compareMcpCoverageRouteKeys);
  if (JSON.stringify(manifestKeys) !== JSON.stringify(sortedManifestKeys)) errors.push("manifest route keys must be sorted");
  const routeKeySet = new Set(routeKeys);
  if (routeKeys.length === 0) errors.push("route traversal found zero organizer pages");
  if (routeKeySet.size !== routeKeys.length) errors.push("route traversal returned duplicate organizer routes");
  for (const area of options.requiredTopLevelAreas ?? REQUIRED_TOP_LEVEL_AREAS) {
    if (!routeKeys.some((key) => key === area || key.startsWith(`${area}/`))) errors.push(`route traversal missed required top-level area: ${area}`);
  }
  for (const route of routeKeySet) {
    if (!Object.hasOwn(parsed, route)) errors.push(`missing route key: ${route}`);
  }
  for (const route of manifestKeySet) {
    if (!routeKeySet.has(route)) errors.push(`stale route key: ${route}`);
  }
  if (options.enforceReviewedToolCoverage !== false && (options.requireAllReviewedRoutesUsed ?? true)) {
    for (const route of REVIEWED_TOOL_COVERAGE.keys())
      if (!routeKeySet.has(route)) errors.push(`reviewed tool coverage route ${route} is unused`);
    for (const route of REVIEWED_EXEMPTIONS.keys())
      if (!routeKeySet.has(route)) errors.push(`reviewed exemption route ${route} is unused`);
  }
  const reviewedGapIssues = options.reviewedOpenGapIssues ?? REVIEWED_OPEN_GAP_ISSUES;
  const reviewedGapEvidence: ReadonlyMap<number, unknown> = options.reviewedGapEvidence ?? REVIEWED_GAP_EVIDENCE;
  const validGapEvidence = new Map<number, ReviewedGapEvidence>();
  for (const [issueNumber, evidence] of reviewedGapEvidence) {
    if (!isRecord(evidence) || Object.keys(evidence).sort(compareMcpCoverageRouteKeys).join(",") !== "number,state,url,verifiedAt") {
      errors.push(`reviewed open-gap evidence issue #${issueNumber} must have exactly number, state, url, and verifiedAt`);
      continue;
    }
    if (typeof evidence.state !== "string") {
      errors.push(`reviewed open-gap evidence issue #${issueNumber} state must be a string`);
      continue;
    }
    if (typeof evidence.url !== "string") {
      errors.push(`reviewed open-gap evidence issue #${issueNumber} url must be a string`);
      continue;
    }
    if (typeof evidence.verifiedAt !== "string") {
      errors.push(`reviewed open-gap evidence issue #${issueNumber} verifiedAt must be a string`);
      continue;
    }
    validGapEvidence.set(issueNumber, evidence as ReviewedGapEvidence);
  }
  const gapIssuesByRouteInventory = gapIssuesByRoute(reviewedGapIssues);
  const usedGapIssues = new Set<number>();
  const seenBindings = new Set<string>();
  for (const [issueNumber, metadata] of reviewedGapIssues) {
    const reviewed = REVIEWED_OPEN_GAP_ISSUES.get(issueNumber);
    if (!reviewed) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has no route-operation contract`);
      continue;
    }
    if (options.reviewedOpenGapIssues && metadata.title !== reviewed.title)
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match exact reviewed title`);
    if (options.reviewedOpenGapIssues && JSON.stringify(metadata.bindings) !== JSON.stringify(reviewed.bindings))
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match reviewed route-operation bindings`);
    const evidence = validGapEvidence.get(issueNumber);
    if (!evidence) {
      if (!reviewedGapEvidence.has(issueNumber))
        errors.push(`reviewed open-gap inventory issue #${issueNumber} has no reviewed OPEN evidence`);
      continue;
    }
    if (evidence.state !== "OPEN")
      errors.push(`reviewed open-gap inventory issue #${issueNumber} is not recorded OPEN`);
    if (evidence.number !== issueNumber || evidence.url !== `https://github.com/The-AIE/Conference-OS/issues/${issueNumber}`)
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has invalid reviewed metadata`);
    const verifiedTimestamp = parseDate(evidence.verifiedAt);
    if (verifiedTimestamp === null) errors.push(`reviewed open-gap inventory issue #${issueNumber} has invalid reviewed verification date`); else if (verifiedTimestamp > verificationTimestamp) {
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
  for (const issueNumber of reviewedGapEvidence.keys())
    if (!reviewedGapIssues.has(issueNumber)) errors.push(`reviewed open-gap evidence issue #${issueNumber} has no route-operation contract`);
  for (const [route, value] of Object.entries(parsed)) {
    if (!isRecord(value)) {
      errors.push(`${route}: coverage value must be an object`);
      continue;
    }
    const coverageKeys = lastCoverageKeys.get(route) ?? Object.keys(value);
    const discriminators = coverageKeys.filter((key) => ["tools", "exempt", "gap"].includes(key));
    if (discriminators.length !== 1) {
      errors.push(`${route}: coverage value must have exactly one of tools, exempt, or gap`);
      continue;
    }
    const allowedKeys = new Set(discriminators[0] === "tools" ? ["tools", "justification"] : discriminators);
    if (coverageKeys.some((key) => !allowedKeys.has(key))) {
      errors.push(`${route}: coverage value has an unsupported key`);
      continue;
    }
    const discriminator = discriminators[0];
    if (options.enforceReviewedToolCoverage !== false) {
      if (gapIssuesByRouteInventory.has(route) && discriminator !== "gap")
        errors.push(`${route}: coverage discriminator does not match reviewed gap coverage`);
      if (REVIEWED_TOOL_COVERAGE.has(route) && discriminator !== "tools")
        errors.push(`${route}: coverage discriminator does not match reviewed tool coverage`);
      if (REVIEWED_EXEMPTIONS.has(route) && discriminator !== "exempt")
        errors.push(`${route}: coverage discriminator does not match reviewed exemption`);
    }
    if ("tools" in value) {
      if (!Array.isArray(value.tools) || value.tools.length === 0) {
        errors.push(`${route}: tools must be a non-empty array`);
        continue;
      }
      if (value.tools.some((name) => typeof name !== "string" || name.length === 0)) {
        errors.push(`${route}: every tool name must be a non-empty string`);
        continue;
      }
      const tools = value.tools as string[];
      if (
        typeof value.justification !== "string" ||
        value.justification.trim().length < 30 ||
        isPlaceholderExemption(value.justification)
      ) {
        errors.push(`${route}: tools coverage requires a concrete justification`);
      }
      if (new Set(tools).size !== tools.length) errors.push(`${route}: tool names must be unique within the route`);
      for (const tool of tools) {
        if (!toolRegistry.has(tool)) errors.push(`${route}: unknown BY_NAME tool: ${tool}`); else if (isDeniedMcpTool(tool)) {
          errors.push(`${route}: BY_NAME tool is not exposed by MCP policy: ${tool}`);
        }
      }
      if (options.enforceReviewedToolCoverage !== false) {
        const reviewed = REVIEWED_TOOL_COVERAGE.get(route);
        if (
          !reviewed ||
          value.justification !== reviewed.justification ||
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
        for (const issueNumber of gapIssuesByRouteInventory.get(route) ?? []) {
          if (!issueNumbers.includes(issueNumber))
            errors.push(`${route}: missing reviewed gap issue #${issueNumber}`);
        }
        for (const issueNumber of issueNumbers as number[]) {
          usedGapIssues.add(issueNumber);
          const metadata = reviewedGapIssues.get(issueNumber), evidence = validGapEvidence.get(issueNumber);
          if (!metadata) errors.push(`${route}: gap issue #${issueNumber} is not in the reviewed open-gap inventory`); else if (!evidence || evidence.state !== "OPEN") {
            errors.push(`${route}: gap issue #${issueNumber} is not recorded OPEN in reviewed metadata`);
          } else if (!Array.isArray(metadata.bindings) || !metadata.bindings.some((binding) => binding.route === route)) {
            errors.push(`${route}: gap issue #${issueNumber} is not bound to this route`);
          }
        }
      }
    } else {
      if (typeof value.exempt !== "string") {
        errors.push(`${route}: exempt must be a string`);
        continue;
      }
      const reason = value.exempt;
      if (reason.length < 15)
        errors.push(`${route}: exempt reason must have at least 15 characters`);
      if (isPlaceholderExemption(reason)) errors.push(`${route}: exempt reason must not be a placeholder`);
      if (options.enforceReviewedToolCoverage !== false) {
        const reviewed = REVIEWED_EXEMPTIONS.get(route);
        if (!reviewed) errors.push(`${route}: exemption is not in the reviewed route inventory`);
        else if (reason !== reviewed) errors.push(`${route}: exemption does not match reviewed operation rationale`);
      }
    }
  }
  if (options.requireAllReviewedGapIssuesUsed ?? true) {
    for (const issueNumber of reviewedGapIssues.keys()) {
      if (!usedGapIssues.has(issueNumber)) errors.push(`reviewed open-gap inventory issue #${issueNumber} is unused`);
    }
  }
  return errors;
}
type RouteEnumerationOptions = { appRoot?: string; organizerUrlPrefix?: string; pageExtensions?: readonly string[]; onTraversalStart?: () => void };
export function isInsideOrganizerRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
export function enumerateOrganizerRoutes(root: string, options: RouteEnumerationOptions = {}): string[] {
  type Source = { source: string; intercepted: boolean; companion: boolean; handler: boolean };
  const byKey = new Map<string, Source[]>();
  const realRoot = realpathSync(root); options.onTraversalStart?.();
  const routeFiles = new Set((options.pageExtensions ?? pageExtensions)
    .flatMap((extension) => [`page.${extension}`, `route.${extension}`]));
  const organizerUrlPrefix = (options.organizerUrlPrefix ?? (options.appRoot
    ? path.relative(realpathSync(options.appRoot), realRoot).split(path.sep)
      .filter((segment) => !segment.startsWith("@") && !(segment.startsWith("(") && segment.endsWith(")")))
      .join("/")
    : "organizer")).split("/").filter(Boolean);
  const isInsideRoot = (target: string): boolean => isInsideOrganizerRoot(realRoot, target);
  function containedPath(candidate: string, hops = 0): string {
    if (hops > 40) throw new Error("organizer route filesystem error: ELOOP");
    if (!candidate.startsWith(`${realRoot}${path.sep}`) && candidate !== realRoot)
      throw new Error(`organizer route escapes root: ${candidate}`);
    let current = realRoot;
    const segments = candidate.slice(realRoot.length).split(path.sep).filter(Boolean);
    for (let index = 0; index < segments.length; index += 1) {
      current = path.resolve(current, segments[index]);
      if (!isInsideRoot(current)) throw new Error(`organizer route escapes root: ${candidate}`);
      if (lstatSync(current).isSymbolicLink()) {
        const link = readlinkSync(current), target = path.isAbsolute(link) ? link : `${path.dirname(current)}${path.sep}${link}`;
        return containedPath(`${target}${path.sep}${segments.slice(index + 1).join(path.sep)}`, hops + 1);
      }
    }
    return current;
  }
  function visit(directory: string, segments: string[], ancestors: ReadonlySet<string>): void {
    const realDirectory = realpathSync(directory);
    if (!isInsideRoot(realDirectory)) return;
    if (ancestors.has(realDirectory)) return;
    const nextAncestors = new Set(ancestors).add(realDirectory);
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => compareMcpCoverageRouteKeys(left.name, right.name));
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      let info: Pick<typeof entry, "isFile" | "isDirectory"> = entry;
      if (entry.isSymbolicLink()) {
        try {
          info = lstatSync(containedPath(entryPath));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
          if (error instanceof Error && error.message.startsWith("organizer route escapes root"))
            throw new Error(`organizer route escapes root: ${path.relative(realRoot, entryPath)} -> ${error.message}`);
          throw error;
        }
      }
      if (info.isFile() && routeFiles.has(entry.name)) {
        const route = urlSegments(segments, organizerUrlPrefix);
        if (route) {
          const key = route.segments.join("/") || ".", handler = entry.name.startsWith("route.");
          const sources = byKey.get(key) ?? [];
          sources.push({ source: path.relative(realRoot, entryPath), intercepted: route.intercepted, handler,
            companion: !handler && !route.intercepted && segments.some((segment) => segment.startsWith("@") && segment !== "@children") });
          byKey.set(key, sources);
        }
      }
      if (info.isDirectory() && !entry.name.startsWith("_")) visit(entryPath, [...segments, entry.name], nextAncestors);
    }
  }
  try { visit(realRoot, [], new Set()); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") throw new Error(`organizer route filesystem access denied: ${code}`);
    throw error;
  }
  for (const [key, sources] of byKey) {
    const canonical = sources.filter(({ intercepted, companion }) => !intercepted && !companion);
    if (sources.length > 1 && (new Set(sources.map(({ handler }) => handler)).size > 1 || canonical.length !== 1))
      throw new Error(`organizer route collision for ${key}: ${sources.map(({ source }) => source).sort().join(", ")}`);
  }
  return [...byKey.keys()].sort();
}

export function generateMcpCoverageManifest(outputPath = "docs/mcp-coverage.json"): void {
  writeFileSync(outputPath, renderReviewedMcpCoverageManifest());
}

/** Validate the literal before Next executes it, then check Next's final wrapped config. */
export async function verifyPageExtensionsContract(repositoryRoot: string): Promise<string[]> {
  const source = ts.createSourceFile("page-extensions.ts", readFileSync(path.join(repositoryRoot, "src/lib/page-extensions.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  const statement = source.statements[0];
  if (source.statements.length !== 1 || !statement || !ts.isExportAssignment(statement) || statement.isExportEquals ||
      !ts.isArrayLiteralExpression(statement.expression) || statement.expression.elements.length === 0 ||
      !statement.expression.elements.every((element) => ts.isStringLiteral(element) && /^[a-z0-9]+(?:\.[a-z0-9]+)*$/.test(element.text)))
    throw new Error("invalid literal pageExtensions module");
  const extensions = statement.expression.elements.map((element) => (element as ts.StringLiteral).text);
  if (new Set(extensions).size !== extensions.length) throw new Error("invalid literal pageExtensions module");
  const config = await loadConfig(PHASE_PRODUCTION_BUILD, repositoryRoot, { silent: true });
  const raw = await loadConfig(PHASE_PRODUCTION_BUILD, repositoryRoot, { silent: true, rawConfig: true }) as unknown as { nextConfig?: { pageExtensions?: unknown } };
  for (const value of [raw.nextConfig?.pageExtensions, config.pageExtensions])
    if (JSON.stringify(value) !== JSON.stringify(extensions)) throw new Error("Next pageExtensions contract differs from the literal module");
  return extensions;
}
export async function enumerateConfiguredOrganizerRoutes(repositoryRoot: string): Promise<string[]> {
  const extensions = await verifyPageExtensionsContract(repositoryRoot);
  return enumerateOrganizerRoutes(path.join(repositoryRoot, "src/app/(admin)/organizer"), { pageExtensions: extensions });
}

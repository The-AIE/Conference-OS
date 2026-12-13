/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isDeniedMcpTool } from "../../src/lib/mcp-acl";
import reviewedGapEvidenceJson from "../fixtures/mcp-coverage/open-gap-evidence.json";
export const REQUIRED_TOP_LEVEL_AREAS = ["admin", "compliance", "events", "health", "legal", "organization", "reviews", "support", "venues"] as const;
type GapBinding = { route: string; operations: readonly string[] };
type ReviewedOpenGapIssue = { title: string; bindings: readonly GapBinding[] };
type ReviewedGapEvidence = { state: "OPEN" | "CLOSED"; url: string; verifiedAt: string };
const binding = (route: string, ...operations: string[]): readonly GapBinding[] => [{ route, operations }];
const issue = (number: number, title: string, bindings: readonly GapBinding[]) => [number, { title, bindings }] as const;
export const REVIEWED_OPEN_GAP_ISSUES: ReadonlyMap<number, ReviewedOpenGapIssue> = new Map([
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
  issue(186, "MCP: integration status, event navigation and webhook subscriptions (tracking; no secrets over MCP)", ["esp", "integrations", "navigation"].map((area) => ({ route: `events/[slug]/${area}`, operations: [`manage event ${area}`] }))),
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
]);
export const REVIEWED_GAP_EVIDENCE: ReadonlyMap<number, ReviewedGapEvidence> = new Map(
  Object.entries(reviewedGapEvidenceJson).map(([number, evidence]) => [Number(number), evidence as ReviewedGapEvidence]),
);
type ToolCoverage = { tools: readonly string[]; justification: string; operations: readonly string[] };
const toolCoverage = (tools: string[], justification: string, ...operations: string[]): ToolCoverage => ({ tools, justification, operations });
export const REVIEWED_TOOL_COVERAGE: ReadonlyMap<string, ToolCoverage> = new Map([
  ["admin/announcement", toolCoverage(["get_site_announcement", "update_site_announcement"], "These system-scoped tools read and update the site announcement managed by this route.", "read and update site announcement")],
  ["admin/updates", toolCoverage(["install_status", "promote_install"], "These system-scoped tools read installation status and perform the guarded promotion operation managed here.", "read and promote installation")],
  ["events", toolCoverage(["list_all_events"], "This system-scoped read lists the event catalog displayed by this route.", "list events")],
  ["events/new", toolCoverage(["create_event"], "This system-scoped write creates the event record submitted through the new-event route.", "create event")],
  ["legal", toolCoverage(["list_legal_documents", "upsert_legal_document"], "These system-scoped legal tools list and update the legal documents managed by this route.", "manage legal documents")],
  ["organization/homepage", toolCoverage(["add_homepage_section", "set_homepage_order", "update_homepage_section_config"], "These site-scoped tools cover homepage section creation, ordering, visibility, and configuration.", "add, order, show or hide, and configure homepage sections")],
]);
const REVIEWED_EXEMPTIONS = new Map([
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
]);
type CoverageEntry = { gap: number | number[] } | { tools: readonly string[]; justification: string } | { exempt: string };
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
  return `${JSON.stringify(Object.fromEntries([...entries].sort(([left], [right]) => left.localeCompare(right))))}\n`;
}
export const DEFAULT_PAGE_EXTENSIONS = ["js", "jsx", "ts", "tsx"] as const;
export function pageExtensionsFromConfig(source: string): readonly string[] {
  const tree = ts.createSourceFile("next.config.ts", source, ts.ScriptTarget.Latest, true);
  const unsupported = (): never => { throw new Error("next.config pageExtensions require an unambiguous exported config and a non-empty literal string array"); };
  if (ts.transpileModule(source, { reportDiagnostics: true }).diagnostics?.length) return unsupported();
  const declarations = new Map<string, ts.Expression>(), wrappers = new Set<string>(), configBindings = new Set<string>();
  for (const statement of tree.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const)
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.initializer) declarations.set(declaration.name.text, declaration.initializer);
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const importedBinding of bindings.elements) {
        const name = (importedBinding.propertyName ?? importedBinding.name).text;
        if ((statement.moduleSpecifier.text === "botid/next/config" && name === "withBotId") ||
            (statement.moduleSpecifier.text === "@sentry/nextjs/config" && name === "withSentryConfig")) wrappers.add(importedBinding.name.text);
      }
    }
  }
  function config(expression: ts.Expression, seen = new Set<string>()): ts.ObjectLiteralExpression {
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) return config(expression.expression, seen);
    if (ts.isObjectLiteralExpression(expression)) return expression;
    if (ts.isIdentifier(expression) && !seen.has(expression.text)) {
      const initializer = declarations.get(expression.text);
      if (initializer) { configBindings.add(expression.text); return config(initializer, new Set(seen).add(expression.text)); }
    }
    // Only the repository's imported wrappers preserve the underlying route config.
    if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && wrappers.has(expression.expression.text) && expression.arguments[0])
      return config(expression.arguments[0], seen);
    if (ts.isConditionalExpression(expression)) {
      const yes = config(expression.whenTrue, seen), no = config(expression.whenFalse, seen);
      if (yes === no) return yes;
    }
    return unsupported();
  }
  const exports = tree.statements.filter(ts.isExportAssignment);
  if (exports.length !== 1 || exports[0].isExportEquals) return unsupported();
  const properties = config(exports[0].expression).properties;
  if (properties.some((property) => ts.isSpreadAssignment(property) || (property.name && ts.isComputedPropertyName(property.name)))) return unsupported();
  const matches = properties.filter((property) => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === "pageExtensions");
  let unsupportedBinding = false, mentionsPageExtensions = false;
  const isConfigReference = (expression: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression))
      return isConfigReference(expression.expression);
    return (ts.isIdentifier(expression) && configBindings.has(expression.text)) ||
      (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && wrappers.has(expression.expression.text) &&
        Boolean(expression.arguments[0] && isConfigReference(expression.arguments[0])));
  };
  const inspect = (node: ts.Node): void => {
    const named = (node as ts.Node & { name?: ts.Node }).name;
    if (named && ((ts.isIdentifier(named) || ts.isStringLiteral(named)) && named.text === "pageExtensions")) mentionsPageExtensions = true;
    if (ts.isPropertyAccessExpression(node) && node.name.text === "pageExtensions") unsupportedBinding = true;
    if (ts.isElementAccessExpression(node) && isConfigReference(node.expression)) unsupportedBinding = true;
    if (ts.isCallExpression(node)) {
      const approvedWrapper = ts.isIdentifier(node.expression) && wrappers.has(node.expression.text) &&
        Boolean(node.arguments[0] && isConfigReference(node.arguments[0]));
      if (!approvedWrapper && node.arguments.some((argument) => isConfigReference(argument))) unsupportedBinding = true;
    }
    ts.forEachChild(node, inspect);
  };
  inspect(tree);
  if (unsupportedBinding || (matches.length === 0 && mentionsPageExtensions)) return unsupported();
  if (matches.length === 0) return DEFAULT_PAGE_EXTENSIONS;
  const property = matches[0];
  if (matches.length !== 1 || !ts.isPropertyAssignment(property) || !ts.isArrayLiteralExpression(property.initializer)) return unsupported();
  const extensions = property.initializer.elements.map((element) => ts.isStringLiteral(element) ? element.text : unsupported());
  if (!extensions.length || extensions.some((extension) => !extension) || new Set(extensions).size !== extensions.length) return unsupported();
  return extensions;
}
export function validatePageExtensionsConfig(source: string, extensions: readonly string[]): string[] {
  try {
    return JSON.stringify(pageExtensionsFromConfig(source)) === JSON.stringify(extensions)
      ? [] : ["configured pageExtensions do not match organizer route extensions"];
  } catch (error) {
    return [error instanceof Error ? error.message : "next.config pageExtensions are invalid"];
  }
}
function isPlaceholderExemption(reason: string): boolean {
  const normalized = reason.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (["na", "n a", "todo", "t o d o", "tbd", "t b d", "later", "future", "pending", "none"].includes(normalized)) return true;
  return /^(?:n *a|t *o *d *o|t *b *d|not yet(?: exposed| implemented)?|not currently exposed|not applicable|to be determined|will add later|not exposed yet|coming soon|later after)(?: |$)/.test(normalized) ||
    /^(?:pending (?:future|mcp|implementation|tool|work)|none (?:for now|until|yet))(?: |$)/.test(normalized);
}
function urlSegments(directories: readonly string[], prefix: readonly string[]): { segments: string[]; intercepted: boolean } | null {
  const markers = ["(..)(..)", "(.)", "(..)", "(...)"];
  const index = directories.findIndex((segment) => markers.some((marker) => segment.startsWith(marker)));
  const marker = index < 0 ? undefined : markers.find((item) => directories[index].startsWith(item));
  const visible = (segments: readonly string[]) => segments.filter((segment) => !segment.startsWith("@") && !(segment.startsWith("(") && segment.endsWith(")")));
  let absolute = [...prefix, ...visible(directories)];
  if (marker) {
    const before = [...prefix, ...visible(directories.slice(0, index))];
    const climb = marker === "(..)(..)" ? 2 : marker === "(..)" ? 1 : 0;
    const target = directories[index].slice(marker.length);
    if (!target || before.length < climb) throw new Error("invalid organizer interception route");
    absolute = [...(marker === "(...)" ? [] : before.slice(0, before.length - climb)), ...visible([target, ...directories.slice(index + 1)])];
  }
  if (!prefix.every((segment, index) => absolute[index] === segment)) return null;
  return { segments: absolute.slice(prefix.length), intercepted: Boolean(marker) };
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
  const verificationTimestamp = parseDate(options.verificationDate ?? new Date().toISOString().slice(0, 10));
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
  const sortedManifestKeys = [...manifestKeys].sort();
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
  const reviewedGapEvidence = options.reviewedGapEvidence ?? (options.reviewedOpenGapIssues
    ? new Map([...options.reviewedOpenGapIssues.keys()].flatMap((number) => REVIEWED_GAP_EVIDENCE.has(number) ? [[number, REVIEWED_GAP_EVIDENCE.get(number)!] as const] : []))
    : REVIEWED_GAP_EVIDENCE);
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
    const evidence = reviewedGapEvidence.get(issueNumber);
    if (!evidence) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has no reviewed OPEN evidence`);
      continue;
    }
    if (evidence.state !== "OPEN")
      errors.push(`reviewed open-gap inventory issue #${issueNumber} is not recorded OPEN`);
    if (evidence.url !== `https://github.com/The-AIE/Conference-OS/issues/${issueNumber}`)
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
        for (const issueNumber of gapIssuesByRouteInventory.get(route) ?? []) {
          if (!issueNumbers.includes(issueNumber))
            errors.push(`${route}: missing reviewed gap issue #${issueNumber}`);
        }
        for (const issueNumber of issueNumbers as number[]) {
          usedGapIssues.add(issueNumber);
          const metadata = reviewedGapIssues.get(issueNumber), evidence = reviewedGapEvidence.get(issueNumber);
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
      const reason = value.exempt.trim();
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
  const routeFiles = new Set((options.pageExtensions ?? DEFAULT_PAGE_EXTENSIONS)
    .flatMap((extension) => [`page.${extension}`, `route.${extension}`]));
  const organizerUrlPrefix = (options.organizerUrlPrefix ?? (options.appRoot
    ? path.relative(realpathSync(options.appRoot), realRoot).split(path.sep)
      .filter((segment) => !segment.startsWith("@") && !(segment.startsWith("(") && segment.endsWith(")")))
      .join("/")
    : "organizer")).split("/").filter(Boolean);
  const isInsideRoot = (target: string): boolean => isInsideOrganizerRoot(realRoot, target);
  function visit(directory: string, segments: string[], ancestors: ReadonlySet<string>): void {
    const realDirectory = realpathSync(directory);
    if (!isInsideRoot(realDirectory)) return;
    if (ancestors.has(realDirectory)) return;
    const nextAncestors = new Set(ancestors).add(realDirectory);
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      let info: Pick<typeof entry, "isFile" | "isDirectory"> = entry;
      if (entry.isSymbolicLink()) {
        try {
          if (!isInsideRoot(realpathSync(entryPath))) continue;
          info = statSync(entryPath);
        } catch { continue; /* Broken links are not routes. */ }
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
  visit(root, [], new Set());
  for (const [key, sources] of byKey) {
    const canonical = sources.filter(({ intercepted, companion }) => !intercepted && !companion);
    if (sources.length > 1 && (new Set(sources.map(({ handler }) => handler)).size > 1 || canonical.length !== 1))
      throw new Error(`organizer route collision for ${key}: ${sources.map(({ source }) => source).sort().join(", ")}`);
  }
  return [...byKey.keys()].sort();
}

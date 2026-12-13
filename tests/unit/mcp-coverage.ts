/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { isDeniedMcpTool } from "../../src/lib/mcp-acl";
export const REQUIRED_TOP_LEVEL_AREAS = ["admin", "compliance", "events", "health", "legal", "organization", "reviews", "support", "venues"] as const;
type GapBinding = { route: string; operations: readonly string[] };
type ReviewedOpenGapIssue = { state: "OPEN" | "CLOSED"; title: string; url: string; verifiedAt: string; bindings: readonly GapBinding[] };
const binding = (route: string, ...operations: string[]): readonly GapBinding[] => [{ route, operations }];
export const REVIEWED_VERIFICATION_DATE = "2026-12-13";
type GapEvidence = readonly [verifiedAt: string, titleSha256: string, bindingsSha256: string];
const REVIEWED_GAP_EVIDENCE: ReadonlyMap<number, GapEvidence> = new Map([
  [139,["2026-12-13","afa162bfbfa6e53edf740eb83eadfad23bae3a48efe0c8cd61dac1545fb4d364","464ef50ec22cdbb97424c38639f3fd38d3bbb444a44fd1464161632bb634cd5e"]], [152,["2026-12-13","1c490cc0307c654926f0d5ded0a5f4d516717c8cfacbbe379308df1d0698942e","137ded24fa2be5863c328d5a66c92509d21777753a88a15d79449e7cb6417bab"]], [155,["2026-12-13","6abd7bc77c792a6e01774f0773368ff0dd6472a37eb094d07ea74ac20e55bc68","697832c2c4667d311eee5aa576ef08e918e2fbf901ceb90d6b9cac80920fa12b"]], [161,["2026-12-13","41c0bf8b7db8f52ef28501f8cdbc6f81580137e89fc91f3ec138677c1e668335","fb586982027a83cbb707ec5571cb14485877bdd3163a241118b603ac2530ad48"]],
  [162,["2026-12-13","d568c168685c1e0449f469954848b6a919fa189d1d763d56e676a2b933b9274a","9acf37328dcfda580a41daa781d9314c6b8b73fc0204c1bf911a354e69ec2873"]], [163,["2026-12-13","fadf5e7560efd3f32f8ff4eb9c598a5cdc03ea7ed2e98fd89470f9dc15afbc3b","0b8af2d48c051f3406c5dd52a9a5c39afb22d7a0bac0b68c0012b45b4135bf99"]], [167,["2026-12-13","4ee551c5873bb0c1aabbea919fffc916fd1d00ad1c0287279229ffc33cb79553","ca673669ea9124658d28cdf325eefa4b6ffb86a013a3ec562473e35c960e9569"]], [168,["2026-12-13","3070be33dd256195eb88b827be5b5e21680c348de851165e9a621c6bf665ab40","09220ef7b5e66af6c516f9087cd53ea96d467c6ae71508612a915da349a79753"]],
  [171,["2026-12-13","be1d5ddfda086fa444f4d768400404528074b41d3caffb753f59626e2e55d350","8fb51aea448fc6f1e968d9c19701d37b469928082697ce38344941d8e18a4e0c"]], [175,["2026-12-13","b04a28254972c688a89b917b149674732a96bec61ebfe897a3f640d1d9f155a5","1df4087c09d387c1e7f5a187756fbb11855051b238e56f4df5b00a0609efca89"]], [178,["2026-12-13","a150d466333d5774ab5a5758346725fa456b5b9b4bf3625f737d9c0949e2ead4","154445981c4bf0af62e4b52d481c4913ded204a9a31e020a2d2a441a33e17a97"]], [182,["2026-12-13","fa40ec1eb0a0a559fd5f6b5a29181b1d95bf2abb4b1588b936fb46f6cad5a942","69cfeafa5db3233994a1ea748e637307bb292ae86838c48df8c28b0f12fd455b"]],
  [186,["2026-12-13","fccf6fb5709f8d9f8607f84ac05522b66f0f16741549fbe03bd00e0e85208a77","2c128ca074c44f4e91eb931c35a28ae896fd6eda5686053e4e03811d6374e0d4"]], [208,["2026-12-13","caf9f60b5952e168cfc386c13e447ebe42afbf8674b5244442330538c312d6c0","dc26d1a7a90d1b485e80edff541b2599974d313de7074dacba27e30d76b4ddc4"]], [736,["2026-12-13","0ef36552bf905c44231862bfb35757d1c7aefe1569c738ad7eefe949dc4c2354","14aead1c627bdae8b9d6c61bdf43c94c17fb3d14b86646ffbf1a9c28b08bd200"]], [738,["2026-12-13","aac56ad2a32fa605d9e8f19cc8f4b203319125c2ab958099cd71088c34ddc01e","e3019ba528c67ac0cbbabf73359f15b3d350a5ff47c707130b73fbedf4a1eaee"]],
  [739,["2026-12-13","6ddf6c12e918cba0cc343c7171e6df11083facf52d777b8b16fb6cf8b6250430","968ad9e8c8c8f17f5743954c00536fe070aa75133a751ba280e7a893446763f0"]], [740,["2026-12-13","f23bb402f41b317d902367e6562defbaaa088bbbb0cc5851e3f2a7fdd7bcf081","f99137df4b515fc192afe39c444f4c38ef42ac4b660ba2f95f702cb129d7dd72"]], [741,["2026-12-13","e2c46e8389f3e89e3389ea89143914b169609391a9bb4dc977989ab0b7aad7d8","201b3649cec5042367b3fb43605a5c6ff75120b2d63521e253b1463a2f4d7440"]], [742,["2026-12-13","19aaa118f026874fe32bf8974f58446d55f90861e31e9b8efe69061b0e1efecb","18a44d09de29962a6db96afdbc884ed5ef5005e5bb1c4fc01cb050ecfe85908d"]],
  [743,["2026-12-13","81c6a406704a9cd7e53dafe4074607677742967024a90c76198b38579999c8ce","91c8941433010428647a1a3f2dad97a44f7df86fa4ee8428ac735fe26cf2b67d"]], [744,["2026-12-13","4e077a7476e0e5548cdb42aa78616f7f0cc2502bd2853c505517649e75684946","0b1035a53ec13617e741c77c72e1254231f093e522fc2ee14ca0417fb8acf548"]], [745,["2026-12-13","4f61e088488372b88409b85d1850f8bc4b2375549d1bc6d6442a03fa0ad4fd1f","dc4a1b53f0e6c443d87fd92e931d6416cccd7ee02e00f47a8f4a61d5fe42caf8"]], [746,["2026-12-13","f9f40415859d2370d82cd07f4bdfba97386b0827dde36b1ea918e40073f3330a","c96d4680d4a8b0762f5daab549101c9cc914832bbf9508406c100f176e1b4152"]],
  [747,["2026-12-13","1c3c3909d80b1d4178eaf1b48f86e2f3066787f951ce6b831a18abcc13c0d640","bd3a0bd99e80bcbbd3b597cac811fb26c2e46e37597004a13f13d4b9caf898ed"]], [748,["2026-12-13","da0f1e4d750c517323db16810858e1b2c599000ea62b2b52c8f5aeccafe51224","8ce12cfbec3958f942b2c48b354b784a376afe1bdd2a94ba9df5888bf124941f"]], [749,["2026-12-13","ee8f14e567db5bd306926ce3aaeac8adc495e328ea207ce71ac5c4934a86c656","53db77bd0d3d8da2f94a3ecabdc9b362f412963f28c45059c92bd865e75e2fe1"]], [750,["2026-12-13","910ca2a534d6e231d65be30376c33f4d962f455dbdfa08918f50fbf88c604af6","290e7c3c71e5a27a6165eaee3e70ede6a381c3df02856b1837c22bf4965a6c1f"]],
  [751,["2026-12-13","1e597ae7ae5d83ea646cc451b7f91e2ef5ff017ad64a5aa4c4e3a05796ecbbef","d8fa4d603559b9409256b6303a36246a28d717ea7f281491ba6684210b075e11"]], [752,["2026-12-13","e28a043f8eab4c32efe410ff6c80c01a180fcbdc22aba75333fb3373cf4e4886","642050f9762dd07c7adadf4794e4f20c0e33877fe744672d994ad920e267be84"]], [753,["2026-12-13","451de498c26efa993281da5078fa98041cd98f9036d7c4136b8fdd70a990a268","eb53d8085719bd53731ed185cef0dcaddac2e211b283e9d9ab169d180cc5ea89"]], [754,["2026-12-13","f79f7fe65b2902060f82667ab31feadc3579d59e1eb5479e32f044444eb4e65c","08d5edebf029d7b399116a9aaa011860e351626a0047d00acb29df9319bcf944"]],
  [755,["2026-12-13","79d1f8852cbecfa3d84a8257d4fafb5856b601e57e53956e0389df58f751d7c4","2a411315fcb50ff066bfa6ccad9d0ed10c9d5c1b08ec81927a466c88b48c3b02"]], [756,["2026-12-13","20b7bceafc75c4c3b94714c5fcd3ee4cd0b1f3b824b01b044fd1129678bba9a7","dc9f6b816a402e5114fcac02b220afa7fa413c4d5456a0d801be789a88d16d6a"]], [757,["2026-12-13","1bf2a071321525f9d40ba83040ecba8a31b30d09a69277fb3cd2bd8b51610666","2653b41df0275f770e90ed702197323e1fcccfc5a95c233893f5b1ca1fb45f89"]], [758,["2026-12-13","fcb325144c212df4b4fdaca5592994e7fc2c64def7b6ade45608b898d1b89a23","c28a77c6521fbe5a1568ce7eabc5f5e59c103e8b0d72a7084e5503f371212379"]],
]);
const issue = (number: number, title: string, bindings: readonly GapBinding[]) => [number, { state: "OPEN" as const, title,
  url: `https://github.com/The-AIE/Conference-OS/issues/${number}`, verifiedAt: REVIEWED_VERIFICATION_DATE, bindings }] as const;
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
type ToolCoverage = { tools: readonly string[]; operations: readonly string[] };
const toolCoverage = (tools: string[], ...operations: string[]): ToolCoverage => ({ tools, operations });
export const REVIEWED_TOOL_COVERAGE: ReadonlyMap<string, ToolCoverage> = new Map([
  ["admin/announcement", toolCoverage(["get_site_announcement", "update_site_announcement"], "read and update site announcement")],
  ["admin/updates", toolCoverage(["install_status", "promote_install"], "read and promote installation")],
  ["events", toolCoverage(["list_all_events"], "list events")],
  ["events/new", toolCoverage(["create_event"], "create event")],
  ["legal", toolCoverage(["list_legal_documents", "upsert_legal_document"], "manage legal documents")],
  ["organization/homepage", toolCoverage(["add_homepage_section", "set_homepage_order", "update_homepage_section_config"], "add, order, show or hide, and configure homepage sections")],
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
export const DEFAULT_PAGE_EXTENSIONS = ["js", "jsx", "ts", "tsx"] as const;
export function pageExtensionsFromConfig(source: string): readonly string[] {
  const tree = ts.createSourceFile("next.config.ts", source, ts.ScriptTarget.Latest, true);
  const unsupported = (): never => { throw new Error("next.config pageExtensions require an unambiguous exported config and a non-empty literal string array"); };
  if (ts.transpileModule(source, { reportDiagnostics: true }).diagnostics?.length) return unsupported();
  const declarations = new Map<string, ts.Expression>(), wrappers = new Set<string>();
  for (const statement of tree.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const)
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.initializer) declarations.set(declaration.name.text, declaration.initializer);
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
        const name = (binding.propertyName ?? binding.name).text;
        if ((statement.moduleSpecifier.text === "botid/next/config" && name === "withBotId") ||
            (statement.moduleSpecifier.text === "@sentry/nextjs/config" && name === "withSentryConfig")) wrappers.add(binding.name.text);
      }
    }
  }
  function config(expression: ts.Expression, seen = new Set<string>()): ts.ObjectLiteralExpression {
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) return config(expression.expression, seen);
    if (ts.isObjectLiteralExpression(expression)) return expression;
    if (ts.isIdentifier(expression) && !seen.has(expression.text)) {
      const initializer = declarations.get(expression.text);
      if (initializer) return config(initializer, new Set(seen).add(expression.text));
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
  if (["later", "future"].includes(normalized)) return true;
  const roots = ["na", "todo", "tbd", "not yet", "not currently exposed", "not yet exposed", "not applicable",
    "to be determined", "will add later", "not exposed yet", "pending", "none", "coming soon", "not yet implemented", "later after"];
  return roots.some((root) => new RegExp(`^${[...root.replaceAll(" ", "")].join(" *")}(?: |$)`).test(normalized));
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
  requireAllReviewedGapIssuesUsed?: boolean; enforceReviewedToolCoverage?: boolean; verificationDate?: string };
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
function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value) ?? "undefined").digest("hex");
}
export function validateMcpCoverage(
  raw: string,
  routeKeys: readonly string[],
  toolRegistry: Pick<ReadonlyMap<string, unknown>, "has">,
  options: CoverageValidationOptions = {},
): string[] {
  const verificationTimestamp = parseDate(options.verificationDate ?? REVIEWED_VERIFICATION_DATE);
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
  const reviewedGapIssues = options.reviewedOpenGapIssues ?? REVIEWED_OPEN_GAP_ISSUES;
  const gapIssuesByRouteInventory = gapIssuesByRoute(reviewedGapIssues);
  const usedGapIssues = new Set<number>();
  const seenBindings = new Set<string>();
  for (const [issueNumber, metadata] of reviewedGapIssues) {
    const evidence = REVIEWED_GAP_EVIDENCE.get(issueNumber);
    if (!evidence) {
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has no route-operation contract`);
      continue;
    }
    if (sha256(metadata.title) !== evidence[1])
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match exact reviewed title`);
    if (sha256(metadata.bindings) !== evidence[2])
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match reviewed route-operation bindings`);
    if (metadata.verifiedAt !== evidence[0])
      errors.push(`reviewed open-gap inventory issue #${issueNumber} does not match reviewed verification evidence`);
    if (metadata.state !== "OPEN")
      errors.push(`reviewed open-gap inventory issue #${issueNumber} is not recorded OPEN`);
    if (metadata.url !== `https://github.com/The-AIE/Conference-OS/issues/${issueNumber}`)
      errors.push(`reviewed open-gap inventory issue #${issueNumber} has invalid reviewed metadata`);
    const verifiedTimestamp = parseDate(metadata.verifiedAt);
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
          const metadata = reviewedGapIssues.get(issueNumber);
          if (!metadata) errors.push(`${route}: gap issue #${issueNumber} is not in the reviewed open-gap inventory`); else if (metadata.state !== "OPEN") {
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
      .filter((segment) => !(segment.startsWith("(") && segment.endsWith(")")))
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
            companion: !handler && !route.intercepted && segments.some((segment) => segment.startsWith("@")) });
          byKey.set(key, sources);
        }
      }
      if (info.isDirectory() && !entry.name.startsWith("_")) visit(entryPath, [...segments, entry.name], nextAncestors);
    }
  }
  visit(root, [], new Set());
  for (const [key, sources] of byKey) {
    const canonical = sources.filter(({ intercepted, companion }) => !intercepted && !companion);
    if (sources.length > 1 && (new Set(sources.map(({ handler }) => handler)).size > 1 || canonical.length > 1 ||
        (canonical.length === 0 && sources.some(({ companion }) => !companion))))
      throw new Error(`organizer route collision for ${key}: ${sources.map(({ source }) => source).sort().join(", ")}`);
  }
  return [...byKey.keys()].sort();
}

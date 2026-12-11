/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { isMainModule } from './lib/is-main.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const settings = 'src/app/(admin)/organizer/events/[slug]/settings';
// Diagnostic dispositions, not an allowlist or an enforcing sensor. Unit 2 must
// resolve the remaining callback edges and prove classifier dominance (AC5).
export const sections = {
  'ai-agent': ['migrated', 'updateAiAgent directly; one Event update then settings revalidation; avatar callbacks delegated', 'settings-save-failure'],
  'travel': ['migrated', 'travelResult; writeEventTravelContent upsert or existing conflict transaction, then revalidation; dirty snapshot retained', 'settings-save-failure;travel-settings-save'],
  'slack-integration': ['migrated', 'integrationResult; unchanged upsert and milestone transaction, then revalidation; test sends provider once without a transaction or retry', 'settings-save-failure'],
  'discord-integration': ['migrated', 'integrationResult; unchanged upsert and milestone transaction, then revalidation; test sends provider once without a transaction or retry', 'settings-save-failure'],
  'danger-zone': ['migrated', 'deleteResult; unchanged invoice provider effects BEFORE serializable delete; volunteer refusal can follow invoice cancellation; attachment cleanup/cache/revalidation AFTER commit; no automatic provider retry', 'settings-save-failure;danger-zone-secondary-confirm;delete-event-attachment-cleanup'],
  'branding': ['migrated', 'rowResult; one Event update then settings/public/brand revalidation; one confirmed toast including custom favicon notice', 'settings-form-results;url-save-actions'],
  'cfp-config': ['migrated', 'rowResult; Event update, serializable track creation, or track delete; revalidation after write; create resets unchanged draft only', 'settings-form-results'],
  'tickets': ['migrated', 'rowResult; single Event/TicketType write then cache invalidation/revalidation; create resets unchanged draft only', 'settings-form-results;event-ticket-config-action'],
  'policies': ['migrated', 'rowResult; single Event/EventPolicy write then revalidation; create resets unchanged draft only', 'settings-form-results'],
  'venue-and-rooms': ['migrated', 'rowResult; single Event update then revalidation; preserve selection and allow explicit resubmission', 'settings-form-results'],
  'tracking': ['migrated', 'trackingResult; validateCustomHeadScripts refusal before one Event update, then settings/public revalidation', 'settings-form-results'],
  'convince-your-boss': ['migrated', 'declaredSuccess; one justification upsert then settings/public revalidation; confirmed enabled controls preview', 'settings-form-results'],
  'attendee-organizations': ['pending-unit-2', 'create/update DTO, delete/reorder void; logo/CSP validation preserved; row callback and image helper pending', 'attendee-org-logo-form;attendee-org-logo-validation'],
  'public-page': ['pending-unit-2', 'shared atomic section/config writer with conflict token; reorder/toggle/reset/full-save and callbacks pending', 'event-page-sections'],
  'embeds': ['pending-unit-2', 'create/update/rotate/delete DTOs; list callback and optimistic transitions pending; clipboard local-only', 'pending-unit-2'],
  'knowledge-base': ['pending-unit-2', 'single FAQ write then revalidation; create/update/toggle/delete transitions pending', 'pending-unit-2'],
  'reviews': ['pending-unit-2', 'external review actions; single Event/Testimonial write then revalidation; PR #718 owns actions', 'pending-unit-2'],
  'custom-domain': ['pending-unit-2', 'challenge is read-only; verification performs DNS before Event update and revalidation; clear updates Event', 'pending-unit-2'],
  'email-notifications': ['pending-unit-2', 'integration transaction and revalidation catch boundary need audit', 'organizer-email-settings-component;organizer-email-settings-action'],
  'visibility': ['pending-unit-2', 'one Event update after password helper; returned password state and clear/reset pending', 'pending-unit-2'],
  'esp-integration': ['read-only', 'deployment-wide binding and link; no mutation handler', 'unchanged'],
  'event-details': ['delegated', 'existing status/confirmation contract, atomic schedule purge/Event write; preserve existing behavior', 'seed-publish-gate;schedule-purge-on-date-change'],
  'event-image-upload': ['delegated', 'provider completion/error callbacks; storage write followed by parent draft update; unit 2 callback registration', 'pending-unit-2'],
};
const unusedActions = {
  listEmbedConfigs: 'read-only: embed list query; retain DTO',
  updateEspIntegration: 'read-only section: deprecated action rejects; no current section caller',
  updateDemoMode: 'delegated: admin/demo-mode client; retain sweep/provider contract',
  updateTrack: 'delegated: no current section caller; retain track-write-service contract',
  updateCustomPolicy: 'delegated: no current section caller; retain policy DTO',
  updateTicketType: 'delegated: no current section caller; retain ticket DTO',
};
const manual = [
  ['reviews.tsx', 'external organizer review action imports', 'delegated', 'pending-unit-2; PR #718 action contracts unchanged'],
  ['danger-zone.tsx', 'external ConfirmDialog → handleDeleteEvent', 'delegated', 'callback reaches migrated handler; dialog unchanged'],
  ['ai-agent.tsx', 'UploadButton onClientUploadComplete/onUploadError', 'delegated', 'avatar upload and local URL; pending-unit-2'],
  ['event-image-upload.tsx', 'UploadButton callbacks → onUploaded', 'delegated', 'event-details/public-page parent fields; pending-unit-2'],
  ['attendee-organizations.tsx', 'HostedImageField → row/create setters', 'delegated', 'external shared component; pending-unit-2'],
  ['embeds.tsx', 'copySnippet → navigator.clipboard.writeText', 'local-only', 'clipboard does not persist event settings'],
  ['custom-domain.tsx', 'showChallenge → getCustomDomainChallenge', 'read-only', 'challenge lookup/signing does not save a domain'],
];
function files(directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? files(path) : /\.(?:ts|tsx)$/.test(path) ? [path] : [];
  }).sort();
}
function parse(path) { return ts.createSourceFile(path, readFileSync(join(root, path), 'utf8'), ts.ScriptTarget.Latest, true); }
function visit(node, fn) { fn(node); ts.forEachChild(node, child => visit(child, fn)); }
function location(source, node) { return `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`; }
function actionModule(path, specifier) {
  const resolved = specifier.startsWith('@/') ? `src/${specifier.slice(2)}` : relative(root, resolve(root, path, '..', specifier));
  return resolved === `${settings}/actions` || resolved.startsWith(`${settings}/actions/`) || resolved === 'src/app/(admin)/organizer/reviews/actions';
}

export function inventory() {
  const actions = new Map();
  for (const path of files(`${settings}/actions`)) {
    const source = parse(path);
    for (const node of source.statements) if (ts.isFunctionDeclaration(node) && node.name && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      actions.set(node.name.text, { action: node.name.text, definition: location(source, node), callers: [], dispositions: new Set() });
    }
  }
  const handlers = [];
  for (const path of [...files('src'), ...files('tests')]) {
    const source = parse(path), imported = new Map();
    for (const node of source.statements) if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && actionModule(path, node.moduleSpecifier.text)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const item of bindings.elements) imported.set(item.name.text, (item.propertyName ?? item.name).text);
    }
    const section = path.startsWith(`${settings}/sections/`) ? path.split('/').at(-1).replace('.tsx', '') : null;
    for (const [local, action] of imported) actions.get(action)?.callers.push({ file: path, local, kind: section ? 'section' : path.startsWith('tests/') ? 'unit/integration-test import' : 'production import' });
    if (!section) continue;
    const declarations = new Map();
    visit(source, node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isArrowFunction(node.initializer)) declarations.set(node.name.text, node.initializer);
      if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node);
    });
    function calls(name, seen = new Set()) {
      if (seen.has(name)) return [];
      seen.add(name); const result = [];
      visit(declarations.get(name), node => {
        if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
        const target = node.expression.text;
        if (imported.has(target)) result.push(imported.get(target));
        else if (declarations.has(target)) result.push(...calls(target, seen));
      });
      return [...new Set(result)].sort();
    }
    for (const [name, node] of declarations) if (/^(handle|save|commit|persist|move|toggle|reset|copy|request|confirm|dismiss|add|remove|update|show|verify|clear)/.test(name)) {
      const targets = calls(name);
      const disposition = name === 'copySnippet' ? 'local-only' : name === 'showChallenge' ? 'read-only' : targets.length ? sections[section][0] : 'local-only';
      for (const target of targets) actions.get(target)?.dispositions.add(disposition);
      handlers.push({ section, handler: name, location: location(source, node), actions: targets, disposition, handling: disposition === 'migrated' ? 'strict classifier via settings-mutation.run; native adapters in settings-adapters.ts' : sections[section][1] });
    }
  }
  return {
    scope: 'Diagnostic unit-1 inventory; no enforcement, exemptions, AC1 equality or AC5 claim. Named import/local-call edges only. Dynamic/namespace imports, callback props and source/text references require unit-2 classification.',
    sections, handlers, manual, manualCount: manual.length,
    actions: [...actions.values()].map(action => ({ ...action, dispositions: action.action === 'updateAiAgent' ? ['changed-directly'] : [...action.dispositions].sort().length ? [...action.dispositions].sort().map(value => value === 'migrated' ? 'adapted behind unchanged public contract' : value) : [unusedActions[action.action] ?? 'delegated: no named section caller; retain public contract'] })),
    affectedFiles: [
      ...Object.keys(sections).filter(name => sections[name][0] === 'migrated').map(name => `${settings}/sections/${name}.tsx`),
      ...['action-result.ts', 'settings-adapters.ts', 'settings-mutation.ts', 'actions/integrations.ts'].map(name => `${settings}/${name}`),
      ...['settings-save-failure', 'settings-form-results', 'settings-result-classifier', 'url-save-actions', 'demo-contact-policy', 'danger-zone-secondary-confirm', 'settings-native-contracts'].map(name => `tests/unit/${name}.test.ts`),
      'tests/integration/release-fixture-independence.test.ts', 'scripts/settings-save-inventory.mjs', 'scripts/settings-save-inventory.test.mjs', 'docs/user/organizer.md', 'docs/evidence/145/settings-desktop.png', 'docs/evidence/145/settings-mobile.png',
    ].sort(),
  };
}
if (isMainModule(import.meta.url)) process.stdout.write(`${JSON.stringify(inventory(), null, 2)}\n`);

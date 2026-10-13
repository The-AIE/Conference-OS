/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2283: shared site-footer read and replace-all write.
 *
 * This module is not a server action. `nav-items-actions.ts` calls it after
 * `requireAdmin()`. The MCP handlers call it after their own API-key check.
 * Href and label rules are `validateNavHref` plus the same label cap the
 * footer materializer uses — there is no second validator.
 *
 * "Powered by ConferenceOS" is not a field here. It stays a fixed anchor in
 * `AtaiSiteFooter`.
 */

import { revalidatePath, revalidateTag } from 'next/cache';
import type { NavPlacement, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  ATAI_FOOTER_COLUMNS,
  ATAI_FOOTER_LEGAL_LINKS,
} from '@/lib/atai-site-chrome';
import { validateNavHref } from '@/lib/nav-href-validate';

/**
 * Must stay equal to `ORG_ROOT_BRANDING_CACHE_TAG` in
 * `organization-root-branding.ts`. Imported there would pull `unstable_cache`
 * into every MCP registry load. The unit test asserts the two strings match.
 */
const ORG_ROOT_BRANDING_CACHE_TAG = 'organization-favicon';

/** Same cap the navigation editor enforces on every NavItem label. */
export const NAV_LABEL_MAX_LENGTH = 60;

const SERIALIZATION_FAILURE_CODE = 'P2034';

export interface FooterMaterializeItem {
  tempId: string;
  parentTempId: string | null;
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
  order: number;
}

export interface SiteFooterLinkInput {
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
}

export interface SiteFooterColumnInput {
  label: string;
  /** When omitted by the parser, columns are saved visible. */
  visible: boolean;
  links: SiteFooterLinkInput[];
}

/**
 * `legalLinks`, `blurb`, and `regionLine` are absent when the caller did
 * not send them. `null` on the text fields clears the organization column.
 */
export interface SiteFooterReplacement {
  columns: SiteFooterColumnInput[];
  legalLinks?: SiteFooterLinkInput[];
  blurb?: string | null;
  regionLine?: string | null;
}

export interface SiteFooterLinkView {
  id: string;
  label: string;
  href: string;
  external: boolean;
  visible: boolean;
  order: number;
}

export interface SiteFooterColumnView {
  id: string;
  label: string;
  visible: boolean;
  order: number;
  links: SiteFooterLinkView[];
}

export interface SiteFooterView {
  columns: SiteFooterColumnView[];
  legalLinks: SiteFooterLinkView[];
  /** Organization.blurb as stored. Null when unset. Not the on-screen fallback sentence. */
  blurb: string | null;
  /** Organization.location as stored. Null when unset. Not the on-screen fallback region. */
  regionLine: string | null;
  source: {
    columns: 'db' | 'default';
    legalLinks: 'db' | 'default';
  };
}

export type SiteFooterParseResult =
  | { ok: true; value: SiteFooterReplacement }
  | { ok: false; error: string };

export type SiteFooterCommitResult =
  | { ok: true; footer: SiteFooterView }
  | { ok: false; error: string };

type FooterRow = {
  id: string;
  label: string;
  href: string;
  visible: boolean;
  external: boolean;
  order: number;
  parentId: string | null;
};

/**
 * Interactive-transaction client, or the root client for a standalone read.
 * PrismaClient is not a TransactionClient, so the read default cannot be
 * typed as only the transaction client.
 */
type FooterDb = Prisma.TransactionClient | typeof prisma;

const ROW_SELECT = {
  id: true,
  label: true,
  href: true,
  visible: true,
  external: true,
  order: true,
  parentId: true,
} as const;

class SiteFooterWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiteFooterWriteError';
  }
}

function isSerializationFailure(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === SERIALIZATION_FAILURE_CODE
  );
}

function byOrderThenId(a: FooterRow, b: FooterRow): number {
  return a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function toLink(row: FooterRow): SiteFooterLinkView {
  return {
    id: row.id,
    label: row.label,
    href: row.href,
    external: row.external,
    visible: row.visible,
    order: row.order,
  };
}

function defaultColumns(): SiteFooterColumnView[] {
  return ATAI_FOOTER_COLUMNS.map((column, order) => ({
    id: `default:column:${order}`,
    label: column.label,
    visible: true,
    order,
    links: column.children.map((link, linkOrder) => ({
      id: `default:column:${order}:link:${linkOrder}`,
      label: link.label,
      href: link.href,
      external: link.newTab === true,
      visible: true,
      order: linkOrder,
    })),
  }));
}

function defaultLegalLinks(): SiteFooterLinkView[] {
  return ATAI_FOOTER_LEGAL_LINKS.map((link, order) => ({
    id: `default:legal:${order}`,
    label: link.label,
    href: link.href,
    external: link.newTab === true,
    visible: true,
    order,
  }));
}

/**
 * Saved rows, including hidden ones. An empty list is not an explicit empty
 * footer: `getSiteFooterOverride` treats zero rows as "use the built-in
 * columns", and this view reports that as `source: "default"`.
 * A top-level row that is itself a link (not a `#` group) is returned as a
 * one-link column so a later replace does not drop it.
 */
function shapeColumns(rows: readonly FooterRow[]): {
  columns: SiteFooterColumnView[];
  source: 'db' | 'default';
} {
  if (rows.length === 0) {
    return { columns: defaultColumns(), source: 'default' };
  }
  const childrenByParent = new Map<string, FooterRow[]>();
  for (const row of rows) {
    if (row.parentId === null) continue;
    const list = childrenByParent.get(row.parentId) ?? [];
    list.push(row);
    childrenByParent.set(row.parentId, list);
  }
  const consumed = new Set<string>();
  const columns: SiteFooterColumnView[] = [];
  const tops = rows.filter((row) => row.parentId === null).sort(byOrderThenId);
  for (const top of tops) {
    consumed.add(top.id);
    const kids = (childrenByParent.get(top.id) ?? []).sort(byOrderThenId);
    for (const kid of kids) consumed.add(kid.id);
    if (kids.length === 0 && top.href !== '#') {
      columns.push({
        id: top.id,
        label: top.label,
        visible: top.visible,
        order: top.order,
        links: [toLink(top)],
      });
      continue;
    }
    columns.push({
      id: top.id,
      label: top.label,
      visible: top.visible,
      order: top.order,
      links: kids.map(toLink),
    });
  }
  for (const row of rows) {
    if (consumed.has(row.id)) continue;
    columns.push({
      id: row.id,
      label: row.label,
      visible: row.visible,
      order: row.order,
      links: row.href === '#' ? [] : [toLink(row)],
    });
  }
  return { columns, source: 'db' };
}

function shapeLegal(rows: readonly FooterRow[]): {
  legalLinks: SiteFooterLinkView[];
  source: 'db' | 'default';
} {
  if (rows.length === 0) {
    return { legalLinks: defaultLegalLinks(), source: 'default' };
  }
  const childrenByParent = new Map<string, FooterRow[]>();
  for (const row of rows) {
    if (row.parentId === null) continue;
    const list = childrenByParent.get(row.parentId) ?? [];
    list.push(row);
    childrenByParent.set(row.parentId, list);
  }
  const legalLinks: SiteFooterLinkView[] = [];
  const tops = rows.filter((row) => row.parentId === null).sort(byOrderThenId);
  const consumed = new Set<string>();
  for (const top of tops) {
    consumed.add(top.id);
    const kids = (childrenByParent.get(top.id) ?? []).sort(byOrderThenId);
    if (top.href === '#' || kids.length > 0) {
      for (const kid of kids) {
        consumed.add(kid.id);
        legalLinks.push(toLink(kid));
      }
      continue;
    }
    legalLinks.push(toLink(top));
  }
  for (const row of rows) {
    if (!consumed.has(row.id) && row.href !== '#') legalLinks.push(toLink(row));
  }
  return { legalLinks, source: 'db' };
}

async function loadRows(
  db: FooterDb,
  placement: NavPlacement
): Promise<FooterRow[]> {
  return db.navItem.findMany({
    where: { scope: 'SITE', placement, eventId: null },
    select: ROW_SELECT,
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
  });
}

/**
 * Effective footer for agents. Database errors propagate. This does not use
 * `getSiteFooterOverride`, which turns a failed read into the built-in
 * defaults — that would report `source: "default"` when the read did not succeed.
 */
export async function readEffectiveSiteFooter(
  db: FooterDb = prisma
): Promise<SiteFooterView> {
  // Sequential on purpose: interactive transactions use one connection, and
  // Promise.all on that client is not safe.
  const footerRows = await loadRows(db, 'FOOTER');
  const legalRows = await loadRows(db, 'FOOTER_LEGAL');
  const org = await db.organization.findFirst({
    select: { blurb: true, location: true },
  });
  const columns = shapeColumns(footerRows);
  const legal = shapeLegal(legalRows);
  return {
    columns: columns.columns,
    legalLinks: legal.legalLinks,
    blurb: org?.blurb ?? null,
    regionLine: org?.location ?? null,
    source: { columns: columns.source, legalLinks: legal.source },
  };
}

/**
 * Label, href, and one-level nesting checks shared with
 * `persistFooterMaterialization`. Callers that need "at least one item"
 * enforce that themselves; an empty list is valid here so a replace-all
 * can clear rows.
 */
export function validateFooterMaterializeItems(
  scope: 'SITE' | 'EVENT',
  eventSlug: string | null,
  items: readonly FooterMaterializeItem[]
): { ok: true } | { ok: false; error: string } {
  const tempIds = new Set<string>();
  for (const item of items) {
    if (tempIds.has(item.tempId)) {
      return { ok: false, error: 'Duplicate temporary ids in the save payload.' };
    }
    tempIds.add(item.tempId);
  }
  for (const item of items) {
    if (item.parentTempId !== null && !tempIds.has(item.parentTempId)) {
      return { ok: false, error: 'A nested link points at a missing parent.' };
    }
    if (item.parentTempId !== null && item.href.trim() === '#') {
      return { ok: false, error: 'Groups can only be top-level.' };
    }
  }

  const tops = items
    .filter((item) => item.parentTempId === null)
    .slice()
    .sort((a, b) => a.order - b.order);
  const children = items
    .filter((item) => item.parentTempId !== null)
    .slice()
    .sort((a, b) => a.order - b.order);
  const topsByTempId = new Map(tops.map((item) => [item.tempId, item]));

  for (const item of [...tops, ...children]) {
    const label = item.label.trim();
    if (label.length === 0) return { ok: false, error: 'Label is required.' };
    if (label.length > NAV_LABEL_MAX_LENGTH) {
      return {
        ok: false,
        error: `Label must be ${NAV_LABEL_MAX_LENGTH} characters or fewer.`,
      };
    }
    const hrefCheck = validateNavHref(
      scope,
      item.href.trim(),
      item.external,
      eventSlug ?? undefined
    );
    if (!hrefCheck.ok) return { ok: false, error: hrefCheck.reason };
  }
  for (const item of children) {
    const parentItem = topsByTempId.get(item.parentTempId!);
    if (!parentItem) {
      return { ok: false, error: 'A nested link points at a missing parent.' };
    }
    if (parentItem.href.trim() !== '#') {
      return { ok: false, error: 'Only a group can hold nested links.' };
    }
  }
  return { ok: true };
}

function unknownField(
  record: Record<string, unknown>,
  allowed: readonly string[]
): string | null {
  const allow = new Set(allowed);
  const unknown = Object.keys(record).filter((key) => !allow.has(key)).sort();
  return unknown.length > 0 ? unknown.join(', ') : null;
}

function parseClearableText(
  value: unknown,
  field: string
): { ok: true; text: string | null } | { ok: false; error: string } {
  if (value === null) return { ok: true, text: null };
  if (typeof value !== 'string') {
    return { ok: false, error: `${field} must be a string or null.` };
  }
  const trimmed = value.trim();
  return { ok: true, text: trimmed.length === 0 ? null : trimmed };
}

function parseLink(
  value: unknown,
  where: string
): { ok: true; link: SiteFooterLinkInput } | { ok: false; error: string } {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: `${where} must be an object.` };
  }
  const record = value as Record<string, unknown>;
  const unknown = unknownField(record, ['label', 'href', 'external', 'visible']);
  if (unknown) return { ok: false, error: `${where} has unknown field: ${unknown}.` };
  if (typeof record.label !== 'string') {
    return { ok: false, error: `${where}.label must be a string.` };
  }
  if (typeof record.href !== 'string') {
    return { ok: false, error: `${where}.href must be a string.` };
  }
  if ('external' in record && typeof record.external !== 'boolean') {
    return { ok: false, error: `${where}.external must be a boolean.` };
  }
  if ('visible' in record && typeof record.visible !== 'boolean') {
    return { ok: false, error: `${where}.visible must be a boolean.` };
  }
  return {
    ok: true,
    link: {
      label: record.label,
      href: record.href,
      external: record.external === true,
      visible: record.visible !== false,
    },
  };
}

function parseColumns(
  value: unknown
): { ok: true; columns: SiteFooterColumnInput[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: 'columns must be an array.' };
  const columns: SiteFooterColumnInput[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const where = `columns[${i}]`;
    const raw = value[i];
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `${where} must be an object.` };
    }
    const record = raw as Record<string, unknown>;
    const unknown = unknownField(record, ['label', 'links', 'visible']);
    if (unknown) return { ok: false, error: `${where} has unknown field: ${unknown}.` };
    if (typeof record.label !== 'string') {
      return { ok: false, error: `${where}.label must be a string.` };
    }
    if ('visible' in record && typeof record.visible !== 'boolean') {
      return { ok: false, error: `${where}.visible must be a boolean.` };
    }
    if (!Array.isArray(record.links)) {
      return { ok: false, error: `${where}.links must be an array.` };
    }
    const links: SiteFooterLinkInput[] = [];
    for (let j = 0; j < record.links.length; j += 1) {
      const parsed = parseLink(record.links[j], `${where}.links[${j}]`);
      if (!parsed.ok) return parsed;
      links.push(parsed.link);
    }
    columns.push({
      label: record.label,
      visible: record.visible !== false,
      links,
    });
  }
  return { ok: true, columns };
}

/**
 * Accepts the MCP argument object or the server-action payload.
 * `eventId` is ignored: the footer is site-wide, and authorization already
 * refused an event-scoped principal.
 */
export function parseSiteFooterReplacement(input: unknown): SiteFooterParseResult {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Site footer input must be an object.' };
  }
  const record = input as Record<string, unknown>;
  const unknown = unknownField(record, [
    'columns',
    'legalLinks',
    'blurb',
    'regionLine',
    'eventId',
  ]);
  if (unknown) return { ok: false, error: `Unknown field: ${unknown}.` };
  if (!('columns' in record)) return { ok: false, error: 'columns is required.' };
  const columns = parseColumns(record.columns);
  if (!columns.ok) return columns;

  const value: SiteFooterReplacement = { columns: columns.columns };
  if ('legalLinks' in record) {
    if (!Array.isArray(record.legalLinks)) {
      return {
        ok: false,
        error: 'legalLinks must be an array. Omit it to leave legal links unchanged.',
      };
    }
    const legalLinks: SiteFooterLinkInput[] = [];
    for (let i = 0; i < record.legalLinks.length; i += 1) {
      const parsed = parseLink(record.legalLinks[i], `legalLinks[${i}]`);
      if (!parsed.ok) return parsed;
      if (parsed.link.href.trim() === '#') {
        return { ok: false, error: 'Legal links must be real destinations.' };
      }
      legalLinks.push(parsed.link);
    }
    value.legalLinks = legalLinks;
  }
  if ('blurb' in record) {
    const parsed = parseClearableText(record.blurb, 'blurb');
    if (!parsed.ok) return parsed;
    value.blurb = parsed.text;
  }
  if ('regionLine' in record) {
    const parsed = parseClearableText(record.regionLine, 'regionLine');
    if (!parsed.ok) return parsed;
    value.regionLine = parsed.text;
  }
  return { ok: true, value };
}

function columnsToItems(columns: readonly SiteFooterColumnInput[]): FooterMaterializeItem[] {
  const items: FooterMaterializeItem[] = [];
  columns.forEach((column, index) => {
    const tempId = `column:${index}`;
    items.push({
      tempId,
      parentTempId: null,
      label: column.label,
      href: '#',
      external: false,
      visible: column.visible,
      order: index,
    });
    column.links.forEach((link, linkIndex) => {
      items.push({
        tempId: `column:${index}:link:${linkIndex}`,
        parentTempId: tempId,
        label: link.label,
        href: link.href,
        external: link.external,
        visible: link.visible,
        order: linkIndex,
      });
    });
  });
  return items;
}

function linksToItems(
  links: readonly SiteFooterLinkInput[],
  prefix: string
): FooterMaterializeItem[] {
  return links.map((link, index) => ({
    tempId: `${prefix}:${index}`,
    parentTempId: null,
    label: link.label,
    href: link.href,
    external: link.external,
    visible: link.visible,
    order: index,
  }));
}

async function deletePlacement(tx: FooterDb, placement: NavPlacement): Promise<void> {
  // Same rows `loadRows` reads. Children first so the parent delete is not
  // blocked by the relation. eventId null keeps an event footer untouched.
  await tx.navItem.deleteMany({
    where: { scope: 'SITE', placement, eventId: null, parentId: { not: null } },
  });
  await tx.navItem.deleteMany({
    where: { scope: 'SITE', placement, eventId: null, parentId: null },
  });
}

async function insertItems(
  tx: FooterDb,
  placement: NavPlacement,
  items: readonly FooterMaterializeItem[]
): Promise<void> {
  const tops = items
    .filter((item) => item.parentTempId === null)
    .slice()
    .sort((a, b) => a.order - b.order);
  const children = items
    .filter((item) => item.parentTempId !== null)
    .slice()
    .sort((a, b) => a.order - b.order);
  const realIdByTemp = new Map<string, string>();
  for (const item of tops) {
    const href = item.href.trim();
    const created = await tx.navItem.create({
      data: {
        scope: 'SITE',
        placement,
        eventId: null,
        parentId: null,
        label: item.label.trim(),
        href,
        external: href === '#' ? false : item.external,
        visible: item.visible,
        order: item.order,
      },
      select: { id: true },
    });
    realIdByTemp.set(item.tempId, created.id);
  }
  for (const item of children) {
    const parentId = realIdByTemp.get(item.parentTempId!);
    if (!parentId) throw new SiteFooterWriteError('A nested link points at a missing parent.');
    await tx.navItem.create({
      data: {
        scope: 'SITE',
        placement,
        eventId: null,
        parentId,
        label: item.label.trim(),
        href: item.href.trim(),
        external: item.external,
        visible: item.visible,
        order: item.order,
      },
    });
  }
}

/**
 * Public paths the site-footer editor already refreshes (#2282), plus the
 * organization branding cache when blurb or region line was part of the write.
 */
export function revalidateSiteFooterPaths(): void {
  revalidatePath('/');
  revalidatePath('/', 'layout');
  revalidatePath('/events/[eventSlug]', 'layout');
  revalidatePath('/organizer/admin/navigation');
}

export function siteFooterBrandingCacheTag(): string {
  return ORG_ROOT_BRANDING_CACHE_TAG;
}

function invalidateOrgRootBranding(): void {
  try {
    revalidateTag(ORG_ROOT_BRANDING_CACHE_TAG, { expire: 0 });
  } catch {
    // Outside a Next request the 60s TTL on getCachedOrgRootBranding remains.
  }
}

export interface SiteFooterAuditSnapshot {
  before: SiteFooterView;
  after: SiteFooterView;
}

/**
 * Replace SITE FOOTER rows. When `legalLinks` is present, also replace
 * SITE FOOTER_LEGAL rows. Does not call `requireAdmin` and does not check
 * an API key — the caller must already have authorized.
 * Validation runs before the transaction, so a bad href does not delete
 * the current rows. Audit, when provided, runs inside the same transaction
 * as the writes; a throw rolls the footer change back.
 */
export async function commitSiteFooterReplacement(
  value: SiteFooterReplacement,
  options?: {
    audit?: (tx: Prisma.TransactionClient, snapshot: SiteFooterAuditSnapshot) => Promise<void>;
  }
): Promise<SiteFooterCommitResult> {
  const columnItems = columnsToItems(value.columns);
  if (columnItems.length > 0) {
    const columnCheck = validateFooterMaterializeItems('SITE', null, columnItems);
    if (!columnCheck.ok) return columnCheck;
  }
  const legalItems =
    value.legalLinks === undefined ? null : linksToItems(value.legalLinks, 'legal');
  if (legalItems && legalItems.length > 0) {
    const legalCheck = validateFooterMaterializeItems('SITE', null, legalItems);
    if (!legalCheck.ok) return legalCheck;
  }

  const touchesOrg = value.blurb !== undefined || value.regionLine !== undefined;
  try {
    const footer = await prisma.$transaction(
      async (tx) => {
        const before = await readEffectiveSiteFooter(tx);
        const org = await tx.organization.findFirst({
          select: { id: true },
        });
        const settingText =
          (value.blurb !== undefined && value.blurb !== null) ||
          (value.regionLine !== undefined && value.regionLine !== null);
        if (settingText && !org) {
          throw new SiteFooterWriteError(
            'No Organization row exists to store the blurb or region line.'
          );
        }

        await deletePlacement(tx, 'FOOTER');
        if (columnItems.length > 0) await insertItems(tx, 'FOOTER', columnItems);
        if (legalItems) {
          await deletePlacement(tx, 'FOOTER_LEGAL');
          if (legalItems.length > 0) await insertItems(tx, 'FOOTER_LEGAL', legalItems);
        }
        if (touchesOrg && org) {
          await tx.organization.update({
            where: { id: org.id },
            data: {
              ...(value.blurb !== undefined ? { blurb: value.blurb } : {}),
              ...(value.regionLine !== undefined ? { location: value.regionLine } : {}),
            },
          });
        }
        const after = await readEffectiveSiteFooter(tx);
        if (options?.audit) await options.audit(tx, { before, after });
        return after;
      },
      { isolationLevel: 'Serializable' }
    );
    revalidateSiteFooterPaths();
    if (touchesOrg) invalidateOrgRootBranding();
    return { ok: true, footer };
  } catch (error) {
    if (error instanceof SiteFooterWriteError) {
      return { ok: false, error: error.message };
    }
    if (isSerializationFailure(error)) {
      return {
        ok: false,
        error: 'Someone else just changed this navigation — please retry.',
      };
    }
    throw error;
  }
}

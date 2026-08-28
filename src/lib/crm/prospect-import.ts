/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #876 prospect CSV import.
 * Column mapper, dry-run planning, collision flags — no Prisma.
 */

import { splitCsvLine } from "@/lib/invite-lists";
import {
  crmNameCollision,
  normalizeCrmEmail,
  personDisplayName,
} from "@/lib/crm/local-core";

export const PROSPECT_CSV_TARGET_FIELDS = [
  "email",
  "firstName",
  "lastName",
  "fullName",
  "companyName",
  "jobTitle",
  "phone",
  "tags",
  "roleHint",
  "ignore",
] as const;

export type ProspectCsvTargetField = (typeof PROSPECT_CSV_TARGET_FIELDS)[number];

export type ProspectCsvColumnMapping = Record<string, ProspectCsvTargetField>;

export type ProspectRoleHint = "sponsor" | "partner" | "speaker" | "other";

export type ProspectCsvRow = {
  email: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
  jobTitle: string | null;
  phone: string | null;
  tags: string[];
  roleHints: string[];
};

export type ProspectCsvParseResult =
  | {
      ok: true;
      headers: string[];
      rows: Array<{ lineNumber: number; cells: string[] }>;
    }
  | {
      ok: false;
      error: string;
      code: "empty" | "too_large" | "no_header" | "no_data_rows";
    };

export type ProspectCsvPlannedRow =
  | {
      action: "create" | "link" | "skip" | "collision";
      lineNumber: number;
      prospect: ProspectCsvRow;
      existingContactId?: string;
      reason?: string;
    }
  | {
      action: "malformed";
      lineNumber: number;
      reason: string;
      rawEmail?: string;
    };

export type ProspectCsvImportPlan = {
  rows: ProspectCsvPlannedRow[];
  counts: {
    create: number;
    link: number;
    skip: number;
    collision: number;
    malformed: number;
    totalDataRows: number;
  };
  headers: string[];
  mapping: ProspectCsvColumnMapping;
  missingEmailColumn: boolean;
};

const MAX_CSV_CHARS = 2_000_000;

const DEFAULT_ALIASES: Record<
  Exclude<ProspectCsvTargetField, "ignore">,
  string[]
> = {
  email: ["email", "e-mail", "email address", "work email"],
  firstName: ["first name", "firstname", "first", "given name"],
  lastName: ["last name", "lastname", "last", "surname", "family name"],
  fullName: ["name", "full name", "fullname", "contact name"],
  companyName: ["company", "organization", "org", "company name", "account"],
  // #1598: "role" is NOT a jobTitle alias — it collided with roleHint's own
  // "role" alias, and because jobTitle is checked first in this object's
  // iteration order, a bare "role" column (exactly what the import wizard's
  // own placeholder recommends) silently mapped to job title instead of the
  // sponsor/partner/speaker role hint. "title"/"job title"/"jobtitle" are
  // unambiguous and stay.
  jobTitle: ["title", "job title", "jobtitle"],
  phone: ["phone", "mobile", "cell", "telephone"],
  tags: ["tags", "tag", "labels", "label"],
  roleHint: [
    "role",
    "role hint",
    "type",
    "prospect type",
    "category",
    "kind",
  ],
};

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[_-]+/g, " ");
}

export function suggestProspectCsvMapping(
  headers: string[],
): ProspectCsvColumnMapping {
  const mapping: ProspectCsvColumnMapping = {};
  const used = new Set<ProspectCsvTargetField>();
  for (const header of headers) {
    const n = normalizeHeader(header);
    let matched: ProspectCsvTargetField = "ignore";
    for (const [field, aliases] of Object.entries(DEFAULT_ALIASES) as Array<
      [Exclude<ProspectCsvTargetField, "ignore">, string[]]
    >) {
      if (used.has(field)) continue;
      if (aliases.includes(n) || n === field.toLowerCase()) {
        matched = field;
        used.add(field);
        break;
      }
    }
    mapping[header] = matched;
  }
  return mapping;
}

export function parseProspectCsvDocument(csvText: string): ProspectCsvParseResult {
  if (csvText == null || typeof csvText !== "string") {
    return { ok: false, error: "Empty CSV", code: "empty" };
  }
  if (csvText.length > MAX_CSV_CHARS) {
    return { ok: false, error: "CSV too large", code: "too_large" };
  }
  const text = csvText.replace(/^\uFEFF/, "").trim();
  if (!text) return { ok: false, error: "Empty CSV", code: "empty" };

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 1) {
    return { ok: false, error: "No header row", code: "no_header" };
  }
  const headers = splitCsvLine(lines[0]).map((h) => h.trim());
  if (headers.length === 0 || headers.every((h) => !h)) {
    return { ok: false, error: "No header row", code: "no_header" };
  }
  if (lines.length < 2) {
    return { ok: false, error: "No data rows", code: "no_data_rows" };
  }

  const rows: Array<{ lineNumber: number; cells: string[] }> = [];
  for (let i = 1; i < lines.length; i++) {
    rows.push({ lineNumber: i + 1, cells: splitCsvLine(lines[i]) });
  }
  return { ok: true, headers, rows };
}

function cellAt(
  headers: string[],
  cells: string[],
  mapping: ProspectCsvColumnMapping,
  field: ProspectCsvTargetField,
): string {
  for (let i = 0; i < headers.length; i++) {
    if (mapping[headers[i]] === field) {
      return (cells[i] ?? "").trim();
    }
  }
  return "";
}

function parseTags(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[;,|]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((t) => t.slice(0, 64));
}

function parseRoleHints(raw: string): string[] {
  if (!raw) return [];
  const n = raw.trim().toLowerCase();
  const out: string[] = [];
  if (/\bpartner\b/.test(n)) out.push("partner");
  if (/\bsponsor\b/.test(n)) out.push("sponsor");
  if (/\bspeaker\b/.test(n)) out.push("speaker");
  if (out.length === 0 && n) out.push(n.slice(0, 32));
  return out;
}

function splitFullName(full: string): { firstName: string | null; lastName: string | null } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0], lastName: null };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

function mapProspectCsvRow(
  headers: string[],
  cells: string[],
  mapping: ProspectCsvColumnMapping,
  _lineNumber: number,
):
  | { ok: true; prospect: ProspectCsvRow }
  | { ok: false; reason: string; rawEmail?: string } {
  const emailRaw = cellAt(headers, cells, mapping, "email");
  const email = normalizeCrmEmail(emailRaw);
  if (!email) {
    return {
      ok: false,
      reason: "Missing or invalid email",
      rawEmail: emailRaw || undefined,
    };
  }

  let firstName = cellAt(headers, cells, mapping, "firstName") || null;
  let lastName = cellAt(headers, cells, mapping, "lastName") || null;
  const fullName = cellAt(headers, cells, mapping, "fullName");
  if ((!firstName && !lastName) && fullName) {
    const split = splitFullName(fullName);
    firstName = split.firstName;
    lastName = split.lastName;
  }

  return {
    ok: true,
    prospect: {
      email,
      firstName: firstName?.slice(0, 120) ?? null,
      lastName: lastName?.slice(0, 120) ?? null,
      companyName:
        cellAt(headers, cells, mapping, "companyName").slice(0, 200) || null,
      jobTitle: cellAt(headers, cells, mapping, "jobTitle").slice(0, 200) || null,
      phone: cellAt(headers, cells, mapping, "phone").slice(0, 40) || null,
      tags: parseTags(cellAt(headers, cells, mapping, "tags")),
      roleHints: parseRoleHints(cellAt(headers, cells, mapping, "roleHint")),
    },
  };
}

export type ExistingContactForImport = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  companyName: string | null;
};

/**
 * Plan an import against existing contacts. NEVER auto-merges on name
 * collision — those rows are flagged for manual review.
 */
export function planProspectCsvImport(input: {
  csvText: string;
  mapping?: ProspectCsvColumnMapping | null;
  existingByEmail: Map<string, ExistingContactForImport>;
  /**
   * #1598 wizard step 1: a batch-level role hint / tags the organizer picks
   * once for the whole upload (sponsor/partner/speaker prospect + tags).
   * Applied only to rows whose own mapped column didn't already supply a
   * value — a per-row "role" column always wins over the batch default.
   */
  defaultRoleHint?: string | null;
  defaultTags?: string[] | null;
}): ProspectCsvImportPlan | { ok: false; error: string; code: string } {
  const parsed = parseProspectCsvDocument(input.csvText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, code: parsed.code };
  }

  const mapping =
    input.mapping && Object.keys(input.mapping).length > 0
      ? input.mapping
      : suggestProspectCsvMapping(parsed.headers);
  const defaultRoleHints = parseRoleHints(input.defaultRoleHint ?? '');
  const defaultTags = (input.defaultTags ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20)
    .map((t) => t.slice(0, 64));

  const missingEmailColumn = !Object.values(mapping).includes("email");
  const rows: ProspectCsvPlannedRow[] = [];
  const seenInFile = new Set<string>();
  const counts = {
    create: 0,
    link: 0,
    skip: 0,
    collision: 0,
    malformed: 0,
    totalDataRows: parsed.rows.length,
  };

  for (const row of parsed.rows) {
    const mapped = mapProspectCsvRow(
      parsed.headers,
      row.cells,
      mapping,
      row.lineNumber,
    );
    if (!mapped.ok) {
      counts.malformed++;
      rows.push({
        action: "malformed",
        lineNumber: row.lineNumber,
        reason: mapped.reason,
        rawEmail: mapped.rawEmail,
      });
      continue;
    }

    const { prospect } = mapped;
    if (prospect.roleHints.length === 0 && defaultRoleHints.length > 0) {
      prospect.roleHints = defaultRoleHints;
    }
    // #1598 review round 1 (Codex, Medium #3): must match defaultRoleHint's
    // only-when-empty contract exactly — a row with its own tags keeps ONLY
    // its own tags. Unioning in the batch default here overrode a stated
    // fallback semantic with an unrequested merge semantic.
    if (prospect.tags.length === 0 && defaultTags.length > 0) {
      prospect.tags = defaultTags.slice(0, 20);
    }
    if (seenInFile.has(prospect.email)) {
      counts.skip++;
      rows.push({
        action: "skip",
        lineNumber: row.lineNumber,
        prospect,
        reason: "Duplicate email in file",
      });
      continue;
    }
    seenInFile.add(prospect.email);

    const existing = input.existingByEmail.get(prospect.email);
    if (!existing) {
      counts.create++;
      rows.push({
        action: "create",
        lineNumber: row.lineNumber,
        prospect,
      });
      continue;
    }

    if (
      crmNameCollision(existing, {
        firstName: prospect.firstName,
        lastName: prospect.lastName,
        companyName: prospect.companyName,
      })
    ) {
      counts.collision++;
      rows.push({
        action: "collision",
        lineNumber: row.lineNumber,
        prospect,
        existingContactId: existing.id,
        reason: `Name collision with existing contact ${personDisplayName(existing)} — manual review required`,
      });
      continue;
    }

    // Same email, compatible names: link/update tags only (no identity merge).
    counts.link++;
    rows.push({
      action: "link",
      lineNumber: row.lineNumber,
      prospect,
      existingContactId: existing.id,
      reason: "Existing contact — will attach tags/role hints only",
    });
  }

  return {
    rows,
    counts,
    headers: parsed.headers,
    mapping,
    missingEmailColumn,
  };
}

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { EXPORT_POLICIES } from "@/lib/data-subject-rights/export-fields";
import { PRIMARY_MODELS } from "@/lib/data-subject-rights/primary-models";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
import type { DataSubjectTransactionalDb } from "@/lib/data-subject-rights/subject";
export const email = "ada@example.test", foreign = "bob@example.test";
export const date = new Date("2026-01-01T00:00:00.000Z");
export const specs = [...PRIMARY_MODELS, ...COVERAGE_MODELS];
export type Row = Record<string, unknown> & { id: string };
export function exportRow(model: string, neighbour = false): Row {
  const spec = specs.find(s => s.model === model)!;
  const text = neighbour ? "Bob Brown" : "Ada's text";
  const row: Row = { id: neighbour ? "neighbor" : "subject", transferredAt: null, waiverAcceptances: [], forbidden: "never-export", relation: { claimToken: "never-export" } };
  for (const [field, treatment] of Object.entries(EXPORT_POLICIES.find(p => p.model === model)?.fields ?? {})) {
    const kind = (typeof treatment === "string" ? treatment : "kind" in treatment ? treatment.kind : "enum").replace(/\?$/, "");
    row[field] = typeof treatment === "object" && "values" in treatment ? treatment.values[0]
      : kind === "date" ? date : kind === "boolean" ? true : ["integer", "number"].includes(kind) ? 12
      : kind === "json" || kind === "answer" ? (typeof treatment === "object" && "authored" in treatment && treatment.authored !== "other" ? { choice: text } : { [foreign]: "Bob Brown" })
      : kind === "strings" ? [text] : kind === "handle" ? row.id : text;
  }
  for (const field of spec.email ?? []) row[field] = neighbour ? foreign : email;
  for (const field of spec.phone ?? []) row[field] = neighbour ? "2025550198" : "4156283471";
  for (const [field, anchor, kind, value] of spec.id ?? []) {
    row[field] = anchor === "clerk" ? neighbour ? "user_Bob" : "user_Ada" : neighbour ? "neighbor" : "subject";
    if (kind) row[kind] = value;
  }
  if (spec.actor) row.actorId = neighbour ? "user_Bob" : "user_Ada";
  if (model === "RegistrationAnswer") Object.assign(row, { questionId: "diet", question: { label: "Dietary needs" } });
  return row;
}
function matches(row: Row, where: unknown): boolean {
  return Object.entries((where ?? {}) as Record<string, unknown>).every(([key, value]) => {
    if (key === "OR") return (value as unknown[]).some(v => matches(row, v));
    if (key === "AND") return (value as unknown[]).every(v => matches(row, v));
    if (value && typeof value === "object") {
      const v = value as Record<string, unknown>, actual = row[key];
      if ("in" in v) return (v.in as unknown[]).includes(actual);
      if ("equals" in v) return v.mode === "insensitive" ? String(actual).toLowerCase() === String(v.equals).toLowerCase() : actual === v.equals;
      if ("startsWith" in v) return String(actual).toLowerCase().startsWith(String(v.startsWith).toLowerCase());
    }
    return row[key] === value;
  });
}
export function exportDatabase(seed: Record<string, Row[]> = {}) {
  let tables = Object.fromEntries([...specs.map(s => s.delegate), "dataSubjectRequest", "volunteerWaiverAcceptance"].map(d => [d, structuredClone(seed[d] ?? [])]));
  const calls: { delegate: string; args: Record<string, unknown> }[] = [];
  const control = { beforeRead: (_delegate: string, _args: Record<string, unknown>) => {}, options: undefined as unknown, transactions: 0, onAttempt: (_attempt: number) => {}, failWrite: "", failMethod: "" };
  const tx: Record<string, unknown> = {}, root: Record<string, unknown> = {};
  let active = false;
  for (const delegate of Object.keys(tables)) {
    tx[delegate] = { findMany: async (args: Record<string, unknown>) => {
      if (!active) throw new Error("read outside snapshot");
      control.beforeRead(delegate, args); calls.push({ delegate, args });
      const rows = tables[delegate].filter(row => matches(row, args.where)).sort((a, b) => a.id.localeCompare(b.id));
      const start = args.cursor ? rows.findIndex(r => r.id === (args.cursor as Row).id) + Number(args.skip ?? 0) : 0;
      return structuredClone(rows.slice(start, start + Number(args.take ?? rows.length)));
    } };
    root[delegate] = { findMany: async () => { throw new Error("root query in snapshot"); } };
  }
  tx.$queryRaw = async (query: { sql: string; values: unknown[] }) => {
    if (!active) throw new Error("raw read outside snapshot");
    const model = /FROM "([^"]+)"/.exec(query.sql)?.[1];
    const delegate = specs.find(s => s.model === model)?.delegate;
    if (!delegate) throw new Error("unrecognized raw read");
    calls.push({ delegate, args: { raw: true } });
    const column = /(?:lower|regexp_replace)\("([^"]+)"/.exec(query.sql)?.[1] ?? "";
    const values = query.values[0];
    return tables[delegate].filter(row => {
      if (query.sql.includes(" @> ")) return String(row.action ?? row.name).startsWith("data_subject.") && JSON.stringify(row).toLowerCase().includes(String(values));
      const value = String(row[column] ?? "");
      if (typeof values === "string") return value.toLowerCase() >= values && value.toLowerCase() < String(query.values[1]);
      return (values as string[]).includes(query.sql.includes("regexp_replace") ? value.replace(/[^0-9]/g, "") : value.toLowerCase());
    }).map(row => ({ id: row.id }));
  };
  for (const delegate of ["dataSubjectRequest", "auditLog"]) {
    for (const method of ["create", "update", "updateMany"]) {
      const write = async (args: { where?: unknown; data: Record<string, unknown> }) => {
        if (control.failWrite === delegate && (!control.failMethod || control.failMethod === method)) throw new Error("injected write failure");
        if (method === "create") {
          const row = { id: `receipt${tables[delegate].length}`, createdAt: new Date(), ...structuredClone(args.data) };
          tables[delegate].push(row); return structuredClone(row);
        }
        const selected = tables[delegate].filter(row => matches(row, args.where));
        if (method === "update" && !selected.length) throw new Error("missing processing request");
        selected.forEach(row => Object.assign(row, structuredClone(args.data)));
        return method === "updateMany" ? { count: selected.length } : structuredClone(selected[0]);
      };
      (tx[delegate] as Record<string, unknown>)[method] = write;
      (root[delegate] as Record<string, unknown>)[method] = async (args: Parameters<typeof write>[0]) => {
        if (active) throw new Error("root write in transaction");
        return write(args);
      };
    }
  }
  root.$transaction = async (run: (db: unknown) => Promise<unknown>, options: unknown) => {
    control.options = options; control.transactions++; control.onAttempt(control.transactions);
    const before = structuredClone(tables); active = true;
    try { return await run(tx); } catch (error) { tables = before; throw error; } finally { active = false; }
  };
  return { db: root as unknown as DataSubjectTransactionalDb, tx, tables, calls, control, rows: (name: string) => tables[name] };
}

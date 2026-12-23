/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

type Row = Record<string, unknown> & { id: string };
type Delegate = { findMany: (args: Record<string, unknown>) => Promise<unknown> };
const PAGE = 100;
export async function readAll(
  del: Delegate, spec: { model: string }, where: Record<string, unknown> | undefined,
  retain: (row: Row) => boolean = () => true,
): Promise<Row[]> {
  const rows: Row[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const args: Record<string, unknown> = { orderBy: { id: 'asc' }, take: PAGE };
    if (where) args.where = where;
    if (cursor) {
      args.cursor = { id: cursor };
      args.skip = 1;
    }
    const page = await del.findMany(args);
    if (!Array.isArray(page)) {
      throw new Error(`${spec.model} findMany did not return a list; refusing to continue`);
    }
    for (const row of page) {
      if (!row || typeof row.id !== 'string' || row.id.length === 0) {
        throw new Error(`${spec.model} row has no id; refusing to continue`);
      }
      if (seen.has(row.id) || row.id === cursor) {
        throw new Error(`${spec.model} repeated id; refusing to continue`);
      }
      seen.add(row.id);
      if (retain(row)) rows.push(row);
    }
    if (page.length < PAGE) return rows;
    const last = page[page.length - 1];
    if (!last || last.id === cursor) {
      throw new Error(`${spec.model} cursor did not advance; refusing to continue`);
    }
    cursor = last.id;
  }
}

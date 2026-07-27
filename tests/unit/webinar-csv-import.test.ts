/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildWebinarCsvImportPlan,
  detectBadCsvEncoding,
  mapWebinarCsvRows,
  parseWebinarCsvDocument,
  planWebinarCsvImport,
  suggestWebinarColumnMapping,
  type ExistingVirtualRegistrant,
} from '@/lib/webinar-csv-import';

const WEBINARJAM_HEADER =
  'Email,First Name,Last Name,Company,Phone,Date Registered';

function webinarJamCsv(rows: string[]): string {
  return [WEBINARJAM_HEADER, ...rows].join('\n');
}

describe('parseWebinarCsvDocument', () => {
  it('parses WebinarJam-style headers and strips UTF-8 BOM', () => {
    const csv =
      '\uFEFF' +
      webinarJamCsv([
        'alice@example.com,Alice,Nguyen,Acme,+1,2026-01-01',
        'bob@example.com,Bob,Lee,,',
      ]);
    const parsed = parseWebinarCsvDocument(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.headers[0]).toBe('Email');
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]!.lineNumber).toBe(2);
    expect(parsed.rows[0]!.cells[0]).toBe('alice@example.com');
  });

  it('rejects bad encoding (null bytes)', () => {
    const bad = 'Email,First Name\na\u0000lice@example.com,Alice';
    const parsed = parseWebinarCsvDocument(bad);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.code).toBe('bad_encoding');
  });

  it('detectBadCsvEncoding flags replacement-character soup', () => {
    const soup = 'Email\n' + '\uFFFD'.repeat(50) + 'not-a-csv';
    expect(detectBadCsvEncoding(soup)).toMatch(/encoding/i);
  });

  it('rejects empty and header-only files', () => {
    expect(parseWebinarCsvDocument('').ok).toBe(false);
    expect(parseWebinarCsvDocument('Email,First Name\n').ok).toBe(false);
  });
});

describe('suggestWebinarColumnMapping', () => {
  it('maps WebinarJam defaults and ignores unknown columns', () => {
    const mapping = suggestWebinarColumnMapping([
      'Email',
      'First Name',
      'Last Name',
      'Company',
      'Phone',
      'IP Address',
    ]);
    expect(mapping['Email']).toBe('email');
    expect(mapping['First Name']).toBe('firstName');
    expect(mapping['Last Name']).toBe('lastName');
    expect(mapping['Company']).toBe('organization');
    expect(mapping['Phone']).toBe('ignore');
    expect(mapping['IP Address']).toBe('ignore');
  });

  it('falls back to full name when first/last absent', () => {
    const mapping = suggestWebinarColumnMapping(['email', 'Name', 'org']);
    expect(mapping['email']).toBe('email');
    expect(mapping['Name']).toBe('fullName');
  });
});

describe('buildWebinarCsvImportPlan — fresh / duplicate / mixed / missing email', () => {
  it('fresh import: all rows new', () => {
    const csv = webinarJamCsv([
      'Alice@Example.com,Alice,Nguyen,Acme,+1,2026-01-01',
      'bob@example.com,Bob,Lee,Beta,,',
    ]);
    const built = buildWebinarCsvImportPlan({ csvText: csv, existing: [] });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.counts).toEqual({
      new: 2,
      updated: 0,
      skipped: 0,
      malformed: 0,
      totalDataRows: 2,
    });
    expect(built.plan.rows[0]).toMatchObject({
      action: 'new',
      registrant: { email: 'alice@example.com', firstName: 'Alice', lastName: 'Nguyen' },
    });
  });

  it('duplicate import of identical file is all skips (no-op)', () => {
    const csv = webinarJamCsv([
      'alice@example.com,Alice,Nguyen,Acme,,',
      'bob@example.com,Bob,Lee,,,',
    ]);
    const existing: ExistingVirtualRegistrant[] = [
      {
        id: 'vr1',
        email: 'alice@example.com',
        firstName: 'Alice',
        lastName: 'Nguyen',
        organization: 'Acme',
      },
      {
        id: 'vr2',
        email: 'bob@example.com',
        firstName: 'Bob',
        lastName: 'Lee',
        organization: null,
      },
    ];
    const built = buildWebinarCsvImportPlan({ csvText: csv, existing });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.counts.new).toBe(0);
    expect(built.plan.counts.updated).toBe(0);
    expect(built.plan.counts.skipped).toBe(2);
    expect(built.plan.rows.every((r) => r.action === 'skip')).toBe(true);
  });

  it('mixed new / existing update / skip / malformed with line numbers', () => {
    const csv = [
      'Email,First Name,Last Name,Company',
      'new@example.com,New,Person,N',
      'existing@example.com,Updated,Name,NewCo',
      'same@example.com,Same,Person,SameCo',
      'not-an-email,Bad,Row,X',
      ',Missing,Email,Y',
      'new@example.com,Dup,InFile,Z',
    ].join('\n');

    const existing: ExistingVirtualRegistrant[] = [
      {
        id: 'vr-ex',
        email: 'existing@example.com',
        firstName: 'Old',
        lastName: 'Name',
        organization: 'OldCo',
      },
      {
        id: 'vr-same',
        email: 'same@example.com',
        firstName: 'Same',
        lastName: 'Person',
        organization: 'SameCo',
      },
    ];

    const built = buildWebinarCsvImportPlan({ csvText: csv, existing });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    expect(built.plan.counts.new).toBe(1);
    expect(built.plan.counts.updated).toBe(1);
    expect(built.plan.counts.skipped).toBe(2); // unchanged + file dup
    expect(built.plan.counts.malformed).toBe(2);

    const malformed = built.plan.rows.filter((r) => r.action === 'malformed');
    expect(malformed.map((m) => m.lineNumber).sort()).toEqual([5, 6]);
    expect(malformed.every((m) => m.action === 'malformed' && m.reason)).toBe(
      true
    );
  });

  it('missing email column fails with clear code', () => {
    const csv = [
      'First Name,Last Name,Company',
      'Alice,Nguyen,Acme',
    ].join('\n');
    const built = buildWebinarCsvImportPlan({ csvText: csv, existing: [] });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.code).toBe('missing_email_column');
    expect(built.error).toMatch(/email column/i);
  });

  it('quoted fields and company organization map correctly', () => {
    const csv = [
      'Email,First Name,Last Name,Company',
      '"quoted@example.com","Ada","Lovelace","Analytical, Engines Inc."',
    ].join('\n');
    const built = buildWebinarCsvImportPlan({ csvText: csv, existing: [] });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.rows[0]).toMatchObject({
      action: 'new',
      registrant: {
        email: 'quoted@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        organization: 'Analytical, Engines Inc.',
      },
    });
  });

  it('splits full Name when first/last columns absent', () => {
    const csv = ['email,Name', 'ada@example.com,Ada Lovelace'].join('\n');
    const built = buildWebinarCsvImportPlan({ csvText: csv, existing: [] });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.rows[0]).toMatchObject({
      action: 'new',
      registrant: {
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
      },
    });
  });

  it('mapWebinarCsvRows reports invalid emails with line numbers', () => {
    const parsed = parseWebinarCsvDocument(
      ['Email,First Name', 'bad-email,X', 'ok@example.com,Ok'].join('\n')
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const mapping = suggestWebinarColumnMapping(parsed.headers);
    const mapped = mapWebinarCsvRows(parsed.headers, parsed.rows, mapping);
    expect(mapped[0]).toMatchObject({
      status: 'malformed',
      lineNumber: 2,
      reason: 'Invalid email',
    });
    expect(mapped[1]?.status).toBe('ok');
  });

  it('planWebinarCsvImport is pure given mapped rows + existing', () => {
    const plan = planWebinarCsvImport({
      headers: ['Email'],
      mapping: { Email: 'email' },
      mappedRows: [
        {
          status: 'ok',
          lineNumber: 2,
          registrant: {
            email: 'a@example.com',
            firstName: 'A',
            lastName: 'B',
            organization: null,
          },
        },
      ],
      existing: [],
    });
    expect(plan.counts.new).toBe(1);
  });
});

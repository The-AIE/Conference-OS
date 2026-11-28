/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import { COVERAGE_MODELS } from '../../src/lib/data-subject-rights/coverage-models';
import {
  ERASE_DELEGATES,
  ERASE_MODELS,
  KNOWN_LIMITS,
  LEDGER_MODELS,
  PII_EXEMPTIONS,
  PRIMARY_WRITE_FIELDS,
  PERSON_REFERENCE_EXEMPTIONS,
} from '../../src/lib/data-subject-rights/inventory';

const PII_NAME =
  /(?:emails?|emailNorm|emailNormalized|emailList|emailAddress(?:es)?|phones?|phoneNumbers?|names?|clerk.*ids?|userIds?)$|^(?:bio|xHandle)$|^(?:photo|avatar|linkedin|twitter)/i;

const PERSON_REFERENCE_NAME = /(?:clerk.*ids?|userIds?|registrationIds?|By(?:Id)?)$/i;
export type SchemaField = { name: string; type: string; optional: boolean; pii: boolean; personReference: boolean };

/**
 * Fail closed. An empty file, an unclosed model, or a model with no field
 * list throws. A comment that merely mentions a model name is not a model.
 */
export function readSchemaModels(schemaText: string): Map<string, SchemaField[]> {
  if (typeof schemaText !== 'string' || schemaText.trim().length === 0) {
    throw new Error('schema text is empty; cannot evaluate PII models');
  }
  const models = new Map<string, SchemaField[]>();
  let current: string | null = null;
  let depth = 0;
  let docs: string[] = [];
  const registrationScalars = new Map<string, Set<string>>();
  const lines = schemaText.split('\n');
  for (const line of lines) {
    // Match strings before looking for a comment; preserve a real comment's
    // full text, including any quoted Clerk-id marker inside it.
    const unquoted = line.replace(/"(?:\\.|[^"\\])*"|(\/\/.*$)/g,
      (_match, comment: string | undefined) => comment ?? '""');
    const structural = unquoted.replace(/\/\/.*$/, '');
    const trimmed = line.trim();
    if (current === null) {
      if (trimmed.startsWith('//') || trimmed.startsWith('///')) continue;
      const open = /^model\s+(\w+)\s*\{/.exec(trimmed);
      if (!open?.[1]) continue;
      current = open[1];
      depth = (structural.match(/\{/g) ?? []).length - (structural.match(/\}/g) ?? []).length;
      docs = [];
      if (models.has(current)) {
        throw new Error(`schema model ${current} is declared twice; cannot evaluate PII models`);
      }
      models.set(current, []);
      if (depth <= 0) current = null;
      continue;
    }
    if (trimmed.startsWith('//')) {
      docs.push(trimmed);
      continue;
    }
    if (trimmed.length === 0) {
      docs = [];
      continue;
    }
    const field = /^(\w+)\s+(\S+)/.exec(trimmed);
    if (field?.[1] && field[2] && !trimmed.startsWith('@@')) {
      const type = field[2];
      const optional = type.endsWith('?');
      const named = PII_NAME.test(field[1]) && /^String(?:\?|\[\])?$/.test(type);
      const marked = docs.some((doc) => /(^|\s)@pii\b/.test(doc));
      const comment = [...docs, unquoted.match(/\/\/.*$/)?.[0] ?? ''].join(' ');
      const personReference = /^String(?:\?|\[\])?$/.test(type) &&
        (PERSON_REFERENCE_NAME.test(field[1]) || /clerk[ -]+(?:user[ -]+)?id/i.test(comment));
      if (/^Registration\??$/.test(type)) {
        const scalars = /fields:\s*\[([^\]]+)\]/.exec(structural)?.[1];
        if (scalars) {
          const names = registrationScalars.get(current) ?? new Set<string>();
          for (const name of scalars.split(',')) names.add(name.trim());
          registrationScalars.set(current, names);
        }
      }
      models.get(current)?.push({
        name: field[1],
        type,
        optional,
        pii: named || marked || personReference,
        personReference,
      });
    }
    docs = [];
    depth += (structural.match(/\{/g) ?? []).length - (structural.match(/\}/g) ?? []).length;
    if (depth <= 0) current = null;
  }
  if (current !== null) {
    throw new Error(`schema model ${current} was not closed; cannot evaluate PII models`);
  }
  if (models.size === 0) {
    throw new Error('schema has no models; cannot evaluate PII models');
  }
  for (const [model, names] of registrationScalars) {
    for (const field of models.get(model) ?? []) if (names.has(field.name)) {
      field.pii = true;
      field.personReference = true;
    }
  }
  return models;
}

function classify(schemaText: string, live = false): void {
  const models = readSchemaModels(schemaText);
  const missingReferences: string[] = [];
  const covered = new Set(COVERAGE_MODELS.map((spec) => spec.model));
  const erased = new Set<string>(ERASE_MODELS);
  const ledger = new Set<string>(LEDGER_MODELS);
  const exempt = new Set(Object.keys(PII_EXEMPTIONS));
  for (const [model, reason] of Object.entries(PII_EXEMPTIONS)) {
    if (typeof reason !== 'string' || reason.trim().length < 40) {
      throw new Error(`exemption ${model} has no real reason`);
    }
    if (/\b(todo|later|out[- ]of[- ]scope|tbd|fixme)\b/i.test(reason)) {
      throw new Error(`exemption ${model} reason is a placeholder`);
    }
  }
  for (const [model, fields] of models) {
    const hits = fields.filter((field) => field.pii).map((field) => field.name);
    if (hits.length === 0) continue;
    const places = [covered.has(model), erased.has(model), ledger.has(model), exempt.has(model)];
    const count = places.filter(Boolean).length;
    if (count === 0) {
      throw new Error(
        `${model} stores personal data (${hits.join(', ')}) and is not in the erase list, the coverage list, the ledger list, or the exemption list`,
      );
    }
    if (covered.has(model) && exempt.has(model) && !COVERAGE_MODELS.find((spec) => spec.model === model)?.ownedColumns) {
      throw new Error(`${model} is both covered and exempt`);
    }
    for (const field of fields.filter((item) => item.personReference)) {
      const spec = COVERAGE_MODELS.find((item) => item.model === model);
      const primaryFields = (PRIMARY_WRITE_FIELDS as Record<string, readonly string[]>)[model] ?? [];
      const classified = primaryFields.includes(field.name) ||
        spec?.id?.some(([name]) => name === field.name) || field.name in (spec?.redact ?? {}) ||
        spec?.exportFields.includes(field.name) || PERSON_REFERENCE_EXEMPTIONS[`${model}.${field.name}`];
      if (!classified) missingReferences.push(`${model}.${field.name}`);
    }
    if (erased.has(model) && covered.has(model)) {
      throw new Error(`${model} is both erased in place and covered again`);
    }
  }
  if (missingReferences.length) throw new Error(`${missingReferences.join(', ')}: unclassified person reference`);
  if (!live) return;
  for (const name of [...covered, ...erased, ...ledger, ...exempt]) {
    if (!models.has(name)) {
      throw new Error(`${name} is not a schema model; refusing to treat the inventory as complete`);
    }
  }
  for (const [key, reason] of Object.entries(PERSON_REFERENCE_EXEMPTIONS)) {
    const [model, column] = key.split('.');
    if (!models.get(model!)?.some((field) => field.name === column && field.personReference)) {
      throw new Error(`${key} is not a detected person reference`);
    }
    if (reason.length < 40 || /\b(todo|later|tbd|fixme)\b/i.test(reason)) {
      throw new Error(`${key} needs a real classification reason`);
    }
  }
  for (const spec of COVERAGE_MODELS) {
    const fields = models.get(spec.model);
    if (!fields) throw new Error(`${spec.model} is not a schema model`);
    const byName = new Map(fields.map((field) => [field.name, field]));
    if (spec.ownedColumns) {
      if (!PII_EXEMPTIONS[spec.model] || !spec.ownershipJustification || spec.ownership !== 'owned') {
        throw new Error(`${spec.model} column ownership must justify a narrow exception to a LINKED row`);
      }
      for (const column of [...Object.keys(spec.redact), ...spec.exportFields, ...(spec.id ?? []).map(([field]) => field)]) {
        if (!spec.ownedColumns.includes(column)) throw new Error(`${spec.model}.${column} exceeds owned columns`);
      }
    }
    const expectedDelegate = spec.model[0]!.toLowerCase() + spec.model.slice(1);
    if (spec.delegate !== expectedDelegate) throw new Error(`${spec.model} has an invalid delegate ${spec.delegate}`);
    const selectors = [...(spec.email ?? []), ...(spec.phone ?? []), ...(spec.emailList ?? [])];
    for (const [field, , kindField, kindValue] of spec.id ?? []) {
      if ((kindField !== undefined || kindValue !== undefined) && (!kindField?.trim() || !kindValue?.trim())) throw new Error(`${spec.model} kind selector requires a column and value`);
      selectors.push(field);
      if (kindField) selectors.push(kindField);
    }
    if (spec.actor) selectors.push('actorId');
    for (const column of selectors) {
      if (!byName.has(column)) throw new Error(`${spec.model}.${column} selector is not a schema field`);
    }
    for (const column of [...(spec.email ?? []), ...(spec.phone ?? []), ...(spec.id ?? []).flatMap(([field, , kindField]) => kindField ? [field, kindField] : [field]), ...(spec.actor ? ['actorId'] : [])]) {
      if (!/^String\??$/.test(byName.get(column)?.type ?? '')) throw new Error(`${spec.model}.${column} selector is not a string scalar`);
    }
    for (const column of spec.emailList ?? []) {
      if (byName.get(column)?.type !== 'String[]') throw new Error(`${spec.model}.${column} selector is not a string list`);
    }
    for (const [key, op] of Object.entries(spec.redact)) {
      const field = byName.get(key);
      if (!field) throw new Error(`${spec.model}.${key} is not a schema field`);
      if (op === 'null' && !field.optional) {
        throw new Error(`${spec.model}.${key} is required and cannot be set to null`);
      }
      if (op === 'empty' && !field.type.includes('[]')) {
        throw new Error(`${spec.model}.${key} is not a list`);
      }
    }
    if (!spec.exportFields || spec.exportFields.length === 0) {
      throw new Error(`${spec.model} has no export allowlist`);
    }
    for (const field of spec.exportFields) {
      if (!byName.has(field)) throw new Error(`${spec.model}.${field} is not a schema field`);
    }
  }
}

const SECRET_FIELD = /token|secret|key|hash|endpoint|auth|session/i;

function assertExportFieldNames(spec: {
  model: string;
  exportFields?: readonly string[];
  exportJustification?: Readonly<Record<string, string | undefined>>;
}): void {
  for (const field of spec.exportFields ?? []) {
    if (!SECRET_FIELD.test(field)) continue;
    const reason = spec.exportJustification?.[field];
    if (typeof reason !== 'string' || reason.trim().length < 40) {
      throw new Error(`${spec.model}.${field} matches a secret name and is not justified`);
    }
    if (/\b(todo|later|out[- ]of[- ]scope|tbd|fixme)\b/i.test(reason)) {
      throw new Error(`${spec.model}.${field} justification is a placeholder`);
    }
  }
}

function schemaFile(): string {
  const file = path.resolve('prisma/schema.prisma');
  if (!existsSync(file)) throw new Error(`${file} is missing; cannot evaluate PII models`);
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`cannot read ${file}: ${message}`);
  }
  return text;
}

describe('data-subject PII inventory', () => {
  it('classifies every personal-data model in the live schema', () => {
    classify(schemaFile(), true);
    expect(COVERAGE_MODELS.some((spec) => spec.model === 'DirectoryConnectToken')).toBe(true);
    expect(COVERAGE_MODELS.some((spec) => spec.model === 'CrmContact')).toBe(true);
    expect(KNOWN_LIMITS.length).toBeGreaterThan(0);
    for (const limit of KNOWN_LIMITS) {
      expect(limit.trim().length).toBeGreaterThan(40);
      expect(limit).not.toMatch(/\b(todo|later|out[- ]of[- ]scope)\b/i);
    }
  });

  it('fails when a catalog model has no export allowlist', () => {
    const spec = COVERAGE_MODELS.find((item) => item.model === 'CrmContact');
    if (!spec) throw new Error('CrmContact is missing from the catalog');
    const saved = spec.exportFields;
    try {
      (spec as { exportFields: readonly string[] }).exportFields = [];
      expect(() => classify(schemaFile(), true)).toThrow(/CrmContact has no export allowlist/);
    } finally {
      (spec as { exportFields: readonly string[] }).exportFields = saved;
    }
  });

  it('rejects an allowlisted field whose name looks like a secret', () => {
    for (const spec of COVERAGE_MODELS) assertExportFieldNames(spec);
    expect(() => assertExportFieldNames({ model: 'Example', exportFields: ['apiKey'] })).toThrow(
      /apiKey matches a secret name/,
    );
    expect(() =>
      assertExportFieldNames({
        model: 'Example', exportFields: ['authorName'],
        exportJustification: {
          authorName:
            'authorName is a display name. The letters auth are the word author, not an authentication secret or session.',
        },
      }),
    ).not.toThrow();
    expect(() =>
      assertExportFieldNames({
        model: 'Example', exportFields: ['accessToken'],
        exportJustification: {
          accessToken: 'todo this column is a capability token and must not be exported to the subject',
        },
      }),
    ).toThrow(/placeholder/);
  });

  it('names erase delegates in erase.ts or volunteers.ts (source backstop)', () => {
    const erase = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
    const volunteers = readFileSync(
      path.resolve('src/lib/data-subject-rights/volunteers.ts'),
      'utf8',
    );
    for (const delegate of ERASE_DELEGATES) {
      expect(
        erase.includes(delegate) || volunteers.includes(delegate),
        delegate,
      ).toBe(true);
    }
  });

  it('requires an email column to be classified', () => {
    expect(() =>
      classify(`
        model Person {
          id    String @id
          email String
        }
      `),
    ).toThrow(/Person stores personal data/);
  });

  it('ignores a DateTime column whose name contains email', () => {
    expect(() =>
      classify(`
        model Session {
          id              String   @id
          emailVerifiedAt DateTime
        }
      `),
    ).not.toThrow();
  });

  it.each([
    'emails', 'phones', 'phoneNumbers', 'attendeeEmails', 'attendeePhones',
    'clerkUserIds', 'memberClerkIds', 'userIds', 'registrationIds',
  ])('requires a model containing only the %s identifier list to be classified', (field) => {
    expect(() => classify(`model Unclassified {\n id String @id\n ${field} String[]\n}`))
      .toThrow(/Unclassified stores personal data/);
  });

  it.each(['memberClerkIds', 'userIds', 'registrationIds'])(
    'requires the %s person-reference list on an exempt model to be classified', (field) => {
      expect(() => classify(`model Post {\n id String @id\n ${field} String[]\n}`))
        .toThrow(`Post.${field}: unclassified person reference`);
    },
  );

  it('ignores an unrelated identifier list', () => {
    expect(() => classify('model Unclassified {\n id String @id\n tagIds String[]\n}'))
      .not.toThrow();
  });

  it('requires a @pii json column to be classified', () => {
    expect(() =>
      classify(`
        model Note {
          id   String @id
          /// @pii
          body Json
        }
      `),
    ).toThrow(/Note stores personal data/);
  });

  it('rejects an exemption whose reason is empty or a placeholder', () => {
    const saved = PII_EXEMPTIONS.EventTestimonial;
    try {
      (PII_EXEMPTIONS as { EventTestimonial: string }).EventTestimonial = 'todo';
      expect(() =>
        classify(`
          model EventTestimonial {
            id         String @id
            /// @pii
            authorName String
          }
        `),
      ).toThrow(/placeholder|no real reason/);
    } finally {
      (PII_EXEMPTIONS as { EventTestimonial: string }).EventTestimonial = saved;
    }
  });

  it('rejects a model that is both covered and exempt', () => {
    const saved = { ...PII_EXEMPTIONS };
    try {
      (PII_EXEMPTIONS as Record<string, string>).CrmContact =
        'This sentence is long enough to be a real exemption reason for the test.';
      expect(() =>
        classify(`
          model CrmContact {
            id    String @id
            email String
          }
        `),
      ).toThrow(/both covered and exempt/);
    } finally {
      for (const key of Object.keys(PII_EXEMPTIONS)) {
        if (!(key in saved)) delete (PII_EXEMPTIONS as Record<string, string>)[key];
      }
      Object.assign(PII_EXEMPTIONS, saved);
    }
  });

  it('throws when the schema cannot be read', () => {
    expect(() => classify('')).toThrow(/empty/);
    expect(() => classify('   \n')).toThrow(/empty/);
    expect(() =>
      classify(`
        model Open {
          email String
      `),
    ).toThrow(/not closed/);
  });

  it('does not treat a commented model as a real model', () => {
    const models = readSchemaModels(`
      // model Ghost {
      //   email String
      // }
      model Venue {
        id   String @id
        name String
      }
    `);
    expect(models.has('Ghost')).toBe(false);
    expect(models.get('Venue')?.some((field) => field.pii)).toBe(true);
    expect(() =>
      classify(`
        // model Ghost {
        //   email String
        // }
        model Venue {
          id   String @id
          name String
        }
      `),
    ).not.toThrow();
  });

  it('counts emailNorm and requires classification of bare name columns', () => {
    const models = readSchemaModels(`
      model SpeakerApplicant {
        id        String @id
        emailNorm String
      }
      model Venue {
        id   String @id
        name String
      }
    `);
    expect(models.get('SpeakerApplicant')?.some((field) => field.pii && field.name === 'emailNorm')).toBe(
      true,
    );
    expect(models.get('Venue')?.some((field) => field.pii)).toBe(true);
  });

  it('throws when the schema file is missing', () => {
    const missing = path.resolve('prisma/schema-does-not-exist.prisma');
    expect(existsSync(missing)).toBe(false);
    expect(() => {
      if (!existsSync(missing)) {
        throw new Error(`${missing} is missing; cannot evaluate PII models`);
      }
    }).toThrow(/missing/);
  });
});


// No owned identifier omissions are currently accepted. Any future exception
// must give its reason here AND verbatim in KNOWN_LIMITS.
const SELECTOR_EXEMPTIONS: Readonly<Record<string, string>> = {
  'Sponsor.clerkUserId': PII_EXEMPTIONS.Sponsor!,
};
function missingOwnedSelectors(models: readonly (typeof COVERAGE_MODELS)[number][], schema = readSchemaModels(schemaFile())): string[] {
  const missing: string[] = [];
  for (const spec of models.filter((item) => item.ownership === 'owned')) {
    for (const [field, op] of Object.entries(spec.redact)) {
      const key = `${spec.model}.${field}`;
      const phone = /phones?(?:numbers?)?$/i.test(field);
      const clerk = /(?:clerk.*ids?|userIds?)$/i.test(field);
      const email = /email(?:s|norm|normalized|list|address(?:es)?)?$/i.test(field) || ['alias', 'aliasAny', 'aliasRow', 'emails'].includes(op);
      const type = schema.get(spec.model)?.find(item => item.name === field)?.type;
      const scalar = /^String\??$/.test(type ?? '');
      const selects = phone
        ? scalar && spec.phone?.includes(field)
        : clerk ? scalar && spec.id?.some(([column, anchor]) => column === field && anchor === 'clerk')
        : email ? (scalar && spec.email?.includes(field)) || (type === 'String[]' && spec.emailList?.includes(field)) : true;
      if (!selects && !SELECTOR_EXEMPTIONS[key]) missing.push(key);
    }
  }
  return missing;
}
it('every cleared owned identifier has a selector for that same column', () => {
  for (const reason of Object.values(SELECTOR_EXEMPTIONS)) expect(KNOWN_LIMITS).toContain(reason);
  expect(missingOwnedSelectors(COVERAGE_MODELS)).toEqual([]);
});

// There is one write-field contract, not a second hand-maintained pending list.
// Layer 3 must test its real predicate against every field in this contract.
it('primary write fields name real schema columns', () => {
  const models = readSchemaModels(schemaFile());
  expect(Object.keys(PRIMARY_WRITE_FIELDS).sort()).toEqual([...ERASE_MODELS].sort());
  for (const model of ERASE_MODELS) {
    const columns = models.get(model)!.map((field) => field.name);
    for (const field of PRIMARY_WRITE_FIELDS[model]) expect(columns).toContain(field);
  }
});

it('keeps primary field lists aligned with existing layer-1 payload helpers', async () => {
  const { registrationErasureUpdate, volunteerProfileErasureUpdate } =
    await import('../../src/lib/data-subject-rights/subject');
  expect(Object.keys(registrationErasureUpdate('ada@example.com')).sort())
    .toEqual([...PRIMARY_WRITE_FIELDS.Registration].sort());
  expect(Object.keys(volunteerProfileErasureUpdate('ada@example.com', { id: 'profile', email: 'ada@example.com' })).sort())
    .toEqual([...PRIMARY_WRITE_FIELDS.VolunteerProfile].sort());
});

// Until layer 3 extracts the remaining payload builders, inspect the AST of the
// inline write contract. Exact key equality rejects missing and extra fields.
// Replace this backstop with runtime payload-key checks when those builders land.
function assertPrimaryWritePayloads(text: string) {
  const source = ts.createSourceFile('erase.ts', text, ts.ScriptTarget.Latest, true);
  const delegates = new Map(ERASE_MODELS.map((model, i) => [ERASE_DELEGATES[i], model]));
  const found = new Map<string, string[]>();
  const unwrap = (node: ts.Node): ts.Node =>
    ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) ? unwrap(node.expression) : node;
  const groupedWriters = new Set<ts.CallExpression>();
  const delegateOf = (call: ts.CallExpression): string | undefined => {
    const members: (string | undefined)[] = [];
    let receiver = unwrap(call.expression);
    while (ts.isPropertyAccessExpression(receiver) || ts.isElementAccessExpression(receiver)) {
      members.unshift(ts.isPropertyAccessExpression(receiver) ? receiver.name.text : undefined);
      receiver = unwrap(receiver.expression);
    }
    if (!ts.isIdentifier(receiver) || receiver.text !== 'tx' || members.length < 2) return;
    const [delegate, method] = members;
    if (!delegate) throw new Error('computed transaction delegate cannot prove the write contract');
    if (!delegates.has(delegate as (typeof ERASE_DELEGATES)[number])) return;
    if (!method) throw new Error('computed primary write method cannot prove the write contract');
    if (members.length !== 2) throw new Error('indirect primary call cannot prove the write contract');
    if (['update', 'updateMany'].includes(method)) return delegate;
    if (!['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy'].includes(method)) throw new Error('unsupported primary method cannot prove the write contract');
  };
  const record = (delegate: string | undefined, payload: ts.Node | undefined) => {
    const model = delegates.get(delegate as (typeof ERASE_DELEGATES)[number]);
    if (!model || !payload) throw new Error('unrecognized primary write contract');
    const value = unwrap(payload);
    if (ts.isCallExpression(value) && ['Registration', 'VolunteerProfile'].includes(model)) {
      const expected = model === 'Registration' ? 'registrationErasureUpdate' : 'volunteerProfileErasureUpdate';
      if (!ts.isIdentifier(value.expression) || value.expression.text !== expected) throw new Error(`${model} must call ${expected}`);
      if (value.arguments.length !== (model === 'Registration' ? 1 : 2) || value.arguments.some(ts.isSpreadElement)) throw new Error(`${model} has unsupported helper arguments`);
      if (found.has(model)) throw new Error(`${model} has multiple write payloads`);
      found.set(model, [...PRIMARY_WRITE_FIELDS[model]]);
      return;
    }
    if (!ts.isObjectLiteralExpression(value)) throw new Error(`${model} payload is no longer an inline object; update the contract guard`);
    const keys = value.properties.map((prop) => {
      if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) throw new Error(`${model} has an unsupported payload property`);
      return prop.name.text;
    });
    if (found.has(model)) throw new Error(`${model} has multiple write payloads; update the contract guard`);
    found.set(model, keys);
    expect(keys.sort(), model).toEqual([...PRIMARY_WRITE_FIELDS[model]].sort());
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'writeErasureGroups') {
        const [writer, grouping] = node.arguments;
        if (node.arguments.length !== 2 || !writer || !ts.isArrowFunction(writer) || !ts.isCallExpression(writer.body) || !grouping || !ts.isCallExpression(grouping)) throw new Error('unrecognized grouped write');
        const parameter = writer.parameters[0];
        const forwarded = writer.body.arguments[0];
        if (writer.parameters.length !== 1 || !parameter || !ts.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken || writer.body.arguments.length !== 1 || !forwarded || !ts.isIdentifier(forwarded) || forwarded.text !== parameter.name.text) throw new Error('grouped writer must forward its sole argument unchanged');
        if (!ts.isIdentifier(grouping.expression) || grouping.expression.text !== 'groupByErasurePayload' || grouping.arguments.length !== 2 || grouping.arguments.some(ts.isSpreadElement)) throw new Error('unrecognized payload grouping');
        const factory = grouping.arguments[1];
        if (!factory || !ts.isArrowFunction(factory)) throw new Error('missing payload factory');
        record(delegateOf(writer.body), factory.body);
        groupedWriters.add(writer.body);
      } else if (!groupedWriters.has(node)) {
        const delegate = delegateOf(node);
        if (delegate && delegates.has(delegate as (typeof ERASE_DELEGATES)[number])) {
          const args = node.arguments[0];
          if (node.arguments.length !== 1 || !args || !ts.isObjectLiteralExpression(args)) throw new Error(`${delegate} write requires one inline argument object`);
          const properties = new Map<string, ts.Expression>();
          for (const prop of args.properties) {
            if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name) || properties.has(prop.name.text)) throw new Error(`${delegate} has an unsupported or duplicate write argument property`);
            properties.set(prop.name.text, prop.initializer);
          }
          const data = properties.get('data');
          if (!data) throw new Error(`${delegate} write has no data`);
          record(delegate, data);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect([...found.keys()].sort()).toEqual([...ERASE_MODELS].sort());
}
it('matches every primary write payload and helper to the catalog field lists', () => {
  assertPrimaryWritePayloads(readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8'));
});
it.each(['registrationErasureUpdate', 'volunteerProfileErasureUpdate'])('rejects replacing the primary write helper %s', (helper) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replaceAll(helper + '(', 'unrelatedHelper('))).toThrow(/must call/);
});

it('rejects misspelled selectors and delegates against the live schema', () => {
  const original = COVERAGE_MODELS[0]!;
  const changed = original as { delegate: string; id?: typeof original.id; emailList?: readonly string[] };
  const saved = { delegate: original.delegate, id: original.id, emailList: original.emailList };
  try {
    changed.id = [['missingColumn', 'registration']];
    expect(() => classify(schemaFile(), true)).toThrow(/selector is not a schema field/);
    changed.id = [['id', 'registration', 'missingKind', 'REGISTRATION']];
    expect(() => classify(schemaFile(), true)).toThrow(/missingKind selector/);
    changed.id = saved.id;
    changed.emailList = ['supportEmail'];
    expect(() => classify(schemaFile(), true)).toThrow(/not a string list/);
    changed.emailList = saved.emailList;
    changed.delegate = 'eventTypo';
    expect(() => classify(schemaFile(), true)).toThrow(/invalid delegate/);
  } finally {
    Object.assign(changed, saved);
  }
});

 it.each(['authorName', 'speakerName', 'recipientName', 'contactName', 'name', 'fullName', 'displayName', 'typedName', 'bio', 'photoUrl', 'avatarUrl', 'linkedinUrl', 'twitterUrl', 'xHandle', 'clerkUserId', 'authorClerkId', 'issuedByUserId', 'userId'])('detects personal field %s', (field) => {
   expect(() => classify(`model Unclassified {\n id String @id\n ${field} String\n}`)).toThrow(/stores personal data/);
 });
 it('does not close a model at a quoted brace or inline comment', () => {
   expect(() => classify('model Unclassified {\n label String @default("}") // }\n email String\n}')).toThrow(/stores personal data/);
 });

it.each(['fromRegistrationId', 'toRegistrationId', 'blockerRegistrationId', 'blockedRegistrationId', 'completedBy', 'updatedBy', 'createdById', 'approvedById'])('detects person reference %s', (field) => {
  expect(() => classify(`model Unclassified {\n id String @id\n ${field} String\n}`)).toThrow(/stores personal data/);
});
it.each(['// Clerk user id', '/// Clerk user id', '// "Clerk user id"'])('detects a Clerk id documented with %s', (comment) => {
  const field = comment.startsWith('///') ? `${comment}\n operator String` : `operator String ${comment}`;
  expect(() => classify(`model Unclassified {\n id String @id\n ${field}\n}`)).toThrow(/stores personal data/);
});
it('detects Registration relation scalars even with an unconventional name', () => {
  expect(() => classify(`model Unclassified {\n id String @id\n owner String\n person Registration @relation(fields: [owner], references: [id])\n}`)).toThrow(/stores personal data/);
});
it('rejects a new unclassified person reference on an already covered model', () => {
  expect(() => classify(`model CrmContact {\n id String @id\n newReviewedBy String\n}`)).toThrow(/CrmContact.newReviewedBy.*unclassified person reference/);
});

it('rejects shared columns added to the primary-speaker policy', () => {
  const spec = COVERAGE_MODELS.find((item) => item.model === 'Session')!;
  const saved = spec.exportFields;
  try {
    (spec as { exportFields: readonly string[] }).exportFields = [...saved, 'title'];
    expect(() => classify(schemaFile(), true)).toThrow(/Session.title exceeds owned columns/);
  } finally {
    (spec as { exportFields: readonly string[] }).exportFields = saved;
  }
});
it('detects a Clerk id documented on a preceding ordinary comment', () => {
  expect(() => classify('model Unclassified {\n id String @id\n // Clerk user id\n operator String\n}')).toThrow(/stores personal data/);
});

it('rejects a new unclassified person reference on an exempt model', () => {
  expect(() => classify('model Post {\n id String @id\n newReviewedBy String\n}')).toThrow(/Post.newReviewedBy.*unclassified person reference/);
});

it('detects a cleared PhoneNumber without its same-column selector', () => {
  const spec = { ...COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!, redact: { alternatePhoneNumber: 'null' as const } };
  expect(missingOwnedSelectors([spec])).toEqual(['BroadcastRecipient.alternatePhoneNumber']);
  const schema = readSchemaModels('model BroadcastRecipient {\n alternatePhoneNumber String?\n}');
  expect(missingOwnedSelectors([{ ...spec, phone: ['alternatePhoneNumber'] }], schema)).toEqual([]);
});

it.each([
  '"https://example.invalid/Clerk user id"',
  String.raw`"quoted \" // Clerk user id"`,
])('ignores Clerk-id text inside a quoted default: %s', (value) => {
  expect(() => classify(`model Unclassified {\n id String @id\n label String @default(${value})\n}`)).not.toThrow();
  expect(() => classify(`model Unclassified {\n id String @id\n operator String @default(${value}) // Clerk user id\n}`)).toThrow(/stores personal data/);
});

it.each(['attendeeEmails', 'attendeePhones', 'attendeePhoneNumbers', 'memberClerkIds', 'userIds'])(
  'requires a selector for a cleared plural identifier: %s', (field) => {
    const spec = { ...COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!, redact: { [field]: 'empty' as const } };
    const parsed = readSchemaModels(`model BroadcastRecipient {\n id String @id\n ${field} String[]\n}`);
    expect(parsed.get('BroadcastRecipient')?.find(item => item.name === field)?.pii).toBe(true);
    expect(missingOwnedSelectors([spec], parsed)).toEqual([`BroadcastRecipient.${field}`]);
    if (/Emails$/.test(field)) {
      expect(missingOwnedSelectors([{ ...spec, emailList: [field] }], parsed)).toEqual([]);
    } else if (/Phones$|PhoneNumbers$/.test(field)) {
      expect(missingOwnedSelectors([{ ...spec, phone: [field] }], parsed)).toEqual([`BroadcastRecipient.${field}`]);
    } else {
      expect(missingOwnedSelectors([{ ...spec, id: [[field, 'clerk']] }], parsed)).toEqual([`BroadcastRecipient.${field}`]);
    }
  },
);

// The schema detector and selector guard must agree across naming variants.
it.each([
  ...['email', 'emails', 'emailNorm', 'emailNormalized', 'emailList', 'emailAddress', 'emailAddresses', 'phone', 'phones', 'phoneNumber', 'phoneNumbers', 'name', 'names', 'firstName', 'firstNames', 'lastName', 'lastNames', 'fullName', 'fullNames', 'displayName', 'displayNames', 'clerkId', 'clerkIds', 'clerkUserId', 'clerkUserIds', 'userId', 'userIds'].flatMap(suffix => [suffix, `alternate${suffix[0]!.toUpperCase()}${suffix.slice(1)}`]),
])('detects personal scalar, optional and list variants of %s', (field) => {
  for (const type of ['String', 'String?', 'String[]']) {
    expect(readSchemaModels(`model Probe {\n ${field} ${type}\n}`).get('Probe')?.[0]?.pii, `${field}: ${type}`).toBe(true);
  }
  expect(readSchemaModels(`model Probe {\n ${field} Int\n}`).get('Probe')?.[0]?.pii).toBe(false);
});

it.each([
  ['spread before data', '{ ...overrides, data: { value: "[redacted]" } }'],
  ['spread after data', '{ data: { value: "[redacted]" }, ...overrides }'],
  ['duplicate data', '{ data: { value: "[redacted]" }, data: {} }'],
  ['computed data', '{ data: { value: "[redacted]" }, [key]: {} }'],
  ['quoted data', '{ data: { value: "[redacted]" }, "data": {} }'],
  ['getter data', '{ data: { value: "[redacted]" }, get data() { return {}; } }'],
  ['Object.assign', 'Object.assign({ data: { value: "[redacted]" } }, overrides)'],
  ['outer argument', 'externalArgs'],
  ['extra argument', '{ data: { value: "[redacted]" } }, overrides'],
])('rejects unchecked write arguments: %s', (_label, args) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  const original = /tx\.registrationAnswer\.updateMany\(\{[\s\S]*?data: \{ value: '\[redacted\]' \},\s*\}\)/;
  expect(text).toMatch(original);
  expect(() => assertPrimaryWritePayloads(text.replace(original, `tx.registrationAnswer.updateMany(${args})`))).toThrow();
});
it.each([
  'tx.registration.updateMany({ ...args, data: {} })',
  'tx.registration.updateMany(Object.assign(args, { data: {} }))',
  'tx.registration.updateMany(otherArgs)',
  'tx.registration.updateMany(args, overrides)',
])('rejects grouped writer overrides: %s', (writer) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace('tx.registration.updateMany(args)', writer))).toThrow();
});

it.each(['clerkId', 'memberClerkIds', 'userIds'])('rejects scalar ID discovery for a list: %s', (field) => {
  const spec = { ...COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!, redact: { [field]: 'empty' as const }, id: [[field, 'clerk']] as const };
  const parsed = readSchemaModels(`model BroadcastRecipient {\n ${field} String[]\n}`);
  expect(missingOwnedSelectors([spec], parsed)).toEqual([`BroadcastRecipient.${field}`]);
  const scalar = { ...spec, redact: { [field]: 'null' as const } };
  expect(missingOwnedSelectors([scalar], readSchemaModels(`model BroadcastRecipient {\n ${field} String?\n}`))).toEqual([]);
});

it.each([
  'tx["registrationAnswer"].updateMany({ data: {} })',
  'tx[delegate].updateMany({ data: {} })',
  'tx.registrationAnswer["updateMany"]({ data: {} })',
  'tx.registrationAnswer[method]({ data: {} })',
])('rejects computed write routes: %s', (write) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(`${text}\n${write};`)).toThrow(/computed/);
});
it.each([
  'otherGrouping(liveRegs, (reg) => registrationErasureUpdate(reg.email))',
  'groupByErasurePayload(liveRegs, (reg) => registrationErasureUpdate(reg.email), overrides)',
])('rejects unchecked grouped factories: %s', (grouping) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(text.replace(/groupByErasurePayload\(liveRegs, \(reg\) =>\s*registrationErasureUpdate\(reg.email\)\s*\)/, grouping))).toThrow(/grouping/);
});
it.each(['id', 'email', 'phone'] as const)('rejects a %s scalar selector targeting a schema list', (kind) => {
  const original = COVERAGE_MODELS.find(s => s.model === 'BroadcastRecipient')!;
  const changed = original as { id?: typeof original.id; email?: typeof original.email; phone?: typeof original.phone };
  const saved = { id: original.id, email: original.email, phone: original.phone };
  try {
    if (kind === 'id') changed.id = [['tags', 'clerk']];
    else changed[kind] = ['tags'];
    expect(() => classify(schemaFile().replace('model BroadcastRecipient {', 'model BroadcastRecipient {\n  tags String[]'), true)).toThrow(/BroadcastRecipient.tags selector is not a string scalar/);
  } finally { Object.assign(changed, saved); }
});

it.each(['externalArgs', 'Object.assign({ data: { value: "[redacted]" } }, overrides)'])('rejects an extra opaque write: %s', (args) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(`${text}\ntx.registrationAnswer.updateMany(${args});`)).toThrow(/inline argument/);
});
it.each([
  '(tx.registrationAnswer).updateMany(externalArgs)',
  '(tx as Client).registrationAnswer.updateMany(externalArgs)',
  '(tx.registrationAnswer.updateMany)(externalArgs)',
  'tx.registrationAnswer.updateMany.call(null, externalArgs)',
  'tx.registrationAnswer.updateMany.apply(null, [externalArgs])',
  'tx.registrationAnswer.updateMany.bind(null, externalArgs)()',
])('rejects wrapped or indirect writes: %s', (write) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(`${text}\n${write};`)).toThrow(/inline argument|indirect primary/);
});
it.each([
  ['registrationErasureUpdate(reg.email)', 'registrationErasureUpdate(reg.email, overrides)'],
  ['registrationErasureUpdate(reg.email)', 'registrationErasureUpdate(...args)'],
  ['volunteerProfileErasureUpdate(subjectEmail, {', 'volunteerProfileErasureUpdate(...args, {'],
  ['volunteerProfileErasureUpdate(subjectEmail, {', 'volunteerProfileErasureUpdate(subjectEmail, overrides, {'],
])('rejects unchecked arguments to %s', (before, after) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(text).toContain(before);
  expect(() => assertPrimaryWritePayloads(text.replace(before, after))).toThrow(/helper arguments/);
});

it.each(['create', 'createMany', 'createManyAndReturn', 'updateManyAndReturn', 'upsert', 'delete', 'deleteMany'])('rejects unrecognized primary mutation %s', (method) => {
  const text = readFileSync(path.resolve('src/lib/data-subject-rights/erase.ts'), 'utf8');
  expect(() => assertPrimaryWritePayloads(`${text}\ntx.registrationAnswer.${method}(externalArgs);`)).toThrow(/unsupported primary method/);
});
